import { z } from "zod";
import { BUYER_PACKET_DOCUMENTS } from "./buyer-packet-documents.mjs";

const versionId = z.string().uuid();
const attempt = { requestId: z.string().uuid(), expectedUpdatedAt: z.string().datetime({ offset: true }) };
export const packetVersionIdSchema = versionId;
export const packetReplacementSchema = z.object({
  ...attempt,
  action: z.enum(["replace", "replaceSample"]),
  versionId,
}).strict();

export const BUYER_PACKET_ACTUAL_CLOSING = "2026-11-15";
export const BUYER_PACKET_SCHEDULED_CLOSING = "2026-11-18";
export const BUYER_PACKET_DOCUMENT_LABEL = "Buyer closing statement";

const sampleBytes = BUYER_PACKET_DOCUMENTS.map(document => new TextEncoder().encode(document.text));
export function samePacketBytes(first, second) {
  return first.length === second.length && first.every((byte, index) => byte === second[index]);
}

export function findPacketSample(bytes) {
  const index = sampleBytes.findIndex(sample => samePacketBytes(sample, bytes));
  return BUYER_PACKET_DOCUMENTS[index];
}

export function samplePacketReplacement() {
  return { bytes: sampleBytes[1].slice(), filename: BUYER_PACKET_DOCUMENTS[1].filename };
}

export function seedBuyerClosingPacket(id, originalId, submittedAt) {
  const original = BUYER_PACKET_DOCUMENTS[0];
  return {
    id,
    label: BUYER_PACKET_DOCUMENT_LABEL,
    feedbackHistory: [],
    versions: [{
      id: originalId,
      number: 1,
      filename: original.filename,
      contentType: original.contentType,
      sizeBytes: sampleBytes[0].length,
      uploadedAt: submittedAt,
      uploadedBy: "Mock Agent",
      previewUrl: original.previewUrl,
      previewDescription: original.previewDescription,
      bytes: sampleBytes[0].slice(),
    }],
  };
}

export function packetChecklistAttachment(version, itemId, revision) {
  const { id, filename, contentType, sizeBytes, uploadedAt: createdAt } = version;
  return { id, itemId, filename, contentType, sizeBytes, createdAt, updatedAt: revision };
}
