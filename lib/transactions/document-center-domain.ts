import { z } from "zod";
import type { TransactionAttachmentContentType } from "./attachment-format.ts";

export const MAX_CLOSING_DOCUMENTS = 25;
export const MAX_CLOSING_DOCUMENT_VERSIONS = 50;

const attempt = { requestId: z.string().uuid(), expectedUpdatedAt: z.string().datetime({ offset: true }) };
const title = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/.test(value));

export const documentVersionUploadSchema = z.union([
  z.object({ ...attempt, title }).strict(),
  z.object({ ...attempt, documentId: z.string().uuid() }).strict(),
]);
export type DocumentVersionUploadInput = z.infer<typeof documentVersionUploadSchema>;

export type DocumentVersionStatus = "draft" | "submitted" | "returned" | "accepted" | "superseded";

export interface ClosingDocumentVersion {
  id: string;
  versionNumber: number;
  filename: string;
  contentType?: TransactionAttachmentContentType;
  sizeBytes: number;
  uploadedAt: string;
  uploadedByName: string;
  status: DocumentVersionStatus;
  returnReason: string | null;
  reviewId: string | null;
}

export interface ClosingDocument {
  id: string;
  title: string;
  checklistItemId?: string;
  checklistItemLabel?: string;
  versions: ClosingDocumentVersion[];
}

export interface DocumentCenter {
  updatedAt: string;
  canUpload: boolean;
  unresolvedReturns: string[];
  documents: ClosingDocument[];
}
