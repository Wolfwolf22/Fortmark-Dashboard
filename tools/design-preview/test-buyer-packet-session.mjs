import assert from "node:assert/strict";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../../lib/transactions/close-acknowledgement.ts";
import { BUYER_PACKET_DOCUMENTS } from "./buyer-packet-documents.mjs";
import { BUYER_PACKET_ACTUAL_CLOSING, BUYER_PACKET_SCHEDULED_CLOSING } from "./buyer-packet-model.mjs";
import { installPreviewTransport } from "./fixtures.mjs";
import { BUYER_DOCUMENTS_PILOT, MOCK_AGENT_ID } from "./listing-review-fixture.mjs";
import { SAMPLE_ACTOR, setPreviewReviewRole } from "./sample-session.mjs";

const transactionId = "sample-buyer-documents";
const file = `/api/transactions/${transactionId}`;
const endpoint = `${file}/closing-packet`;
const queue = "/api/transactions/broker-review";
const search = `?scenario=interactive&pilot=${BUYER_DOCUMENTS_PILOT.key}&start=broker`;
globalThis.window = Object.assign(new EventTarget(), { location: { origin: "http://127.0.0.1:4173", search } });
installPreviewTransport();

async function response(path, body, status = 200) {
  const result = await window.fetch(path, { method: body ? "POST" : "GET", body: body instanceof FormData ? body : JSON.stringify(body) });
  assert.equal(result.status, status, await result.clone().text());
  return result;
}
async function json(path, body, status) {
  return (await response(path, body, status)).json();
}
const attempt = (packet, fields) => ({ requestId: crypto.randomUUID(), expectedUpdatedAt: packet.updatedAt, ...fields });
const closeAcknowledgement = { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true };

setPreviewReviewRole("broker");
let packet = await json(endpoint);
const original = packet.document.versions[0], firstReview = packet.reviewId;
const checklist = await json(`${file}/workspace`);
const finalFile = checklist.checklist.items.find(item => item.templateKey === "buyer.final-file");
assert.deepEqual(checklist.checklist.progress, { completed: 12, required: 12 });
assert.equal(finalFile.attachments[0].id, original.id);
assert.equal(packet.mlsNumber, "SAMPLE-001");
assert.equal(packet.actualClosingDate, BUYER_PACKET_ACTUAL_CLOSING);
assert.equal(packet.scheduledClosingDate, BUYER_PACKET_SCHEDULED_CLOSING);
assert.equal(packet.document.submittedVersionId, original.id);
assert.equal(packet.status, "pending");
assert.equal(packet.canReturn, true);
assert.equal(packet.canReplace, false);
assert.deepEqual((await json(queue)).items.map(item => [item.transactionId, item.agentName]), [[transactionId, "Mock Agent"]]);
const originalResponse = await response(`${endpoint}/versions/${original.id}`);
const originalBytes = await originalResponse.text();
assert.equal(originalResponse.headers.get("content-type"), "application/pdf");
assert.equal(originalResponse.headers.get("cache-control"), "private, no-store");
assert.equal(originalBytes, BUYER_PACKET_DOCUMENTS[0].text);
assert.equal(await (await response(`${file}/attachments/${original.id}`)).text(), originalBytes);

const decision = attempt(packet, { action: "return", reviewId: firstReview, versionId: original.id, reason: "Please record the $2,500 seller credit in the closing statement." });
const { versionId, ...generic } = decision;
assert.equal((await json(`${file}/closing-review`, generic, 409)).error, "packet_review_required");
assert.equal((await json(endpoint, { ...decision, reason: "   " }, 400)).error, "invalid_closing_review");
assert.equal((await json(endpoint, { ...decision, versionId: crypto.randomUUID() }, 409)).error, "packet_version_changed");
packet = await json(endpoint, decision);
assert.equal(packet.status, "returned");
assert.deepEqual(await json(endpoint, decision), packet);
assert.equal(packet.document.feedback.versionId, original.id);
assert.equal(packet.document.feedback.reason, decision.reason);
assert.deepEqual((await json(queue)).items, []);

setPreviewReviewRole("agent");
assert.equal(SAMPLE_ACTOR.userId, MOCK_AGENT_ID);
packet = await json(endpoint);
assert.equal(packet.canReplace, true);
assert.equal(packet.canResubmit, false);
const submit = attempt(packet, { action: "submit", actualClosingDate: BUYER_PACKET_ACTUAL_CLOSING, closeAcknowledgement });
assert.equal((await json(endpoint, submit, 409)).error, "packet_replacement_required");
assert.equal((await json(endpoint, decision, 403)).error, "forbidden");

function upload(packet, content, filename, fields = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(attempt(packet, { action: "replace", versionId: original.id, ...fields }))) form.set(key, value);
  form.set("file", new Blob([content], { type: "application/pdf" }), filename);
  return form;
}
assert.equal((await json(endpoint, upload(packet, "Not an actual PDF", "replacement.pdf"), 400)).error, "invalid_attachment");
assert.equal((await json(endpoint, upload(packet, originalBytes, "renamed-v1.pdf"), 409)).error, "packet_replacement_unchanged");
assert.equal((await json(endpoint, upload(packet, BUYER_PACKET_DOCUMENTS[1].text, "replacement.pdf", { expectedUpdatedAt: decision.expectedUpdatedAt }), 409)).error, "conflict");

const replacement = attempt(packet, { action: "replaceSample", versionId: original.id });
const [firstWrite, sameWrite] = await Promise.all([json(endpoint, replacement), json(endpoint, replacement)]);
assert.deepEqual(firstWrite, sameWrite);
packet = firstWrite;
const revised = packet.document.versions[0];
assert.equal(packet.document.versions.length, 2);
assert.notEqual(revised.id, original.id);
assert.equal(revised.number, 2);
assert.equal(packet.document.submittedVersionId, original.id);
assert.equal(packet.canReplace, false);
assert.equal(packet.canResubmit, true);
assert.equal(await (await response(`${endpoint}/versions/${original.id}`)).text(), originalBytes);
assert.equal(await (await response(`${endpoint}/versions/${revised.id}`)).text(), BUYER_PACKET_DOCUMENTS[1].text);
assert.equal(await (await response(`${file}/attachments/${revised.id}`)).text(), BUYER_PACKET_DOCUMENTS[1].text);
packet = await json(endpoint, attempt(packet, { action: "submit", actualClosingDate: BUYER_PACKET_ACTUAL_CLOSING, closeAcknowledgement }));
assert.equal(packet.status, "pending");
assert.notEqual(packet.reviewId, firstReview);
assert.equal(packet.document.submittedVersionId, revised.id);
assert.equal(packet.document.feedback.reason, decision.reason);
assert.equal(packet.document.versions.length, 2);

setPreviewReviewRole("broker");
packet = await json(endpoint);
assert.equal(packet.canApprove, true);
assert.equal((await json(queue)).items[0].id, packet.reviewId);
const approval = attempt(packet, { action: "approve", reviewId: packet.reviewId, versionId: revised.id, actualClosingDate: packet.actualClosingDate });
assert.equal((await json(endpoint, { ...approval, versionId: original.id }, 409)).error, "packet_version_changed");
assert.equal((await json(endpoint, { ...approval, actualClosingDate: "2026-11-14" }, 409)).error, "actual_closing_date_changed");
packet = await json(endpoint, approval);
assert.equal(packet.status, "approved");
assert.equal(packet.stage, "closed");
assert.equal(packet.closedDate, BUYER_PACKET_ACTUAL_CLOSING);
assert.equal(packet.scheduledClosingDate, BUYER_PACKET_SCHEDULED_CLOSING);
assert.equal(packet.document.feedback.reason, decision.reason);
assert.deepEqual(packet.document.versions.map(version => version.id), [revised.id, original.id]);
assert.deepEqual((await json(queue)).items, []);

window.location.search = "?scenario=interactive&pilot=buyer-review&start=broker";
assert.equal((await json(endpoint, undefined, 404)).error, "not_found");
console.log("Buyer packet: role gates, exact snapshots and retries, protected replacement, both PDFs, review handoff and actual closing date passed.");
