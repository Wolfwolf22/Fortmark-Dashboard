/** Shared queue ordering and wording for timed actions and calendar deadlines. */
import type { AttentionCounts, AttentionItem, AttentionMetrics } from "./types.ts";
import type { NextAction } from "../contacts/next-action.ts";
import { NEXT_ACTION_KIND_LABELS, nextActionStatus } from "../contacts/next-action.ts";

export function attentionIsOverdue(item: Pick<AttentionItem, "daysAway" | "overdue">): boolean {
  return item.overdue ?? item.daysAway < 0;
}

/** Overdue and due-soon totals, by the same rule each row is labelled with. */
export function countAttention(items: Pick<AttentionItem, "daysAway" | "overdue">[], soonDays: number): AttentionCounts {
  let overdue = 0, soon = 0;
  for (const item of items) {
    if (attentionIsOverdue(item)) overdue += 1;
    else if (item.daysAway <= soonDays) soon += 1;
  }
  return { total: items.length, overdue, soon };
}

/** Every item in the queue, listed or not. */
export function attentionTotal(data: Pick<AttentionMetrics, "items" | "totalCount">): number {
  return Math.max(data.totalCount ?? 0, data.items.length);
}

const SOURCE_NAMES = { transactions: "Transaction deadlines", contacts: "Contact follow-ups" } as const;

/**
 * What the queue is missing, as a sentence, or null when it is whole.
 *
 * A domain that is switched off is a deployment choice and leaves nothing out.
 * One that failed, or could not identify the caller, left its rows out — and
 * "nothing needs attention" over a list with a hole in it is a guess.
 */
export function attentionGapNotice(data: Pick<AttentionMetrics, "sources">): string | null {
  const sources = data.sources;
  if (!sources) return null;
  const missing = (Object.keys(SOURCE_NAMES) as (keyof typeof SOURCE_NAMES)[])
    .filter((key) => sources[key] !== "available" && sources[key] !== "not_configured")
    .map((key) => SOURCE_NAMES[key]);
  if (missing.length === 0) return null;
  return `${missing.join(" and ")} could not be loaded, so this list may be incomplete. Refresh to retry.`;
}

export function compareAttention(a: AttentionItem, b: AttentionItem): number {
  return Number(attentionIsOverdue(b)) - Number(attentionIsOverdue(a))
    || a.daysAway - b.daysAway
    || (a.dueAt ?? `${a.dueDate}T23:59:59.999Z`).localeCompare(b.dueAt ?? `${b.dueDate}T23:59:59.999Z`)
    || a.subject.localeCompare(b.subject)
    || a.id.localeCompare(b.id);
}

export function nextActionAttentionFields(action: NextAction, now: Date): Pick<AttentionItem, "label" | "actionKind" | "purpose" | "assigneeName" | "dueAt" | "overdue"> {
  return {
    label: NEXT_ACTION_KIND_LABELS[action.kind], actionKind: action.kind,
    purpose: action.purpose, dueAt: action.dueAt,
    assigneeName: action.assigneeName ?? "Unnamed team member",
    overdue: nextActionStatus(action, now).state === "overdue",
  };
}

export function attentionHint(item: Pick<AttentionItem, "daysAway" | "overdue">): string {
  if (attentionIsOverdue(item) && item.daysAway === 0) return "overdue today";
  if (item.daysAway < 0) return item.daysAway === -1 ? "1 day overdue" : `${Math.abs(item.daysAway)} days overdue`;
  if (item.daysAway === 0) return "due today";
  return item.daysAway === 1 ? "due tomorrow" : `due in ${item.daysAway}d`;
}
