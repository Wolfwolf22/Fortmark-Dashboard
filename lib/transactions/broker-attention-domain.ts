import type { TransactionSide } from "../data/types.ts";
import { calendarDayKey } from "./calendar-days.ts";
import type { ActiveStage } from "./stages.ts";

export const BROKER_ATTENTION_CLOSING_WINDOW_DAYS = 7;
export const BROKER_ATTENTION_LIMIT_PER_KIND = 100;

interface BrokerAttentionTarget {
  id: string;
  transactionId: string;
  agentId: string;
  agentName: string;
  address: string;
  side: Exclude<TransactionSide, "gc">;
  stage: ActiveStage;
}

export type BrokerAttentionItem = BrokerAttentionTarget & (
  | { kind: "overdue_deadline"; label: string; dueDate: string }
  | { kind: "incomplete_checklist"; label: string; missingCount: number; missingStageCount: number; closingDate: string | null }
  | { kind: "returned_file"; returnedAt: string }
);

export interface BrokerAttention {
  today: string;
  closingWindowDays: number;
  items: BrokerAttentionItem[];
  hasMore: boolean;
}

export function brokerAttentionWindow(now = new Date()) {
  const today = calendarDayKey(now);
  // Add calendar dates from a UTC anchor so the window stays seven dates across DST.
  const through = new Date(`${today}T00:00:00.000Z`);
  through.setUTCDate(through.getUTCDate() + BROKER_ATTENTION_CLOSING_WINDOW_DAYS);
  return { today, closingThrough: through.toISOString().slice(0, 10) };
}
