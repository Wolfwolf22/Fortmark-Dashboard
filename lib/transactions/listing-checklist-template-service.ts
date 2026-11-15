import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { auditEvents, dashboardUsers, transactionListingChecklistTemplates as templates } from "../db/schema.ts";
import { LISTING_CHECKLIST_STARTER, publishListingChecklistSchema, type ListingChecklistTemplate, type ListingChecklistTemplateItem } from "./listing-checklist-template.ts";
import { transactionActorGuard, transactionWriteLocks, type ServiceResult, type TransactionContext } from "./service.ts";

const publicColumns = {
  version: templates.version,
  publishedAt: templates.publishedAt,
  requiresBrokerReview: templates.requiresBrokerReview,
  items: templates.items,
};

function view(row: Pick<typeof templates.$inferSelect, keyof typeof publicColumns>): ListingChecklistTemplate {
  return { version: row.version, publishedAt: row.publishedAt.toISOString(), requiresBrokerReview: row.requiresBrokerReview, items: row.items };
}

async function activeAdmin(ctx: TransactionContext): Promise<boolean> {
  if (ctx.actor.role !== "admin") return false;
  const [actor] = await ctx.db.select({ id: dashboardUsers.id }).from(dashboardUsers)
    .where(and(eq(dashboardUsers.id, ctx.actor.userId), transactionActorGuard(ctx.actor))).limit(1);
  return Boolean(actor);
}

export async function getListingChecklistTemplate(ctx: TransactionContext): Promise<ServiceResult<ListingChecklistTemplate>> {
  if (ctx.actor.role !== "admin") return { ok: false, reason: "forbidden" };
  const [row] = await ctx.db.select(publicColumns).from(templates)
    .where(and(eq(templates.brokerageKey, ctx.actor.brokerageKey), transactionActorGuard(ctx.actor)))
    .orderBy(desc(templates.version)).limit(1);
  if (!await activeAdmin(ctx)) return { ok: false, reason: "forbidden" };
  return { ok: true, value: row ? view(row) : LISTING_CHECKLIST_STARTER };
}

export async function publishListingChecklistTemplate(ctx: TransactionContext, input: unknown, now = new Date()):
Promise<ServiceResult<ListingChecklistTemplate> | { ok: false; reason: "invalid_listing_checklist" }> {
  if (ctx.actor.role !== "admin") return { ok: false, reason: "forbidden" };
  const parsed = publishListingChecklistSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_listing_checklist" };
  const draft = parsed.data;
  const hash = createHash("sha256").update(JSON.stringify(draft)).digest("hex");
  const scope = eq(templates.brokerageKey, ctx.actor.brokerageKey);
  async function replay(): Promise<ServiceResult<ListingChecklistTemplate> | null> {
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
  const currentVersion = sql`(select max(version) from ${templates} where ${scope})`;
  const published = ctx.db.$with("listing_checklist_published").as(
    ctx.db.insert(templates).select(ctx.db.select({
      brokerageKey: sql<string>`${ctx.actor.brokerageKey}::text`.as("brokerage_key"),
      version: sql<number>`${nextVersion}::integer`.as("version"),
      items: sql<ListingChecklistTemplateItem[]>`${JSON.stringify(draft.items)}::jsonb`.as("items"),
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
    safeMetadata: sql<Record<string, unknown>>`jsonb_build_object('action','listing_checklist_published','version',${published.version},'requiresBrokerReview',${draft.requiresBrokerReview}::boolean)`.as("safe_metadata"),
    createdAt: sql<Date>`${now.toISOString()}::timestamptz`.as("created_at"),
  }).from(published));
  try {
    await ctx.db.batch([...transactionWriteLocks(ctx), audit] as unknown as Parameters<TransactionContext["db"]["batch"]>[0]);
  } catch {
    return await replay() ?? { ok: false, reason: "unavailable" };
  }
  return await replay() ?? { ok: false, reason: "conflict" };
}
