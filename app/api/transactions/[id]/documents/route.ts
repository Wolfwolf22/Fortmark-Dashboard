import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/auth/require-caller";
import { isRecordId } from "@/lib/db/ids";
import { readClosingDocumentForm } from "@/lib/transactions/document-center-http";
import { createDocumentVersion, readDocumentCenter } from "@/lib/transactions/document-center-service";
import { actorOrResponse, failure, NO_STORE, transactionsSource, unexpected } from "@/lib/transactions/http";
import { createTransactionFileStorage } from "@/lib/transactions/transaction-file-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  const caller = await requireCaller();
  if (!caller.ok) return caller.response;
  const { id } = await context.params;
  if (transactionsSource() !== "db" || !isRecordId(id)) return failure("not_found");
  if (new URL(request.url).searchParams.size) return failure("invalid_attachment");
  const actor = await actorOrResponse(caller.clerkUserId);
  if (!actor.ok) return actor.response;
  try {
    const result = await readDocumentCenter(actor.ctx, id);
    return result.ok ? NextResponse.json(result.value, { headers: NO_STORE }) : failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}

export async function POST(request: Request, context: Context) {
  const caller = await requireCaller();
  if (!caller.ok) return caller.response;
  const { id } = await context.params;
  if (transactionsSource() !== "db" || !isRecordId(id)) return failure("not_found");
  if (new URL(request.url).searchParams.size) return failure("invalid_attachment");
  const actor = await actorOrResponse(caller.clerkUserId);
  if (!actor.ok) return actor.response;
  if (actor.ctx.actor.role === "member") return failure("forbidden");
  const body = await readClosingDocumentForm(request);
  if (!body.ok) return failure(body.reason);
  try {
    const storage = createTransactionFileStorage(process.env, { signal: request.signal });
    const result = await createDocumentVersion(actor.ctx, id, body.input, body.file, storage);
    return result.ok ? NextResponse.json(result.value, { headers: NO_STORE }) : failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}
