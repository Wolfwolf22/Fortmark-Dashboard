import { SAMPLE_AGENT_ID, SAMPLE_COLLEAGUE_ID } from "./contact-fixtures.mjs";
import { MOCK_AGENT_ID } from "./listing-review-fixture.mjs";
import { BUYER_CHECKLIST_STARTER } from "../../lib/transactions/buyer-checklist-template.ts";
import { LISTING_CHECKLIST_STARTER } from "../../lib/transactions/listing-checklist-template.ts";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "../../lib/transactions/close-acknowledgement.ts";
import { sampleChecklistClosingPdfs } from "./buyer-packet-documents.mjs";

export function seedBrokerAttentionBundles(base, day, stamp) {
  const cases = [
    {
      slug: "courtyard", address: "Sample Courtyard House", side: "buyer", agent: SAMPLE_AGENT_ID, stage: "due_diligence", closing: 24,
      deadlines: [["inspection", "Inspection response", -4], ["title", "Title document delivery", -1], ["other", "Confirm utility access", 0]],
    },
    {
      slug: "palm", address: "Sample Palm Terrace", side: "listing", agent: SAMPLE_COLLEAGUE_ID, stage: "closing_prep", closing: 3,
      deadlines: [["financing", "Financing confirmation", -2]], incomplete: ["listing.final-file", "listing.closing-details"],
    },
    {
      slug: "harbor", address: "Sample Harbor Purchase", side: "buyer", agent: MOCK_AGENT_ID, stage: "closing_prep", closing: 1,
      deadlines: [], returned: true,
    },
    {
      slug: "riverwalk", address: "Sample Riverwalk Listing", side: "listing", agent: SAMPLE_AGENT_ID, stage: "financing", closing: 6,
      deadlines: [], incomplete: ["listing.contingencies", "listing.final-file"],
    },
  ];
  return cases.map((seed, index) => {
    const key = (prefix, offset = 0) => `${prefix}000000-0000-4000-8000-${String(12000 + index * 100 + offset).padStart(12, "0")}`;
    const id = key("88"), updatedAt = stamp(-1), createdAt = stamp(-32);
    const template = seed.side === "buyer" ? BUYER_CHECKLIST_STARTER : LISTING_CHECKLIST_STARTER;
    const itemKey = `${seed.side}.final-file`;
    const evidence = seed.returned ? sampleChecklistClosingPdfs(seed.side)[0] : undefined;
    const evidenceBytes = evidence ? new TextEncoder().encode(evidence.text) : undefined;
    const evidenceId = key("94"), bytes = evidenceBytes?.length ?? 0;
    const checklist = template.items.map((item, sortOrder) => {
      const itemId = key("92", sortOrder);
      const attachment = item.templateKey === itemKey && evidence ? { id: evidenceId, itemId, documentId: evidenceId,
        filename: evidence.filename, contentType: "application/pdf", sizeBytes: bytes, createdAt: stamp(-4), updatedAt } : null;
      const complete = seed.incomplete ? !seed.incomplete.includes(item.templateKey) : seed.returned || item.stage === "opportunity" || item.stage === "offer" || item.stage === "under_contract";
      return { ...item, id: itemId, transactionId: id, sortOrder, createdAt, updatedAt, completedAt: complete ? stamp(-3) : null,
        completedByUserId: complete ? seed.agent : null, attachments: attachment ? [attachment] : [], attachmentRequired: Boolean(attachment) || item.attachmentRequired };
    });
    const evidenceItem = checklist.find(item => item.templateKey === itemKey);
    const review = {
      id: key("95"), submittedAt: stamp(-2), submittedByName: "Mock Agent", submissionNote: "Closing packet submitted.", actualClosingDate: day(-2),
      acknowledgementVersion: CLOSE_ACKNOWLEDGEMENT_VERSION, acknowledgedAt: stamp(-2), status: "returned", decidedAt: updatedAt,
      decidedByName: "Sample Broker", reason: "Please add the seller credit to the settlement statement and resubmit.", fileRevision: updatedAt,
      documentVersionIds: [evidenceId], returnedDocumentIds: [evidenceId],
    };
    return {
      alias: `sample-attention-${seed.slug}`,
      row: { ...base.row, id, stage: seed.stage, side: seed.side, addressLine1: seed.address, listingKey: null, mlsNumber: null,
        agentUserId: seed.agent, createdByUserId: seed.agent, updatedByUserId: seed.agent, closingDate: day(seed.closing),
        closingReviewRequired: true, checklistTemplateVersion: `${seed.side}-attention-sample`, createdAt, updatedAt, notes: "" },
      parties: [{ ...base.parties[0], id: key("89"), transactionId: id, role: seed.side === "buyer" ? "buyer" : "seller", displayName: "Sample Client", contactId: null }],
      deadlines: seed.deadlines.map(([kind, label, offset], order) => ({ id: key("90", order), transactionId: id, kind,
        label, dueDate: day(offset), completedAt: null, removedAt: null, note: "", sortOrder: order, createdAt, updatedAt })),
      checklist,
      history: [],
      ...(evidence && evidenceItem ? {
        closingReviewRounds: [review],
        closingDocuments: [{ id: evidenceId, title: "Closing statement", checklistItemId: evidenceItem.id, checklistItemLabel: evidenceItem.label,
          versions: [{ id: evidenceId, versionNumber: 1, filename: evidence.filename, contentType: "application/pdf", sizeBytes: bytes,
            uploadedAt: stamp(-4), uploadedByName: "Mock Agent", bytes: evidenceBytes }] }],
      } : {}),
    };
  });
}
