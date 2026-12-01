import "server-only";

/**
 * Contact aggregates.
 *
 * Same discipline as the transaction aggregates: the visibility predicate and
 * the stage sets are imported, never restated, so a count can never include a
 * row the caller could not have opened and "active client" can never mean two
 * things on two screens.
 *
 * Follow-up duty is a stored intention — `next_follow_up_at` — not a guess
 * derived from silence. "Nobody has called this person in a fortnight" is a
 * different, defensible metric, and when the brokerage decides it wants that
 * rule it gets its own name rather than being smuggled in here.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { contactActivities, contacts } from "../db/schema.ts";
import type { Actor } from "../auth/actor.ts";
import { agentNames, visibleTo } from "./service.ts";
import { contactNextAction, displayName } from "./domain.ts";
import { effectiveFollowUpStatus, followUpDueBy } from "./follow-up.ts";
import { nextActionAttentionFields } from "../metrics/attention.ts";
import { businessDayStart } from "../metrics/business-day.ts";
import {
  ACTIVE_CLIENT_STAGES,
  ALL_CONTACT_STAGES,
  LIFECYCLE_STAGES,
  OPEN_PIPELINE_STAGES,
  type ContactStage,
} from "./stages.ts";
import type { ActivityItem, AttentionItem, ContactMetrics } from "../metrics/types.ts";
import type { LeadSource } from "../data/types.ts";
import { monthWindow, toInt } from "../metrics/window.ts";

export interface Ctx {
  actor: Actor;
  db: Db;
}

const ACTIVE_CLIENTS = ACTIVE_CLIENT_STAGES as readonly ContactStage[] as ContactStage[];
const OPEN_PIPELINE = OPEN_PIPELINE_STAGES as readonly ContactStage[] as ContactStage[];

/**
 * The instant the current reporting month began: midnight in the business
 * timezone on its first day, so "new this month" turns over with the same
 * month the deal figures use rather than at 7 or 8 PM Eastern the night before.
 */
function monthStartInstant(now: Date): Date {
  return businessDayStart(monthWindow(now).start);
}

/**
 * The stage predicates use `${inArray(...)}` rather than `= any(${...})` for
 * the reason documented in `lib/transactions/metrics.ts`: `stage` is a
 * Postgres enum, an interpolated array binds as `text[]`, and the comparison
 * is rejected outright — taking the whole aggregate down with it.
 */
export async function contactMetrics(ctx: Ctx, now: Date): Promise<ContactMetrics> {
  const monthStart = monthStartInstant(now);
  const dueBy = followUpDueBy(now);

  const [agg, byStage, bySource] = await Promise.all([
    ctx.db
      .select({
        activeClients: sql<number>`count(*) filter (where ${inArray(contacts.stage, ACTIVE_CLIENTS as ContactStage[])})`,
        newThisMonth: sql<number>`count(*) filter (where ${contacts.createdAt} >= ${monthStart})`,
        followUpsDue: sql<number>`count(*) filter (where ${contacts.nextFollowUpAt} is not null and ${contacts.nextFollowUpAt} <= ${dueBy} and ${inArray(contacts.stage, OPEN_PIPELINE as ContactStage[])})`,
      })
      .from(contacts)
      .where(visibleTo(ctx.actor)),
    ctx.db
      .select({ stage: contacts.stage, n: sql<number>`count(*)` })
      .from(contacts)
      .where(visibleTo(ctx.actor))
      .groupBy(contacts.stage),
    ctx.db
      .select({ source: contacts.source, n: sql<number>`count(*)` })
      .from(contacts)
      .where(and(visibleTo(ctx.actor), sql`${contacts.createdAt} >= ${monthStart}`))
      .groupBy(contacts.source),
  ]);

  const counts = new Map(byStage.map((row) => [row.stage as ContactStage, toInt(row.n)]));
  return {
    activeClients: toInt(agg[0]?.activeClients),
    newLeadsThisMonth: toInt(agg[0]?.newThisMonth),
    followUpsDue: toInt(agg[0]?.followUpsDue),
    // Every lifecycle stage, including the empty ones: the shape of the
    // pipeline is the point, and a missing column reads as a missing stage.
    lifecycle: LIFECYCLE_STAGES.map((stage) => ({ stage, count: counts.get(stage) ?? 0 })),
    newLeadsBySource: bySource
      .map((row) => ({ source: row.source as LeadSource, count: toInt(row.n) }))
      .sort((a, b) => b.count - a.count),
  };
}

/** `/contacts?open=<id>` — the deep link the leads table already uses. */
function contactHref(id: string): string {
  return `/contacts?open=${encodeURIComponent(id)}`;
}

/**
 * Follow-ups that are due.
 *
 * A stored `next_follow_up_at` at or before the end of today, on a contact
 * still in the open pipeline. Nothing is inferred: a contact with no
 * follow-up date owes nothing, and a lost or archived person is not chased.
 */
export async function contactAttention(ctx: Ctx, now: Date): Promise<AttentionItem[]> {
  const rows = await ctx.db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      preferredName: contacts.preferredName,
      nextFollowUpAt: contacts.nextFollowUpAt,
      nextActionId: contacts.nextActionId,
      nextActionKind: contacts.nextActionKind,
      nextActionPurpose: contacts.nextActionPurpose,
      nextActionDueAt: contacts.nextActionDueAt,
      nextActionAssignedUserId: contacts.nextActionAssignedUserId,
    })
    .from(contacts)
    .where(and(visibleTo(ctx.actor), followUpDue(now)))
    .orderBy(sql`coalesce(${contacts.nextActionDueAt}, ${contacts.nextFollowUpAt})`, contacts.id)
    .limit(50);

  const names = await agentNames(ctx.db, Array.from(new Set(rows.flatMap(row => row.nextActionAssignedUserId ? [row.nextActionAssignedUserId] : []))));
  return rows.map((row) => {
    // The same classifier the Leads column and the drawer use, so "N days
    // overdue" here and "Overdue" there can never be two answers.
    const action = contactNextAction(row, row.nextActionAssignedUserId ? names.get(row.nextActionAssignedUserId) : undefined);
    const status = effectiveFollowUpStatus({ nextAction: action, nextFollowUpDate: row.nextFollowUpAt?.toISOString() }, now);
    return {
      id: `follow-up:${row.id}`,
      kind: "follow_up_due" as const,
      label: "Follow up",
      subject: displayName(row),
      dueDate: status.day as string,
      daysAway: status.daysAway as number,
      href: contactHref(row.id),
      ...(action ? nextActionAttentionFields(action, now) : {}),
    };
  });
}

/**
 * The timing of every due follow-up, for counting — not only the fifty listed.
 *
 * A narrow projection classified by the same rule as each listed row
 * (`effectiveFollowUpStatus`), rather than an overdue rule restated in SQL:
 * that would be a second definition, and the count and the rows it
 * summarises could then disagree.
 */
export async function contactAttentionTiming(ctx: Ctx, now: Date): Promise<Pick<AttentionItem, "daysAway" | "overdue">[]> {
  const rows = await ctx.db
    .select({
      nextFollowUpAt: contacts.nextFollowUpAt,
      nextActionId: contacts.nextActionId,
      nextActionKind: contacts.nextActionKind,
      nextActionPurpose: contacts.nextActionPurpose,
      nextActionDueAt: contacts.nextActionDueAt,
      nextActionAssignedUserId: contacts.nextActionAssignedUserId,
    })
    .from(contacts)
    .where(and(visibleTo(ctx.actor), followUpDue(now)));
  return rows.map((row) => {
    const action = contactNextAction(row);
    const status = effectiveFollowUpStatus({ nextAction: action, nextFollowUpDate: row.nextFollowUpAt?.toISOString() }, now);
    return { daysAway: status.daysAway as number, ...(action ? { overdue: status.state === "overdue" } : {}) };
  });
}

/** A stored follow-up that has arrived, on a contact still in the open pipeline. */
function followUpDue(now: Date) {
  return and(
    inArray(contacts.stage, OPEN_PIPELINE),
    sql`${contacts.nextFollowUpAt} is not null and ${contacts.nextFollowUpAt} <= ${followUpDueBy(now)}`
  );
}

/** How a stored activity reads on the screen. The summary is the person's own
 *  words for a logged touch, and a phrase we control for a system event. */
function describeActivity(
  kind: string,
  summary: string,
  name: string
): { kind: ActivityItem["kind"]; summary: string } {
  if (kind === "system") return { kind: "contact_created", summary: `${name} added` };
  if (kind === "status_change") return { kind: "contact_stage_changed", summary };
  if (kind === "task") return { kind: "contact_task", summary };
  return { kind: "contact_touch", summary };
}

export async function contactActivity(ctx: Ctx, limit: number): Promise<ActivityItem[]> {
  const rows = await ctx.db
    .select({
      id: contactActivities.id,
      kind: contactActivities.kind,
      summary: contactActivities.summary,
      occurredAt: contactActivities.occurredAt,
      contactId: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      preferredName: contacts.preferredName,
    })
    .from(contactActivities)
    .innerJoin(contacts, eq(contactActivities.contactId, contacts.id))
    .where(visibleTo(ctx.actor))
    .orderBy(desc(contactActivities.occurredAt))
    .limit(limit);

  return rows.map((row) => {
    const name = displayName(row);
    const described = describeActivity(row.kind, row.summary, name);
    return {
      id: `contact:${row.id}`,
      kind: described.kind,
      summary: described.summary,
      subject: name,
      at: row.occurredAt.toISOString(),
      href: contactHref(row.contactId),
    };
  });
}

export { ALL_CONTACT_STAGES };
