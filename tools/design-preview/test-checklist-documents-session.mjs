import assert from "node:assert/strict";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../../lib/transactions/close-acknowledgement.ts";
import { sampleChecklistClosingPdfs, BUYER_PACKET_DOCUMENTS } from "./buyer-packet-documents.mjs";
import { installPreviewTransport } from "./fixtures.mjs";
import { closingReviewPilots } from "./listing-review-fixture.mjs";
import { setPreviewReviewRole } from "./sample-session.mjs";

const side = process.argv[2];
const pilot = closingReviewPilots.find(pilot => pilot.checklistDocuments && pilot.side === side);
assert(pilot, "Pass buyer or listing");
globalThis.window = Object.assign(new EventTarget(), { location: {
  origin: "http://127.0.0.1:4173", search: `?scenario=interactive&pilot=${pilot.key}`,
} });
installPreviewTransport();

const file = `/api${pilot.path}`, documents = `${file}/documents`;
const actualClosingDate = "2026-11-15";
const closeAcknowledgement = { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true };
const [original, revised] = sampleChecklistClosingPdfs(side);
function attempt(updatedAt, fields) { return { requestId: crypto.randomUUID(), expectedUpdatedAt: updatedAt, ...fields }; }
function form(fields, evidence) {
  const upload = new FormData();
  for (const [name, value] of Object.entries(fields)) upload.append(name, value);
  upload.append("file", new Blob([evidence.text], { type: "application/pdf" }), evidence.filename);
  return upload;
}
async function request(path, body, status = 200, method = body ? "POST" : "GET") {
  const response = await window.fetch(path, { method, body: body instanceof FormData ? body : JSON.stringify(body) });
  assert.equal(response.status, status, await response.clone().text());
  return response;
}
async function json(path, body, status, method) { return (await request(path, body, status, method)).json(); }
const review = (workspace, fields, status) => json(`${file}/closing-review`, attempt(workspace.updatedAt, fields), status);
const submit = (workspace, status) => review(workspace, { action: "submit", actualClosingDate, closeAcknowledgement }, status);

setPreviewReviewRole("agent");
let workspace = await json(`${file}/workspace`);
const item = workspace.checklist.items.find(item => item.templateKey === `${side}.final-file`);
assert(item.attachmentRequired && item.completedAt);
const prior = item.attachments[0];
const center = await json(documents);
const existing = center.documents.find(document => document.id === prior.documentId);
assert.equal(existing.checklistItemId, item.id);
assert.equal(existing.checklistItemLabel, item.label);
assert.equal(existing.versions[0].id, prior.id);
assert.equal(await (await request(`${documents}/versions/${prior.id}`)).text(), original.text);

const second = workspace.checklist.items.find(item => item.id !== existing.checklistItemId);
const upload = form(attempt(workspace.updatedAt, { expectedItemUpdatedAt: second.updatedAt }), BUYER_PACKET_DOCUMENTS[0]);
workspace = await json(`${file}/checklist/${second.id}/attachments`, upload);
const newAttachment = workspace.checklist.items.find(item => item.id === second.id).attachments[0];
assert((await json(documents)).documents.some(document => document.id === newAttachment.documentId && document.checklistItemId === second.id));

workspace = await submit(workspace);
setPreviewReviewRole("broker");
assert((await json("/api/transactions/broker-review")).items.some(row => row.side === side && row.transactionId === workspace.transaction.id));
assert((await json(documents)).documents.every(document => document.versions[0].status === "submitted"));
workspace = await review(workspace, { action: "return", reviewId: workspace.closingReview.rounds[0].id,
  documentVersionIds: [prior.id], reason: "Include the seller credit." });
setPreviewReviewRole("agent");
assert.deepEqual((await json(documents)).unresolvedReturns, [prior.id]);
assert.equal((await submit(workspace, 409)).error, "closing_documents_need_replacement");
assert.equal((await json(`${file}/attachments/${prior.id}`, attempt(workspace.updatedAt, { itemId: item.id,
  expectedItemUpdatedAt: item.updatedAt, expectedAttachmentUpdatedAt: prior.updatedAt }), 409, "DELETE")).error, "closing_documents_need_replacement");
const replacement = form(attempt(workspace.updatedAt, { documentId: existing.id }), revised);
const updated = (await json(documents, replacement)).documents.find(document => document.id === existing.id);
const [v2, v1] = updated.versions;
assert.equal(v2.versionNumber, 2);
assert.equal(v1.id, prior.id);
assert.equal(v1.returnReason, "Include the seller credit.");
workspace = await json(`${file}/workspace`);
const updatedItem = workspace.checklist.items.find(row => row.id === item.id);
assert.equal(updatedItem.completedAt, item.completedAt);
assert.deepEqual(updatedItem.attachments.map(file => [file.id, file.documentId]), [[v2.id, existing.id]]);
assert.equal((await json(`${file}/attachments/${v2.id}`, attempt(workspace.updatedAt, { itemId: item.id,
  expectedItemUpdatedAt: updatedItem.updatedAt, expectedAttachmentUpdatedAt: updatedItem.attachments[0].updatedAt }), 409, "DELETE")).error, "closing_documents_need_replacement");
assert.equal(await (await request(`${file}/attachments/${v2.id}`)).text(), revised.text);
assert.equal(await (await request(`${documents}/versions/${v1.id}`)).text(), original.text);
workspace = await submit(workspace);
setPreviewReviewRole("broker");
workspace = await review(workspace, { action: "approve", reviewId: workspace.closingReview.rounds[0].id, actualClosingDate });
assert.equal(workspace.transaction.stage, "closed");
assert.equal(workspace.transaction.closeDate.slice(0, 10), actualClosingDate);
assert.equal((await json(documents)).documents.find(document => document.id === existing.id).versions[0].status, "accepted");
assert.equal(await (await request(`${documents}/versions/${v1.id}`)).text(), original.text);
assert.equal(await (await request(`${documents}/versions/${v2.id}`)).text(), revised.text);
console.log(`PASS ${side} checklist documents: existing evidence, checklist upload, targeted broker return, version replacement, shared evidence and actual-date approval`);
