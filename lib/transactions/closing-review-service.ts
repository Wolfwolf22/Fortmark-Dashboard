import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  auditEvents, professionalProfiles, transactionClosingReviews, transactionClosingReviewDocuments, transactionEvents,
  transactionReopenRequests, transactions, transactionWriteRequests, type TransactionRow,
} from "../db/schema.ts";
import { isRecordId } from "../db/ids.ts";
import { createPayloadHash, revisionMatches } from "../contacts/reliability.ts";
import { canSee, canWrite } from "./domain.ts";
import { getTransactionWorkspace } from "./workspace-service.ts";
import type { TransactionWorkspace } from "./workspace-domain.ts";
import { ACTIVE_STAGES, type TransactionStage } from "./stages.ts";
import { RECORDED_CLOSE_ACKNOWLEDGEMENT_VERSIONS } from "./close-acknowledgement.ts";
import { readLatestDocumentVersions, readReviewDocumentVersions } from "./document-center-service.ts";
import {
  checklistGateSql, isTransactionGuardConflict, nextTransactionRevision, transactionActorGuard,
  transactionChecklistGate, transactionChecklistLocks, transactionRevisionGuard, transactionStageHistoryWrites, transactionStageValues, transactionWriteLocks,
  transactionWriteReplay, visibleTo, type ServiceResult, type TransactionContext,
} from "./service.ts";
import {
  CLOSING_REVIEW_SIDES, canReviewTransactionClosings, closingReviewMutationSchema, closingReviewStatus, isActualClosingDate, isClosingReviewSide,
  type BrokerReviewQueue, type BrokerReviewQueueItem, type ClosingReview,
} from "./closing-review-domain.ts";

const ACTION = "closing_review";
const QUEUE_LIMIT = 100;
type Batch = Parameters<TransactionContext["db"]["batch"]>[0];
type StoredReviewState = Pick<typeof transactionClosingReviews.$inferSelect, "status" | "fileRevision" | "actualClosingDate" | "acknowledgementVersion" | "acknowledgedAt">;

function stateOf(round: StoredReviewState | undefined, stage: TransactionStage, updatedAt: Date) {
  return closingReviewStatus(round && {
    status: round.status,
    fileRevision: round.fileRevision.toISOString(),
    actualClosingDate: round.actualClosingDate,
    acknowledgementVersion: round.acknowledgementVersion,
    acknowledgedAt: round.acknowledgedAt?.toISOString(),
  }, stage, updatedAt.toISOString());
}

function validSubmissionGuard() {
  return and(
    isNotNull(transactionClosingReviews.actualClosingDate),
    inArray(transactionClosingReviews.acknowledgementVersion, [...RECORDED_CLOSE_ACKNOWLEDGEMENT_VERSIONS]),
    isNotNull(transactionClosingReviews.acknowledgedAt),
  );
}

function readRounds(ctx: TransactionContext, id: string, limit: number) {
  return ctx.db.select().from(transactionClosingReviews).where(eq(transactionClosingReviews.transactionId, id))
    .orderBy(desc(transactionClosingReviews.fileRevision)).limit(limit);
}

function displayName(profile: { display: string | null; first: string | null; last: string | null } | undefined, fallback: string) {
  return profile?.display?.trim() || [profile?.first, profile?.last].filter(Boolean).join(" ").trim() || fallback;
}

/** A workspace read rechecks the authorization and parent revision after this dependent read. */
export async function readClosingReview(ctx: TransactionContext, row: TransactionRow): Promise<ClosingReview | undefined> {
  if (!row.closingReviewRequired || !isClosingReviewSide(row.side)) return undefined;
  const rounds = await readRounds(ctx, row.id, 50);
  const people = [...new Set(rounds.flatMap(round => [round.submittedByUserId, ...(round.decidedByUserId ? [round.decidedByUserId] : [])]))];
  const profiles = people.length ? await ctx.db.select({ id: professionalProfiles.userId, display: professionalProfiles.preferredDisplayName, first: professionalProfiles.legalFirstName, last: professionalProfiles.legalLastName }).from(professionalProfiles).where(inArray(professionalProfiles.userId, people)) : [];
  const peopleById = new Map(profiles.map(profile => [profile.id, profile]));
  const latest = rounds[0];
  const status = stateOf(latest, row.stage, row.updatedAt);
  const canAct = !row.deletedAt && row.stage === "closing_prep" && canWrite(ctx.actor, row);
  return {
    required: true,
    status,
    canSubmit: canAct && (status === "not_submitted" || status === "returned" || status === "needs_resubmission"),
    canDecide: canAct && canReviewTransactionClosings(ctx.actor.role) && status === "pending",
    rounds: rounds.map(round => ({
      id: round.id,
      submittedAt: round.submittedAt.toISOString(),
      submittedByName: displayName(peopleById.get(round.submittedByUserId), "Transaction agent"),
      submissionNote: round.submissionNote,
      actualClosingDate: round.actualClosingDate,
      acknowledgementVersion: round.acknowledgementVersion,
      acknowledgedAt: round.acknowledgedAt?.toISOString() ?? null,
      status: round.status,
      decidedAt: round.decidedAt?.toISOString() ?? null,
      decidedByName: round.decidedByUserId ? displayName(peopleById.get(round.decidedByUserId), "Brokerage reviewer") : null,
      reason: round.decisionReason,
    })),
  };
}

async function load(ctx: TransactionContext, id: string): Promise<ServiceResult<TransactionRow>> {
  if (!isRecordId(id)) return { ok: false, reason: "not_found" };
  const [row] = await ctx.db.select().from(transactions)
    .where(and(eq(transactions.id, id), visibleTo(ctx.actor), transactionActorGuard(ctx.actor))).limit(1);
  return row && canSee(ctx.actor, row) ? { ok: true, value: row } : { ok: false, reason: "not_found" };
}

export async function mutateClosingReview(ctx: TransactionContext, id: string, input: unknown, now = new Date()): Promise<ServiceResult<TransactionWorkspace>> {
  const parsed = closingReviewMutationSchema.safeParse(input);
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map(issue => issue.path[0]));
    if (fields.has("actualClosingDate")) return { ok: false, reason: "invalid_actual_closing_date" };
    if (fields.has("closeAcknowledgement")) return { ok: false, reason: "close_ack_required" };
    return { ok: false, reason: "invalid_closing_review" };
  }
  const d = parsed.data;
  if (ctx.actor.role === "member" || d.action !== "submit" && !canReviewTransactionClosings(ctx.actor.role)) return { ok: false, reason: "forbidden" };
  if (d.action !== "return" && !isActualClosingDate(d.actualClosingDate, now)) return { ok: false, reason: "invalid_actual_closing_date" };

  const hash = createPayloadHash({ id, ...d });
  const replay = async () => {
    const receipt = await transactionWriteReplay(ctx, d.requestId, hash, ACTION, now);
    if (!receipt || !receipt.ok) return receipt;
    return getTransactionWorkspace(ctx, id, {}, now);
  };
  const previous = await replay();
  if (previous) return previous;

  const loaded = await load(ctx, id);
  if (!loaded.ok) return loaded;
  const row = loaded.value;
  if (!canWrite(ctx.actor, row)) return { ok: false, reason: "forbidden" };
  if (!row.closingReviewRequired || !isClosingReviewSide(row.side) || row.stage !== "closing_prep") return { ok: false, reason: "closing_review_not_available" };
  if (!revisionMatches(row.updatedAt, d.expectedUpdatedAt)) return { ok: false, reason: "conflict" };

  const [latest] = await readRounds(ctx, id, 1);
  const state = stateOf(latest, row.stage, row.updatedAt);
  if (d.action === "submit") {
    if (state === "pending") return { ok: false, reason: "closing_review_not_available" };
  } else if (state !== "pending" || latest?.id !== d.reviewId) {
    return { ok: false, reason: "closing_review_not_available" };
  }
  if (d.action === "approve" && latest?.actualClosingDate !== d.actualClosingDate) return { ok: false, reason: "actual_closing_date_changed" };
  // Return stays available if a broker discovers a missing required item during review.
  const requiresReadyFile = d.action !== "return";
  if (requiresReadyFile) {
    const gate = await transactionChecklistGate(ctx, id, "closing_prep", "closed");
    if (!gate.ok) return gate;
  }

  const returnedVersionIds = d.action === "return" ? d.documentVersionIds ?? [] : [];
  const snapshot = d.action === "submit" ? await readLatestDocumentVersions(ctx, id) : [];
  if (d.action === "submit" && latest?.status === "returned") {
    const previousSnapshot = await readReviewDocumentVersions(ctx, id, latest.id);
    const currentVersions = new Map(snapshot.map(document => [document.documentId, document.versionId]));
    if (previousSnapshot.some(document => {
      const current = currentVersions.get(document.documentId);
      return document.returned && (!current || current === document.versionId);
    })) {
      return { ok: false, reason: "closing_documents_need_replacement" };
    }
  }
  if (d.action === "return" && returnedVersionIds.length) {
    const currentSnapshot = await readReviewDocumentVersions(ctx, id, d.reviewId);
    const versionsInReview = new Set(currentSnapshot.map(document => document.versionId));
    if (returnedVersionIds.some(versionId => !versionsInReview.has(versionId))) return { ok: false, reason: "invalid_closing_review" };
  }

  const revision = nextTransactionRevision(row, now);
  const reviewId = d.action === "submit" ? randomUUID() : d.reviewId;
  const fileGuard = and(transactionRevisionGuard(ctx, row, d.expectedUpdatedAt), eq(transactions.side, row.side), eq(transactions.closingReviewRequired, true));
  const currentRound = and(eq(transactionClosingReviews.transactionId, id), eq(transactionClosingReviews.fileRevision, row.updatedAt));
  const currentPending = and(currentRound, eq(transactionClosingReviews.status, "pending"), validSubmissionGuard());
  const decisionGuard = d.action === "submit" ? undefined : and(
    currentPending,
    eq(transactionClosingReviews.id, reviewId),
    d.action === "approve" ? eq(transactionClosingReviews.actualClosingDate, d.actualClosingDate) : undefined,
  );
  const reviewGuard = d.action === "submit"
    ? sql`not exists(select 1 from ${transactionClosingReviews} where ${currentPending})`
    : sql`exists(select 1 from ${transactionClosingReviews} where ${decisionGuard})`;
  const readinessGuard = requiresReadyFile ? checklistGateSql(id, "closing_prep", "closed") : sql`true`;
  const safe = {
    action: `${d.action}_closing_review`, fields: ["closingReview"], reviewId,
    ...(d.action === "submit" ? { acknowledgementVersion: d.closeAcknowledgement.version, acknowledgedAt: now.toISOString() } : {}),
    ...(snapshot.length ? { submittedDocumentCount: snapshot.length } : {}),
    ...(returnedVersionIds.length ? { returnedDocumentCount: returnedVersionIds.length } : {}),
  };
  const stageHistory = d.action === "approve" ? transactionStageHistoryWrites(ctx, id, {
    from: row.stage, to: "closed", closingReviewId: reviewId, actualClosingDate: d.actualClosingDate,
    acknowledgementVersion: latest?.acknowledgementVersion,
    acknowledgedAt: latest?.acknowledgedAt?.toISOString(),
    acknowledgedByUserId: latest?.submittedByUserId,
  }, now) : [];

  const writes = [
    ...transactionWriteLocks(ctx, id),
    ...(requiresReadyFile ? transactionChecklistLocks(ctx, id) : []),
    ...(d.action === "submit" ? [] : [ctx.db.select({ id: transactionClosingReviews.id }).from(transactionClosingReviews)
      .where(and(eq(transactionClosingReviews.id, reviewId), eq(transactionClosingReviews.transactionId, id))).for("update")]),
    ctx.db.insert(transactionWriteRequests).values({
      actorUserId: ctx.actor.userId, requestId: d.requestId, transactionId: id, action: ACTION,
      payloadHash: sql`case when exists(select 1 from ${transactions} where ${fileGuard}) and ${reviewGuard} and ${readinessGuard} then ${hash}::text else null end`,
      result: { transactionId: id, updatedAt: revision.toISOString(), recordId: reviewId }, createdAt: now,
    }),
    ctx.db.update(transactions).set(d.action === "approve"
      ? { ...transactionStageValues(ctx, row, "closed", revision, now), closedDate: d.actualClosingDate }
      : { updatedAt: revision, updatedByUserId: ctx.actor.userId }).where(fileGuard),
    d.action === "submit"
      ? ctx.db.insert(transactionClosingReviews).values({
        id: reviewId, transactionId: id, submittedByUserId: ctx.actor.userId, submissionNote: d.note ?? "", submittedAt: now, fileRevision: revision,
        actualClosingDate: d.actualClosingDate, acknowledgementVersion: d.closeAcknowledgement.version, acknowledgedAt: now,
      })
      : ctx.db.update(transactionClosingReviews).set({ fileRevision: revision, status: d.action === "approve" ? "approved" : "returned", decidedByUserId: ctx.actor.userId, decisionReason: d.reason || null, decidedAt: now }).where(decisionGuard),
    // Uploads, snapshots and decisions serialize on the same transaction row and revision.
    ...(snapshot.length ? [ctx.db.insert(transactionClosingReviewDocuments).values(snapshot.map(document => ({ ...document, transactionId: id, reviewId })))] : []),
    ...(returnedVersionIds.length ? [ctx.db.update(transactionClosingReviewDocuments).set({ returned: true }).where(and(
      eq(transactionClosingReviewDocuments.transactionId, id), eq(transactionClosingReviewDocuments.reviewId, reviewId),
      inArray(transactionClosingReviewDocuments.versionId, returnedVersionIds),
    ))] : []),
    ctx.db.insert(transactionEvents).values({ transactionId: id, actorUserId: ctx.actor.userId, eventType: "transaction_updated", safeMetadata: safe, createdAt: now }),
    ctx.db.insert(auditEvents).values({ actorUserId: ctx.actor.userId, eventType: "transaction_updated", safeMetadata: { transactionId: id, ...safe }, createdAt: now }),
    ...stageHistory,
  ];
  try {
    await ctx.db.batch(writes as unknown as Batch);
  } catch (error) {
    const recovered = await replay();
    if (recovered) return recovered;
    const current = await load(ctx, id);
    if (!current.ok) return current;
    return { ok: false, reason: isTransactionGuardConflict(error) ? "conflict" : "unavailable" };
  }
  return getTransactionWorkspace(ctx, id, {}, now);
}

function queueAddress(row: { address: string; unit: string | null; city: string }) {
  return [row.address, row.unit, row.city].filter(Boolean).join(", ");
}

const queueFile = {
  transactionId: transactions.id, address: transactions.addressLine1, unit: transactions.addressLine2, city: transactions.city,
};
const queueName = {
  display: professionalProfiles.preferredDisplayName, first: professionalProfiles.legalFirstName, last: professionalProfiles.legalLastName,
};

/** Brokers and admins see Buyer and Listing reviews. The reopen queue stays admin-only. Own file actions omit private comments. */
export async function getBrokerReviewQueue(ctx: TransactionContext): Promise<BrokerReviewQueue> {
  if (ctx.actor.role === "member") return { items: [], mine: [] };
  const scope = and(visibleTo(ctx.actor), transactionActorGuard(ctx.actor));
  const closingScope = and(scope, inArray(transactions.side, CLOSING_REVIEW_SIDES), eq(transactions.closingReviewRequired, true));
  const latest = ctx.db.select({
    status: transactionClosingReviews.status, fileRevision: transactionClosingReviews.fileRevision, actualClosingDate: transactionClosingReviews.actualClosingDate,
    acknowledgementVersion: transactionClosingReviews.acknowledgementVersion, acknowledgedAt: transactionClosingReviews.acknowledgedAt,
  })
    .from(transactionClosingReviews).where(eq(transactionClosingReviews.transactionId, transactions.id))
    .orderBy(desc(transactionClosingReviews.fileRevision)).limit(1).as("latest_closing_review");
  const [closing, reopen, mine] = await Promise.all([
    canReviewTransactionClosings(ctx.actor.role) ? ctx.db.select({ ...queueFile, ...queueName, side: transactions.side, id: transactionClosingReviews.id, submittedAt: transactionClosingReviews.submittedAt })
      .from(transactionClosingReviews).innerJoin(transactions, eq(transactions.id, transactionClosingReviews.transactionId))
      .leftJoin(professionalProfiles, eq(professionalProfiles.userId, transactions.agentUserId))
      .where(and(closingScope, eq(transactions.stage, "closing_prep"), eq(transactionClosingReviews.status, "pending"), eq(transactionClosingReviews.fileRevision, transactions.updatedAt), validSubmissionGuard()))
      .orderBy(asc(transactionClosingReviews.submittedAt), asc(transactionClosingReviews.id)).limit(QUEUE_LIMIT) : [],
    ctx.actor.role === "admin" ? ctx.db.select({ ...queueFile, ...queueName, side: transactions.side, id: transactionReopenRequests.id, submittedAt: transactionReopenRequests.createdAt })
      .from(transactionReopenRequests).innerJoin(transactions, eq(transactions.id, transactionReopenRequests.transactionId))
      .leftJoin(professionalProfiles, eq(professionalProfiles.userId, transactions.agentUserId))
      .where(and(scope, eq(transactions.stage, "closed"), eq(transactionReopenRequests.status, "pending")))
      .orderBy(asc(transactionReopenRequests.createdAt), asc(transactionReopenRequests.id)).limit(QUEUE_LIMIT) : [],
    ctx.db.select({
      ...queueFile, stage: transactions.stage, updatedAt: transactions.updatedAt, status: latest.status, fileRevision: latest.fileRevision, actualClosingDate: latest.actualClosingDate,
      acknowledgementVersion: latest.acknowledgementVersion, acknowledgedAt: latest.acknowledgedAt,
    }).from(transactions).innerJoinLateral(latest, sql`true`).where(and(closingScope, eq(transactions.agentUserId, ctx.actor.userId), inArray(transactions.stage, [...ACTIVE_STAGES])))
      .orderBy(desc(transactions.updatedAt), asc(transactions.id)).limit(QUEUE_LIMIT),
  ]);
  const items: BrokerReviewQueueItem[] = [
    ...closing.map(row => ({ ...row, kind: "closing" as const })),
    ...reopen.map(row => ({ ...row, kind: "reopen" as const })),
  ].sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime() || a.id.localeCompare(b.id)).slice(0, QUEUE_LIMIT)
    .map(row => ({ id: row.id, kind: row.kind, transactionId: row.transactionId, side: row.side, address: queueAddress(row), agentName: displayName(row, "Assigned agent"), submittedAt: row.submittedAt.toISOString() }));
  return {
    items,
    mine: mine.flatMap(row => {
      const status = stateOf(row, row.stage, row.updatedAt);
      return status === "approved" || status === "not_submitted" ? [] : [{ transactionId: row.transactionId, address: queueAddress(row), status }];
    }),
  };
}
