import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/auth/require-caller";
import { getBrokerReviewQueue } from "@/lib/transactions/closing-review-service";
import { actorOrResponse, failure, NO_STORE, transactionsSource, unexpected } from "@/lib/transactions/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const caller = await requireCaller();
  if (!caller.ok) return caller.response;
  if (new URL(request.url).searchParams.size) return failure("invalid_closing_review");
  if (transactionsSource() !== "db") return NextResponse.json({ items: [], mine: [] }, { headers: NO_STORE });
  const actor = await actorOrResponse(caller.clerkUserId);
  if (!actor.ok) return actor.response;
  try {
    return NextResponse.json(await getBrokerReviewQueue(actor.ctx), { headers: NO_STORE });
  } catch (error) {
    return unexpected(error);
  }
}
