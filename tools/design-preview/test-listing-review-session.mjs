import assert from "node:assert/strict";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../../lib/transactions/close-acknowledgement.ts";
import { calendarDayKey } from "../../lib/transactions/calendar-days.ts";
import { getPreviewMetrics, installPreviewTransport } from "./fixtures.mjs";
import { closingReviewPilots, SAMPLE_REVIEW_FILENAME, sampleListingReviewEvidence } from "./listing-review-fixture.mjs";
import { setPreviewReviewRole } from "./sample-session.mjs";

const side = process.argv[2] ?? "listing";
const pilot = closingReviewPilots.find(example => example.side === side);
assert(pilot, "Pass listing or buyer");
const otherSide = side === "listing" ? "buyer" : "listing";
const starterVersion = side === "buyer" ? 1 : null;
globalThis.window = Object.assign(new EventTarget(), {
  location: {
    origin: "http://127.0.0.1:4173",
    search: `?scenario=interactive&pilot=${pilot.key}&view=${encodeURIComponent(pilot.path)}`,
  },
});
installPreviewTransport();
setPreviewReviewRole("agent");

const root = "/api/transactions";
const queue = `${root}/broker-review`;
const template = `${root}/setup/${side}-checklist`;
const otherTemplate = `${root}/setup/${otherSide}-checklist`;
const file = `/api${pilot.path}`;
const request = (path, body, method = "POST") => window.fetch(path, body === undefined ? undefined : {
  method, body: body instanceof FormData ? body : JSON.stringify(body),
});
async function json(path, body, status = 200) {
  const response = await request(path, body);
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
const versioned = (workspace, fields) => ({
  requestId: crypto.randomUUID(), expectedUpdatedAt: workspace.updatedAt, ...fields,
});
const today = calendarDayKey();
const dayOffset = offset => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const actualClosingDate = dayOffset(-1);
const closeAcknowledgement = { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true };
const review = (workspace, fields, status) => json(`${file}/closing-review`, versioned(workspace, {
  ...(fields.action !== "return" ? { actualClosingDate } : {}),
  ...(fields.action === "submit" ? { closeAcknowledgement } : {}), ...fields,
}), status);
const close = { stage: "closed", closeAcknowledgement };

let workspace = await json(`${file}/workspace`);
assert.equal(workspace.transaction.side, side);
assert.equal(workspace.closingReview.status, "not_submitted");
assert.equal(workspace.checklist.progress.required - workspace.checklist.progress.completed, 1);
assert.equal((await review(workspace, { action: "submit" }, 409)).error, "checklist_incomplete");
const finalItem = workspace.checklist.items.find(item => !item.completedAt);
assert.equal(finalItem.templateKey, side === "buyer" ? "buyer.handoff" : "listing.closing-details");
workspace = await json(`${file}/checklist`, versioned(workspace, {
  itemId: finalItem.id, expectedItemUpdatedAt: finalItem.updatedAt, action: "complete",
}));
assert.equal((await json(`${file}/stage`, versioned(workspace, close), 409)).error, "closing_review_required");
assert.equal((await json(`${file}/closing-review`, versioned(workspace, { action: "submit", actualClosingDate }), 409)).error, "close_ack_required");
assert.equal((await json(`${file}/closing-review`, versioned(workspace, { action: "submit", closeAcknowledgement }), 400)).error, "invalid_actual_closing_date");
assert.equal((await review(workspace, { action: "submit", actualClosingDate: dayOffset(1) }, 400)).error, "invalid_actual_closing_date");
const submit = versioned(workspace, { action: "submit", note: "Ready for review.", actualClosingDate, closeAcknowledgement });
workspace = await json(`${file}/closing-review`, submit);
assert.equal(workspace.closingReview.status, "pending");
assert.equal(workspace.closingReview.rounds[0].actualClosingDate, actualClosingDate);
assert.equal(workspace.closingReview.rounds[0].acknowledgementVersion, CLOSE_ACKNOWLEDGEMENT_VERSION);
assert.equal(workspace.closingReview.rounds[0].acknowledgedAt, workspace.closingReview.rounds[0].submittedAt);
assert.equal((await json(`${file}/closing-review`, submit)).closingReview.rounds.length, 1);
const agentQueue = await json(queue);
assert.deepEqual(agentQueue.items, []);
assert.equal(agentQueue.mine[0].status, "pending");
const reviewId = workspace.closingReview.rounds[0].id;
assert.equal((await review(workspace, { action: "approve", reviewId }, 403)).error, "forbidden");

setPreviewReviewRole("broker");
const queued = (await json(queue)).items[0];
assert.equal(queued.id, reviewId);
assert.equal(queued.side, side);
assert.equal((await json(`${file}/workspace`)).closingReview.canDecide, true);
assert.equal((await review(workspace, { action: "return", reviewId, reason: "   " }, 400)).error, "invalid_closing_review");
const reason = "Please attach the sample closing statement.";
workspace = await review(workspace, { action: "return", reviewId, reason });
assert.equal(workspace.closingReview.status, "returned");
assert.equal(workspace.closingReview.rounds[0].decidedByName, "Sample Broker");
assert.equal(workspace.closingReview.rounds[0].reason, reason);
assert.equal((await json(queue)).items.length, 0);
assert.equal(JSON.stringify(workspace.history).includes(reason), false);

setPreviewReviewRole("agent");
assert.equal((await json(queue)).mine[0].status, "returned");
const item = workspace.checklist.items.find(item => item.templateKey === `${side}.final-file`);
const form = new FormData();
for (const [key, value] of Object.entries(versioned(workspace, { expectedItemUpdatedAt: item.updatedAt }))) form.set(key, value);
const evidence = sampleListingReviewEvidence();
form.set("file", new Blob([evidence], { type: "application/pdf" }), SAMPLE_REVIEW_FILENAME);
workspace = await json(`${file}/checklist/${item.id}/attachments`, form);
const attachment = workspace.checklist.items.find(candidate => candidate.id === item.id).attachments[0];
assert.equal(attachment.filename, SAMPLE_REVIEW_FILENAME);
assert.equal(await (await request(`${file}/attachments/${attachment.id}`)).text(), evidence);
workspace = await review(workspace, { action: "submit", note: "The corrected statement is attached." });
assert.equal(workspace.closingReview.rounds.length, 2);

const staleRound = workspace.closingReview.rounds[0].id;
workspace = await json(`${file}/workflow`, versioned(workspace, { action: "add_note", body: "Agent updated the file after submitting" }));
assert.equal(workspace.closingReview.status, "needs_resubmission");
assert.equal((await json(`${file}/stage`, versioned(workspace, close), 409)).error, "closing_review_required");
setPreviewReviewRole("broker");
assert.deepEqual((await json(queue)).items, []);
assert.equal((await review(workspace, { action: "approve", reviewId: staleRound }, 409)).error, "closing_review_not_available");
setPreviewReviewRole("agent");
workspace = await review(workspace, { action: "submit" });
const closedOnActualMonth = () => getPreviewMetrics().transactions.data.monthly.find(month => month.month.startsWith(actualClosingDate.slice(0, 7))).closedCount;
const closedCount = closedOnActualMonth();
setPreviewReviewRole("broker");
const latestReviewId = workspace.closingReview.rounds[0].id;
assert.equal((await json(`${file}/closing-review`, versioned(workspace, { action: "approve", reviewId: latestReviewId }), 400)).error, "invalid_actual_closing_date");
assert.equal((await review(workspace, { action: "approve", reviewId: latestReviewId, actualClosingDate: today }, 409)).error, "actual_closing_date_changed");
assert.equal((await json(`${file}/workspace`)).closingReview.status, "pending");
const approve = versioned(workspace, { action: "approve", reviewId: latestReviewId, actualClosingDate });
workspace = await json(`${file}/closing-review`, approve);
assert.equal(workspace.transaction.stage, "closed");
assert.equal(workspace.transaction.closeDate.slice(0, 10), actualClosingDate);
assert.equal(workspace.closingReview.rounds[0].decidedByName, "Sample Broker");
assert.equal(calendarDayKey(new Date(workspace.closingReview.rounds[0].decidedAt)), today);
assert.equal((await json(`${file}/closing-review`, approve)).history.total, workspace.history.total);
assert.deepEqual((await json(queue)).items, []);
setPreviewReviewRole("agent");
workspace = await json(`${file}/workspace`);
assert.equal(workspace.canEdit, false);
assert.equal(workspace.closingReview.status, "approved");
assert.equal((await json(queue)).mine.length, 0);
assert.equal(closedOnActualMonth(), closedCount + 1);
assert(getPreviewMetrics().activity.data.some(event => event.kind === "transaction_closed" && event.subject === workspace.transaction.address));

await json(template, undefined, 403);
setPreviewReviewRole("broker");
await json(template, undefined, 403);
setPreviewReviewRole("admin");
const starter = await json(template);
assert.equal(starter.version, starterVersion);
const otherStarter = await json(otherTemplate);
const customLabel = `Pilot ${side} engagement`;
const publish = {
  requestId: crypto.randomUUID(),
  expectedVersion: starterVersion,
  requiresBrokerReview: true,
  items: starter.items.map((item, index) => index ? item : { ...item, label: customLabel, attachmentRequired: true }),
};
const published = await json(template, publish);
assert.equal(published.version, (starterVersion ?? 0) + 1);
assert.deepEqual(await json(template, publish), published);
assert.equal((await json(template, { ...publish, requestId: crypto.randomUUID() }, 409)).error, "conflict");
assert.deepEqual(await json(otherTemplate), otherStarter);
setPreviewReviewRole("agent");
const create = (side) => json(root, {
  requestId: crypto.randomUUID(), addressLine1: "Sample template snapshot", city: "Fort Lauderdale", side, transactionType: "residential_sale",
  ...(side === "listing" ? { listingGoLiveDate: "2026-10-01", listingExpirationDate: "2027-01-01" } : {}),
}, 201);
const created = await create(side);
const inherited = await json(`${root}/${created.transaction.id}/workspace`);
assert.equal(inherited.checklist.templateVersion, `${side}-v${published.version}`);
assert.equal(inherited.checklist.items[0].label, customLabel);
assert.equal(inherited.checklist.items[0].attachmentRequired, true);
assert.equal(inherited.closingReview.required, true);
const other = await create(otherSide);
const otherFile = await json(`${root}/${other.transaction.id}/workspace`);
assert.equal(otherFile.closingReview?.required, otherSide === "buyer" ? true : undefined);
assert.notEqual(otherFile.checklist.items[0].label, customLabel);
assert.equal((await json(`${file}/workspace`)).checklist.templateVersion, workspace.checklist.templateVersion);

console.log(`PASS ${pilot.label} checklist and broker review preview: agent and broker roles, send back, attachment, resubmit, revision safety, close and Home, versioned templates`);
