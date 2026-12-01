import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/auth/require-caller";
import { getBrokerAttention } from "@/lib/transactions/broker-attention-service";
import { actorOrResponse, failure, NO_STORE, transactionsSource, unexpected } from "@/lib/transactions/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const caller = await requireCaller();
  if (!caller.ok) return caller.response;
  if (new URL(request.url).searchParams.size) return failure("invalid_transaction");
  if (transactionsSource() !== "db") return failure("disabled");
  const actor = await actorOrResponse(caller.clerkUserId);
  if (!actor.ok) return actor.response;
  try {
    const result = await getBrokerAttention(actor.ctx);
    return result.ok ? NextResponse.json(result.value, { headers: NO_STORE }) : failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}
