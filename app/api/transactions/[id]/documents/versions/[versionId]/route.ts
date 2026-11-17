import { requireCaller } from "@/lib/auth/require-caller";
import { isRecordId } from "@/lib/db/ids";
import { transactionAttachmentDownloadHeaders } from "@/lib/transactions/attachment-http";
import { getDocumentVersionDownload } from "@/lib/transactions/document-center-service";
import { actorOrResponse, failure, transactionsSource, unexpected } from "@/lib/transactions/http";
import { createTransactionFileStorage } from "@/lib/transactions/transaction-file-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  const caller = await requireCaller();
  if (!caller.ok) return caller.response;
  const { id, versionId } = await params;
  if (transactionsSource() !== "db" || !isRecordId(id) || !isRecordId(versionId)) return failure("not_found");
  if (new URL(request.url).searchParams.size) return failure("invalid_attachment");
  const actor = await actorOrResponse(caller.clerkUserId);
  if (!actor.ok) return actor.response;
  try {
    const authorized = await getDocumentVersionDownload(actor.ctx, id, versionId);
    if (!authorized.ok) return failure(authorized.reason);
    const { filename, contentType, sizeBytes, storagePath } = authorized.value;
    const storage = createTransactionFileStorage(process.env, { signal: request.signal });
    const file = await storage.get(storagePath);
    if (!file.ok) return failure(file.reason === "not_found" ? "not_found" : file.reason === "not_configured" ? "attachment_not_configured" : "attachment_unavailable");

    let delivered = false;
    try {
      if (file.sizeBytes !== sizeBytes) return failure("attachment_unavailable");
      const current = await getDocumentVersionDownload(actor.ctx, id, versionId);
      if (!current.ok) return failure(current.reason);
      if (current.value.storagePath !== storagePath) return failure("not_found");
      const headers = transactionAttachmentDownloadHeaders(filename.toWellFormed(), contentType, sizeBytes);
      const response = new Response(file.stream, { headers: { ...headers, "Cross-Origin-Resource-Policy": "same-origin" } });
      delivered = true;
      return response;
    } finally {
      if (!delivered) await file.stream.cancel().catch(() => undefined);
    }
  } catch (error) {
    return unexpected(error);
  }
}
