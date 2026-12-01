import { toSafeOrigin } from "../routes.ts";

/**
 * Origins a browser may send a state-changing request from.
 *
 * The same set middleware hands Clerk as `authorizedParties`
 * (`getAuthorizedParties` in `middleware.ts`), restated here because
 * middleware must stay dependency-free. Values come only from platform-set
 * environment — never from the request's own `Host`, which a caller controls.
 * `test_dashboard_access.ts` asserts the two copies agree.
 *
 * Each entry is reduced to a bare origin, since that is all an `Origin`
 * header ever carries.
 */
export function allowedOrigins(env: Record<string, string | undefined> = process.env): string[] {
  const candidates: (string | undefined)[] = [];
  if (env.CLERK_AUTHORIZED_PARTIES) candidates.push(...env.CLERK_AUTHORIZED_PARTIES.split(/[\s,]+/));
  candidates.push(env.NEXT_PUBLIC_APP_URL);
  if (env.VERCEL_ENV === "preview") {
    for (const host of [env.VERCEL_URL, env.VERCEL_BRANCH_URL]) if (host) candidates.push(`https://${host}`);
  }
  if (env.NODE_ENV === "development") candidates.push("http://localhost:3000");
  const origins = new Set<string>();
  for (const candidate of candidates) {
    const origin = toSafeOrigin(candidate);
    if (origin) origins.add(origin);
  }
  return Array.from(origins);
}

/**
 * The portal origin Production is served from. Before the allowlist existed
 * this was the only origin a save was accepted from, so Production keeps it
 * as a floor: a missing or mistyped `NEXT_PUBLIC_APP_URL` must not start
 * refusing every layout save on the live site.
 */
const CANONICAL_PRODUCTION_ORIGIN = "https://app.fortmark.net";

/** Whether a request's `Origin` header is one of `allowedOrigins()`. Absent fails closed. */
export function isAllowedOrigin(
  origin: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (!origin) return false;
  if (env.VERCEL_ENV === "production" && origin === CANONICAL_PRODUCTION_ORIGIN) return true;
  return allowedOrigins(env).includes(origin);
}

/** Error code a refused `Origin` carries, so the browser can tell it apart from a sign-in change. */
export const ORIGIN_NOT_ALLOWED = "origin_not_allowed";
