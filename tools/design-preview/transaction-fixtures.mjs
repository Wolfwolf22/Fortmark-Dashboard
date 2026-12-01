// Raw synthetic transaction facts: money in cents/basis points, dates as
// calendar days, explicit completed deadlines and immutable source fixtures.
import { visualTransactions } from "./visual-fixtures.mjs";
import { contactFixtureNow, SAMPLE_AGENT_ID, SAMPLE_COLLEAGUE_ID } from "./contact-fixtures.mjs";
import { contactTransactionIds } from "./import-merge-fixtures.mjs";
import { calendarDayKey } from "../../lib/transactions/calendar-days.ts";
import { DEFAULT_TRANSACTION_CHECKLIST, TRANSACTION_CHECKLIST_VERSION } from "../../lib/transactions/checklist-domain.ts";
import { LISTING_CHECKLIST_STARTER } from "../../lib/transactions/listing-checklist-template.ts";
import { BUYER_CHECKLIST_STARTER } from "../../lib/transactions/buyer-checklist-template.ts";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../../lib/transactions/close-acknowledgement.ts";
import { EMPTY_LISTING_PLAN } from "../../lib/transactions/workflow-domain.ts";
import { BUYER_DOCUMENTS_PILOT, closingReviewPilot, closingReviewPilots, MOCK_AGENT_ID, startsAtBrokerReview } from "./listing-review-fixture.mjs";
import { BUYER_PACKET_ACTUAL_CLOSING, BUYER_PACKET_SCHEDULED_CLOSING, packetChecklistAttachment, seedBuyerClosingPacket } from "./buyer-packet-model.mjs";
import { sampleChecklistClosingPdfs } from "./buyer-packet-documents.mjs";
import { seedBrokerAttentionBundles } from "./broker-attention-fixtures.mjs";

const day = offset => new Date(Date.parse(`${calendarDayKey(contactFixtureNow)}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
const stamp = offset => new Date(contactFixtureNow.getTime() + offset * 86400000).toISOString();
const fixtureAliases = visualTransactions.map((deal, index) => [deal.id, `88000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`]);
const ids = new Map(fixtureAliases), names = new Map(fixtureAliases.map(([alias, id]) => [id, alias]));
for (const pilot of closingReviewPilots) {
  const alias = pilot === BUYER_DOCUMENTS_PILOT ? "sample-buyer-documents" : pilot.path.split("/").at(-1);
  ids.set(alias, pilot.id);
  names.set(pilot.id, alias);
}
export const previewTransactionId = id => ids.get(id) || id;
export const previewTransactionPublicId = id => names.get(id) || id;
const closingOffsets = [null, 25, 18, 3, null, -8];
const deadlineSpecs = [[], [["inspection", "Inspection", -1, false], ["appraisal", "Appraisal", 5, false], ["closing", "Closing", 25, false]], [["inspection", "Inspection", -7, true], ["appraisal", "Appraisal", -3, true], ["financing", "Financing approval", 4, false], ["closing", "Closing", 18, false], ["title", "Title documents", 0, false]], [["inspection", "Inspection", -20, true], ["financing", "Financing", -10, true], ["title", "Title review", 1, false], ["closing", "Closing", 3, false]], [], [["inspection", "Inspection", -30, true], ["closing", "Closing", -8, true]]];
export const sampleTransactionBundles = visualTransactions.map((deal, index) => {
  const id = previewTransactionId(deal.id), updatedAt = new Date(contactFixtureNow.getTime() - 3600000).toISOString();
  const row = { id, brokerageKey: "design-preview", agentUserId: SAMPLE_AGENT_ID, createdByUserId: SAMPLE_AGENT_ID, updatedByUserId: SAMPLE_AGENT_ID, stage: deal.stage, checklistTemplateVersion: TRANSACTION_CHECKLIST_VERSION, transactionType: deal.transactionType, side: deal.side,
    addressLine1: deal.address, addressLine2: null, city: deal.city, state: "FL", postalCode: "33308", county: "Broward", propertySubType: null, listingKey: deal.listingId || null, mlsNumber: null,
    listPriceCents: null, offerPriceCents: null, contractPriceCents: Math.round(deal.contractPrice * 100), commissionRateBps: index === 0 || index === 4 ? null : Math.round(deal.commissionRate * 10000), commissionFlatCents: index === 4 ? Math.round(deal.projectedCommission * 100) : null, agentSplitBps: null, transactionFeeCents: null, referralFeeBps: null, referralPayee: null, commissionPaidCents: null, commissionPaidAt: null,
    contractExecutionDate: index === 0 ? null : day(-10), effectiveDate: null, closingDate: closingOffsets[index] === null ? null : day(closingOffsets[index]), closedDate: deal.stage === "closed" ? day(-8) : null, possessionDate: null, cancelledDate: null,
    notes: index === 1 ? "Confirm the inspection report and coordinate the next review with the client." : index === 0 ? "Confirm the offer terms before entering the contract dates." : "Keep the file notes current as the transaction progresses.", createdAt: stamp(-35), updatedAt };
  const linked = Object.entries(contactTransactionIds).filter(([, linkedIds]) => linkedIds.includes(deal.id)).map(([contactId]) => contactId);
  const role = deal.side === "listing" ? "seller" : "buyer";
  const parties = (linked.length ? linked : [null]).map((contactId, position) => ({ id: `89000000-0000-4000-8000-${String((index + 1) * 100 + position).padStart(12, "0")}`, transactionId: id, role, displayName: deal.clientName, company: null, email: null, phone: null, isPrimary: position === 0, contactId, createdAt: stamp(-35), updatedAt }));
  const deadlines = deadlineSpecs[index].map(([kind, label, offset, done], position) => ({ id: `90000000-0000-4000-8000-${String((index + 1) * 100 + position).padStart(12, "0")}`, transactionId: id, kind, label, dueDate: day(offset), note: kind === "inspection" ? "Review the report before the entered deadline." : "", completedAt: done ? `${day(offset)}T16:00:00.000Z` : null, removedAt: null, sortOrder: position, createdAt: stamp(-35), updatedAt }));
  // Stage and deadline history do not prove a checklist task was reviewed.
  const checklist = DEFAULT_TRANSACTION_CHECKLIST.map((item, position) => ({ ...item, id: `92000000-0000-4000-8000-${String((index + 1) * 100 + position).padStart(12, "0")}`, transactionId: id, completedAt: null, completedByUserId: null, createdAt: stamp(-35), updatedAt }));
  const history = Array.from({ length: index === 2 ? 25 : 1 }, (_, position) => ({ id: `91000000-0000-4000-8000-${String((index + 1) * 100 + position).padStart(12, "0")}`, eventType: position ? "transaction_updated" : "transaction_created", action: position ? "edit" : "create", fields: position ? ["notes"] : ["stage", "side", "transactionType"], createdAt: stamp(-35 + position) }));
  return { row, parties, deadlines, checklist, history };
});
export const SAMPLE_FOREIGN_TRANSACTION_ID = "88000000-0000-4000-8000-000000000999";
sampleTransactionBundles.push({ row: { ...structuredClone(sampleTransactionBundles[0].row), id: SAMPLE_FOREIGN_TRANSACTION_ID, brokerageKey: "other-design-preview", agentUserId: SAMPLE_COLLEAGUE_ID, addressLine1: "Sample other brokerage private file" }, parties: [], deadlines: [], checklist: [], history: [] });

const closingFile = sampleTransactionBundles.find(bundle => bundle.row.stage === "closing_prep");
const reviewSeedRevision = stamp(-1);
export const sampleReviewBundles = closingReviewPilots.map((pilot, index) => {
  const listing = pilot.side === "listing";
  const buyerPacket = pilot === BUYER_DOCUMENTS_PILOT;
  const agentId = buyerPacket ? MOCK_AGENT_ID : SAMPLE_AGENT_ID;
  const template = listing ? LISTING_CHECKLIST_STARTER : BUYER_CHECKLIST_STARTER;
  const lastClosingItem = template.items.filter(item => item.stage === "closing_prep").at(-1);
  const submittedSample = buyerPacket || startsAtBrokerReview() && closingReviewPilot()?.key === pilot.key;
  const recordId = (prefix, position = 0) => `${prefix}000000-0000-4000-8000-${String(10100 + index * 100 + position).padStart(12, "0")}`;
  const closingPacket = buyerPacket ? seedBuyerClosingPacket(recordId("93"), recordId("94"), reviewSeedRevision) : null;
  const evidencePosition = template.items.findIndex(item => item.templateKey === `${pilot.side}.final-file`);
  const existingPdf = pilot.checklistDocuments ? sampleChecklistClosingPdfs(pilot.side)[0] : null;
  const attachmentId = recordId("94"), evidenceItemId = recordId("92", evidencePosition);
  const bytes = existingPdf && new TextEncoder().encode(existingPdf.text);
  const existingAttachment = existingPdf && { id: attachmentId, itemId: evidenceItemId, documentId: attachmentId,
    filename: existingPdf.filename, contentType: "application/pdf", sizeBytes: bytes.length,
    createdAt: reviewSeedRevision, updatedAt: reviewSeedRevision };
  const existingDocument = existingAttachment && { id: attachmentId, title: existingPdf.filename.replace(/\.pdf$/, ""),
    checklistItemId: evidenceItemId, checklistItemLabel: template.items[evidencePosition].label,
    versions: [{ id: attachmentId, versionNumber: 1, filename: existingPdf.filename, sizeBytes: bytes.length,
      contentType: "application/pdf", bytes, uploadedAt: reviewSeedRevision, uploadedByName: "Sample Agent" }] };
  return {
    row: {
      ...closingFile.row,
      id: pilot.id,
      addressLine1: listing ? "Sample Seabreeze Listing" : "Sample Harbor Purchase",
      side: pilot.side,
      listingKey: null,
      agentUserId: agentId,
      ...(buyerPacket ? {
        addressLine1: "Sample Coastal Residence", city: "Fort Lauderdale",
        listingKey: "sample-coastal", mlsNumber: "SAMPLE-001", listingDataset: "synthetic-preview", listingLinkedAt: reviewSeedRevision,
        contractPriceCents: 75000000, listPriceCents: 78500000, closingDate: BUYER_PACKET_SCHEDULED_CLOSING,
        createdByUserId: agentId, updatedByUserId: agentId,
      } : {}),
      closingReviewRequired: true,
      ...(existingDocument ? { closingDate: BUYER_PACKET_SCHEDULED_CLOSING } : {}),
      checklistTemplateVersion: listing ? "listing-pilot-v1" : `buyer-v${template.version}`,
      listingPlan: listing ? { ...EMPTY_LISTING_PLAN, goLiveDate: day(-32), expirationDate: day(58), status: "active" } : EMPTY_LISTING_PLAN,
      notes: submittedSample ? "Sample file submitted with an agent closing acknowledgement." : "Sample file ready for the final checklist confirmation and broker review.",
      updatedAt: reviewSeedRevision,
    },
    parties: [{
      ...closingFile.parties[0],
      id: recordId("89"),
      transactionId: pilot.id,
      role: listing ? "seller" : "buyer",
      displayName: buyerPacket ? "Jordan Sample" : listing ? "Sample Seabreeze Seller" : "Sample Harbor Buyer",
      contactId: null,
    }],
    deadlines: closingFile.deadlines.map((deadline, position) => ({
      ...deadline, id: recordId("90", position), transactionId: pilot.id,
      ...((buyerPacket || existingDocument) && deadline.kind === "closing" ? { dueDate: BUYER_PACKET_SCHEDULED_CLOSING } : {}),
    })),
    checklist: template.items.map((item, sortOrder) => {
      const complete = submittedSample || pilot.checklistDocuments || item.templateKey !== lastClosingItem.templateKey;
      const id = recordId("92", sortOrder);
      const packetItem = closingPacket && item.templateKey === "buyer.final-file";
      const evidence = existingAttachment && sortOrder === evidencePosition;
      return {
        ...item,
        id,
        transactionId: pilot.id,
        sortOrder,
        attachmentRequired: packetItem || evidence ? true : item.attachmentRequired,
        attachments: evidence ? [existingAttachment] : packetItem ? [packetChecklistAttachment(closingPacket.versions[0], id, reviewSeedRevision)] : [],
        completedAt: complete ? reviewSeedRevision : null,
        completedByUserId: complete ? agentId : null,
        createdAt: stamp(-35),
        updatedAt: reviewSeedRevision,
      };
    }),
    history: submittedSample ? [{
      id: recordId("91"),
      eventType: "transaction_updated",
      action: "submit_closing_review",
      fields: ["closingReview", "closeAcknowledgement"],
      createdAt: reviewSeedRevision,
    }] : [],
    closingReviewRounds: submittedSample ? [{
      id: recordId("95"),
      submittedAt: reviewSeedRevision,
      submittedByName: buyerPacket ? "Mock Agent" : "Sample Agent",
      submissionNote: buyerPacket ? "The Buyer checklist is complete. Please review the attached closing statement." : `The ${pilot.label} checklist is complete. Please review the closing file.`,
      actualClosingDate: buyerPacket || existingDocument ? BUYER_PACKET_ACTUAL_CLOSING : day(-1),
      ...(closingPacket ? { packetVersionId: closingPacket.versions[0].id } : {}),
      ...(existingDocument ? { documentVersionIds: [attachmentId] } : {}),
      acknowledgementVersion: CLOSE_ACKNOWLEDGEMENT_VERSION,
      acknowledgedAt: reviewSeedRevision,
      status: "pending",
      decidedAt: null,
      decidedByName: null,
      reason: null,
      fileRevision: reviewSeedRevision,
    }] : [],
    ...(closingPacket ? { closingPacket } : {}),
    ...(existingDocument ? { closingDocuments: [existingDocument] } : {}),
  };
});

export const sampleBrokerAttentionBundles = seedBrokerAttentionBundles(closingFile, day, stamp);
for (const bundle of sampleBrokerAttentionBundles) {
  ids.set(bundle.alias, bundle.row.id);
  names.set(bundle.row.id, bundle.alias);
}
