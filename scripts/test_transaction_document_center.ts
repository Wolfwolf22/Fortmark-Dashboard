/** Buyer and Listing packets against migrated local PostgreSQL and isolated private bytes. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { dashboardUsers, transactionChecklistItems, transactionClosingDocuments, transactionClosingReviews, transactionEvents, transactions } from "../lib/db/schema.ts";
import { detectTransactionAttachment, MAX_TRANSACTION_ATTACHMENT_BYTES } from "../lib/transactions/attachment-format.ts";
import { removeTransactionChecklistAttachment, setTransactionAttachmentRequirement, uploadTransactionChecklistAttachment } from "../lib/transactions/attachment-service.ts";
import { publishChecklistTemplate } from "../lib/transactions/checklist-template-service.ts";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../lib/transactions/close-acknowledgement.ts";
import { getBrokerReviewQueue, mutateClosingReview } from "../lib/transactions/closing-review-service.ts";
import { createDocumentVersion, getDocumentVersionDownload, readDocumentCenter } from "../lib/transactions/document-center-service.ts";
import { LISTING_CHECKLIST_STARTER } from "../lib/transactions/listing-checklist-template.ts";
import { changeStage, createTransaction, type TransactionContext } from "../lib/transactions/service.ts";
import { isTransactionFilePath, type TransactionFileStorage } from "../lib/transactions/transaction-file-storage.ts";
import type { TransactionWorkspace } from "../lib/transactions/workspace-domain.ts";
import { getTransactionWorkspace, mutateTransactionChecklist } from "../lib/transactions/workspace-service.ts";
import { BUYER_PACKET_DOCUMENTS } from "../tools/design-preview/buyer-packet-documents.mjs";
import { createLocalContactDb } from "./helpers/contact-test-db.ts";

const now = new Date("2026-11-17T16:00:00Z");
const approvedAt = new Date("2026-11-18T16:00:00Z");
const scheduledDate = "2026-11-20";
const originalDate = "2026-11-14";
const actualDate = "2026-11-15";
const returnReason = "Please show the $2,500 credit on the final statement.";
const acknowledgement = { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true } as const;
const original = { name: "../Closing Original.PDF", bytes: new TextEncoder().encode(BUYER_PACKET_DOCUMENTS[0].text) };
const revised = { name: "Closing Corrected.pdf", bytes: new TextEncoder().encode(BUYER_PACKET_DOCUMENTS[1].text) };
const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ioAAAAASUVORK5CYII=", "base64"));
const jpeg = new Uint8Array([255, 216, 255, 224, 0, 0, 0, 0, 0, 0, 255, 217]);
const { pg, db } = await createLocalContactDb({ migrate: false });
const migrationDirectory = new URL("../lib/db/migrations/", import.meta.url);
const journal = JSON.parse(readFileSync(new URL("meta/_journal.json", migrationDirectory), "utf8")) as {
  entries: { tag: string }[];
};
const integrationMigrationIndex = journal.entries.findIndex(entry => entry.tag === "0038_checklist_document_center");

async function applyMigrations(entries: typeof journal.entries) {
  for (const entry of entries) {
    await pg.exec(readFileSync(new URL(`${entry.tag}.sql`, migrationDirectory), "utf8"));
  }
}

function identity(role: TransactionContext["actor"]["role"], brokerageKey = "fortmark"): TransactionContext {
  return { actor: { userId: randomUUID(), role, brokerageKey }, db };
}
const agent = identity("agent");
const broker = identity("broker");
const admin = identity("admin");
const otherAgent = identity("agent");
const foreignBroker = identity("broker", "other-brokerage");
const coordinator = identity("transaction_coordinator");
const readOnly = identity("member");
const users = [agent, broker, admin, otherAgent, foreignBroker, coordinator, readOnly];
const objects = new Map<string, Uint8Array>();
const removed: string[] = [];
const storage: TransactionFileStorage = {
  enabled: true,
  async put(path, bytes, contentType) {
    assert.ok(isTransactionFilePath(path));
    assert.equal(contentType, detectTransactionAttachment(bytes)?.contentType, "private storage receives the detected MIME type");
    assert.ok(!objects.has(path), "blob paths are immutable");
    objects.set(path, new Uint8Array(bytes));
    return { ok: true };
  },
  async get(path) {
    const bytes = objects.get(path);
    if (!bytes) return { ok: false, reason: "not_found" };
    return { ok: true, sizeBytes: bytes.length, stream: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) };
  },
  async removeOrphan(path) { removed.push(path); return objects.delete(path); },
};

function value<T>(result: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!result.ok) assert.fail(result.reason);
  return result.value;
}
function attempt(record: { updatedAt: string }) {
  return { requestId: randomUUID(), expectedUpdatedAt: record.updatedAt };
}
async function workspace(transactionId: string) {
  return value(await getTransactionWorkspace(agent, transactionId, {}, now));
}
async function center(transactionId: string) {
  return value(await readDocumentCenter(agent, transactionId));
}
async function create(side: "buyer" | "listing" | "dual") {
  return value(await createTransaction(agent, {
    requestId: randomUUID(), transactionType: "residential_sale", side, addressLine1: `10 Synthetic ${side} Avenue`, city: "Test",
    closingDate: scheduledDate,
    ...(side === "buyer" ? {} : { listingGoLiveDate: "2026-10-01", listingExpirationDate: "2026-12-31" }),
  }, now)).id;
}
async function completeChecklist(record: TransactionWorkspace) {
  for (const itemId of record.checklist.items.filter(item => item.required).map(item => item.id)) {
    let item = record.checklist.items.find(item => item.id === itemId)!;
    if (item.attachmentRequired && !item.attachments.length) {
      record = value(await uploadTransactionChecklistAttachment(agent, record.transaction.id, itemId,
        { ...attempt(record), itemId, expectedItemUpdatedAt: item.updatedAt }, original, storage, now));
      item = record.checklist.items.find(item => item.id === itemId)!;
    }
    record = value(await mutateTransactionChecklist(agent, record.transaction.id,
      { ...attempt(record), action: "complete", itemId, expectedItemUpdatedAt: item.updatedAt }, now));
  }
  assert.equal(record.transaction.stage, "closing_prep");
  return record;
}
async function submit(record: TransactionWorkspace, actualClosingDate: string) {
  return mutateClosingReview(agent, record.transaction.id,
    { ...attempt(record), action: "submit", actualClosingDate, closeAcknowledgement: acknowledgement }, now);
}

async function seedSavedChecklistEvidence(side: "buyer" | "listing") {
  const transactionId = await create(side);
  const checklistItemId = randomUUID();
  const reviewId = side === "buyer" ? randomUUID() : null;
  const savedAt = new Date("2026-11-16T18:00:00Z");
  const label = `Saved ${side} checklist item`;
  await db.insert(transactionChecklistItems).values({
    id: checklistItemId, transactionId, templateKey: `legacy-${side}-proof`, label, stage: "closing_prep",
    sortOrder: 0, createdAt: savedAt, updatedAt: savedAt,
  });
  if (reviewId) {
    await db.update(transactions).set({ stage: "closing_prep", closingReviewRequired: true }).where(eq(transactions.id, transactionId));
    await db.insert(transactionClosingReviews).values({
      id: reviewId, transactionId, submittedByUserId: agent.actor.userId, fileRevision: now, submittedAt: now,
      actualClosingDate: originalDate, acknowledgementVersion: CLOSE_ACKNOWLEDGEMENT_VERSION, acknowledgedAt: now,
    });
  }
  const file = side === "buyer" ? original : { name: "Legacy Listing Photo.png", bytes: png };
  const format = detectTransactionAttachment(file.bytes)!;
  const filename = side === "buyer" ? "Legacy Buyer Statement.pdf" : file.name;
  const activeId = randomUUID();
  const removedId = randomUUID();
  for (const [id, removedAt] of [[activeId, null], [removedId, savedAt]] as const) {
    const path = `transaction-files/${transactionId}/${randomUUID()}.${format.extension}`;
    assert.equal((await storage.put(path, file.bytes, format.contentType)).ok, true);
    await pg.query(`insert into transaction_checklist_attachments
      (id, transaction_id, checklist_item_id, storage_path, filename, content_type, size_bytes, sha256, uploaded_by_user_id, created_at, updated_at, removed_at)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11)`,
    [id, transactionId, checklistItemId, path, filename, format.contentType, file.bytes.length,
      createHash("sha256").update(file.bytes).digest("hex"), side === "buyer" ? agent.actor.userId : null, savedAt.toISOString(), removedAt?.toISOString() ?? null]);
  }
  return { transactionId, checklistItemId, activeId, removedId, filename, format, file, label, reviewId };
}

async function checkBackfill(saved: Awaited<ReturnType<typeof seedSavedChecklistEvidence>>) {
  const { transactionId, checklistItemId, activeId, removedId, filename, format, file, label, reviewId } = saved;
  const docs = value(await readDocumentCenter(broker, transactionId)).documents;
  assert.equal(docs.length, 1, "migration projects active evidence once and excludes removed attachments");
  const [document] = docs;
  assert.equal(document.checklistItemId, checklistItemId);
  assert.equal(document.checklistItemLabel, label);
  const [version] = document.versions;
  assert.equal(version.filename, filename);
  assert.equal(version.versionNumber, 1);
  assert.equal(version.contentType, format.contentType);
  assert.equal(version.status, reviewId ? "submitted" : "draft", "current legacy reviews include the already submitted evidence");
  assert.equal(version.reviewId, reviewId);
  const item = (await workspace(transactionId)).checklist.items.find(item => item.id === checklistItemId)!;
  assert.ok(item.attachments.some(attachment => attachment.id === activeId && attachment.documentId === document.id));
  assert.ok(!item.attachments.some(attachment => attachment.id === removedId));
  const download = value(await getDocumentVersionDownload(broker, transactionId, version.id));
  assert.deepEqual(objects.get(download.storagePath), file.bytes, "migration keeps the original storage path without copying bytes");
  assert.equal((await getDocumentVersionDownload(otherAgent, transactionId, version.id)).ok, false);
  if (reviewId) {
    assert.ok((await getBrokerReviewQueue(broker)).items.some(item => item.id === reviewId));
    const returned = value(await mutateClosingReview(broker, transactionId, {
      ...attempt(await workspace(transactionId)), action: "return", reviewId, reason: returnReason, documentVersionIds: [version.id],
    }, now));
    assert.equal(returned.closingReview?.status, "returned");
  } else {
    assert.equal((await workspace(transactionId)).closingReview, undefined, "migration preserves a legacy filing's review opt-in");
  }
}

async function checkPreviousDeploymentWrites() {
  const transactionId = await create("buyer");
  const opening = await workspace(transactionId);
  const item = opening.checklist.items.find(item => item.stage === "closing_prep")!;
  const savedAt = new Date(now.getTime() - 1000);
  const activeId = randomUUID(), removedId = randomUUID();
  for (const id of [activeId, removedId]) {
    const path = `transaction-files/${transactionId}/${id}.pdf`;
    assert.equal((await storage.put(path, original.bytes, "application/pdf")).ok, true);
    await pg.query(`insert into transaction_checklist_attachments
      (id, transaction_id, checklist_item_id, storage_path, filename, content_type, size_bytes, sha256, uploaded_by_user_id, created_at, updated_at)
      values ($1, $2, $3, $4, 'Previous deployment.pdf', 'application/pdf', $5, $6, $7, $8, $8)`,
    [id, transactionId, item.id, path, original.bytes.length, createHash("sha256").update(original.bytes).digest("hex"),
      agent.actor.userId, savedAt.toISOString()]);
  }
  assert.equal((await center(transactionId)).documents.length, 2, "uploads made by the previous app after backfill are mirrored");
  await pg.query("update transaction_checklist_attachments set removed_at = $1 where id = $2", [now.toISOString(), removedId]);
  assert.deepEqual((await center(transactionId)).documents.map(document => document.id), [activeId]);
  assert.equal((await getDocumentVersionDownload(agent, transactionId, removedId)).ok, false, "legacy soft-removal disables the Document Center download");
  assert.ok(objects.has(`transaction-files/${transactionId}/${removedId}.pdf`), "legacy soft-removal retains the underlying object");

  await completeChecklist(await workspace(transactionId));
  const reviewId = randomUUID(), submittedAt = new Date(now.getTime() + 1000);
  await pg.transaction(async tx => {
    await tx.query("update transactions set updated_at = $1 where id = $2", [submittedAt.toISOString(), transactionId]);
    await tx.query(`insert into transaction_closing_reviews
      (id, transaction_id, submitted_by_user_id, file_revision, submitted_at, actual_closing_date, acknowledgement_version, acknowledged_at)
      values ($1, $2, $3, $4, $4, $5, $6, $4)`,
    [reviewId, transactionId, agent.actor.userId, submittedAt.toISOString(), actualDate, CLOSE_ACKNOWLEDGEMENT_VERSION]);
  });
  const [submitted] = value(await readDocumentCenter(broker, transactionId)).documents;
  assert.equal(submitted.id, activeId);
  assert.equal(submitted.versions[0].status, "submitted");
  assert.equal(submitted.versions[0].reviewId, reviewId, "legacy submission captures the active version during cutover");
}

async function prepare(transactionId: string) {
  const before = await center(transactionId);
  assert.deepEqual(before.documents, []);
  assert.ok(before.canUpload);
  const upload = { ...attempt(before), title: "Final closing statement" };
  const objectCount = objects.size;
  for (const invalidBytes of [new TextEncoder().encode("not a PDF"), png, new Uint8Array(MAX_TRANSACTION_ATTACHMENT_BYTES + 1)]) {
    assert.equal((await createDocumentVersion(agent, transactionId, upload, { name: "forged.pdf", bytes: invalidBytes }, storage, now)).ok, false);
  }
  assert.equal((await createDocumentVersion(agent, transactionId, upload, original, { ...storage, enabled: false }, now)).ok, false);
  assert.equal((await createDocumentVersion(otherAgent, transactionId, upload, original, storage, now)).ok, false);
  assert.equal((await createDocumentVersion(foreignBroker, transactionId, upload, original, storage, now)).ok, false);
  assert.equal((await createDocumentVersion(readOnly, transactionId, upload, original, storage, now)).ok, false);
  assert.equal(objects.size, objectCount, "invalid or unauthorized uploads never call storage");

  const after = value(await createDocumentVersion(agent, transactionId, upload, original, storage, now));
  const document = after.documents.find(doc => doc.title === upload.title)!;
  const version = document.versions[0];
  assert.ok(document.id && version.id);
  assert.equal(version.filename, "Closing Original.pdf");
  assert.equal(version.versionNumber, 1);
  assert.equal(version.status, "draft");
  assert.equal(objects.size, objectCount + 1);
  assert.notEqual(after.updatedAt, before.updatedAt);
  assert.equal(JSON.stringify(after).includes("transaction-files/"), false);
  assert.equal(value(await createDocumentVersion(agent, transactionId, upload, original, storage, now)).documents.length, 1);
  assert.equal(objects.size, objectCount + 1, "idempotent retries preserve exactly one object");
  assert.equal((await createDocumentVersion(agent, transactionId, { ...upload, title: "Changed retry" }, original, storage, now)).ok, false);
  assert.equal((await createDocumentVersion(agent, transactionId, { ...upload, requestId: randomUUID() }, original, storage, now)).ok, false);

  const completed = await completeChecklist(await workspace(transactionId));
  assert.equal(completed.closingReview?.required, true);
  assert.equal((await changeStage(agent, transactionId, "closed", now, { ...attempt(completed), closeAcknowledgement: acknowledgement })).ok, false);
  const pending = value(await submit(completed, originalDate));
  assert.equal(pending.closingReview?.status, "pending");
  const reviewId = pending.closingReview!.rounds[0].id;
  const submitted = value(await readDocumentCenter(broker, transactionId));
  assert.equal(submitted.documents[0].versions[0].status, "submitted");
  assert.equal(submitted.documents[0].versions[0].reviewId, reviewId);
  assert.equal(submitted.canUpload, false);
  assert.equal((await createDocumentVersion(agent, transactionId, { ...attempt(submitted), documentId: document.id }, revised, storage, now)).ok, false);
  assert.equal((await readDocumentCenter(foreignBroker, transactionId)).ok, false);
  return { transactionId, documentId: document.id, originalVersionId: version.id, reviewId, pending };
}

async function correctAndClose(file: Awaited<ReturnType<typeof prepare>>, otherFile: Awaited<ReturnType<typeof prepare>>) {
  const { transactionId, documentId, originalVersionId, reviewId, pending } = file;
  const sendBack = { ...attempt(pending), action: "return", reviewId, reason: returnReason };
  assert.equal((await mutateClosingReview(agent, transactionId, { ...sendBack, documentVersionIds: [originalVersionId] }, now)).ok, false);
  assert.equal((await mutateClosingReview(coordinator, transactionId, { ...sendBack, documentVersionIds: [originalVersionId] }, now)).ok, false);
  assert.deepEqual(await mutateClosingReview(broker, transactionId, { ...sendBack, documentVersionIds: [otherFile.originalVersionId] }, now), { ok: false, reason: "invalid_closing_review" });
  const returned = value(await mutateClosingReview(broker, transactionId, { ...sendBack, documentVersionIds: [originalVersionId] }, now));
  assert.equal(returned.closingReview?.status, "returned");
  assert.ok(!(await getBrokerReviewQueue(broker)).items.some(item => item.transactionId === transactionId));
  assert.ok((await getBrokerReviewQueue(agent)).mine.some(item => item.transactionId === transactionId && item.status === "returned"));
  const needsCorrection = await center(transactionId);
  assert.deepEqual(needsCorrection.unresolvedReturns, [originalVersionId]);
  assert.equal(needsCorrection.documents[0].versions[0].status, "returned");
  assert.equal(needsCorrection.documents[0].versions[0].returnReason, returnReason);
  assert.deepEqual(await submit(returned, actualDate), { ok: false, reason: "closing_documents_need_replacement" });
  assert.deepEqual(await createDocumentVersion(agent, transactionId, { ...attempt(needsCorrection), documentId }, original, storage, now),
    { ok: false, reason: "invalid_attachment" });
  const unrelated = value(await createDocumentVersion(agent, transactionId, { ...attempt(needsCorrection), title: "Other closing document" }, revised, storage, now));
  assert.deepEqual(await submit(await workspace(transactionId), actualDate), { ok: false, reason: "closing_documents_need_replacement" });
  const replacement = value(await createDocumentVersion(agent, transactionId, { ...attempt(unrelated), documentId }, revised, storage, now));
  assert.deepEqual(replacement.unresolvedReturns, []);
  assert.deepEqual(await createDocumentVersion(agent, transactionId, { ...attempt(replacement), documentId }, original, storage, now),
    { ok: false, reason: "invalid_attachment" }, "an intervening correction cannot disguise the unchanged returned PDF");
  const versionIds = replacement.documents.find(doc => doc.id === documentId)!.versions.map(version => [version.id, version.versionNumber, version.status]);
  const latest = versionIds.find(([, versionNumber]) => versionNumber === 2)!;
  const latestId = String(latest[0]);
  assert.deepEqual(latest.slice(1), [2, "draft"]);
  assert.ok(versionIds.some(([id, number, status]) => id === originalVersionId && number === 1 && status === "returned"));

  const resubmitted = value(await submit(await workspace(transactionId), actualDate));
  assert.equal(resubmitted.closingReview?.status, "pending");
  const lastReview = resubmitted.closingReview!.rounds[0];
  assert.notEqual(lastReview.id, reviewId);
  const approval = { ...attempt(resubmitted), action: "approve", reviewId: lastReview.id, actualClosingDate: actualDate };
  assert.deepEqual(await mutateClosingReview(broker, transactionId, { ...approval, actualClosingDate: originalDate }, approvedAt), { ok: false, reason: "actual_closing_date_changed" });
  assert.equal((await mutateClosingReview(broker, transactionId, { ...approval, reviewId }, approvedAt)).ok, false);
  const approved = value(await mutateClosingReview(broker, transactionId, approval, approvedAt));
  assert.equal(approved.transaction.stage, "closed");
  assert.equal(approved.closingReview?.status, "approved");
  const [stored] = await db.select().from(transactions).where(eq(transactions.id, transactionId));
  assert.equal(stored.closedDate, actualDate);
  assert.equal(stored.closingDate, scheduledDate);
  assert.ok(!(await getBrokerReviewQueue(broker)).items.some(item => item.transactionId === transactionId));

  const after = value(await readDocumentCenter(broker, transactionId));
  const versions = after.documents.find(doc => doc.id === documentId)!.versions;
  assert.equal(versions.find(version => version.id === latestId)?.status, "accepted");
  assert.equal(versions.find(version => version.id === originalVersionId)?.status, "returned");
  assert.equal(after.canUpload, false);
  assert.equal((await createDocumentVersion(agent, transactionId, { ...attempt(after), documentId }, original, storage, approvedAt)).ok, false);
  for (const [id, expected] of [[originalVersionId, original], [latestId, revised]] as const) {
    const ownerRead = value(await getDocumentVersionDownload(agent, transactionId, id));
    const brokerRead = value(await getDocumentVersionDownload(broker, transactionId, id));
    assert.equal(ownerRead.storagePath, brokerRead.storagePath);
    assert.deepEqual(objects.get(brokerRead.storagePath), expected.bytes);
    for (const caller of [otherAgent, foreignBroker]) assert.equal((await getDocumentVersionDownload(caller, transactionId, id)).ok, false);
    assert.equal((await getDocumentVersionDownload(broker, otherFile.transactionId, id)).ok, false);
  }
  const events = JSON.stringify(await db.select().from(transactionEvents).where(eq(transactionEvents.transactionId, transactionId)));
  for (const privateValue of [returnReason, "Closing Original.pdf", "transaction-files/", "%PDF"]) assert.ok(!events.includes(privateValue));
}

async function checkChecklistReview(side: "buyer" | "listing") {
  const transactionId = await create(side);
  const opening = await workspace(transactionId);
  const checklistItem = opening.checklist.items.find(item => item.required)!;
  const itemId = checklistItem.id;
  const currentItem = (record: TransactionWorkspace) => record.checklist.items.find(item => item.id === itemId)!;
  const itemAttempt = (record: TransactionWorkspace) => ({ ...attempt(record), itemId, expectedItemUpdatedAt: currentItem(record).updatedAt });
  let current = value(await setTransactionAttachmentRequirement(admin, transactionId, {
    ...itemAttempt(opening), attachmentRequired: true,
  }, now));
  assert.deepEqual(await mutateTransactionChecklist(agent, transactionId, { ...itemAttempt(current), action: "complete" }, now),
    { ok: false, reason: "attachment_required" }, "checklist still requires evidence");

  const photo = { name: "Checklist proof.png", bytes: png };
  const revisedPhoto = { name: "Checklist proof corrected.jpg", bytes: jpeg };
  const pdfName = "Checklist statement.pdf";
  const pdf = { ...original, name: pdfName };
  const returnedFile = side === "buyer" ? pdf : photo;
  const replacementFile = side === "buyer" ? revised : revisedPhoto;
  const firstUpload = itemAttempt(current);
  const countBeforeUpload = objects.size;
  current = value(await uploadTransactionChecklistAttachment(agent, transactionId, itemId, firstUpload, pdf, storage, now));
  const repeated = value(await uploadTransactionChecklistAttachment(agent, transactionId, itemId, firstUpload, pdf, storage, now));
  assert.equal(currentItem(repeated).attachments.length, 1);
  assert.equal(objects.size, countBeforeUpload + 1, "one checklist upload writes one object despite replay");
  current = value(await uploadTransactionChecklistAttachment(agent, transactionId, itemId, itemAttempt(current), photo, storage, now));
  const originalAttachment = currentItem(current).attachments.find(attachment => attachment.filename === returnedFile.name)!;
  assert.ok(originalAttachment.documentId);
  const documentId = originalAttachment.documentId;
  const [originalVersion] = (await center(transactionId)).documents.find(document => document.id === documentId)!.versions;
  assert.equal(originalVersion.id, originalAttachment.id);
  assert.equal(originalVersion.filename, returnedFile.name);
  for (const document of (await center(transactionId)).documents) {
    assert.equal(document.checklistItemId, itemId);
    assert.equal(document.checklistItemLabel, checklistItem.label);
    assert.ok(currentItem(current).attachments.some(attachment => attachment.documentId === document.id));
  }
  assert.equal(objects.size, countBeforeUpload + 2, "Document Center does not copy either newly uploaded file");
  const closingQueue = async () => (await getBrokerReviewQueue(broker)).items.filter(item => item.transactionId === transactionId);
  assert.deepEqual(await closingQueue(), [], "checklist uploads do not create broker review tasks");

  current = await completeChecklist(current);
  const completion = currentItem(current).completedAt;
  assert.ok(completion);
  assert.deepEqual(await closingQueue(), [], "a completed checklist still needs an explicit closing submission");
  const pending = value(await submit(current, originalDate));
  const reviewId = pending.closingReview!.rounds[0].id;
  assert.deepEqual((await closingQueue()).map(item => [item.id, item.kind, item.side]), [[reviewId, "closing", side]],
    "multiple attachments enter the broker queue as one closing packet");
  assert.ok(value(await readDocumentCenter(broker, transactionId)).documents.every(({ versions }) => versions[0].status === "submitted"));
  assert.deepEqual(await uploadTransactionChecklistAttachment(agent, transactionId, itemId, itemAttempt(pending), revised, storage, now),
    { ok: false, reason: "document_center_not_available" }, "new checklist evidence may not change the secured pending packet");

  const returned = value(await mutateClosingReview(broker, transactionId, {
    ...attempt(pending), action: "return", reviewId, reason: returnReason, documentVersionIds: [originalVersion.id],
  }, now));
  assert.equal(returned.closingReview?.status, "returned");
  assert.deepEqual((await center(transactionId)).unresolvedReturns, [originalVersion.id]);
  assert.deepEqual(await submit(returned, actualDate), { ok: false, reason: "closing_documents_need_replacement" });
  assert.deepEqual(
    await removeTransactionChecklistAttachment(agent, transactionId, originalAttachment.id, {
      ...itemAttempt(returned), expectedAttachmentUpdatedAt: originalAttachment.updatedAt,
    }, now),
    { ok: false, reason: "closing_documents_need_replacement" },
    "removing returned checklist evidence cannot satisfy its broker request",
  );
  assert.deepEqual(
    await createDocumentVersion(agent, transactionId, { ...attempt(await center(transactionId)), documentId }, returnedFile, storage, now),
    { ok: false, reason: "invalid_attachment" },
  );

  const beforeReplacement = objects.size;
  const replaceInput = { ...attempt(await center(transactionId)), documentId };
  const orphansBeforeReplacement = removed.length;
  const concurrentReplacement: TransactionFileStorage = { ...storage, async put(...args) {
    const stored = await storage.put(...args);
    value(await createDocumentVersion(agent, transactionId, replaceInput, replacementFile, storage, now));
    return stored;
  } };
  const corrected = value(await createDocumentVersion(agent, transactionId, replaceInput, replacementFile, concurrentReplacement, now));
  assert.deepEqual(corrected.unresolvedReturns, []);
  const versions = corrected.documents.find(document => document.id === documentId)!.versions;
  assert.equal(versions.length, 2);
  const [replacement, retainedOriginal] = versions;
  assert.equal(replacement.versionNumber, 2);
  assert.equal(replacement.filename, replacementFile.name);
  assert.equal(replacement.contentType, detectTransactionAttachment(replacementFile.bytes)?.contentType);
  assert.equal(retainedOriginal.id, originalVersion.id);
  assert.equal(retainedOriginal.status, "returned");
  assert.equal(retainedOriginal.returnReason, returnReason);
  assert.equal(objects.size, beforeReplacement + 1);
  assert.equal(removed.length, orphansBeforeReplacement + 1, "a competing retry cleans up only the losing new object");
  assert.ok(!JSON.stringify(corrected).includes("transaction-files/"));
  assert.equal(value(await createDocumentVersion(agent, transactionId, replaceInput, replacementFile, storage, now))
    .documents.find(document => document.id === documentId)!.versions.length, 2, "replayed replacement retains exactly two versions");
  assert.equal(objects.size, beforeReplacement + 1);

  current = await workspace(transactionId);
  assert.equal(currentItem(current).completedAt, completion, "editing evidence updates proof while preserving its completed checklist state");
  assert.equal(currentItem(current).attachments.length, 2, "replacement changes the one active file associated with that document");
  assert.ok(currentItem(current).attachments.some(attachment => attachment.id === replacement.id && attachment.documentId === documentId));
  assert.ok(!currentItem(current).attachments.some(attachment => attachment.id === originalAttachment.id));
  current = value(await setTransactionAttachmentRequirement(admin, transactionId, {
    ...itemAttempt(current), attachmentRequired: false,
  }, now));
  const activeReplacement = currentItem(current).attachments.find(attachment => attachment.id === replacement.id)!;
  assert.deepEqual(await removeTransactionChecklistAttachment(agent, transactionId, replacement.id, {
    ...itemAttempt(current), expectedAttachmentUpdatedAt: activeReplacement.updatedAt,
  }, now), { ok: false, reason: "closing_documents_need_replacement" },
  "a returned document still needs to be in the packet once its corrected version is uploaded, even on an optional item");
  current = value(await setTransactionAttachmentRequirement(admin, transactionId, {
    ...itemAttempt(current), attachmentRequired: true,
  }, now));
  // Model missing legacy metadata independently of the guarded removal route.
  await db.update(transactionClosingDocuments).set({ removedAt: now }).where(eq(transactionClosingDocuments.id, documentId));
  assert.deepEqual(await submit(current, actualDate), { ok: false, reason: "closing_documents_need_replacement" });
  await db.update(transactionClosingDocuments).set({ removedAt: null }).where(eq(transactionClosingDocuments.id, documentId));
  const resubmitted = value(await submit(current, actualDate));
  const finalReview = resubmitted.closingReview!.rounds[0];
  assert.notEqual(finalReview.id, reviewId);
  const closed = value(await mutateClosingReview(broker, transactionId, {
    ...attempt(resubmitted), action: "approve", reviewId: finalReview.id, actualClosingDate: actualDate,
  }, approvedAt));
  assert.equal(closed.transaction.stage, "closed");
  assert.equal(closed.closingReview?.status, "approved");
  assert.deepEqual(await closingQueue(), [], "one closing decision clears the packet without individual document approvals");
  const [stored] = await db.select().from(transactions).where(eq(transactions.id, transactionId));
  assert.equal(stored.closedDate, actualDate);
  assert.equal(stored.closingDate, scheduledDate);
  assert.equal(value(await readDocumentCenter(broker, transactionId)).documents.find(document => document.id === documentId)!.versions[0].status, "accepted");
  for (const [version, file] of [[retainedOriginal, returnedFile], [replacement, replacementFile]] as const) {
    const download = value(await getDocumentVersionDownload(broker, transactionId, version.id));
    assert.equal(download.contentType, version.contentType);
    assert.deepEqual(objects.get(download.storagePath), file.bytes);
    assert.equal((await getDocumentVersionDownload(foreignBroker, transactionId, version.id)).ok, false);
  }
}

try {
  assert.ok(integrationMigrationIndex > 0, "the checklist/document integration must follow the previous migration");
  await applyMigrations(journal.entries.slice(0, integrationMigrationIndex));
  await db.insert(dashboardUsers).values(users.map(({ actor }, index) => ({
    id: actor.userId, role: actor.role, status: "active" as const, clerkUserId: `test-document-center-${index}`, primaryEmail: `packet${index}@example.test`,
  })));
  const savedEvidence = [await seedSavedChecklistEvidence("buyer"), await seedSavedChecklistEvidence("listing")];
  const savedObjectCount = objects.size;
  await applyMigrations(journal.entries.slice(integrationMigrationIndex));
  for (const saved of savedEvidence) await checkBackfill(saved);
  assert.equal(objects.size, savedObjectCount, "migration writes no copies to storage");
  await checkPreviousDeploymentWrites();

  const legacy = await create("listing");
  assert.equal((await workspace(legacy)).closingReview, undefined);
  value(await publishChecklistTemplate(admin, "listing", {
    requestId: randomUUID(), expectedVersion: null, requiresBrokerReview: true, items: LISTING_CHECKLIST_STARTER.items,
  }, now));
  const buyer = await prepare(await create("buyer"));
  const listing = await prepare(await create("listing"));
  const queue = (await getBrokerReviewQueue(broker)).items;
  assert.ok(queue.some(item => item.id === buyer.reviewId && item.side === "buyer"));
  assert.ok(queue.some(item => item.id === listing.reviewId && item.side === "listing"));
  await correctAndClose(buyer, listing);
  await correctAndClose(listing, buyer);
  await checkChecklistReview("buyer");
  await checkChecklistReview("listing");

  const legacyCenter = await center(legacy);
  value(await createDocumentVersion(agent, legacy, { ...attempt(legacyCenter), title: "Legacy closing statement" }, original, storage, now));
  assert.equal((await workspace(legacy)).closingReview?.required, true);
  const unsupported = await create("dual");
  assert.equal((await readDocumentCenter(agent, unsupported)).ok, false);

  const late = await create("buyer");
  const lateCenter = await center(late);
  const beforeLostScope = objects.size;
  const orphanCount = removed.length;
  const losesScope: TransactionFileStorage = { ...storage, async put(...args) {
    const result = await storage.put(...args);
    await db.update(transactions).set({ agentUserId: otherAgent.actor.userId }).where(eq(transactions.id, late));
    return result;
  } };
  const lostScope = await createDocumentVersion(agent, late, { ...attempt(lateCenter), title: "Revoked upload" }, original, losesScope, now);
  assert.deepEqual(lostScope, { ok: false, reason: "not_found" });
  assert.equal(objects.size, beforeLostScope);
  assert.equal(removed.length, orphanCount + 1);
  assert.deepEqual(value(await readDocumentCenter(otherAgent, late)).documents, []);

  const duplicate = await create("buyer");
  const duplicateUpload = { ...attempt(await center(duplicate)), title: "Retried closing statement" };
  const beforeRetry = objects.size;
  const priorOrphans = removed.length;
  const concurrentStorage: TransactionFileStorage = { ...storage, async put(...args) {
    const stored = await storage.put(...args);
    value(await createDocumentVersion(agent, duplicate, duplicateUpload, original, storage, now));
    return stored;
  } };
  const raced = value(await createDocumentVersion(agent, duplicate, duplicateUpload, original, concurrentStorage, now));
  assert.equal(raced.documents.length, 1);
  assert.equal(raced.documents[0].versions.length, 1);
  assert.equal(objects.size, beforeRetry + 1);
  assert.equal(removed.length, priorOrphans + 1);
  const surviving = value(await getDocumentVersionDownload(agent, duplicate, raced.documents[0].versions[0].id));
  assert.deepEqual(objects.get(surviving.storagePath), original.bytes);

  console.log("PASS Buyer and Listing Document Center: existing and new checklist evidence, private PDF/image versions, targeted returns, shared broker queue, permissions, revision races and actual closing dates.");
} finally {
  await pg.close();
}
