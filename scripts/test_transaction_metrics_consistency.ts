/** Real isolated SQL proves deadline attention and historical closures remain truthful. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createLocalContactDb } from "./helpers/contact-test-db.ts";
import { dashboardUsers, transactions, transactionEvents, transactionDeadlines } from "../lib/db/schema.ts";
import { transactionActivity, transactionAttention, transactionAttentionCounts } from "../lib/transactions/metrics.ts";
import { listTransactionPage, MAX_LIST_ROWS } from "../lib/transactions/service.ts";
const { pg, db } = await createLocalContactDb(); let checks = 0;
function check(name: string, value: unknown) { assert.ok(value, name); checks++; }
const actor = { userId: "11111111-1111-4111-8111-111111111111", brokerageKey: "fortmark", role: "agent" as const }, ctx = { db, actor }, now = new Date("2026-11-03T04:30:00.000Z");
try {
 await db.insert(dashboardUsers).values({ id: actor.userId, clerkUserId: "synthetic_txn_metrics", primaryEmail: "synthetic@example.invalid", status: "active", role: "agent" });
 const activeId = randomUUID(), closedId = randomUUID();
 await db.insert(transactions).values([{ id: activeId, agentUserId: actor.userId, brokerageKey: "fortmark", transactionType: "residential_sale", side: "buyer", stage: "financing", addressLine1: "Synthetic active file", city: "Sample" }, { id: closedId, agentUserId: actor.userId, brokerageKey: "fortmark", transactionType: "residential_sale", side: "buyer", stage: "closed", closedDate: "2026-11-02", addressLine1: "Synthetic closed file", city: "Sample" }]);
 await db.insert(transactionDeadlines).values([{ transactionId: activeId, kind: "title", label: "Due today", dueDate: "2026-11-02" }, { transactionId: activeId, kind: "inspection", label: "Removed", dueDate: "2026-11-01", removedAt: now }, { transactionId: activeId, kind: "appraisal", label: "Completed", dueDate: "2026-11-01", completedAt: now }, { transactionId: activeId, kind: "financing", label: "Tomorrow", dueDate: "2026-11-03" }, { transactionId: closedId, kind: "other", label: "Closed file past date", dueDate: "2026-11-01" }]);
 const items = await transactionAttention(ctx, now);
 check("only current open deadlines on active files need attention", items.length === 2 && items.every(item => !/Removed|Completed|Closed file/.test(item.label)));
 check("a late New York due-today item remains zero days away rather than overdue", items.some(item => item.label === "Due today" && item.daysAway === 0 && item.kind === "deadline_soon"));
 check("tomorrow remains one New York calendar day away", items.some(item => item.label === "Tomorrow" && item.daysAway === 1));
 await db.insert(transactionEvents).values([{ transactionId: closedId, actorUserId: actor.userId, eventType: "transaction_stage_changed", safeMetadata: { from: "financing", to: "closing_prep" }, createdAt: new Date("2026-11-01T15:00:00Z") }, { transactionId: closedId, actorUserId: actor.userId, eventType: "transaction_stage_changed", safeMetadata: { from: "closing_prep", to: "closed" }, createdAt: new Date("2026-11-02T15:00:00Z") }]);
 const history = await transactionActivity(ctx, 20);
 check("closing a file never relabels its earlier stage events as closures", history.length === 2 && history.filter(item => item.kind === "transaction_closed").length === 1 && history.filter(item => item.kind === "transaction_stage_changed").length === 1);
 const crowdId = randomUUID();
 await db.insert(transactions).values({ id: crowdId, agentUserId: actor.userId, brokerageKey: "fortmark", transactionType: "residential_sale", side: "buyer", stage: "financing", addressLine1: "Synthetic crowded file", city: "Sample" });
 await db.insert(transactionDeadlines).values(Array.from({ length: 60 }, (_, i) => ({ transactionId: crowdId, kind: "other" as const, label: `Long overdue ${i}`, dueDate: "2026-10-01" })));
 const crowded = await transactionAttention(ctx, now), counts = await transactionAttentionCounts(ctx, now);
 check("overdue rows past the list cap still count, and do not hide the upcoming ones", crowded.length === 50 && counts.total === 62 && counts.overdue === 60 && counts.soon === 2);
 const todayId = randomUUID(), tomorrowId = randomUUID();
 await db.insert(transactions).values([{ id: todayId, agentUserId: actor.userId, brokerageKey: "fortmark", transactionType: "residential_sale", side: "buyer", stage: "closing_prep", closingDate: "2026-12-01", addressLine1: "Synthetic closes today", city: "Sample" }, { id: tomorrowId, agentUserId: actor.userId, brokerageKey: "fortmark", transactionType: "residential_sale", side: "buyer", stage: "closing_prep", closingDate: "2026-12-02", addressLine1: "Synthetic closes tomorrow", city: "Sample" }]);
 const floridaToday = await listTransactionPage(ctx, {}, { from: new Date("2026-12-01T05:00:00.000Z"), to: new Date("2026-12-02T04:59:59.999Z") }, now);
 check("a Florida 'Today' window is that calendar day, not tomorrow's UTC date", floridaToday.items.some(t => t.id === todayId) && !floridaToday.items.some(t => t.id === tomorrowId) && !floridaToday.truncated);
 const pickedDay = await listTransactionPage(ctx, {}, { from: new Date("2026-12-01T12:00:00.000Z"), to: new Date("2026-12-01T12:00:00.000Z") }, now);
 check("the adapter's noon-UTC calendar days select exactly the picked day", pickedDay.items.length === 1 && pickedDay.items[0].id === todayId);
 await db.insert(transactions).values(Array.from({ length: MAX_LIST_ROWS + 5 }, (_, i) => ({ agentUserId: actor.userId, brokerageKey: "fortmark", transactionType: "residential_sale" as const, side: "buyer" as const, stage: "closed" as const, closingDate: "2020-01-01", closedDate: `2025-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, addressLine1: `Synthetic history ${i}`, city: "Sample" })));
 const capped = await listTransactionPage(ctx, {}, undefined, now);
 const firstTerminal = capped.items.findIndex(t => t.stage === "closed");
 check("a capped list says it was cut short", capped.truncated && capped.items.length === MAX_LIST_ROWS);
 check("old closed history cannot crowd live files out of a capped list", [activeId, crowdId, todayId, tomorrowId].every(id => capped.items.some(t => t.id === id)) && capped.items.slice(0, firstTerminal).every(t => t.stage !== "closed"));
 check("exited files list newest exit first", capped.items[firstTerminal]?.id === closedId);
 console.log(`${checks}/${checks} transaction metrics consistency checks passed (isolated PostgreSQL)`);
} finally { await pg.close(); }
