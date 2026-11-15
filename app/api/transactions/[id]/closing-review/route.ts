import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/auth/require-caller";
import { isRecordId } from "@/lib/db/ids";
import { mutateClosingReview } from "@/lib/transactions/closing-review-service";
import { actorOrResponse, failure, NO_STORE, readTransactionBody, transactionsSource, unexpected } from "@/lib/transactions/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const caller = await requireCaller();
  if (!caller.ok) return caller.response;
  const { id } = await context.params;
  if (!isRecordId(id) || transactionsSource() !== "db") return failure("not_found");
  if (new URL(request.url).searchParams.size) return failure("invalid_closing_review");
  const actor = await actorOrResponse(caller.clerkUserId);
  if (!actor.ok) return actor.response;
  const body = await readTransactionBody(request);
  if (!body.ok) return failure("invalid_closing_review");
  try {
    const result = await mutateClosingReview(actor.ctx, id, body.body);
    return result.ok ? NextResponse.json(result.value, { headers: NO_STORE }) : failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}
