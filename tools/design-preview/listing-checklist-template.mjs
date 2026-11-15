import { LISTING_CHECKLIST_STARTER, publishListingChecklistSchema } from "../../lib/transactions/listing-checklist-template.ts";
import { announceReadOnly } from "./read-only.mjs";
import { interactiveSamples, SAMPLE_ACTOR } from "./sample-session.mjs";

let publishedTemplate;
const receipts = new Map();

const error = (status, code) => Object.assign(new Error(code), { status, code });

export function previewPublishedListingChecklist() {
  return publishedTemplate;
}

export function readPreviewListingChecklist() {
  if (SAMPLE_ACTOR.role !== "admin") throw error(403, "Forbidden");
  return structuredClone(publishedTemplate ?? LISTING_CHECKLIST_STARTER);
}

export function publishPreviewListingChecklist(input) {
  if (SAMPLE_ACTOR.role !== "admin") throw error(403, "Forbidden");
  if (!interactiveSamples()) {
    announceReadOnly();
    throw error(403, "preview_read_only");
  }
  const parsed = publishListingChecklistSchema.safeParse(input);
  if (!parsed.success) throw error(400, "invalid_listing_checklist");
  const { requestId, expectedVersion, requiresBrokerReview, items } = parsed.data;
  const key = `${SAMPLE_ACTOR.userId}:${requestId}`;
  const fingerprint = JSON.stringify(parsed.data);
  const previous = receipts.get(key);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw error(409, "request_conflict");
    return structuredClone(previous.result);
  }
  if ((publishedTemplate?.version ?? null) !== expectedVersion) throw error(409, "conflict");
  const version = (expectedVersion ?? 0) + 1;
  publishedTemplate = { version, requiresBrokerReview, items, publishedAt: new Date().toISOString() };
  receipts.set(key, { fingerprint, result: publishedTemplate });
  return structuredClone(publishedTemplate);
}
