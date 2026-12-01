/** Isolated PostgreSQL review handoff, permissions, concurrent corrections and closing. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createLocalContactDb } from "./helpers/contact-test-db.ts";
import { auditEvents, dashboardUsers, transactionChecklistAttachments, transactionChecklistItems, transactionClosingReviews, transactionEvents, transactions } from "../lib/db/schema.ts";
import { createTransaction, changeStage, type ServiceResult, type TransactionContext } from "../lib/transactions/service.ts";
import { getTransactionWorkspace, mutateTransactionChecklist } from "../lib/transactions/workspace-service.ts";
import { getBrokerReviewQueue, mutateClosingReview } from "../lib/transactions/closing-review-service.ts";
import { mutateTransactionWorkflow } from "../lib/transactions/workflow-service.ts";
import { isActualClosingDate } from "../lib/transactions/closing-review-domain.ts";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../lib/transactions/close-acknowledgement.ts";
import { transactionMetrics } from "../lib/transactions/metrics.ts";
import type { TransactionWorkspace } from "../lib/transactions/workspace-domain.ts";

const { db, pg } = await createLocalContactDb();
const now = new Date("2026-11-10T17:00:00Z");
const approvedAt = new Date("2026-11-12T02:00:00Z");
const actualClosingDate = "2026-10-30";
const firstClosingDate = "2026-10-29";
const scheduledDate = "2026-11-06";
const owner = { userId: randomUUID(), role: "agent" as const, brokerageKey: "fortmark" };
const broker = { userId: randomUUID(), role: "broker" as const, brokerageKey: "fortmark" };
const admin = { userId: randomUUID(), role: "admin" as const, brokerageKey: "fortmark" };
const other = { userId: randomUUID(), role: "agent" as const, brokerageKey: "fortmark" };
const coordinator = { userId: randomUUID(), role: "transaction_coordinator" as const, brokerageKey: "fortmark" };
const ownerCtx: TransactionContext = { actor: owner, db };
const brokerCtx: TransactionContext = { actor: broker, db };
const adminCtx: TransactionContext = { actor: admin, db };
const otherCtx: TransactionContext = { actor: other, db };
const foreignBrokerCtx: TransactionContext = { actor: { ...broker, brokerageKey: "other-brokerage" }, db };
const coordinatorCtx: TransactionContext = { actor: coordinator, db };
const ack = { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true } as const;
let checks = 0;
function check(label: string, passed: unknown) { assert.ok(passed, label); checks++; }
function value<T>(result: ServiceResult<T>): T { if (!result.ok) throw new Error(result.reason); return result.value; }
function refusals(result: ServiceResult<unknown>, code: string) { return !result.ok && result.reason === code; }
function attempt(file: TransactionWorkspace) { return { expectedUpdatedAt: file.updatedAt, requestId: randomUUID() }; }
function fileId(file: TransactionWorkspace) { return file.transaction.id; }
async function file(id: string, ctx = ownerCtx) { return value(await getTransactionWorkspace(ctx, id, {}, now)); }
async function close(workspace: TransactionWorkspace) {
  return changeStage(ownerCtx, fileId(workspace), "closed", now, { ...attempt(workspace), closeAcknowledgement: ack });
}
async function editItem(workspace: TransactionWorkspace, itemId: string, action: "complete" | "reopen") {
  const item = workspace.checklist.items.find(entry => entry.id === itemId)!;
  return value(await mutateTransactionChecklist(ownerCtx, fileId(workspace), { ...attempt(workspace), action, itemId, expectedItemUpdatedAt: item.updatedAt }, now));
}
async function completeAll(workspace: TransactionWorkspace) {
  for (const item of workspace.checklist.items) if (item.required && !item.completedAt) workspace = await editItem(workspace, item.id, "complete");
  return workspace;
}
async function createListing() {
  const created = value(await createTransaction(ownerCtx, { requestId: randomUUID(), transactionType: "residential_sale", side: "listing", listingGoLiveDate: "2026-10-01", listingExpirationDate: "2026-12-31", closingDate: scheduledDate, addressLine1: "12 Synthetic Road", city: "Test", contractPriceCents: 47500000 }, now));
  return file(created.id);
}
const batch = db.batch.bind(db);
async function race<T>(change: () => Promise<void>, work: () => Promise<T>) {
  db.batch = (async (writes: Parameters<typeof db.batch>[0]) => { await change(); return batch(writes); }) as unknown as typeof db.batch;
  try { return await work(); } finally { db.batch = batch; }
}

try {
  await db.insert(dashboardUsers).values([owner, broker, admin, other, coordinator].map((user, index) => ({ id: user.userId, role: user.role, status: "active" as const, clerkUserId: `test-review-${index}`, primaryEmail: `test-review-${index}@example.test` })));
  let workspace = await createListing();
  check("existing starter files have no closing review gate", workspace.closingReview === undefined);
  await db.update(transactions).set({ closingReviewRequired: true }).where(eq(transactions.id, fileId(workspace)));
  workspace = await file(fileId(workspace));
  const transactionId = fileId(workspace);
  check("opted-in file shows a review but cannot submit before closing prep", workspace.closingReview?.status === "not_submitted" && !workspace.closingReview.canSubmit);
  check("early submissions have no effect", refusals(await mutateClosingReview(ownerCtx, transactionId, { ...attempt(workspace), action: "submit", actualClosingDate, closeAcknowledgement: ack }, now), "closing_review_not_available"));

  const evidenceItem = workspace.checklist.items.filter(item => item.stage === "closing_prep").at(-1)!;
  await db.update(transactionChecklistItems).set({ attachmentRequired: true }).where(eq(transactionChecklistItems.id, evidenceItem.id));
  for (const item of workspace.checklist.items) if (item.id !== evidenceItem.id) workspace = await editItem(workspace, item.id, "complete");
  check("file reaches closing prep with a required attachment still outstanding", workspace.transaction.stage === "closing_prep");
  check("server rejects a submission with an outstanding attachment", refusals(await mutateClosingReview(ownerCtx, transactionId, { ...attempt(workspace), action: "submit", actualClosingDate, closeAcknowledgement: ack }, now), "checklist_incomplete"));
  const evidence = { id: randomUUID(), transactionId, checklistItemId: evidenceItem.id, filename: "synthetic-proof.pdf", contentType: "application/pdf", sizeBytes: 8, sha256: "a".repeat(64), storagePath: "synthetic/test-broker-review/proof.pdf", uploadedByUserId: owner.userId };
  await db.insert(transactionChecklistAttachments).values(evidence);
  workspace = await editItem(workspace, evidenceItem.id, "complete");
  check("an opted-in file cannot close solely because the checklist is done", refusals(await close(workspace), "closing_review_required"));
  check("another agent cannot submit for a file they cannot see", refusals(await mutateClosingReview(otherCtx, transactionId, { ...attempt(workspace), action: "submit", actualClosingDate, closeAcknowledgement: ack }, now), "not_found"));

  const submit = { ...attempt(workspace), action: "submit", actualClosingDate: firstClosingDate, closeAcknowledgement: ack, note: "First private submission" };
  check("future dates follow New York and valid past dates are accepted", !isActualClosingDate("2026-11-12", approvedAt) && isActualClosingDate("2026-11-11", approvedAt) && isActualClosingDate("0001-01-01", now));
  check("agent must provide a real non-future closing date", (await Promise.all([undefined, "2026-02-30", "0000-01-01", "2026-11-11"].map(actualClosingDate => mutateClosingReview(ownerCtx, transactionId, { ...submit, actualClosingDate }, now)))).every(result => refusals(result, "invalid_actual_closing_date")));
  check("agent must acknowledge at submission before entering review", refusals(await mutateClosingReview(ownerCtx, transactionId, { ...submit, closeAcknowledgement: undefined }, now), "close_ack_required") && !(await getBrokerReviewQueue(brokerCtx)).items.length);
  workspace = value(await mutateClosingReview(ownerCtx, transactionId, submit, now));
  const firstId = workspace.closingReview!.rounds[0].id;
  check("submission adds one pending round with the exact note", workspace.closingReview?.status === "pending" && workspace.closingReview.rounds[0].submissionNote === "First private submission" && !workspace.closingReview.canDecide);
  check("submission stores the actual date separately from the scheduled date and time", workspace.closingReview?.rounds[0].actualClosingDate === firstClosingDate && workspace.details.closingDate === scheduledDate && !await db.select().from(transactions).where(eq(transactions.id, transactionId)).then(rows => rows[0].closedDate));
  check("submission records the server time and version of the agent acknowledgment", workspace.closingReview?.rounds[0].acknowledgementVersion === CLOSE_ACKNOWLEDGEMENT_VERSION && workspace.closingReview?.rounds[0].acknowledgedAt === now.toISOString());
  check("only the owner has the pending file on Home and it stays active", (await getBrokerReviewQueue(ownerCtx)).mine[0]?.status === "pending" && !(await getBrokerReviewQueue(otherCtx)).mine.length && workspace.transaction.stage === "closing_prep" && (await transactionMetrics(ownerCtx, now)).closedThisMonthCount === 0);
  check("retry of a successful submission is idempotent", value(await mutateClosingReview(ownerCtx, transactionId, submit, now)).closingReview?.rounds.length === 1);
  check("reusing a submission ID for another payload is rejected", refusals(await mutateClosingReview(ownerCtx, transactionId, { ...submit, note: "Changed payload" }, now), "request_conflict"));
  check("Broker and Admin can see pending closing reviews and make decisions", (await file(transactionId, brokerCtx)).closingReview?.canDecide && (await file(transactionId, adminCtx)).closingReview?.canDecide && (await getBrokerReviewQueue(brokerCtx)).items.some(item => item.id === firstId && item.side === "listing") && (await getBrokerReviewQueue(adminCtx)).items.some(item => item.id === firstId && item.side === "listing"));
  check("coordinators cannot see the closing review queue or decide", !(await file(transactionId, coordinatorCtx)).closingReview?.canDecide && !(await getBrokerReviewQueue(coordinatorCtx)).items.length && refusals(await mutateClosingReview(coordinatorCtx, transactionId, { ...attempt(workspace), action: "return", reviewId: firstId, reason: "Forbidden" }, now), "forbidden"));
  check("another brokerage sees no queue entries", !(await getBrokerReviewQueue(foreignBrokerCtx)).items.length);
  check("agents cannot approve", refusals(await mutateClosingReview(ownerCtx, transactionId, { ...attempt(workspace), action: "approve", actualClosingDate, reviewId: firstId }, now), "forbidden"));
  check("returns require a reason", refusals(await mutateClosingReview(brokerCtx, transactionId, { ...attempt(workspace), action: "return", reviewId: firstId, reason: "  " }, now), "invalid_closing_review"));
  check("pending review never permits closing", refusals(await close(workspace), "closing_review_required"));

  const returned = value(await mutateClosingReview(brokerCtx, transactionId, { ...attempt(workspace), action: "return", reviewId: firstId, reason: "Replace the document with the signed copy." }, now));
  check("Broker return preserves the submission and reason while clearing both review queues", returned.closingReview?.rounds[0].reason === "Replace the document with the signed copy." && returned.closingReview?.rounds[0].id === firstId && !(await getBrokerReviewQueue(brokerCtx)).items.length && !(await getBrokerReviewQueue(adminCtx)).items.length);
  check("only owning agent has the returned file in their dashboard follow-ups", (await getBrokerReviewQueue(ownerCtx)).mine[0]?.status === "returned" && !(await getBrokerReviewQueue(otherCtx)).mine.length && !(await getBrokerReviewQueue(brokerCtx)).mine.length);
  workspace = await editItem(returned, evidenceItem.id, "reopen");
  check("corrections do not erase returned feedback", workspace.closingReview?.status === "returned");
  await db.update(transactionChecklistAttachments).set({ removedAt: now }).where(eq(transactionChecklistAttachments.id, evidence.id));
  await db.insert(transactionChecklistAttachments).values({ ...evidence, id: randomUUID(), storagePath: "synthetic/test-broker-review/revised-proof.pdf" });
  workspace = await editItem(workspace, evidenceItem.id, "complete");
  check("returned file needs a fresh acknowledgment before resubmitting", refusals(await mutateClosingReview(ownerCtx, transactionId, { ...attempt(workspace), action: "submit", actualClosingDate }, now), "close_ack_required"));
  workspace = value(await mutateClosingReview(ownerCtx, transactionId, { ...attempt(workspace), action: "submit", actualClosingDate, closeAcknowledgement: ack, note: "Signed copy added" }, now));
  const secondId = workspace.closingReview!.rounds[0].id;
  check("resubmission can supply a corrected date and preserves the original date and decision", secondId !== firstId && workspace.closingReview?.rounds[0]?.actualClosingDate === actualClosingDate && workspace.closingReview?.rounds[1]?.actualClosingDate === firstClosingDate && workspace.closingReview?.rounds[1]?.status === "returned");
  const approve = { ...attempt(workspace), action: "approve", actualClosingDate, reviewId: secondId };
  check("broker must explicitly confirm the current submitted date", refusals(await mutateClosingReview(brokerCtx, transactionId, { ...approve, actualClosingDate: undefined }, now), "invalid_actual_closing_date")
    && refusals(await mutateClosingReview(brokerCtx, transactionId, { ...approve, actualClosingDate: firstClosingDate }, now), "actual_closing_date_changed"));
  const lateDateChange = await race(async () => {
    await db.update(transactionClosingReviews).set({ actualClosingDate: firstClosingDate }).where(eq(transactionClosingReviews.id, secondId));
  }, () => mutateClosingReview(brokerCtx, transactionId, approve, now));
  check("a date change between preflight and commitment refuses closure", !lateDateChange.ok && (await file(transactionId)).transaction.stage === "closing_prep");
  await db.update(transactionClosingReviews).set({ actualClosingDate }).where(eq(transactionClosingReviews.id, secondId));
  check("old review round cannot be approved", refusals(await mutateClosingReview(brokerCtx, transactionId, { ...approve, reviewId: firstId }, now), "closing_review_not_available"));
  const lateProof = await race(async () => { await db.update(transactionChecklistAttachments).set({ removedAt: now }).where(eq(transactionChecklistAttachments.transactionId, transactionId)); }, () => mutateClosingReview(brokerCtx, transactionId, approve, now));
  check("a proof change after preflight prevents approval from committing", !lateProof.ok && (await file(transactionId)).closingReview?.status === "pending");
  await db.update(transactionChecklistAttachments).set({ removedAt: null }).where(eq(transactionChecklistAttachments.transactionId, transactionId));
  const demoted = await race(async () => { await db.update(dashboardUsers).set({ role: "agent" }).where(eq(dashboardUsers.id, broker.userId)); }, () => mutateClosingReview(brokerCtx, transactionId, approve, now));
  check("Broker revocation before commit prevents approval", !demoted.ok && (await file(transactionId)).closingReview?.status === "pending");
  await db.update(dashboardUsers).set({ role: "broker" }).where(eq(dashboardUsers.id, broker.userId));
  workspace = value(await mutateTransactionWorkflow(ownerCtx, transactionId, { ...attempt(workspace), action: "add_note", body: "File amended since submission" }, now));
  check("edits invalidate a pending submission and remove it from the broker queue", workspace.closingReview?.status === "needs_resubmission" && (await getBrokerReviewQueue(ownerCtx)).mine[0]?.status === "needs_resubmission" && !(await getBrokerReviewQueue(brokerCtx)).items.length);
  check("a reviewer cannot close an edited file on its previous submission", refusals(await mutateClosingReview(brokerCtx, transactionId, { ...attempt(workspace), action: "approve", actualClosingDate, reviewId: secondId }, now), "closing_review_not_available"));
  workspace = value(await mutateClosingReview(ownerCtx, transactionId, { ...attempt(workspace), action: "submit", actualClosingDate, closeAcknowledgement: ack }, now));
  const lastApproval = workspace.closingReview!.rounds[0].id;
  const accept = { ...attempt(workspace), action: "approve", actualClosingDate, reviewId: lastApproval };
  try {
    db.batch = (async (writes: Parameters<typeof db.batch>[0]) => batch([
      ...writes,
      db.insert(auditEvents).values({ actorUserId: randomUUID(), eventType: "transaction_stage_changed", safeMetadata: {} }),
    ] as unknown as Parameters<typeof db.batch>[0])) as unknown as typeof db.batch;
    check("a failed final write rolls back the approval and the closure together", !(await mutateClosingReview(brokerCtx, transactionId, accept, approvedAt)).ok
      && (await file(transactionId)).closingReview?.status === "pending" && (await transactionMetrics(ownerCtx, approvedAt)).closedThisMonthCount === 0);
  } finally { db.batch = batch; }
  workspace = value(await mutateClosingReview(brokerCtx, transactionId, accept, approvedAt));
  const events = await db.select().from(transactionEvents).where(eq(transactionEvents.transactionId, transactionId));
  const closedEvent = events.find(event => event.eventType === "transaction_stage_changed" && event.safeMetadata?.to === "closed");
  const storedFile = (await db.select().from(transactions).where(eq(transactions.id, transactionId)))[0];
  check("broker approval closes on the submitted actual date and preserves the scheduled date", workspace.transaction.stage === "closed"
    && workspace.closingReview?.status === "approved" && storedFile.closedDate === actualClosingDate && storedFile.closingDate === scheduledDate
    && workspace.transaction.closeDate?.startsWith(actualClosingDate) && workspace.closingReview.rounds[0].decidedAt === approvedAt.toISOString());
  check("reporting uses the earlier actual month and approval clears both queues", (await transactionMetrics(ownerCtx, approvedAt)).closedThisMonthCount === 0
    && (await transactionMetrics(ownerCtx, new Date("2026-10-31T17:00:00Z"))).closedThisMonthCount === 1
    && !(await getBrokerReviewQueue(brokerCtx)).items.length && !(await getBrokerReviewQueue(ownerCtx)).mine.length);
  check("closing stage event captures the actual date, later approval time, and agent acknowledgment evidence", closedEvent?.safeMetadata?.closingReviewId === lastApproval && closedEvent.safeMetadata?.actualClosingDate === actualClosingDate && closedEvent.createdAt.toISOString() === approvedAt.toISOString()
    && closedEvent.actorUserId === broker.userId && closedEvent.safeMetadata?.acknowledgedByUserId === owner.userId
    && closedEvent.safeMetadata?.acknowledgedAt === now.toISOString() && closedEvent.safeMetadata?.mockAcknowledgementVersion === CLOSE_ACKNOWLEDGEMENT_VERSION);
  check("retry of broker approval recovers the closed file without writing a second close event", value(await mutateClosingReview(brokerCtx, transactionId, accept, approvedAt)).transaction.stage === "closed"
    && (await db.select().from(transactionEvents).where(eq(transactionEvents.transactionId, transactionId))).filter(event => event.safeMetadata?.to === "closed").length === 1);
  check("stored history retains each review without including private notes or reasons in generic events", (await db.select().from(transactionClosingReviews)).length === 3 && !JSON.stringify(events).includes("First private submission") && !JSON.stringify(events).includes("Replace the document"));

  workspace = value(await mutateTransactionWorkflow(ownerCtx, transactionId, { ...attempt(workspace), action: "request_reopen", reason: "Additional corrections" }, now));
  check("only Admin can see pending reopen requests in the review queue", (await getBrokerReviewQueue(adminCtx)).items.some(item => item.kind === "reopen" && item.transactionId === transactionId && item.side === "listing") && !(await getBrokerReviewQueue(brokerCtx)).items.some(item => item.kind === "reopen"));
  const request = workspace.workflow!.reopenRequests[0];
  const reopenDecision = { ...attempt(workspace), action: "decide_reopen", recordId: request.id, expectedRecordUpdatedAt: request.updatedAt, approved: true, reason: "Return to active" };
  check("Broker cannot approve an Admin-only reopen", refusals(await mutateTransactionWorkflow(brokerCtx, transactionId, reopenDecision, now), "forbidden"));
  workspace = value(await mutateTransactionWorkflow(adminCtx, transactionId, reopenDecision, now));
  check("reopening a closed file cannot reuse its historical approval", workspace.transaction.stage === "closing_prep" && workspace.closingReview?.status === "needs_resubmission" && refusals(await close(workspace), "closing_review_required"));
  await db.update(transactionClosingReviews).set({ fileRevision: new Date(workspace.updatedAt) }).where(eq(transactionClosingReviews.id, lastApproval));
  workspace = await file(transactionId);
  check("legacy active approved rounds require resubmission and cannot permit a direct close", workspace.closingReview?.status === "needs_resubmission" && refusals(await close(workspace), "closing_review_required"));
  const oldPending = randomUUID();
  await db.update(transactions).set({ updatedAt: new Date(Date.parse(workspace.updatedAt) + 1) }).where(eq(transactions.id, transactionId));
  workspace = await file(transactionId);
  await db.insert(transactionClosingReviews).values({ id: oldPending, transactionId, submittedByUserId: owner.userId, fileRevision: new Date(workspace.updatedAt), submittedAt: now, acknowledgedAt: now, acknowledgementVersion: CLOSE_ACKNOWLEDGEMENT_VERSION });
  workspace = await file(transactionId);
  check("legacy pending round without an actual date cannot be accepted and can be superseded by a fresh submission", workspace.closingReview?.status === "needs_resubmission" && workspace.closingReview.canSubmit
    && refusals(await mutateClosingReview(adminCtx, transactionId, { ...attempt(workspace), action: "approve", actualClosingDate, reviewId: oldPending }, now), "closing_review_not_available")
    && value(await mutateClosingReview(ownerCtx, transactionId, { ...attempt(workspace), action: "submit", actualClosingDate, closeAcknowledgement: ack }, now)).closingReview?.status === "pending");
  const afterLegacy = await file(transactionId);
  check("Admin can also accept and close a valid resubmission", value(await mutateClosingReview(adminCtx, transactionId, { ...attempt(afterLegacy), action: "approve", actualClosingDate, reviewId: afterLegacy.closingReview!.rounds[0].id }, approvedAt)).transaction.stage === "closed");
  const legacy = await completeAll(await createListing());
  check("a legacy listing with the starter checklist still closes normally", (await close(legacy)).ok);
  const buyerRecord = value(await createTransaction(ownerCtx, {
    requestId: randomUUID(), transactionType: "residential_sale", side: "buyer", addressLine1: "101 Synthetic Buyer Avenue", city: "Test", closingDate: scheduledDate,
  }, now));
  let buyerFile = await file(buyerRecord.id);
  check("new Buyer receives a Buyer template with broker review enrolled by the database", buyerFile.checklist.templateVersion === "buyer-v1" && buyerFile.closingReview?.required && buyerFile.closingReview.status === "not_submitted");
  for (const item of buyerFile.checklist.items) {
    if (!item.attachmentRequired) continue;
    await db.insert(transactionChecklistAttachments).values({
      ...evidence, id: randomUUID(), transactionId: buyerRecord.id, checklistItemId: item.id,
      storagePath: `synthetic/test-broker-review/buyer/${item.id}.pdf`,
    });
  }
  buyerFile = await completeAll(buyerFile);
  check("only the shared broker-review route can close an enrolled Buyer", buyerFile.closingReview?.canSubmit && refusals(await close(buyerFile), "closing_review_required"));
  buyerFile = value(await mutateClosingReview(ownerCtx, buyerRecord.id, {
    ...attempt(buyerFile), action: "submit", actualClosingDate: firstClosingDate, closeAcknowledgement: ack,
  }, now));
  const firstBuyerReview = buyerFile.closingReview!.rounds[0];
  check("Buyer enters the broker queue and owner follow-up after acknowledgment", buyerFile.closingReview?.status === "pending"
    && (await getBrokerReviewQueue(brokerCtx)).items.some(item => item.side === "buyer" && item.kind === "closing" && item.id === firstBuyerReview.id)
    && (await getBrokerReviewQueue(ownerCtx)).mine.some(item => item.transactionId === buyerRecord.id && item.status === "pending")
    && !(await getBrokerReviewQueue(otherCtx)).mine.some(item => item.transactionId === buyerRecord.id)
    && !(await getBrokerReviewQueue(foreignBrokerCtx)).items.some(item => item.transactionId === buyerRecord.id));
  const buyerAccept = { ...attempt(buyerFile), action: "approve", actualClosingDate: firstClosingDate, reviewId: firstBuyerReview.id };
  check("coordinator cannot approve a Buyer submission", refusals(await mutateClosingReview(coordinatorCtx, buyerRecord.id, buyerAccept, now), "forbidden"));
  const buyerReturnReason = "Please confirm the date on the final closing document.";
  buyerFile = value(await mutateClosingReview(brokerCtx, buyerRecord.id, {
    ...attempt(buyerFile), action: "return", reviewId: firstBuyerReview.id, reason: buyerReturnReason,
  }, now));
  check("Buyer return retains feedback and moves the item back to the owner", buyerFile.closingReview?.status === "returned" && buyerFile.closingReview.rounds[0].reason === buyerReturnReason
    && (await getBrokerReviewQueue(ownerCtx)).mine.some(item => item.transactionId === buyerRecord.id && item.status === "returned")
    && !(await getBrokerReviewQueue(brokerCtx)).items.some(item => item.transactionId === buyerRecord.id));
  buyerFile = value(await mutateClosingReview(ownerCtx, buyerRecord.id, {
    ...attempt(buyerFile), action: "submit", actualClosingDate, closeAcknowledgement: ack,
  }, now));
  const buyerReview = buyerFile.closingReview!.rounds[0];
  const decideBuyer = { ...attempt(buyerFile), action: "approve", actualClosingDate, reviewId: buyerReview.id };
  check("Buyer approval rejects the prior round's actual date", refusals(await mutateClosingReview(brokerCtx, buyerRecord.id, { ...decideBuyer, actualClosingDate: firstClosingDate }, now), "actual_closing_date_changed"));
  buyerFile = value(await mutateClosingReview(brokerCtx, buyerRecord.id, decideBuyer, approvedAt));
  check("broker approval closes the Buyer with the confirmed actual date and retains both rounds",
    buyerFile.transaction.stage === "closed" && buyerFile.transaction.closeDate?.startsWith(actualClosingDate) && buyerFile.details.closingDate === scheduledDate
    && buyerFile.closingReview?.rounds[0].status === "approved" && buyerFile.closingReview.rounds[1].id === firstBuyerReview.id
    && !(await getBrokerReviewQueue(brokerCtx)).items.some(item => item.transactionId === buyerRecord.id)
    && !(await getBrokerReviewQueue(ownerCtx)).mine.some(item => item.transactionId === buyerRecord.id));
  console.log(`${checks}/${checks} Listing and Buyer closing review checks passed (isolated PostgreSQL)`);
} finally {
  await pg.close();
}
