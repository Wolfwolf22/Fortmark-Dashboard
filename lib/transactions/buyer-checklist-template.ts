import { checklistStarterItem as starterItem, type ChecklistTemplate } from "./checklist-template.ts";

export const BUYER_CHECKLIST_STARTER: ChecklistTemplate = {
  version: 1,
  publishedAt: null,
  requiresBrokerReview: true,
  items: [
    starterItem("buyer.engagement", "opportunity", "Record the buyer’s representation agreement", "Review the parties, scope, dates and agreed terms. Record where the executed agreement is kept."),
    starterItem("buyer.search", "opportunity", "Confirm purchase criteria and funding plan", "Confirm the buyer’s property criteria, budget and whether the purchase is financed or cash."),
    starterItem("buyer.offer-terms", "offer", "Review the offer terms with the buyer", "Record the property, price, contingencies, deposit and any material addenda the buyer reviewed."),
    starterItem("buyer.offer-decision", "offer", "Record instructions and offer outcome", "Record the buyer’s decision and any relevant counteroffer, acceptance or other outcome."),
    starterItem("buyer.agreement", "under_contract", "Retain the executed purchase agreement", "Review the complete agreement and relevant signatures, addenda and effective dates."),
    starterItem("buyer.deadlines", "under_contract", "Confirm deposit and contract deadlines", "Record the escrow arrangements, contract milestones and people responsible for the next actions."),
    starterItem("buyer.diligence", "due_diligence", "Review inspections, disclosures and title updates", "Record applicable inspection and disclosure findings, title updates and other property checks with the buyer."),
    starterItem("buyer.diligence-outcome", "due_diligence", "Record contingency and repair decisions", "Record the buyer’s instructions, any signed amendments, unresolved items and related follow-up."),
    starterItem("buyer.funding", "financing", "Confirm funding and appraisal status", "For financing, review lender and appraisal updates as applicable. For cash, review proof of funds and confirm funds are available."),
    starterItem("buyer.funding-contingencies", "financing", "Record remaining funding and contingency actions", "Record applicable financing, appraisal or cash-funding conditions and how outstanding items were resolved."),
    starterItem("buyer.final-file", "closing_prep", "Review the closing file and settlement documents", "Check the saved file and applicable closing documents, including the closing disclosure or settlement statement when provided."),
    starterItem("buyer.handoff", "closing_prep", "Confirm final walkthrough and handoff", "Record the walkthrough outcome, closing arrangements and instructions for possession or key handoff."),
  ],
};
