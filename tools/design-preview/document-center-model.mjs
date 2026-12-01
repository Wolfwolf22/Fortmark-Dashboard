import { isClosingReviewSide } from "../../lib/transactions/closing-review-domain.ts";
import { isTerminalStage } from "../../lib/transactions/stages.ts";
import { SAMPLE_ACTOR } from "./sample-session.mjs";

export function canPreviewDocumentUpload(bundle, status) {
  return isClosingReviewSide(bundle.row.side) && !isTerminalStage(bundle.row.stage) &&
    !bundle.row.deletedAt && SAMPLE_ACTOR.role !== "member" && status !== "pending";
}

export function previewClosingDocumentSnapshot(bundle) {
  return activePreviewClosingDocuments(bundle).map(document => document.versions[0].id);
}

export function activePreviewClosingDocuments(bundle) {
  return (bundle.closingDocuments ?? []).filter(document => !document.detachedAt);
}

export function previewReturnedClosingDocuments(bundle) {
  const returned = new Set(bundle.closingReviewRounds?.[0]?.returnedDocumentIds);
  return (bundle.closingDocuments ?? []).filter(document => document.versions.some(version => returned.has(version.id)));
}

export function previewClosingDocumentsNeedReplacement(bundle) {
  const returned = new Set(bundle.closingReviewRounds?.[0]?.returnedDocumentIds);
  return previewReturnedClosingDocuments(bundle).some(document => document.detachedAt || returned.has(document.versions[0].id));
}

export function projectPreviewDocumentCenter(bundle, status, interactive) {
  const latest = bundle.closingReviewRounds?.[0];
  const unresolvedReturns = previewClosingDocumentSnapshot(bundle).filter(id => latest?.returnedDocumentIds?.includes(id));
  return {
    updatedAt: bundle.row.updatedAt,
    canUpload: interactive && canPreviewDocumentUpload(bundle, status),
    unresolvedReturns,
    documents: activePreviewClosingDocuments(bundle).map(document => ({
      id: document.id,
      title: document.title,
      ...(document.checklistItemId ? { checklistItemId: document.checklistItemId, checklistItemLabel: document.checklistItemLabel } : {}),
      versions: document.versions.map(({ bytes, sha256, ...version }, index) => {
        const returned = bundle.closingReviewRounds?.find(round => round.returnedDocumentIds?.includes(version.id));
        const reviewed = latest?.documentVersionIds?.includes(version.id) ? latest : undefined;
        const accepted = reviewed?.status === "approved";
        const submitted = reviewed?.status === "pending" && status === "pending";
        return { ...version, status: accepted ? "accepted" : submitted ? "submitted" : returned ? "returned" : index ? "superseded" : "draft",
          returnReason: returned?.reason ?? null, reviewId: reviewed?.id ?? returned?.id ?? null };
      }),
    })),
  };
}
