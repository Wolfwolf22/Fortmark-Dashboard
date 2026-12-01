import "server-only";
import { and, inArray, ne, sql } from "drizzle-orm";
import { professionalProfiles, transactionChecklistItems, transactionClosingReviews, transactionDeadlines, transactions } from "../db/schema.ts";
import { BROKER_ATTENTION_CLOSING_WINDOW_DAYS, BROKER_ATTENTION_LIMIT_PER_KIND, brokerAttentionWindow, type BrokerAttention, type BrokerAttentionItem } from "./broker-attention-domain.ts";
import { checklistRequiredStages } from "./checklist-domain.ts";
import { canReviewTransactionClosings, CLOSING_REVIEW_SIDES } from "./closing-review-domain.ts";
import { transactionActorGuard, unsatisfiedChecklistItemSql, visibleTo, type ServiceResult, type TransactionContext } from "./service.ts";
import { ACTIVE_STAGES } from "./stages.ts";

type AttentionRows = {
  authorized: boolean;
  overdue: Extract<BrokerAttentionItem, { kind: "overdue_deadline" }>[];
  checklists: Extract<BrokerAttentionItem, { kind: "incomplete_checklist" }>[];
  returned: Extract<BrokerAttentionItem, { kind: "returned_file" }>[];
};

const target = sql`t.transaction_id as "transactionId", t.agent_id as "agentId",
  t.agent_name as "agentName", t.address, t.side, t.stage`;

/** One statement keeps all categories and the role check on the same read snapshot. */
export async function getBrokerAttention(ctx: TransactionContext, now = new Date()): Promise<ServiceResult<BrokerAttention>> {
  if (!canReviewTransactionClosings(ctx.actor.role)) return { ok: false, reason: "forbidden" };
  const { today, closingThrough } = brokerAttentionWindow(now);
  const stages = checklistRequiredStages("closing_prep", "closed");
  const limit = BROKER_ATTENTION_LIMIT_PER_KIND + 1;
  const authorized = transactionActorGuard(ctx.actor);
  const scope = and(visibleTo(ctx.actor), authorized, inArray(transactions.stage, ACTIVE_STAGES), ne(transactions.side, "gc"));
  const reviewSides = sql.join(CLOSING_REVIEW_SIDES.map(side => sql`${side}`), sql`, `);
  const result = await ctx.db.execute<AttentionRows>(sql`
    with scoped_transactions as not materialized (
      select ${transactions.id} as transaction_id, ${transactions.agentUserId} as agent_id,
        coalesce(nullif(btrim(${professionalProfiles.preferredDisplayName}), ''),
          nullif(btrim(concat_ws(' ', ${professionalProfiles.legalFirstName}, ${professionalProfiles.legalLastName})), ''),
          'Assigned agent') as agent_name,
        concat_ws(', ', nullif(btrim(${transactions.addressLine1}), ''), nullif(btrim(${transactions.addressLine2}), ''),
          nullif(btrim(${transactions.city}), '')) as address,
        ${transactions.stage} as stage, ${transactions.side} as side,
        ${transactions.closingDate} as closing_date, ${transactions.closingReviewRequired} as closing_review_required
      from ${transactions}
      left join ${professionalProfiles} on ${professionalProfiles.userId} = ${transactions.agentUserId}
      where ${scope}
    ), overdue as (
      select 'overdue_deadline' as kind, ${target}, d.id, d.label, d.due_date::text as "dueDate"
      from ${transactionDeadlines} d
      join scoped_transactions t on t.transaction_id = d.transaction_id
      where d.due_date < ${today}::date and d.completed_at is null and d.removed_at is null
      order by d.due_date, d.id
      limit ${limit}
    ), checklists as (
      select 'incomplete_checklist' as kind, ${target},
        coalesce(checklist.first_id, t.transaction_id) as id,
        coalesce(checklist.first_label, 'Checklist stage records are missing') as label,
        checklist.incomplete_count as "missingCount",
        checklist.missing_stage_count as "missingStageCount", t.closing_date::text as "closingDate"
      from scoped_transactions t
      cross join lateral (
        select
          (array_agg(item.id order by item.stage, item.sort_order, item.id) filter (where item.incomplete))[1] as first_id,
          (array_agg(item.label order by item.stage, item.sort_order, item.id) filter (where item.incomplete))[1] as first_label,
          count(*) filter (where item.incomplete)::int as incomplete_count,
          ${stages.length}::int - count(distinct item.stage)::int as missing_stage_count
        from (
          select ${transactionChecklistItems.id}, ${transactionChecklistItems.label}, ${transactionChecklistItems.stage},
            ${transactionChecklistItems.sortOrder}, (${unsatisfiedChecklistItemSql()}) as incomplete
          from ${transactionChecklistItems}
          where ${transactionChecklistItems.transactionId} = t.transaction_id
            and ${inArray(transactionChecklistItems.stage, stages)}
        ) item
      ) checklist
      where (t.stage = 'closing_prep' or t.closing_date <= ${closingThrough}::date)
        and (checklist.incomplete_count > 0 or checklist.missing_stage_count > 0)
      order by t.closing_date nulls last, t.transaction_id
      limit ${limit}
    ), returned as (
      select 'returned_file' as kind, ${target}, review.id,
        to_char(review.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "returnedAt"
      from scoped_transactions t
      join lateral (
        select ${transactionClosingReviews.id}, ${transactionClosingReviews.status}, ${transactionClosingReviews.decidedAt}
        from ${transactionClosingReviews}
        where ${transactionClosingReviews.transactionId} = t.transaction_id
        order by ${transactionClosingReviews.fileRevision} desc
        limit 1
      ) review on true
      where t.closing_review_required and t.side in (${reviewSides}) and review.status = 'returned'
      order by review.decided_at, review.id
      limit ${limit}
    )
    select ${authorized} as authorized,
      coalesce((select jsonb_agg(to_jsonb(overdue) order by "dueDate", id) from overdue), '[]'::jsonb) as overdue,
      coalesce((select jsonb_agg(to_jsonb(checklists) order by "closingDate" nulls last, "transactionId") from checklists), '[]'::jsonb) as checklists,
      coalesce((select jsonb_agg(to_jsonb(returned) order by "returnedAt", id) from returned), '[]'::jsonb) as returned
  `);
  const row = result.rows[0];
  if (!row?.authorized) return { ok: false, reason: "forbidden" };
  const categories: BrokerAttentionItem[][] = [row.overdue, row.checklists, row.returned];
  return {
    ok: true,
    value: {
      today,
      closingWindowDays: BROKER_ATTENTION_CLOSING_WINDOW_DAYS,
      items: categories.flatMap(items => items.slice(0, BROKER_ATTENTION_LIMIT_PER_KIND)),
      hasMore: categories.some(items => items.length >= limit),
    },
  };
}
