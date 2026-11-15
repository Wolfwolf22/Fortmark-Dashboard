import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/auth/require-caller";
import { actorOrResponse, failure, NO_STORE, readTransactionBody, transactionsSource, unexpected } from "@/lib/transactions/http";
import { getListingChecklistTemplate, publishListingChecklistTemplate } from "@/lib/transactions/listing-checklist-template-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function invalidTemplate() {
  return NextResponse.json({ error: "invalid_listing_checklist" }, { status: 400, headers: NO_STORE });
}

async function adminContext(request: Request) {
  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (transactionsSource() !== "db") return { ok: false as const, response: failure("not_found") };
  if (new URL(request.url).searchParams.size) return { ok: false as const, response: invalidTemplate() };
  const actor = await actorOrResponse(caller.clerkUserId);
  if (actor.ok && actor.ctx.actor.role !== "admin") return { ok: false as const, response: failure("forbidden") };
  return actor;
}

export async function GET(request: Request) {
  const actor = await adminContext(request);
  if (!actor.ok) return actor.response;
  try {
    const result = await getListingChecklistTemplate(actor.ctx);
    return result.ok ? NextResponse.json(result.value, { headers: NO_STORE }) : failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}

export async function POST(request: Request) {
  const actor = await adminContext(request);
  if (!actor.ok) return actor.response;
  const body = await readTransactionBody(request);
  if (!body.ok) return invalidTemplate();
  try {
    const result = await publishListingChecklistTemplate(actor.ctx, body.body);
    if (result.ok) return NextResponse.json(result.value, { headers: NO_STORE });
    if (result.reason === "invalid_listing_checklist") return invalidTemplate();
    return failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}
