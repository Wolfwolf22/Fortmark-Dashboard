import { z } from "zod";
export const CLOSE_ACKNOWLEDGEMENT_VERSION = "fortmark-close-v1";
/**
 * The placeholder version recorded before the current wording. Closing reviews
 * submitted under it stay valid, and history that names it is left as written;
 * no new acknowledgement can be recorded with it.
 */
export const LEGACY_CLOSE_ACKNOWLEDGEMENT_VERSION = "fortmark-close-mock-v1";
export const RECORDED_CLOSE_ACKNOWLEDGEMENT_VERSIONS = [CLOSE_ACKNOWLEDGEMENT_VERSION, LEGACY_CLOSE_ACKNOWLEDGEMENT_VERSION] as const;
export function isRecordedCloseAcknowledgementVersion(version: string | null | undefined): boolean {
  return (RECORDED_CLOSE_ACKNOWLEDGEMENT_VERSIONS as readonly string[]).includes(version ?? "");
}
export const CLOSE_ACKNOWLEDGEMENT_TEXT = [
  "Review this file before you close it.",
  "This acknowledgement records your review of this transaction file. It is not a legal agreement, a brokerage compliance certification, or a substitute for the documents and approvals your brokerage requires.",
  "Review the saved client and property information, closing details, required checklist items and any required files before continuing. Completing this screen does not validate the contents of an uploaded document.",
  "Closing records the file as Closed and updates the dashboard using the actual closing date. A closed file becomes read-only. Reopening requires a request reviewed by an administrator.",
  "Select the confirmation below only after you have reviewed the saved file. Your confirmation records this acknowledgement version and the time of the action.",
] as const;
export const CLOSE_ACKNOWLEDGEMENT_STATEMENT = "I confirm this transaction has closed and its file is complete and accurate to the best of my knowledge.";
export const closeAcknowledgementSchema = z.object({ version: z.literal(CLOSE_ACKNOWLEDGEMENT_VERSION), reviewedToEnd: z.literal(true), acknowledged: z.literal(true) }).strict();
export type CloseAcknowledgement = z.infer<typeof closeAcknowledgementSchema>;
