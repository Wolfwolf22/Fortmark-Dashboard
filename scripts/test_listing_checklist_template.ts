import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createLocalContactDb } from "./helpers/contact-test-db.ts";
import { auditEvents, dashboardUsers, transactionChecklistItems, transactionListingChecklistTemplates, transactions } from "../lib/db/schema.ts";
import { TRANSACTION_CHECKLIST_VERSION } from "../lib/transactions/checklist-domain.ts";
import { LISTING_CHECKLIST_STARTER, type PublishListingChecklistInput } from "../lib/transactions/listing-checklist-template.ts";
import { getListingChecklistTemplate, publishListingChecklistTemplate } from "../lib/transactions/listing-checklist-template-service.ts";
import { createTransaction, type TransactionContext } from "../lib/transactions/service.ts";

const { pg, db } = await createLocalContactDb();
const now = new Date("2026-11-15T17:00:00.000Z");
const admin: TransactionContext = { db, actor: { role: "admin", userId: randomUUID(), brokerageKey: "fortmark" } };
const agent: TransactionContext = { db, actor: { role: "agent", userId: randomUUID(), brokerageKey: "fortmark" } };
const otherBrokerage: TransactionContext = { db, actor: { role: "admin", userId: randomUUID(), brokerageKey: "other_brokerage" } };

async function createFile(ctx: TransactionContext, side: "listing" | "buyer" | "dual") {
  const listingDates = side === "buyer" ? {} : { listingGoLiveDate: "2026-11-15", listingExpirationDate: "2027-02-15" };
  const result = await createTransaction(ctx, {
    requestId: randomUUID(), transactionType: "residential_sale", side, addressLine1: "55 Listing Sample Way", city: "Sample",
    ...listingDates,
  }, now);
  assert.ok(result.ok, JSON.stringify(result));
  return result.value.id;
}

async function snapshot(id: string) {
  const [file] = await db.select({
    version: transactions.checklistTemplateVersion,
    reviewRequired: transactions.closingReviewRequired,
    updatedAt: transactions.updatedAt,
  }).from(transactions).where(eq(transactions.id, id));
  const items = await db.select().from(transactionChecklistItems).where(eq(transactionChecklistItems.transactionId, id)).orderBy(transactionChecklistItems.sortOrder);
  return { ...file, items };
}

try {
  await db.insert(dashboardUsers).values([admin, agent, otherBrokerage].map(({ actor }, i) => ({
    id: actor.userId, role: actor.role, clerkUserId: `listing_template_${i}`, primaryEmail: `listing${i}@example.test`, status: "active" as const,
  })));
  const starter = await getListingChecklistTemplate(admin);
  assert.deepEqual(starter, { ok: true, value: LISTING_CHECKLIST_STARTER });
  assert.deepEqual(await getListingChecklistTemplate(agent), { ok: false, reason: "forbidden" });
  const oldId = await createFile(agent, "listing");
  const old = await snapshot(oldId);
  assert.equal(old.version, TRANSACTION_CHECKLIST_VERSION);
  assert.equal(old.reviewRequired, false);

  const input: PublishListingChecklistInput = {
    requestId: randomUUID(),
    expectedVersion: null,
    requiresBrokerReview: true,
    items: LISTING_CHECKLIST_STARTER.items.map((item, index) => index === 10 ? { ...item, attachmentRequired: true, helpText: "Synthetic proof instructions" } : { ...item }),
  };
  assert.deepEqual(await publishListingChecklistTemplate(agent, input), { ok: false, reason: "forbidden" });
  const invalid = { ...input, items: input.items.map(item => ({ ...item, stage: "opportunity" })) };
  assert.deepEqual(await publishListingChecklistTemplate(admin, invalid), { ok: false, reason: "invalid_listing_checklist" });
  assert.deepEqual(await publishListingChecklistTemplate(admin, { ...input, items: input.items.map(item => ({ ...item, templateKey: "duplicated" })) }), { ok: false, reason: "invalid_listing_checklist" });

  const first = await publishListingChecklistTemplate(admin, input, now);
  assert.deepEqual(first, { ok: true, value: { version: 1, publishedAt: now.toISOString(), items: input.items, requiresBrokerReview: true } });
  assert.deepEqual(await publishListingChecklistTemplate(admin, input), first);
  assert.deepEqual(await publishListingChecklistTemplate(admin, { ...input, requiresBrokerReview: false }), { ok: false, reason: "request_conflict" });
  assert.deepEqual(await publishListingChecklistTemplate(admin, { ...input, requestId: randomUUID() }), { ok: false, reason: "conflict" });
  assert.deepEqual(await getListingChecklistTemplate(otherBrokerage), { ok: true, value: LISTING_CHECKLIST_STARTER });

  const listingId = await createFile(agent, "listing");
  const pinned = await snapshot(listingId);
  assert.equal(pinned.version, "listing-v1");
  assert.equal(pinned.reviewRequired, true);
  assert.deepEqual(pinned.items.map(({ templateKey, stage, label, helpText, required, attachmentRequired }) => ({
    templateKey, stage, label, helpText, required, attachmentRequired,
  })), input.items);
  assert.ok(pinned.items.every(item => !item.completedAt && !item.completedByUserId));
  const buyer = await snapshot(await createFile(agent, "buyer"));
  assert.equal(buyer.version, TRANSACTION_CHECKLIST_VERSION);
  assert.equal(buyer.reviewRequired, false);
  const dual = await snapshot(await createFile(agent, "dual"));
  assert.equal(dual.version, TRANSACTION_CHECKLIST_VERSION);
  assert.equal(dual.reviewRequired, false);
  const outOfBrokerage = await snapshot(await createFile(otherBrokerage, "listing"));
  assert.equal(outOfBrokerage.version, TRANSACTION_CHECKLIST_VERSION);
  assert.equal(outOfBrokerage.reviewRequired, false);

  const next = await publishListingChecklistTemplate(admin, {
    ...input, requestId: randomUUID(), expectedVersion: 1, requiresBrokerReview: false,
    items: input.items.map((item, index) => index === 10 ? { ...item, label: "Updated closing review", attachmentRequired: false } : item),
  }, new Date(now.getTime() + 1));
  assert.ok(next.ok && next.value.version === 2);
  assert.deepEqual(await getListingChecklistTemplate(admin), next);
  assert.deepEqual(await publishListingChecklistTemplate(admin, input), first);
  assert.deepEqual(await snapshot(oldId), old);
  assert.deepEqual(await snapshot(listingId), pinned);
  const newest = await snapshot(await createFile(agent, "listing"));
  assert.equal(newest.version, "listing-v2");
  assert.equal(newest.reviewRequired, false);
  assert.equal(newest.items[10]?.label, "Updated closing review");
  assert.equal(newest.items[10]?.attachmentRequired, false);

  const stored = await db.select().from(transactionListingChecklistTemplates).orderBy(transactionListingChecklistTemplates.version);
  assert.deepEqual(stored.map(row => [row.version, row.publishedByUserId, row.requiresBrokerReview]), [[1, admin.actor.userId, true], [2, admin.actor.userId, false]]);
  const audit = await db.select({ metadata: auditEvents.safeMetadata }).from(auditEvents)
    .where(and(eq(auditEvents.eventType, "transaction_updated"), eq(auditEvents.actorUserId, admin.actor.userId))).orderBy(auditEvents.createdAt);
  assert.deepEqual(audit.map(row => row.metadata), [
    { action: "listing_checklist_published", version: 1, requiresBrokerReview: true },
    { action: "listing_checklist_published", version: 2, requiresBrokerReview: false },
  ]);
  await db.update(dashboardUsers).set({ role: "agent" }).where(eq(dashboardUsers.id, admin.actor.userId));
  assert.deepEqual(await getListingChecklistTemplate(admin), { ok: false, reason: "forbidden" });
  assert.deepEqual(await publishListingChecklistTemplate(admin, input), { ok: false, reason: "forbidden" });
  console.log("Listing checklist template validation, permissions, publication receipts, audit and versioned snapshots passed.");
} finally {
  await pg.close();
}
