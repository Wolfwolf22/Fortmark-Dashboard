/** Exercise broker attention against an isolated, migrated PostgreSQL database. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  dashboardUsers, professionalProfiles, transactionChecklistAttachments, transactionChecklistItems,
  transactionClosingReviews, transactionDeadlines, transactions,
} from "../lib/db/schema.ts";
import { getBrokerAttention } from "../lib/transactions/broker-attention-service.ts";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../lib/transactions/close-acknowledgement.ts";
import type { TransactionContext } from "../lib/transactions/service.ts";
import { createLocalContactDb } from "./helpers/contact-test-db.ts";

const { db, pg } = await createLocalContactDb();
const now = new Date("2026-11-18T03:30:00Z");
const saturday = new Date("2026-11-14T16:00:00Z");
const monday = new Date("2026-11-16T16:00:00Z");
const tuesday = new Date("2026-11-17T16:00:00Z");
const notesSentinel = "Private information stays on the transaction";
const privateReason = "Private broker return reason";

function context(role: TransactionContext["actor"]["role"], brokerageKey = "fortmark"): TransactionContext {
  return { actor: { userId: randomUUID(), role, brokerageKey }, db };
}

const broker = context("broker"), admin = context("admin"), alice = context("agent"), bella = context("agent");
const fallbackAgent = context("agent"), coordinator = context("transaction_coordinator"), member = context("member");
const otherBroker = context("broker", "other-brokerage"), otherOwner = context("agent", "other-brokerage");
const suspendedBroker = context("broker"), pendingBroker = context("broker");

function value<T>(result: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!result.ok) assert.fail(result.reason);
  return result.value;
}

type TransactionValues = typeof transactions.$inferInsert;
async function transaction(owner: TransactionContext, address: string, details: Partial<TransactionValues> = {}) {
  const [created] = await db.insert(transactions).values({
    brokerageKey: owner.actor.brokerageKey, agentUserId: owner.actor.userId,
    transactionType: "residential_sale", side: "buyer", stage: "under_contract",
    addressLine1: address, city: "Fixture City", notes: notesSentinel,
    createdAt: saturday, updatedAt: tuesday, ...details,
  }).returning({ id: transactions.id });
  return created.id;
}

async function deadline(transactionId: string, label: string, dueDate: string, extra: {
  completedAt?: Date; removedAt?: Date;
} = {}) {
  const [created] = await db.insert(transactionDeadlines).values({
    transactionId, kind: "other", label, dueDate, note: notesSentinel, ...extra,
  }).returning({ id: transactionDeadlines.id });
  return created.id;
}

async function finishChecklist(transactionId: string) {
  await db.update(transactionChecklistItems).set({ completedAt: monday }).where(eq(transactionChecklistItems.transactionId, transactionId));
}

async function itemAt(transactionId: string, sortOrder: number) {
  const [item] = await db.select().from(transactionChecklistItems).where(and(
    eq(transactionChecklistItems.transactionId, transactionId), eq(transactionChecklistItems.sortOrder, sortOrder),
  ));
  assert.ok(item, "fixture transaction has its real template snapshot");
  return item;
}

async function review(transactionId: string, owner: TransactionContext, status: "pending" | "returned", revision: Date) {
  const [created] = await db.insert(transactionClosingReviews).values({
    transactionId, submittedByUserId: owner.actor.userId, status, fileRevision: revision,
    submittedAt: saturday, submissionNote: notesSentinel,
    actualClosingDate: "2026-11-14", acknowledgementVersion: CLOSE_ACKNOWLEDGEMENT_VERSION, acknowledgedAt: saturday,
    ...(status === "returned" ? { decidedByUserId: broker.actor.userId, decidedAt: monday, decisionReason: privateReason } : {}),
  }).returning({ id: transactionClosingReviews.id });
  return created.id;
}

try {
  const actors = [broker, admin, alice, bella, fallbackAgent, coordinator, member, otherBroker, otherOwner, suspendedBroker, pendingBroker];
  await db.insert(dashboardUsers).values(actors.map(({ actor }, index) => ({
    id: actor.userId, role: actor.role, clerkUserId: `test-broker-attention-${index}`, primaryEmail: `broker-attention${index}@example.test`,
    status: actor.userId === suspendedBroker.actor.userId ? "suspended" as const
      : actor.userId === pendingBroker.actor.userId ? "pending_profile" as const : "active" as const,
  })));
  await db.insert(professionalProfiles).values([
    { userId: alice.actor.userId, legalFirstName: "Alice", legalLastName: "Fixture", preferredDisplayName: "Alice A." },
    { userId: bella.actor.userId, legalFirstName: "Bella", legalLastName: "Fixture" },
  ]);

  const diligence = await transaction(alice, "10 Synthetic Avenue", { stage: "due_diligence", addressLine2: "Unit 3" });
  const oldest = await deadline(diligence, "Deposit", "2026-11-15");
  const overdue = await deadline(diligence, "Inspection", "2026-11-16");
  const dueToday = await deadline(diligence, "Due today in New York", "2026-11-17");
  await deadline(diligence, "Future", "2026-11-18");
  await deadline(diligence, "Already completed", "2026-11-14", { completedAt: monday });
  await deadline(diligence, "Removed", "2026-11-14", { removedAt: monday });

  const near = await transaction(bella, "20 Synthetic Avenue", { side: "listing", stage: "financing", closingDate: "2026-11-24" });
  await finishChecklist(near);
  const requiredEvidence = await itemAt(near, 10);
  const optionalItem = await itemAt(near, 11);
  await db.update(transactionChecklistItems).set({ attachmentRequired: true }).where(eq(transactionChecklistItems.id, requiredEvidence.id));
  await db.update(transactionChecklistItems).set({ required: false, completedAt: null }).where(eq(transactionChecklistItems.id, optionalItem.id));
  await db.insert(transactionChecklistAttachments).values({
    transactionId: near, checklistItemId: requiredEvidence.id, storagePath: `transaction-files/${near}/${randomUUID()}.pdf`,
    filename: "Private file name.pdf", contentType: "application/pdf", sizeBytes: 42, sha256: "a".repeat(64), removedAt: monday,
  });

  const noSchedule = await transaction(fallbackAgent, "30 Synthetic Avenue", { stage: "closing_prep" });
  const firstRequired = await itemAt(noSchedule, 0);
  const ready = await transaction(alice, "40 Synthetic Avenue", { stage: "closing_prep" });
  await finishChecklist(ready);
  const later = await transaction(alice, "50 Synthetic Avenue", { stage: "financing", closingDate: "2026-11-25" });
  const past = await transaction(alice, "60 Synthetic Avenue", { stage: "financing", closingDate: "2026-11-15" });

  const missing = await transaction(bella, "65 Synthetic Avenue", { stage: "closing_prep" });
  await finishChecklist(missing);
  await db.delete(transactionChecklistItems).where(and(
    eq(transactionChecklistItems.transactionId, missing), eq(transactionChecklistItems.stage, "offer"),
  ));

  const foreign = await transaction(otherOwner, "Foreign Brokerage Address", { stage: "financing", closingDate: "2026-11-20" });
  const foreignDeadline = await deadline(foreign, "Foreign deadline", "2026-11-15");
  const inactiveIds: string[] = [];
  for (const stage of ["on_hold", "closed", "cancelled"] as const) {
    const inactive = await transaction(alice, `${stage} Synthetic Avenue`, { stage, closingDate: "2026-11-17" });
    inactiveIds.push(inactive);
    await deadline(inactive, "Inactive deadline", "2026-11-12");
  }
  const deleted = await transaction(alice, "Archive Synthetic Avenue", { stage: "closed", deletedAt: monday });
  await deadline(deleted, "Archived deadline", "2026-11-12");
  const returned = await transaction(bella, "70 Synthetic Avenue", { side: "listing", stage: "closing_prep" });
  await finishChecklist(returned);
  await db.update(transactions).set({ closingReviewRequired: true }).where(eq(transactions.id, returned));
  const currentReturn = await review(returned, bella, "returned", monday);
  const resubmitted = await transaction(alice, "80 Synthetic Avenue", { stage: "closing_prep" });
  await finishChecklist(resubmitted);
  await review(resubmitted, alice, "returned", monday);
  await review(resubmitted, alice, "pending", tuesday);

  const attention = value(await getBrokerAttention(broker, now));
  assert.equal(attention.today, "2026-11-17", "deadline comparisons use the New York calendar day before local midnight");
  assert.equal(attention.closingWindowDays, 7);
  assert.equal(attention.hasMore, false);
  assert.deepEqual(value(await getBrokerAttention(admin, now)), attention, "brokers and admins see the same brokerage workload");
  const overdueItems = attention.items.filter(item => item.kind === "overdue_deadline");
  assert.deepEqual(new Set(overdueItems.map(item => item.id)), new Set([oldest, overdue]));
  const inspection = overdueItems.find(item => item.id === overdue)!;
  assert.equal(inspection.label, "Inspection");
  assert.equal(inspection.dueDate, "2026-11-16");
  assert.equal(inspection.address, "10 Synthetic Avenue, Unit 3, Fixture City");
  assert.equal(inspection.agentId, alice.actor.userId);
  assert.equal(inspection.agentName, "Alice A.");
  const nextDay = value(await getBrokerAttention(broker, new Date("2026-11-18T05:01:00Z")));
  assert.equal(nextDay.today, "2026-11-18");
  assert.ok(nextDay.items.some(item => item.kind === "overdue_deadline" && item.id === dueToday), "due today becomes overdue after local midnight");

  const checklistItems = attention.items.filter(item => item.kind === "incomplete_checklist");
  const checklist = (id: string) => checklistItems.find(item => item.transactionId === id)!;
  assert.equal(checklist(near).id, requiredEvidence.id, "removed evidence does not satisfy the item requirement");
  assert.equal(checklist(near).missingCount, 1, "optional items do not block closing");
  assert.equal(checklist(near).closingDate, "2026-11-24", "window includes day seven");
  assert.equal(checklist(near).agentName, "Bella Fixture");
  assert.equal(checklist(noSchedule).id, firstRequired.id, "Closing prep is eligible without a scheduled date");
  assert.equal(checklist(noSchedule).closingDate, null);
  assert.equal(checklist(noSchedule).missingCount, 12);
  assert.equal(checklist(noSchedule).agentId, fallbackAgent.actor.userId);
  assert.ok(checklist(noSchedule).agentName);
  assert.equal(checklist(missing).missingStageCount, 1, "a missing stage snapshot is a separate readiness problem");
  assert.equal(checklist(missing).missingCount, 0, "missing stage records do not invent individual checklist requirements");
  assert.ok(checklist(past), "an active past scheduled close remains actionable");
  assert.ok(!checklist(ready) && !checklist(later) && !checklist(diligence));

  const returnedItems = attention.items.filter(item => item.kind === "returned_file");
  assert.deepEqual(returnedItems.map(item => item.id), [currentReturn]);
  assert.equal(returnedItems[0].returnedAt, monday.toISOString());
  assert.equal(returnedItems[0].agentId, bella.actor.userId, "return stays grouped with the assigned agent");
  assert.ok(!attention.items.some(item => [foreign, deleted, resubmitted, ...inactiveIds].includes(item.transactionId)));
  const foreignAttention = value(await getBrokerAttention(otherBroker, now));
  assert.deepEqual([...new Set(foreignAttention.items.map(item => item.transactionId))], [foreign]);
  assert.ok(foreignAttention.items.some(item => item.id === foreignDeadline));
  for (const privateValue of [notesSentinel, privateReason, "Private file name.pdf", "@example.test", "Foreign Brokerage Address"]) {
    assert.ok(!JSON.stringify(attention).includes(privateValue), "aggregate omits unrelated private fields");
  }

  for (const nonBroker of [alice, coordinator, member, suspendedBroker, pendingBroker, { ...alice, actor: { ...alice.actor, role: "broker" as const } }]) {
    assert.equal((await getBrokerAttention(nonBroker, now)).ok, false, "non-reviewers and stale roles are refused");
  }

  await db.insert(transactionChecklistAttachments).values({
    transactionId: near, checklistItemId: requiredEvidence.id, storagePath: `transaction-files/${near}/${randomUUID()}.pdf`,
    filename: "Saved proof.pdf", contentType: "application/pdf", sizeBytes: 42, sha256: "b".repeat(64),
  });
  assert.ok(!value(await getBrokerAttention(broker, now)).items.some(item => item.id === requiredEvidence.id),
    "attaching current proof clears the last incomplete requirement");

  await db.insert(transactionDeadlines).values(Array.from({ length: 100 }, (_, index) => ({
    transactionId: diligence, kind: "other" as const, label: `Additional deadline ${index + 1}`, dueDate: "2026-11-16",
  })));
  const capped = value(await getBrokerAttention(broker, now));
  assert.equal(capped.hasMore, true);
  assert.equal(capped.items.filter(item => item.kind === "overdue_deadline").length, 100);
  assert.ok(capped.items.some(item => item.id === oldest), "bounds do not drop the oldest obligation");
  assert.ok(capped.items.some(item => item.id === currentReturn), "one busy category does not crowd out another");
  console.log("PASS broker attention against local PostgreSQL: stage and date limits, evidence, current returns, assigned agents, scope and role guards.");
} finally {
  await pg.close();
}
