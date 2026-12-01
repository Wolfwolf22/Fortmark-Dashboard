import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { auditEvents, dashboardUsers, transactionBuyerChecklistTemplates, transactionListingChecklistTemplates } from "../db/schema.ts";
import { BUYER_CHECKLIST_STARTER } from "./buyer-checklist-template.ts";
import { LISTING_CHECKLIST_STARTER } from "./listing-checklist-template.ts";
import { publishChecklistTemplateSchema, type ChecklistTemplate, type ChecklistTemplateItem, type ChecklistTemplateSide } from "./checklist-template.ts";
import { transactionActorGuard, transactionWriteLocks, type ServiceResult, type TransactionContext } from "./service.ts";

const configurations = {
  listing: { table: transactionListingChecklistTemplates, starter: LISTING_CHECKLIST_STARTER },
  buyer: { table: transactionBuyerChecklistTemplates, starter: BUYER_CHECKLIST_STARTER },
} as const;

function templateColumns(table: typeof configurations[ChecklistTemplateSide]["table"]) {
  return {
    version: table.version,
    publishedAt: table.publishedAt,
    requiresBrokerReview: table.requiresBrokerReview,
    items: table.items,
  };
}

type TemplateRow = typeof transactionListingChecklistTemplates.$inferSelect;

function view(row: Pick<TemplateRow, keyof ReturnType<typeof templateColumns>>): ChecklistTemplate {
  return { version: row.version, publishedAt: row.publishedAt.toISOString(), requiresBrokerReview: row.requiresBrokerReview, items: row.items };
}

async function activeAdmin(ctx: TransactionContext): Promise<boolean> {
  if (ctx.actor.role !== "admin") return false;
  const [actor] = await ctx.db.select({ id: dashboardUsers.id }).from(dashboardUsers)
    .where(and(eq(dashboardUsers.id, ctx.actor.userId), transactionActorGuard(ctx.actor))).limit(1);
  return Boolean(actor);
}

export async function getChecklistTemplate(ctx: TransactionContext, side: ChecklistTemplateSide): Promise<ServiceResult<ChecklistTemplate>> {
  if (ctx.actor.role !== "admin") return { ok: false, reason: "forbidden" };
  const { table: templates, starter } = configurations[side];
  const [row] = await ctx.db.select(templateColumns(templates)).from(templates)
    .where(and(eq(templates.brokerageKey, ctx.actor.brokerageKey), transactionActorGuard(ctx.actor)))
    .orderBy(desc(templates.version)).limit(1);
  if (!await activeAdmin(ctx)) return { ok: false, reason: "forbidden" };
  return { ok: true, value: row ? view(row) : starter };
}

export async function publishChecklistTemplate(
  ctx: TransactionContext, side: ChecklistTemplateSide, input: unknown, now = new Date(),
): Promise<ServiceResult<ChecklistTemplate> | { ok: false; reason: "invalid_checklist_template" }> {
  if (ctx.actor.role !== "admin") return { ok: false, reason: "forbidden" };
  const parsed = publishChecklistTemplateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_checklist_template" };
  const { table: templates, starter } = configurations[side];
  const publicColumns = templateColumns(templates);
  const draft = parsed.data;
  const hash = createHash("sha256").update(JSON.stringify(draft)).digest("hex");
  const scope = eq(templates.brokerageKey, ctx.actor.brokerageKey);
  async function replay(): Promise<ServiceResult<ChecklistTemplate> | null> {
    const [row] = await ctx.db.select({ ...publicColumns, payloadHash: templates.payloadHash }).from(templates)
      .where(and(scope, eq(templates.publishedByUserId, ctx.actor.userId), eq(templates.requestId, draft.requestId), transactionActorGuard(ctx.actor)))
      .limit(1);
    if (!await activeAdmin(ctx)) return { ok: false, reason: "forbidden" };
    if (!row) return null;
    return row.payloadHash === hash ? { ok: true, value: view(row) } : { ok: false, reason: "request_conflict" };
  }

  const prior = await replay();
  if (prior) return prior;
  const nextVersion = (draft.expectedVersion ?? 0) + 1;
  const currentVersion = sql`coalesce((select max(version) from ${templates} where ${scope}), ${starter.version}::integer)`;
  const published = ctx.db.$with("checklist_published").as(
    ctx.db.insert(templates).select(ctx.db.select({
      brokerageKey: sql<string>`${ctx.actor.brokerageKey}::text`.as("brokerage_key"),
      version: sql<number>`${nextVersion}::integer`.as("version"),
      items: sql<ChecklistTemplateItem[]>`${JSON.stringify(draft.items)}::jsonb`.as("items"),
      requiresBrokerReview: sql<boolean>`${draft.requiresBrokerReview}::boolean`.as("requires_broker_review"),
      publishedByUserId: sql<string>`${ctx.actor.userId}::uuid`.as("published_by_user_id"),
      requestId: sql<string>`${draft.requestId}::uuid`.as("request_id"),
      payloadHash: sql<string>`${hash}::text`.as("payload_hash"),
      publishedAt: sql<Date>`${now.toISOString()}::timestamptz`.as("published_at"),
    }).from(sql`(select 1) as publication`).where(and(
      transactionActorGuard(ctx.actor),
      sql`${currentVersion} is not distinct from ${draft.expectedVersion}::integer`,
    ))).onConflictDoNothing().returning({ version: templates.version }),
  );
  const audit = ctx.db.with(published).insert(auditEvents).select(ctx.db.select({
    id: sql<string>`${randomUUID()}::uuid`.as("id"),
    actorUserId: sql<string>`${ctx.actor.userId}::uuid`.as("actor_user_id"),
    targetUserId: sql<null>`null::uuid`.as("target_user_id"),
    eventType: sql<string>`'transaction_updated'::text`.as("event_type"),
    safeMetadata: sql<Record<string, unknown>>`jsonb_build_object('action',${side + '_checklist_published'}::text,'version',${published.version},'requiresBrokerReview',${draft.requiresBrokerReview}::boolean)`.as("safe_metadata"),
    createdAt: sql<Date>`${now.toISOString()}::timestamptz`.as("created_at"),
  }).from(published));
  try {
    await ctx.db.batch([...transactionWriteLocks(ctx), audit] as unknown as Parameters<TransactionContext["db"]["batch"]>[0]);
  } catch {
    return await replay() ?? { ok: false, reason: "unavailable" };
  }
  return await replay() ?? { ok: false, reason: "conflict" };
}
