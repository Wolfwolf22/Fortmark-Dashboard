// Closed, synthetic file evidence and approved vendors. No provider or real files are accessed.
import { DEFAULT_TRANSACTION_CHECKLIST } from "../../lib/transactions/checklist-domain.ts";
import { transactionAttachmentRequirementSchema, transactionAttachmentUploadSchema, transactionAttachmentRemoveSchema, checklistAttachmentDefaultSchema } from "../../lib/transactions/attachment-domain.ts";
import { createBrokerageVendorSchema, updateBrokerageVendorSchema, transactionVendorMutationSchema } from "../../lib/transactions/vendor-domain.ts";
import { detectTransactionAttachment, normalizeTransactionAttachmentFilename, MAX_TRANSACTION_ATTACHMENT_BYTES } from "../../lib/transactions/attachment-format.ts";
import { SAMPLE_ACTOR, interactiveSamples, nextSampleRevision } from "./sample-session.mjs";
import { downloadPreviewClosingDocument, downloadPreviewClosingPacketVersion, mutatePreviewTransactionExtra, previewAgentName, readPreviewTransactionExtra, PreviewTransactionError } from "./transaction-model.mjs";
import { closingReviewStatus, isClosingReviewSide } from "../../lib/transactions/closing-review-domain.ts";
import { previewReturnedClosingDocuments } from "./document-center-model.mjs";
import { announceReadOnly } from "./read-only.mjs";
import { createPreviewVendorEngagement, previewVendorDetailId, previewVendorRecordedSummary } from "./vendor-detail-model.mjs";

const defaults = new Map(), directory = new Map(), receipts = new Map(), bytesByAttachment = new Map();
const stamp = "2026-11-02T12:00:00.000Z", book = "design-preview";
const seeds = [
  ["Sample Coast Inspections",["inspector","termite"],true], ["Sample Harbor Mortgage",["mortgage"],true], ["Sample County Appraisal",["appraiser"],true], ["Sample Shore Insurance",["insurance"],true], ["Sample Settlement Partners",["title","attorney"],true], ["Sample Pending Inspector",["inspector"],false],
];
seeds.forEach(([name,categories,approved],index)=>{const id=`89000000-0000-4000-8000-${String(index+1).padStart(12,"0")}`;directory.set(id,{id,brokerageKey:book,name,company:name,email:null,phone:null,categories,approved,updatedAt:stamp});});
const fail=(code,status=400)=>{throw new PreviewTransactionError(code,status);};
const parse=(schema,input)=>{const result=schema.safeParse(input);if(!result.success)fail("invalid_transaction");return result.data;};
function mode(){if(!interactiveSamples()){announceReadOnly();fail("preview_read_only",403);}}
function admin(){if(SAMPLE_ACTOR.role!=="admin")fail("forbidden",403);}
function rev(actual,expected){if(actual===null?expected!==null:Date.parse(actual)!==Date.parse(expected))fail("conflict",409);}
function currentItem(bundle,input){const item=bundle.checklist.find(item=>item.id===input.itemId);if(!item)fail("not_found",404);if(bundle.closingPacket&&item.templateKey==="buyer.final-file")fail("packet_review_required",409);rev(item.updatedAt,input.expectedItemUpdatedAt);return item;}
const active=item=>(item.attachments||[]).filter(file=>!file.removedAt);
const vendorView=({brokerageKey,...vendor})=>structuredClone(vendor);
const keyFor=(templateKey)=>`${SAMPLE_ACTOR.brokerageKey}:${templateKey}`;
const receiptKey=request=>`${SAMPLE_ACTOR.userId}:${request}`;
const fingerprint=value=>JSON.stringify(value);
function receipt(input,action){const previous=receipts.get(receiptKey(input.requestId));if(previous&&(previous.action!==action||previous.hash!==fingerprint(input)))fail("request_conflict",409);return previous;}
function remember(input,action,result){receipts.set(receiptKey(input.requestId),{action,hash:fingerprint(input),result:structuredClone(result)});return result;}
export function previewAttachmentDefault(brokerageKey,templateKey){return defaults.get(`${brokerageKey}:${templateKey}`)?.attachmentRequired||false;}
export function previewChecklistDefaults(){return{canManage:SAMPLE_ACTOR.role==="admin",items:DEFAULT_TRANSACTION_CHECKLIST.map(item=>({templateKey:item.templateKey,label:item.label,stage:item.stage,attachmentRequired:previewAttachmentDefault(SAMPLE_ACTOR.brokerageKey,item.templateKey),updatedAt:defaults.get(keyFor(item.templateKey))?.updatedAt||null}))};}
export function updatePreviewChecklistDefault(input){mode();admin();const value=parse(checklistAttachmentDefaultSchema,input),old=receipt(value,"checklist_default");if(old)return previewChecklistDefaults();if(!DEFAULT_TRANSACTION_CHECKLIST.some(item=>item.templateKey===value.templateKey))fail("invalid_transaction");const previous=defaults.get(keyFor(value.templateKey));rev(previous?.updatedAt||null,value.expectedUpdatedAt);defaults.set(keyFor(value.templateKey),{attachmentRequired:value.attachmentRequired,updatedAt:nextSampleRevision(previous?.updatedAt||stamp)});remember(value,"checklist_default",{});return previewChecklistDefaults();}
export function setPreviewAttachmentRequirement(id,input){mode();admin();const value=parse(transactionAttachmentRequirementSchema,input);return mutatePreviewTransactionExtra(id,value,"set_attachment_requirement",(bundle,next)=>{const item=currentItem(bundle,value);if(value.attachmentRequired&&item.completedAt&&!active(item).length)fail("attachment_requires_reopen",409);Object.assign(item,{attachmentRequired:value.attachmentRequired,updatedAt:next});});}
function checkPendingAttachmentEdit(bundle) {
  const { row, closingReviewRounds } = bundle;
  if (isClosingReviewSide(row.side) && row.closingReviewRequired &&
    closingReviewStatus(closingReviewRounds?.[0], row.stage, row.updatedAt) === "pending") fail("document_center_not_available", 409);
}
export async function uploadPreviewChecklistAttachment(id, itemId, input, file) {
  const value = parse(transactionAttachmentUploadSchema, { ...input, itemId });
  if (!file || typeof file.arrayBuffer !== "function") fail("invalid_attachment");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > MAX_TRANSACTION_ATTACHMENT_BYTES) fail("file_too_large", 413);
  const format = detectTransactionAttachment(bytes);
  if (!format) fail("invalid_attachment");
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
  const filename = normalizeTransactionAttachmentFilename(file.name, format.extension), { contentType } = format, sizeBytes = bytes.length;
  return mutatePreviewTransactionExtra(id, { ...value, filename, contentType, sizeBytes, sha256 }, "upload_attachment", (bundle, next) => {
    const item = currentItem(bundle, value);
    checkPendingAttachmentEdit(bundle);
    if (active(item).length >= 10) fail("attachment_limit", 409);
    const attachmentId = crypto.randomUUID(), createdAt = new Date().toISOString();
    const attachment = { id: attachmentId, itemId, filename, contentType, sizeBytes, createdAt, updatedAt: next };
    if (isClosingReviewSide(bundle.row.side)) {
      attachment.documentId = attachmentId;
      (bundle.closingDocuments ??= []).push({ id: attachmentId, title: filename.split(".").slice(0, -1).join(".").slice(0, 120),
        checklistItemId: itemId, checklistItemLabel: item.label,
        versions: [{ id: attachmentId, versionNumber: 1, filename, contentType, sizeBytes, bytes, sha256,
          uploadedAt: createdAt, uploadedByName: previewAgentName(SAMPLE_ACTOR.userId) }] });
    } else bytesByAttachment.set(attachmentId, bytes);
    item.attachments = [...(item.attachments ?? []), attachment];
    item.updatedAt = next;
  });
}
export function downloadPreviewChecklistAttachment(id, attachmentId) {
  return readPreviewTransactionExtra(id, bundle => {
    const item = bundle.checklist.find(item => active(item).some(file => file.id === attachmentId));
    const file = item && active(item).find(file => file.id === attachmentId);
    if (!file) fail("not_found", 404);
    if (file.documentId) return downloadPreviewClosingDocument(id, attachmentId);
    if (bundle.closingPacket?.versions[0].id === attachmentId) return downloadPreviewClosingPacketVersion(id, attachmentId);
    const bytes = bytesByAttachment.get(attachmentId);
    if (!bytes) fail("not_found", 404);
    return new Response(bytes, { headers: { "Content-Type": file.contentType, "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename.toWellFormed())}`,
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  });
}
export function removePreviewChecklistAttachment(id, attachmentId, input) {
  const value = parse(transactionAttachmentRemoveSchema, input);
  return mutatePreviewTransactionExtra(id, { ...value, attachmentId }, "remove_attachment", (bundle, next) => {
    const item = currentItem(bundle, value), file = active(item).find(file => file.id === attachmentId);
    if (!file) fail("not_found", 404);
    rev(file.updatedAt, value.expectedAttachmentUpdatedAt);
    checkPendingAttachmentEdit(bundle);
    if (file.documentId && previewReturnedClosingDocuments(bundle).some(document => document.id === file.documentId)) fail("closing_documents_need_replacement", 409);
    if (item.completedAt && item.attachmentRequired) fail("attachment_requires_reopen", 409);
    const document = file.documentId && bundle.closingDocuments?.find(document => document.id === file.documentId);
    if (document) document.detachedAt = next;
    Object.assign(file, { removedAt: next, updatedAt: next });
    item.updatedAt = next;
  });
}
export function listPreviewVendors(role){return{canManage:SAMPLE_ACTOR.role==="admin",items:[...directory.values()].filter(v=>v.brokerageKey===SAMPLE_ACTOR.brokerageKey&&(SAMPLE_ACTOR.role==="admin"||v.approved)&&(!role||v.categories.includes(role))).map(vendorView)};}
export function createPreviewVendor(input){mode();admin();const value=parse(createBrokerageVendorSchema,input),old=receipt(value,"create_vendor");if(old){const vendor=directory.get(old.result.id);if(!vendor||vendor.brokerageKey!==SAMPLE_ACTOR.brokerageKey)fail("not_found",404);return vendorView(vendor);}const vendor={id:crypto.randomUUID(),brokerageKey:SAMPLE_ACTOR.brokerageKey,...value.vendor,updatedAt:new Date().toISOString()};directory.set(vendor.id,vendor);remember(value,"create_vendor",{id:vendor.id});return vendorView(vendor);}
export function updatePreviewVendor(id,input){mode();admin();const value=parse(updateBrokerageVendorSchema,input),vendor=directory.get(id);if(!vendor||vendor.brokerageKey!==SAMPLE_ACTOR.brokerageKey)fail("not_found",404);const payload={...value,id},old=receipt(payload,"edit_vendor");if(old)return vendorView(vendor);rev(vendor.updatedAt,value.expectedUpdatedAt);Object.assign(vendor,value.vendor,{updatedAt:nextSampleRevision(vendor.updatedAt)});remember(payload,"edit_vendor",{id});return vendorView(vendor);}
export function projectPreviewVendors(bundle){return(bundle.vendors||[]).map(selection=>{const current=directory.get(selection.vendorId);return{...selection,detailId:previewVendorDetailId(bundle,selection),detailSummary:previewVendorRecordedSummary(bundle,selection),approved:Boolean(current&&current.brokerageKey===bundle.row.brokerageKey&&current.approved&&current.categories.includes(selection.role))};});}
export function mutatePreviewVendorSelection(id,input){const value=parse(transactionVendorMutationSchema,input);return mutatePreviewTransactionExtra(id,value,"set_vendor",(bundle,next)=>{const current=(bundle.vendors||[]).find(item=>item.role===value.role);rev(current?.updatedAt||null,value.expectedSelectionUpdatedAt);const vendor=value.vendorId?directory.get(value.vendorId):null;if(value.status==="selected"&&(!vendor||vendor.brokerageKey!==SAMPLE_ACTOR.brokerageKey||!vendor.approved||!vendor.categories.includes(value.role)))fail("vendor_unavailable",409);if(vendor)rev(vendor.updatedAt,value.expectedVendorUpdatedAt);const retain=vendor&&current?.status==="selected"&&current.vendorId===vendor.id&&previewVendorDetailId(bundle,current);const selection={id:current?.id||crypto.randomUUID(),role:value.role,status:value.status,vendorId:vendor?.id||null,vendorName:retain?current.vendorName:vendor?.name||null,company:retain?current.company:vendor?.company||null,email:retain?current.email:vendor?.email||null,phone:retain?current.phone:vendor?.phone||null,approved:Boolean(vendor?.approved),updatedAt:next,detailId:retain||null};if(vendor&&!retain)selection.detailId=createPreviewVendorEngagement(bundle,selection,next);bundle.vendors=[...(bundle.vendors||[]).filter(item=>item.role!==value.role),selection];});}
