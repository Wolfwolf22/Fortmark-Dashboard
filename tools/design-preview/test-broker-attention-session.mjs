import assert from "node:assert/strict";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../../lib/transactions/close-acknowledgement.ts";
import { calendarDayKey } from "../../lib/transactions/calendar-days.ts";
import { sampleChecklistClosingPdfs } from "./buyer-packet-documents.mjs";
import { installPreviewTransport } from "./fixtures.mjs";
import { BROKER_ATTENTION_PILOT, MOCK_AGENT_ID } from "./listing-review-fixture.mjs";
import { SAMPLE_ACTOR, setPreviewReviewRole } from "./sample-session.mjs";

globalThis.window = Object.assign(new EventTarget(), { location: {
  origin: "http://127.0.0.1:4173", search: `?scenario=interactive&pilot=${BROKER_ATTENTION_PILOT.key}`,
} });
installPreviewTransport();
const api = "/api/transactions", inbox = `${api}/broker-attention`;
const revision = (record, fields) => ({ requestId: crypto.randomUUID(), expectedUpdatedAt: record.updatedAt, ...fields });
async function request(path, input, status = 200) {
  const response = await window.fetch(path, input === undefined ? undefined : { method: "POST", body: input instanceof FormData ? input : JSON.stringify(input) });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

setPreviewReviewRole("broker");
const first = await request(inbox);
assert.equal(first.today, calendarDayKey());
assert.equal(first.closingWindowDays, 7);
assert.equal(first.hasMore, false);
assert.equal(new Set(first.items.map(item => item.agentId)).size, 3);
const overdue = first.items.filter(item => item.kind === "overdue_deadline");
const checklists = first.items.filter(item => item.kind === "incomplete_checklist");
const returned = first.items.find(item => item.kind === "returned_file");
assert.equal(overdue.length, 3);
assert(overdue.every(item => item.dueDate < first.today));
assert.equal(checklists.length, 2);
assert(checklists.every(item => item.missingCount === 2));
assert.equal(returned.agentId, MOCK_AGENT_ID);
assert(!JSON.stringify(first).includes("seller credit"));

const deadlineItem = overdue[0], deadlinePath = `${api}/${deadlineItem.transactionId}`;
let file = await request(`${deadlinePath}/workspace`);
const deadline = file.deadlines.find(deadline => deadline.id === deadlineItem.id);
await request(`${deadlinePath}/deadlines`, revision(file, { action: "complete", deadlineId: deadline.id, expectedDeadlineUpdatedAt: deadline.updatedAt }));
assert(!(await request(inbox)).items.some(item => item.id === deadline.id));

const checklistItem = checklists.find(item => item.stage === "closing_prep"), checklistPath = `${api}/${checklistItem.transactionId}`;
file = await request(`${checklistPath}/workspace`);
assert.equal(file.checklist.items.find(item => item.id === checklistItem.id).label, checklistItem.label);
for (const item of file.checklist.items.filter(item => item.required && !item.completedAt)) {
  file = await request(`${checklistPath}/checklist`, revision(file, { action: "complete", itemId: item.id, expectedItemUpdatedAt: item.updatedAt }));
}
assert(!(await request(inbox)).items.some(item => item.kind === "incomplete_checklist" && item.transactionId === checklistItem.transactionId));

setPreviewReviewRole("agent");
await request(inbox, undefined, 403);
SAMPLE_ACTOR.userId = MOCK_AGENT_ID;
const returnedPath = `${api}/${returned.transactionId}`;
const center = await request(`${returnedPath}/documents`);
const replacement = new FormData();
for (const [key, value] of Object.entries(revision(center, { documentId: center.documents[0].id }))) replacement.set(key, value);
const revisedPdf = sampleChecklistClosingPdfs("buyer")[1];
replacement.set("file", new Blob([revisedPdf.text], { type: "application/pdf" }), revisedPdf.filename);
await request(`${returnedPath}/documents`, replacement);
file = await request(`${returnedPath}/workspace`);
await request(`${returnedPath}/closing-review`, revision(file, { action: "submit", actualClosingDate: file.closingReview.rounds[0].actualClosingDate,
  closeAcknowledgement: { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true } }));
setPreviewReviewRole("broker");
assert(!(await request(inbox)).items.some(item => item.kind === "returned_file"));
assert((await request(`${api}/broker-review`)).items.some(item => item.transactionId === returned.transactionId));
setPreviewReviewRole("admin");
assert.equal((await request(inbox)).items.length, 3);
console.log("PASS broker attention preview: three agents, NY dates, actionable links, live resolution and broker/admin access");
