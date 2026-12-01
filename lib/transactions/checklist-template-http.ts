import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/auth/require-caller";
import { actorOrResponse, failure, NO_STORE, readTransactionBody, transactionsSource, unexpected } from "@/lib/transactions/http";
import { getChecklistTemplate, publishChecklistTemplate } from "./checklist-template-service";
import type { ChecklistTemplateSide } from "./checklist-template";

function invalidTemplate(side: ChecklistTemplateSide) {
  return NextResponse.json({ error: `invalid_${side}_checklist` }, { status: 400, headers: NO_STORE });
}

async function adminContext(side: ChecklistTemplateSide, request: Request) {
  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (transactionsSource() !== "db") return { ok: false as const, response: failure("not_found") };
  if (new URL(request.url).searchParams.size) return { ok: false as const, response: invalidTemplate(side) };
  const actor = await actorOrResponse(caller.clerkUserId);
  if (actor.ok && actor.ctx.actor.role !== "admin") return { ok: false as const, response: failure("forbidden") };
  return actor;
}

export async function readChecklistTemplate(side: ChecklistTemplateSide, request: Request) {
  const actor = await adminContext(side, request);
  if (!actor.ok) return actor.response;
  try {
    const result = await getChecklistTemplate(actor.ctx, side);
    return result.ok ? NextResponse.json(result.value, { headers: NO_STORE }) : failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}

export async function writeChecklistTemplate(side: ChecklistTemplateSide, request: Request) {
  const actor = await adminContext(side, request);
  if (!actor.ok) return actor.response;
  const body = await readTransactionBody(request);
  if (!body.ok) return invalidTemplate(side);
  try {
    const result = await publishChecklistTemplate(actor.ctx, side, body.body);
    if (result.ok) return NextResponse.json(result.value, { headers: NO_STORE });
    if (result.reason === "invalid_checklist_template") return invalidTemplate(side);
    return failure(result.reason);
  } catch (error) {
    return unexpected(error);
  }
}
