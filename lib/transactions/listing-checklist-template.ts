import { checklistStarterItem as starterItem, type ChecklistTemplate } from "./checklist-template.ts";

export {
  MAX_CHECKLIST_TEMPLATE_HELP as MAX_LISTING_CHECKLIST_HELP,
  MAX_CHECKLIST_TEMPLATE_ITEMS as MAX_LISTING_CHECKLIST_ITEMS,
  MAX_CHECKLIST_TEMPLATE_LABEL as MAX_LISTING_CHECKLIST_LABEL,
  publishChecklistTemplateSchema as publishListingChecklistSchema,
  type ChecklistTemplate as ListingChecklistTemplate,
  type ChecklistTemplateItem as ListingChecklistTemplateItem,
  type PublishChecklistTemplateInput as PublishListingChecklistInput,
} from "./checklist-template.ts";

export const LISTING_CHECKLIST_STARTER: ChecklistTemplate = {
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
