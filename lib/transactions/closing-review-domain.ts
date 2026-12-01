import { z } from "zod";
import { calendarDayKey, isValidCalendarDay } from "./calendar-days.ts";
import { closeAcknowledgementSchema, isRecordedCloseAcknowledgementVersion } from "./close-acknowledgement.ts";
import type { TransactionSide } from "../data/types.ts";
import type { TransactionStage } from "./stages.ts";
import { MAX_CLOSING_DOCUMENTS } from "./document-center-domain.ts";
import { MAX_CHECKLIST_ITEM_ATTACHMENTS } from "./attachment-domain.ts";
import { MAX_CHECKLIST_TEMPLATE_ITEMS } from "./checklist-template.ts";

const MAX_REVIEW_DOCUMENTS = MAX_CLOSING_DOCUMENTS + MAX_CHECKLIST_ITEM_ATTACHMENTS * MAX_CHECKLIST_TEMPLATE_ITEMS;
const note = z.string().trim().max(2000).refine(value => !value.includes("\u0000"));
const returnReason = z.string().trim().min(1).pipe(note);
const actualClosingDate = z.string().refine(isValidCalendarDay, "Enter a valid actual closing date.");
const attempt = { requestId: z.string().uuid(), expectedUpdatedAt: z.string().datetime({ offset: true }) };
export const closingReviewMutationSchema = z.discriminatedUnion("action", [
  z.object({ ...attempt, action: z.literal("submit"), actualClosingDate, note: note.optional(), closeAcknowledgement: closeAcknowledgementSchema }).strict(),
  z.object({ ...attempt, action: z.literal("return"), reviewId: z.string().uuid(), reason: returnReason, documentVersionIds: z.array(z.string().uuid()).max(MAX_REVIEW_DOCUMENTS).refine(ids => new Set(ids).size === ids.length).optional() }).strict(),
  z.object({ ...attempt, action: z.literal("approve"), reviewId: z.string().uuid(), actualClosingDate, reason: note.optional() }).strict(),
]);
export type ClosingReviewMutation = z.infer<typeof closingReviewMutationSchema>;

export function isActualClosingDate(day: string, now = new Date()): boolean {
  return isValidCalendarDay(day) && day <= calendarDayKey(now);
}

export const CLOSING_REVIEW_SIDES = ["listing", "buyer"] as const;

export function isClosingReviewSide(side: TransactionSide): side is (typeof CLOSING_REVIEW_SIDES)[number] {
  return CLOSING_REVIEW_SIDES.some(eligibleSide => eligibleSide === side);
}

export function canReviewTransactionClosings(role: string | null | undefined): boolean {
  const normalized = role?.toLowerCase();
  return normalized === "admin" || normalized === "broker";
}
export type ClosingReviewRoundStatus = "pending" | "returned" | "approved";
export type ClosingReviewStatus = "not_submitted" | ClosingReviewRoundStatus | "needs_resubmission";

export interface ClosingReviewRound {
  id: string;
  submittedAt: string;
  submittedByName: string;
  submissionNote: string;
  actualClosingDate: string | null;
  acknowledgementVersion?: string | null;
  acknowledgedAt?: string | null;
  status: ClosingReviewRoundStatus;
  decidedAt: string | null;
  decidedByName: string | null;
  reason: string | null;
}
export interface ClosingReview {
  required: boolean;
  status: ClosingReviewStatus;
  canSubmit: boolean;
  canDecide: boolean;
  rounds: ClosingReviewRound[];
}

/** A pending submission is tied to acknowledged, saved file contents. A broker approval closes the file. */
export function closingReviewStatus(round: { status: ClosingReviewRoundStatus; fileRevision: string; actualClosingDate?: string | null; acknowledgementVersion?: string | null; acknowledgedAt?: string | null } | null | undefined, stage: TransactionStage, fileRevision: string): ClosingReviewStatus {
  if (!round) return "not_submitted";
  if (round.status === "returned" || stage === "closed" && round.status === "approved") return round.status;
  return round.status === "pending" && stage === "closing_prep" && Date.parse(round.fileRevision) === Date.parse(fileRevision)
    && Boolean(round.actualClosingDate && isValidCalendarDay(round.actualClosingDate))
    && isRecordedCloseAcknowledgementVersion(round.acknowledgementVersion) && Boolean(round.acknowledgedAt && Number.isFinite(Date.parse(round.acknowledgedAt)))
    ? "pending" : "needs_resubmission";
}

export interface BrokerReviewQueueItem {
  id: string;
  kind: "closing" | "reopen";
  transactionId: string;
  side: TransactionSide;
  address: string;
  agentName: string;
  submittedAt: string;
}
export interface BrokerReviewFollowUp {
  transactionId: string;
  address: string;
  status: "pending" | "returned" | "needs_resubmission";
}
export interface BrokerReviewQueue {
  items: BrokerReviewQueueItem[];
  mine: BrokerReviewFollowUp[];
}
