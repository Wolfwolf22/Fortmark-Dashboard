import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  auditEvents, professionalProfiles, transactionClosingDocuments as documents,
  transactionClosingDocumentVersions as versions, transactionClosingReviewDocuments as snapshots,
  transactionClosingReviews as reviews, transactionEvents, transactions, transactionWriteRequests,
  transactionChecklistAttachments, transactionChecklistItems,
  type TransactionRow,
} from "../db/schema.ts";
import { isRecordId } from "../db/ids.ts";
import { createPayloadHash, revisionMatches } from "../contacts/reliability.ts";
import { detectTransactionAttachment, MAX_TRANSACTION_ATTACHMENT_BYTES, normalizeTransactionAttachmentFilename, type TransactionAttachmentContentType } from "./attachment-format.ts";
import { RECORDED_CLOSE_ACKNOWLEDGEMENT_VERSIONS } from "./close-acknowledgement.ts";
import { CLOSING_REVIEW_SIDES, isClosingReviewSide } from "./closing-review-domain.ts";
import { canWrite } from "./domain.ts";
import {
  documentVersionUploadSchema, MAX_CLOSING_DOCUMENTS, MAX_CLOSING_DOCUMENT_VERSIONS,
  type ClosingDocument, type DocumentCenter,
} from "./document-center-domain.ts";
import { isTerminalStage } from "./stages.ts";
import {
  isTransactionGuardConflict, nextTransactionRevision, transactionActorGuard, transactionRevisionGuard,
  transactionChecklistLocks, transactionWriteLocks, transactionWriteReplay, visibleTo, type ServiceResult, type TransactionContext,
} from "./service.ts";
import { isTransactionFilePath, type TransactionFileStorage } from "./transaction-file-storage.ts";

const UPLOAD_ACTION = "upload_closing_document";
const PDF = "application/pdf";
type Batch = Parameters<TransactionContext["db"]["batch"]>[0];

function scope(ctx: TransactionContext, id: string) {
  return and(eq(transactions.id, id), visibleTo(ctx.actor), transactionActorGuard(ctx.actor));
}

async function load(ctx: TransactionContext, id: string): Promise<ServiceResult<TransactionRow>> {
  if (!isRecordId(id)) return { ok: false, reason: "not_found" };
  const [row] = await ctx.db.select().from(transactions).where(scope(ctx, id)).limit(1);
  if (!row) return { ok: false, reason: "not_found" };
  return isClosingReviewSide(row.side) ? { ok: true, value: row } : { ok: false, reason: "document_center_not_available" };
}

export function closingDocumentCurrentPending(row: Pick<TransactionRow, "id" | "updatedAt" | "stage" | "closingReviewRequired">) {
  return and(
    sql`${row.stage === "closing_prep" && row.closingReviewRequired}::boolean`,
    eq(reviews.transactionId, row.id), eq(reviews.fileRevision, row.updatedAt), eq(reviews.status, "pending"),
    isNotNull(reviews.actualClosingDate), inArray(reviews.acknowledgementVersion, [...RECORDED_CLOSE_ACKNOWLEDGEMENT_VERSIONS]),
    isNotNull(reviews.acknowledgedAt),
  );
}

export function latestClosingDocumentReview(ctx: TransactionContext, id: string) {
  return ctx.db.select({ id: reviews.id }).from(reviews).where(eq(reviews.transactionId, id)).orderBy(desc(reviews.fileRevision)).limit(1);
}

export function latestReturnedDocumentWithVersion(ctx: TransactionContext, id: string, versionId: string) {
  const document = ctx.db.select({ id: versions.documentId }).from(versions).where(eq(versions.id, versionId));
  return ctx.db.select({ versionId: snapshots.versionId }).from(snapshots).where(and(
    eq(snapshots.transactionId, id), inArray(snapshots.documentId, document), eq(snapshots.returned, true),
    inArray(snapshots.reviewId, latestClosingDocumentReview(ctx, id)),
  ));
}

function readDocumentRows(ctx: TransactionContext, id: string) {
  return ctx.db.select({
    documentId: documents.id, title: documents.title, id: versions.id, versionNumber: versions.versionNumber,
    filename: versions.filename, contentType: versions.contentType, sizeBytes: versions.sizeBytes, uploadedAt: versions.uploadedAt,
    checklistItemId: documents.checklistItemId, checklistItemLabel: transactionChecklistItems.label,
    display: professionalProfiles.preferredDisplayName, first: professionalProfiles.legalFirstName, last: professionalProfiles.legalLastName,
  }).from(documents).innerJoin(versions, eq(versions.documentId, documents.id))
    .leftJoin(transactionChecklistItems, and(eq(transactionChecklistItems.id, documents.checklistItemId), eq(transactionChecklistItems.transactionId, documents.transactionId)))
    .leftJoin(professionalProfiles, eq(professionalProfiles.userId, versions.uploadedByUserId))
    .where(and(eq(documents.transactionId, id), isNull(documents.removedAt))).orderBy(asc(documents.createdAt), asc(documents.id), desc(versions.versionNumber));
}

export async function readDocumentCenter(ctx: TransactionContext, id: string): Promise<ServiceResult<DocumentCenter>> {
  // A dependent metadata read may race with edits or an access change. Recheck the same parent before projecting.
  for (let attempt = 0; attempt < 2; attempt++) {
    const loaded = await load(ctx, id);
    if (!loaded.ok) return loaded;
    const row = loaded.value;
    const pending = closingDocumentCurrentPending(row);
    const [fileRows, reviewRows, pendingRows] = await Promise.all([
      readDocumentRows(ctx, id),
      ctx.db.selectDistinctOn([snapshots.versionId], {
        versionId: snapshots.versionId, reviewId: reviews.id, status: reviews.status, reason: reviews.decisionReason,
      }).from(snapshots).innerJoin(reviews, eq(reviews.id, snapshots.reviewId))
        .where(and(eq(snapshots.transactionId, id), or(pending, eq(reviews.status, "approved"), and(eq(reviews.status, "returned"), eq(snapshots.returned, true)))))
        .orderBy(asc(snapshots.versionId), desc(reviews.fileRevision)),
      ctx.db.select({ id: reviews.id }).from(reviews).where(pending).limit(1),
    ]);
    const [current] = await ctx.db.select({ updatedAt: transactions.updatedAt }).from(transactions).where(scope(ctx, id)).limit(1);
    if (!current) return { ok: false, reason: "not_found" };
    if (current.updatedAt.getTime() !== row.updatedAt.getTime()) continue;

    const reviewByVersion = new Map(reviewRows.map(review => [review.versionId, review]));
    const byDocument = new Map<string, ClosingDocument>();
    const unresolvedReturns: string[] = [];
    for (const file of fileRows) {
      let document = byDocument.get(file.documentId);
      if (!document) {
        document = {
          id: file.documentId, title: file.title, versions: [],
          ...(file.checklistItemId && file.checklistItemLabel ? { checklistItemId: file.checklistItemId, checklistItemLabel: file.checklistItemLabel } : {}),
        };
        byDocument.set(document.id, document);
      }
      const latest = document.versions.length === 0;
      const review = reviewByVersion.get(file.id);
      if (latest && review?.status === "returned") unresolvedReturns.push(file.id);
      document.versions.push({
        id: file.id, versionNumber: file.versionNumber, filename: file.filename, contentType: file.contentType, sizeBytes: file.sizeBytes,
        uploadedAt: file.uploadedAt.toISOString(),
        uploadedByName: file.display?.trim() || [file.first, file.last].filter(Boolean).join(" ").trim() || "Transaction team",
        status: review?.status === "pending" ? "submitted" : review?.status === "approved" ? "accepted"
          : review?.status === "returned" ? "returned" : latest ? "draft" : "superseded",
        returnReason: review?.status === "returned" ? review.reason : null,
        reviewId: review?.reviewId ?? null,
      });
    }
    return { ok: true, value: {
      updatedAt: row.updatedAt.toISOString(), canUpload: canWrite(ctx.actor, row) && !isTerminalStage(row.stage) && !pendingRows.length,
      unresolvedReturns, documents: [...byDocument.values()],
    } };
  }
  return { ok: false, reason: "conflict" };
}

/** Queries run under the same parent revision checked by the closing-review receipt. */
export function readLatestDocumentVersions(ctx: TransactionContext, id: string) {
  return ctx.db.selectDistinctOn([versions.documentId], { documentId: versions.documentId, versionId: versions.id })
    .from(versions).innerJoin(documents, eq(documents.id, versions.documentId))
    .where(and(eq(documents.transactionId, id), isNull(documents.removedAt))).orderBy(asc(versions.documentId), desc(versions.versionNumber));
}

export function readReviewDocumentVersions(ctx: TransactionContext, id: string, reviewId: string) {
  return ctx.db.select({ documentId: snapshots.documentId, versionId: snapshots.versionId, returned: snapshots.returned })
    .from(snapshots).where(and(eq(snapshots.transactionId, id), eq(snapshots.reviewId, reviewId)));
}

export async function getDocumentVersionDownload(ctx: TransactionContext, id: string, versionId: string): Promise<ServiceResult<{
  storagePath: string; filename: string; contentType: TransactionAttachmentContentType; sizeBytes: number;
}>> {
  if (!isRecordId(id) || !isRecordId(versionId)) return { ok: false, reason: "not_found" };
  const [file] = await ctx.db.select({ storagePath: versions.storagePath, filename: versions.filename, contentType: versions.contentType, sizeBytes: versions.sizeBytes })
    .from(versions).innerJoin(documents, eq(documents.id, versions.documentId))
    .innerJoin(transactions, eq(transactions.id, documents.transactionId))
    .where(and(scope(ctx, id), inArray(transactions.side, CLOSING_REVIEW_SIDES), eq(versions.id, versionId), isNull(documents.removedAt))).limit(1);
  if (!file || !isTransactionFilePath(file.storagePath) || !file.storagePath.startsWith(`transaction-files/${id.toLowerCase()}/`)) return { ok: false, reason: "not_found" };
  return { ok: true, value: file };
}

async function cleanupOrphan(ctx: TransactionContext, versionId: string, path: string, storage: TransactionFileStorage, error: unknown) {
  // Only PostgreSQL's explicit rollback errors establish that this upload's metadata did not commit.
  let cause = error;
  for (let depth = 0; cause && typeof cause === "object" && depth < 8; depth++) {
    const failure = cause as { code?: string; cause?: unknown };
    if (failure.code && /^(23|40)/.test(failure.code)) {
      try {
        const [file] = await ctx.db.select({ id: versions.id }).from(versions).where(eq(versions.id, versionId)).limit(1);
        if (!file) await storage.removeOrphan(path);
      } catch { /* Preserve bytes when the database or provider outcome is unknown. */ }
      return;
    }
    cause = failure.cause;
  }
}

export async function createDocumentVersion(ctx: TransactionContext, id: string, input: unknown,
  file: { name: string; bytes: Uint8Array }, storage: TransactionFileStorage, now = new Date()): Promise<ServiceResult<DocumentCenter>> {
  const parsed = documentVersionUploadSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_attachment" };
  if (file.bytes.length > MAX_TRANSACTION_ATTACHMENT_BYTES) return { ok: false, reason: "file_too_large" };
  const d = parsed.data;
  const format = detectTransactionAttachment(file.bytes);
  if (!format || "title" in d && format.contentType !== PDF) return { ok: false, reason: "invalid_attachment" };
  const filename = normalizeTransactionAttachmentFilename(file.name, format.extension);
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");
  const hash = createPayloadHash({ id, ...d, filename, sizeBytes: file.bytes.length, sha256 });
  const replay = async () => {
    const receipt = await transactionWriteReplay(ctx, d.requestId, hash, UPLOAD_ACTION, now);
    if (!receipt || !receipt.ok) return receipt;
    return readDocumentCenter(ctx, id);
  };
  const previous = await replay();
  if (previous) return previous;
  const loaded = await load(ctx, id);
  if (!loaded.ok) return loaded;
  const row = loaded.value;
  if (!canWrite(ctx.actor, row)) return { ok: false, reason: "forbidden" };
  if (!revisionMatches(row.updatedAt, d.expectedUpdatedAt)) return { ok: false, reason: "conflict" };
  if (isTerminalStage(row.stage)) return { ok: false, reason: "document_center_not_available" };
  const pending = closingDocumentCurrentPending(row);
  const [review] = await ctx.db.select({ id: reviews.id }).from(reviews).where(pending).limit(1);
  if (review) return { ok: false, reason: "document_center_not_available" };

  const documentId = "documentId" in d ? d.documentId : randomUUID();
  let versionNumber = 1;
  let checklistEvidence: { itemId: string; id: string } | undefined;
  if ("documentId" in d) {
    const [[latest], [returnedFile]] = await Promise.all([
      ctx.db.select({ id: versions.id, versionNumber: versions.versionNumber, sha256: versions.sha256, checklistItemId: documents.checklistItemId }).from(versions)
        .innerJoin(documents, eq(documents.id, versions.documentId)).where(and(eq(documents.transactionId, id), eq(documents.id, documentId), isNull(documents.removedAt)))
        .orderBy(desc(versions.versionNumber)).limit(1),
      ctx.db.select({ id: versions.id }).from(snapshots).innerJoin(versions, eq(versions.id, snapshots.versionId))
        .where(and(eq(snapshots.transactionId, id), eq(snapshots.documentId, documentId), inArray(snapshots.reviewId, latestClosingDocumentReview(ctx, id)),
          eq(snapshots.returned, true), eq(versions.sha256, sha256))).limit(1),
    ]);
    if (!latest) return { ok: false, reason: "not_found" };
    if (latest.checklistItemId) {
      checklistEvidence = { itemId: latest.checklistItemId, id: latest.id };
    } else if (format.contentType !== PDF) {
      return { ok: false, reason: "invalid_attachment" };
    }
    if (latest.sha256 === sha256 || returnedFile) return { ok: false, reason: "invalid_attachment" };
    versionNumber = latest.versionNumber + 1;
    if (versionNumber > MAX_CLOSING_DOCUMENT_VERSIONS) return { ok: false, reason: "attachment_limit" };
  } else {
    const [count] = await ctx.db.select({ count: sql<number>`count(*)::int` }).from(documents)
      .where(and(eq(documents.transactionId, id), isNull(documents.checklistItemId), isNull(documents.removedAt)));
    if (count.count >= MAX_CLOSING_DOCUMENTS) return { ok: false, reason: "attachment_limit" };
  }

  if (!storage.enabled) return { ok: false, reason: "attachment_not_configured" };
  const versionId = randomUUID();
  const path = `transaction-files/${row.id}/${versionId}.${format.extension}`;
  const currentEvidence = checklistEvidence && and(eq(transactionChecklistAttachments.transactionId, row.id),
    eq(transactionChecklistAttachments.id, checklistEvidence.id), eq(transactionChecklistAttachments.checklistItemId, checklistEvidence.itemId), isNull(transactionChecklistAttachments.removedAt));
  if (currentEvidence) {
    const [attachment] = await ctx.db.select({ id: transactionChecklistAttachments.id }).from(transactionChecklistAttachments).where(currentEvidence).limit(1);
    if (!attachment) return { ok: false, reason: "conflict" };
  }
  const uploaded = await storage.put(path, file.bytes, format.contentType);
  if (!uploaded.ok) return { ok: false, reason: uploaded.reason === "not_configured" ? "attachment_not_configured" : "attachment_unavailable" };

  const guard = and(transactionRevisionGuard(ctx, row, d.expectedUpdatedAt), eq(transactions.side, row.side));
  const updatedAt = nextTransactionRevision(row, now);
  const contentType = format.contentType;
  const childGuard = currentEvidence ? sql`exists(select 1 from ${transactionChecklistAttachments} where ${currentEvidence})` : sql`true`;
  const safe = { action: UPLOAD_ACTION, fields: checklistEvidence ? ["closingDocuments", "attachments"] : ["closingDocuments"], documentId, versionId,
    ...(checklistEvidence ? { checklistItemId: checklistEvidence.itemId } : {}) };
  const evidenceWrites = checklistEvidence ? [
    ctx.db.update(transactionChecklistAttachments).set({ removedAt: now,
      updatedAt: sql`greatest(date_trunc('milliseconds',${transactionChecklistAttachments.updatedAt})+interval '1 millisecond',${updatedAt.toISOString()}::timestamptz)`,
    }).where(currentEvidence),
    ctx.db.insert(transactionChecklistAttachments).values({
      id: versionId, transactionId: row.id, checklistItemId: checklistEvidence.itemId, storagePath: path, filename, contentType,
      sizeBytes: file.bytes.length, sha256, uploadedByUserId: ctx.actor.userId, createdAt: now, updatedAt,
    }),
    ctx.db.update(transactionChecklistItems).set({ updatedAt: sql`greatest(date_trunc('milliseconds',${transactionChecklistItems.updatedAt})+interval '1 millisecond',${updatedAt.toISOString()}::timestamptz)` })
      .where(and(eq(transactionChecklistItems.id, checklistEvidence.itemId), eq(transactionChecklistItems.transactionId, row.id))),
  ] : [];
  const writes = [
    ...transactionWriteLocks(ctx, id),
    ...(checklistEvidence ? transactionChecklistLocks(ctx, id) : []),
    ctx.db.insert(transactionWriteRequests).values({
      actorUserId: ctx.actor.userId, requestId: d.requestId, transactionId: id, action: UPLOAD_ACTION,
      payloadHash: sql`case when exists(select 1 from ${transactions} where ${guard}) and ${childGuard} and not exists(select 1 from ${reviews} where ${pending}) then ${hash}::text else null end`,
      result: { transactionId: id, updatedAt: updatedAt.toISOString(), recordId: versionId }, createdAt: now,
    }),
    ...("title" in d ? [ctx.db.insert(documents).values({ id: documentId, transactionId: id, title: d.title, createdAt: now })] : []),
    ctx.db.insert(versions).values({
      id: versionId, documentId, versionNumber, storagePath: path, filename, contentType, sizeBytes: file.bytes.length,
      sha256, uploadedByUserId: ctx.actor.userId, uploadedAt: now,
    }),
    ...evidenceWrites,
    ctx.db.update(transactions).set({ updatedAt, updatedByUserId: ctx.actor.userId, ...(checklistEvidence ? {} : { closingReviewRequired: true }) }).where(guard),
    ctx.db.insert(transactionEvents).values({ transactionId: id, actorUserId: ctx.actor.userId, eventType: "transaction_updated", safeMetadata: safe, createdAt: now }),
    ctx.db.insert(auditEvents).values({ actorUserId: ctx.actor.userId, eventType: "transaction_updated", safeMetadata: { transactionId: id, ...safe }, createdAt: now }),
  ];
  try {
    await ctx.db.batch(writes as unknown as Batch);
  } catch (error) {
    await cleanupOrphan(ctx, versionId, path, storage, error);
    const recovered = await replay();
    if (recovered) return recovered;
    const current = await load(ctx, id);
    if (!current.ok) return current;
    return { ok: false, reason: isTransactionGuardConflict(error) ? "conflict" : "unavailable" };
  }
  return readDocumentCenter(ctx, id);
}
