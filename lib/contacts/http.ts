import "server-only";

/**
 * HTTP answers for the contacts routes. Same mapping as transactions: out of
 * scope is 404, a refused move is 409, no brokerage identity is 403 with a
 * reason the screen can explain, and nothing upstream-authored is forwarded.
 */
import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { contactsDatabaseEnabled, type EnvLike } from "../flags.ts";
import { resolveActor, type Ctx, type ServiceFailure } from "./service.ts";

export const NO_STORE = { "Cache-Control": "private, no-store" } as const;

export type ContactsSource = "db" | "sample" | "not_configured";

/**
 * Production never falls back to invented people. With the database flag off
 * or mistyped (or the profile kill switch thrown) it reports `not_configured`:
 * the routes fail closed through `resolveActor`'s "disabled" answer, with no
 * database traffic, and /api/health says so. The labelled sample set remains
 * for every other environment.
 */
export function contactsSource(env: EnvLike = process.env): ContactsSource {
  if (contactsDatabaseEnabled(env)) return "db";
  return env.VERCEL_ENV === "production" ? "not_configured" : "sample";
}

export function failure(reason: ServiceFailure): NextResponse {
  switch (reason) {
    case "not_found":
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
    case "forbidden":
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
    case "no_identity":
      return NextResponse.json({ error: "no_identity" }, { status: 403, headers: NO_STORE });
    case "invalid_transition":
      return NextResponse.json({ error: "invalid_transition" }, { status: 409, headers: NO_STORE });
    case "engagement_required":
    case "engagement_acknowledgement_required":
      return NextResponse.json({ error: reason }, { status: 409, headers: NO_STORE });
    case "invalid_engagement":
      return NextResponse.json({ error: reason }, { status: 400, headers: NO_STORE });
    case "file_too_large":
      return NextResponse.json({ error: reason }, { status: 413, headers: NO_STORE });
    case "engagement_not_configured":
    case "engagement_unavailable":
      return NextResponse.json({ error: reason }, { status: 503, headers: NO_STORE });
    case "invalid_assignee":
      return NextResponse.json({ error: "invalid_assignee" }, { status: 400, headers: NO_STORE });
    case "invalid_date":
      return NextResponse.json({ error: "invalid_date" }, { status: 400, headers: NO_STORE });
    case "conflict":
      return NextResponse.json({ error: "conflict" }, { status: 409, headers: NO_STORE });
    case "request_conflict":
      return NextResponse.json({ error: "request_conflict" }, { status: 409, headers: NO_STORE });
    case "invalid_request":
      return NextResponse.json({ error: "invalid", fields: ["body"] }, { status: 400, headers: NO_STORE });
    case "invalid_merge":
      return NextResponse.json({ error: "invalid", fields: ["merge"] }, { status: 400, headers: NO_STORE });
    case "invalid_revision":
      return NextResponse.json({ error: "invalid", fields: ["expectedUpdatedAt"] }, { status: 400, headers: NO_STORE });
    case "invalid_action":
      return NextResponse.json({ error: "invalid", fields: ["nextAction"] }, { status: 400, headers: NO_STORE });
    // Field names only — never what was typed.
    case "invalid_name":
      return NextResponse.json({ error: "invalid", fields: ["firstName"] }, { status: 400, headers: NO_STORE });
    case "invalid_phone":
      return NextResponse.json({ error: "invalid", fields: ["phone"] }, { status: 400, headers: NO_STORE });
    case "invalid_note":
      return NextResponse.json({ error: "invalid", fields: ["body"] }, { status: 400, headers: NO_STORE });
    case "invalid_need":
      return NextResponse.json({ error: "invalid", fields: ["need"] }, { status: 400, headers: NO_STORE });
    case "disabled":
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
    default:
      return NextResponse.json({ error: "Service unavailable" }, { status: 503, headers: NO_STORE });
  }
}

/**
 * The caller's own name from Clerk — first and last, else username. Never the
 * email and never an id: this is what "Assigned agent" may show for a contact
 * the caller owns when their profile has no name, and nothing else.
 */
async function clerkDisplayName(): Promise<string | null> {
  try {
    const user = await currentUser();
    const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.username || "";
    return name.trim() || null;
  } catch {
    return null;
  }
}

export async function actorOrResponse(
  clerkUserId: string
): Promise<{ ok: true; ctx: Ctx } | { ok: false; response: NextResponse }> {
  const resolved = await resolveActor(clerkUserId);
  if (!resolved.ok) return { ok: false, response: failure(resolved.reason) };
  // Lazy: the service calls it only when a contact the caller owns has no
  // profile name, so most requests never reach Clerk.
  return { ok: true, ctx: { ...resolved.value, viewerName: clerkDisplayName } };
}

export function unexpected(error: unknown): NextResponse {
  console.error(`[contacts] unexpected failure${error instanceof Error ? `: ${error.name}` : ""}`);
  return NextResponse.json({ error: "Service unavailable" }, { status: 503, headers: NO_STORE });
}

export const ID_SHAPE = /^[A-Za-z0-9-]{1,64}$/;
