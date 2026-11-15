import { z } from "zod";
import { ACTIVE_STAGES, type ActiveStage } from "./stages.ts";

export const MAX_LISTING_CHECKLIST_ITEMS = 24;
export const MAX_LISTING_CHECKLIST_LABEL = 160;
export const MAX_LISTING_CHECKLIST_HELP = 400;

const listingChecklistItemSchema = z.object({
  templateKey: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/),
  label: z.string().trim().min(1).max(MAX_LISTING_CHECKLIST_LABEL).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)),
  helpText: z.string().trim().max(MAX_LISTING_CHECKLIST_HELP).refine(value => !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value.replace(/\r\n/g, "\n"))).transform(value => value.replace(/\r\n/g, "\n")),
  stage: z.enum(ACTIVE_STAGES),
  required: z.boolean(),
  attachmentRequired: z.boolean(),
}).strict();

export const publishListingChecklistSchema = z.object({
  requestId: z.string().uuid(),
  expectedVersion: z.number().int().min(1).max(2_147_483_646).nullable(),
  requiresBrokerReview: z.boolean(),
  items: z.array(listingChecklistItemSchema).min(ACTIVE_STAGES.length).max(MAX_LISTING_CHECKLIST_ITEMS),
}).strict().superRefine(({ items }, ctx) => {
  if (new Set(items.map(item => item.templateKey)).size !== items.length) {
    ctx.addIssue({ code: "custom", path: ["items"], message: "Each checklist item needs a unique key." });
  }
  if (ACTIVE_STAGES.some(stage => !items.some(item => item.stage === stage))) {
    ctx.addIssue({ code: "custom", path: ["items"], message: "Add at least one item to each stage." });
  }
});

export type ListingChecklistTemplateItem = z.infer<typeof listingChecklistItemSchema>;
export type PublishListingChecklistInput = z.infer<typeof publishListingChecklistSchema>;
export type ListingChecklistTemplate = {
  version: number | null;
  publishedAt: string | null;
  requiresBrokerReview: boolean;
  items: ListingChecklistTemplateItem[];
};

function starterItem(templateKey: string, stage: ActiveStage, label: string, helpText: string): ListingChecklistTemplateItem {
  return { templateKey, stage, label, helpText, required: true, attachmentRequired: false };
}

export const LISTING_CHECKLIST_STARTER: ListingChecklistTemplate = {
  version: null,
  publishedAt: null,
  requiresBrokerReview: false,
  items: [
    starterItem("listing.engagement", "opportunity", "Record the seller’s listing engagement", "Review the client’s authority to sell, the scope of representation and the listing dates."),
    starterItem("listing.property", "opportunity", "Verify the property and listing details", "Check address, MLS information, asking price and seller instructions before publishing."),
    starterItem("listing.offer-terms", "offer", "Record the reviewed offer and counters", "Keep the offer terms and any applicable counteroffers with the seller’s transaction."),
    starterItem("listing.offer-decision", "offer", "Record the seller’s decision", "Confirm the seller’s instructions and note how the offer was accepted, rejected or countered."),
    starterItem("listing.agreement", "under_contract", "Retain the executed purchase agreement", "Review the complete agreement, including relevant signatures, addenda and effective dates."),
    starterItem("listing.deadlines", "under_contract", "Confirm contract deadlines and assignments", "Record the dates and people responsible for the next actions."),
    starterItem("listing.disclosures", "due_diligence", "Review disclosures and inspection updates", "Record applicable disclosures, inspection findings and any requests or responses."),
    starterItem("listing.diligence-outcome", "due_diligence", "Record the due diligence outcome", "Capture the seller’s instructions and any amendments, unresolved issues or follow-up."),
    starterItem("listing.funding", "financing", "Confirm the buyer’s funding update", "Record the information received about funding, appraisal or cash to close, as applicable."),
    starterItem("listing.contingencies", "financing", "Record outstanding contingency decisions", "Confirm which contingencies remain and document the steps needed before closing."),
    starterItem("listing.final-file", "closing_prep", "Review the closing file and supporting documents", "Check the saved documents, including the settlement statement or other closing evidence your brokerage requires."),
    starterItem("listing.closing-details", "closing_prep", "Confirm closing and handoff arrangements", "Review the closing schedule, possession details and seller instructions."),
  ],
};
