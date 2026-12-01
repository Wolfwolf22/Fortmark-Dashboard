import "server-only";
import { MAX_TRANSACTION_ATTACHMENT_BYTES } from "./attachment-format.ts";

type UploadFields = { requestId: string; expectedUpdatedAt: string } &
  ({ title: string } | { documentId: string });
type ParsedUpload =
  | { ok: true; input: UploadFields; file: { name: string; bytes: Uint8Array } }
  | { ok: false; reason: "invalid_attachment" | "file_too_large" };

export async function readClosingDocumentForm(request: Request): Promise<ParsedUpload> {
  const contentType = request.headers.get("content-type") ?? "";
  const limit = MAX_TRANSACTION_ATTACHMENT_BYTES + 32_768;
  if (!request.body || !/^multipart\/form-data\s*;/i.test(contentType)) return { ok: false, reason: "invalid_attachment" };
  if (Number(request.headers.get("content-length")) > limit) return { ok: false, reason: "file_too_large" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "file_too_large" };
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const form = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
    const fields = [...form.keys()];
    const file = form.get("file");
    const requestId = form.get("requestId");
    const expectedUpdatedAt = form.get("expectedUpdatedAt");
    const title = form.get("title");
    const documentId = form.get("documentId");
    const target = typeof title === "string" && title.length <= 160 && documentId === null
      ? { title }
      : typeof documentId === "string" && documentId.length <= 40 && title === null ? { documentId } : null;
    if (fields.length !== 4 || new Set(fields).size !== 4 || !target || !file || typeof file === "string" || !file.size ||
      typeof requestId !== "string" || requestId.length > 40 || typeof expectedUpdatedAt !== "string" || expectedUpdatedAt.length > 50) {
      return { ok: false, reason: "invalid_attachment" };
    }
    if (file.size > MAX_TRANSACTION_ATTACHMENT_BYTES) return { ok: false, reason: "file_too_large" };
    return { ok: true, input: { requestId, expectedUpdatedAt, ...target }, file: { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } };
  } catch {
    return { ok: false, reason: "invalid_attachment" };
  } finally {
    reader.releaseLock();
  }
}
