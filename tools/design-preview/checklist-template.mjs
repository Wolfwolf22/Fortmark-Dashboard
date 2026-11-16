import { LISTING_CHECKLIST_STARTER } from "../../lib/transactions/listing-checklist-template.ts";
import { BUYER_CHECKLIST_STARTER } from "../../lib/transactions/buyer-checklist-template.ts";
import { publishChecklistTemplateSchema } from "../../lib/transactions/checklist-template.ts";
import { announceReadOnly } from "./read-only.mjs";
import { interactiveSamples, SAMPLE_ACTOR } from "./sample-session.mjs";

const starters = new Map([["listing", LISTING_CHECKLIST_STARTER], ["buyer", BUYER_CHECKLIST_STARTER]]);
const published = new Map();
const receipts = new Map();

const error = (status, code) => Object.assign(new Error(code), { status, code });

export function currentPreviewChecklistTemplate(side) {
  return published.get(side) ?? starters.get(side);
}

export function readPreviewChecklistTemplate(side) {
  if (SAMPLE_ACTOR.role !== "admin") throw error(403, "Forbidden");
  return structuredClone(currentPreviewChecklistTemplate(side));
}

export function publishPreviewChecklistTemplate(side, input) {
  if (SAMPLE_ACTOR.role !== "admin") throw error(403, "Forbidden");
  if (!interactiveSamples()) {
    announceReadOnly();
    throw error(403, "preview_read_only");
  }
  const parsed = publishChecklistTemplateSchema.safeParse(input);
  if (!parsed.success) throw error(400, `invalid_${side}_checklist`);
  const { requestId, expectedVersion, requiresBrokerReview, items } = parsed.data;
  const key = `${side}:${SAMPLE_ACTOR.userId}:${requestId}`;
  const fingerprint = JSON.stringify(parsed.data);
  const previous = receipts.get(key);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw error(409, "request_conflict");
    return structuredClone(previous.result);
  }
  if (currentPreviewChecklistTemplate(side).version !== expectedVersion) throw error(409, "conflict");
  const version = (expectedVersion ?? 0) + 1;
  const result = { version, requiresBrokerReview, items, publishedAt: new Date().toISOString() };
  published.set(side, result);
  receipts.set(key, { fingerprint, result });
  return structuredClone(result);
}
