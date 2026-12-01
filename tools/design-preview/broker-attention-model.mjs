import { BROKER_ATTENTION_CLOSING_WINDOW_DAYS, BROKER_ATTENTION_LIMIT_PER_KIND, brokerAttentionWindow } from "../../lib/transactions/broker-attention-domain.ts";
import { checklistBlockers, checklistMissingStages } from "../../lib/transactions/checklist-domain.ts";
import { canReviewTransactionClosings, isClosingReviewSide } from "../../lib/transactions/closing-review-domain.ts";
import { isActiveStage, stageIndex } from "../../lib/transactions/stages.ts";
import { SAMPLE_ACTOR } from "./sample-session.mjs";
import { previewTransactionPublicId } from "./transaction-fixtures.mjs";
import { PreviewTransactionError, previewAgentName, readPreviewTransactionBundles } from "./transaction-model.mjs";

const order = (left, right) => left.address.localeCompare(right.address) || left.id.localeCompare(right.id);

export function readPreviewBrokerAttention(now = new Date()) {
  if (!canReviewTransactionClosings(SAMPLE_ACTOR.role)) throw new PreviewTransactionError("forbidden", 403);
  const { today, closingThrough } = brokerAttentionWindow(now);
  const deadlines = [], checklists = [], returns = [];
  for (const { row, deadlines: savedDeadlines, checklist, closingReviewRounds } of readPreviewTransactionBundles()) {
    if (!isActiveStage(row.stage) || row.side === "gc") continue;
    const file = {
      agentId: row.agentUserId, agentName: previewAgentName(row.agentUserId), transactionId: previewTransactionPublicId(row.id),
      address: [row.addressLine1, row.addressLine2, row.city].filter(Boolean).join(", "), side: row.side, stage: row.stage,
    };
    for (const deadline of savedDeadlines) {
      if (deadline.removedAt || deadline.completedAt || deadline.dueDate >= today) continue;
      deadlines.push({ ...file, kind: "overdue_deadline", id: deadline.id, label: deadline.label, dueDate: deadline.dueDate });
    }
    if (row.stage === "closing_prep" || row.closingDate && row.closingDate <= closingThrough) {
      const evidence = checklist.map(item => ({ ...item, attachments: (item.attachments ?? []).filter(attachment => !attachment.removedAt) }));
      const blockers = checklistBlockers(evidence, row.stage, "closed").sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
      const missingStages = checklistMissingStages(evidence, row.stage, "closed");
      if (blockers.length || missingStages.length) checklists.push({ ...file, kind: "incomplete_checklist", id: blockers[0]?.id ?? file.transactionId,
        label: blockers[0]?.label ?? "Checklist stage records are missing", missingCount: blockers.length, missingStageCount: missingStages.length,
        closingDate: row.closingDate ?? null });
    }
    const round = closingReviewRounds?.[0];
    if (row.closingReviewRequired && isClosingReviewSide(row.side) && round?.status === "returned" && round.decidedAt) {
      returns.push({ ...file, kind: "returned_file", id: round.id, returnedAt: round.decidedAt });
    }
  }
  deadlines.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || order(a, b));
  checklists.sort((a, b) => (a.closingDate ?? "9999").localeCompare(b.closingDate ?? "9999") || order(a, b));
  returns.sort((a, b) => a.returnedAt.localeCompare(b.returnedAt) || order(a, b));
  const categories = [deadlines, checklists, returns];
  return { today, closingWindowDays: BROKER_ATTENTION_CLOSING_WINDOW_DAYS,
    items: categories.flatMap(items => items.slice(0, BROKER_ATTENTION_LIMIT_PER_KIND)),
    hasMore: categories.some(items => items.length > BROKER_ATTENTION_LIMIT_PER_KIND) };
}
