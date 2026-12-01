/**
 * Dashboard authorization regression tests.
 *
 * Pure-function coverage for the two security decisions that do not need a
 * live Clerk session: the approved-user allowlist (fail-closed in every
 * direction) and the open-redirect guard on return paths.
 *
 * Run: npm run test:auth
 */
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import {
  decideAccess,
  hasClerkKeys,
  isConfigFailure,
  parseAllowlist,
  userRef,
} from "../lib/auth/dashboard-access.ts";
import {
  ACCOUNT_PATH,
  BASE_PATH,
  accountUrl,
  FALLBACK_PLATE,
  apiPath,
  assetPath,
  dashboardUrl,
  isSafeReturnPath,
  portalOrigin,
  portalUrl,
  signInUrl,
  toSafeOrigin,
} from "../lib/routes.ts";
import { allowedOrigins, isAllowedOrigin } from "../lib/auth/request-origin.ts";

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean): void {
  if (condition) {
    passed++;
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}`);
  }
}

// Syntactically valid shapes only — never real credentials.
const PK = "pk_test_example";
const SK = "sk_test_example";
const UID_A = "user_2aaaaaaaaaaaaaaaaaaa";
const UID_B = "user_2bbbbbbbbbbbbbbbbbbb";
const env = (extra: Record<string, string | undefined> = {}) => ({
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: PK,
  CLERK_SECRET_KEY: SK,
  ...extra,
});

// --- Clerk key presence ----------------------------------------------------
check("keys present", hasClerkKeys(env()));
check("keys absent when pk missing", !hasClerkKeys({ CLERK_SECRET_KEY: SK }));
check(
  "keys absent when sk is whitespace",
  !hasClerkKeys({ NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: PK, CLERK_SECRET_KEY: "   " })
);

// --- Allowlist parsing -----------------------------------------------------
check("allowlist absent", parseAllowlist(undefined).ok === false);
check("allowlist empty string", parseAllowlist("   ").ok === false);
check("allowlist csv accepted", parseAllowlist(`${UID_A},${UID_B}`).ok);
check("allowlist whitespace accepted", parseAllowlist(`${UID_A} ${UID_B}`).ok);
check("allowlist json accepted", parseAllowlist(JSON.stringify([UID_A])).ok);
check("allowlist bad json rejected", parseAllowlist("[not json").ok === false);
check(
  "allowlist json non-array rejected",
  parseAllowlist('{"a":1}').ok === false
);
check("allowlist empty array rejected", parseAllowlist("[]").ok === false);
check(
  "one malformed entry fails the whole config closed",
  parseAllowlist(`${UID_A},not-a-user-id`).ok === false
);
check(
  "over 64 entries rejected",
  parseAllowlist(
    Array.from({ length: 65 }, (_, i) => `user_2${String(i).padStart(19, "0")}`).join(",")
  ).ok === false
);

// --- Access decisions ------------------------------------------------------
check(
  "approved user allowed",
  decideAccess(UID_A, env({ FORTMARK_ALLOWED_CLERK_USER_IDS: UID_A })).ok
);
{
  const d = decideAccess(UID_B, env({ FORTMARK_ALLOWED_CLERK_USER_IDS: UID_A }));
  check("unapproved user denied", !d.ok);
  check("unapproved reason is not_approved", !d.ok && d.reason === "not_approved");
  check(
    "unapproved is not a config failure",
    !d.ok && !isConfigFailure(d.reason)
  );
}
{
  const d = decideAccess(null, env({ FORTMARK_ALLOWED_CLERK_USER_IDS: UID_A }));
  check("anonymous denied", !d.ok);
  check("anonymous reason is not_signed_in", !d.ok && d.reason === "not_signed_in");
}
{
  // Missing production configuration must fail closed, not fall open.
  const d = decideAccess(UID_A, { FORTMARK_ALLOWED_CLERK_USER_IDS: UID_A });
  check("missing Clerk keys denied", !d.ok);
  check("missing keys is a config failure", !d.ok && isConfigFailure(d.reason));
}
{
  const d = decideAccess(UID_A, env());
  check("missing allowlist denied", !d.ok);
  check("missing allowlist is a config failure", !d.ok && isConfigFailure(d.reason));
}
check(
  "empty allowlist denies even a well-formed user",
  !decideAccess(UID_A, env({ FORTMARK_ALLOWED_CLERK_USER_IDS: "[]" })).ok
);

// --- Non-disclosure --------------------------------------------------------
check("userRef never contains the raw id", !userRef(UID_A).includes(UID_A));
check("userRef is stable", userRef(UID_A) === userRef(UID_A));
check("userRef distinguishes users", userRef(UID_A) !== userRef(UID_B));
check("userRef handles anonymous", userRef(null) === "anon");
{
  const serialized = JSON.stringify(
    decideAccess(UID_B, env({ FORTMARK_ALLOWED_CLERK_USER_IDS: `${UID_A},${UID_B}` }))
  );
  check("decision never serialises a configured id", !serialized.includes(UID_A));
}

// --- Open-redirect guard ---------------------------------------------------
check("relative dashboard path allowed", isSafeReturnPath("/dashboard/leads"));
check("query string preserved path allowed", isSafeReturnPath("/dashboard/x?a=b"));
check("protocol-relative rejected", !isSafeReturnPath("//evil.com"));
check("absolute url rejected", !isSafeReturnPath("https://evil.com"));
check("backslash obfuscation rejected", !isSafeReturnPath("/\\evil.com"));
check("embedded scheme rejected", !isSafeReturnPath("/x://evil.com"));
check("javascript scheme rejected", !isSafeReturnPath("javascript:alert(1)"));
check("bare word rejected", !isSafeReturnPath("evil.com"));
check("empty rejected", !isSafeReturnPath(""));
check("null rejected", !isSafeReturnPath(null));

// --- Portal origin normalization and sign-in recovery ----------------------
for (const [value, expected] of [
  ["https://APP.FORTMARK.NET/", "https://app.fortmark.net"],
  [" https://app.fortmark.net/dashboard?tab=profile#account ", "https://app.fortmark.net"],
  ["http://localhost:4173/dashboard", "http://localhost:4173"],
  ["http://[::1]:4173/", "http://[::1]:4173"],
] as const) check(`configured URL becomes a bare origin: ${value}`, toSafeOrigin(value) === expected);
for (const value of [undefined, null, 42, {}, [], "", "   ", "app.fortmark.net", "ht!tp://nope", "https:///", "//example.com", "ftp://example.com", "javascript:alert(1)", "data:text/html,example", "https://user:password@example.com", "https://user@example.com"]) {
  check(`unsafe configured origin is refused: ${JSON.stringify(value)}`, toSafeOrigin(value) === null);
}
{
  const previous = process.env.NEXT_PUBLIC_APP_URL;
  try {
    process.env.NEXT_PUBLIC_APP_URL = "https://portal.example.test/dashboard?tab=settings#profile";
    const returnPath = "/dashboard/contacts?open=client-123&tab=notes";
    const redirected = new URL(signInUrl(returnPath));
    check("sign-in stays on the normalized portal origin", redirected.origin === "https://portal.example.test");
    check("sign-in stays outside the dashboard zone", redirected.pathname === "/sign-in");
    check("safe deep link and query round-trip unchanged", redirected.searchParams.get("redirect_url") === `https://portal.example.test${returnPath}`);
    check("dashboard home does not double the configured basePath", dashboardUrl() === "https://portal.example.test/dashboard");
    check("portal landing drops the configured path and query", portalUrl() === "https://portal.example.test");
    check("account management stays in the portal zone", accountUrl() === "https://portal.example.test/account");
    for (const hostile of ["//evil.example", "https://evil.example", "/\\evil.example", "/x://evil.example", "javascript:alert(1)"]) {
      check(`hostile return target is absent from sign-in: ${hostile}`, !new URL(signInUrl(hostile)).searchParams.has("redirect_url"));
    }
    for (const invalid of ["app.fortmark.net", "javascript:alert(1)", "https://user:password@example.com", ""]) {
      process.env.NEXT_PUBLIC_APP_URL = invalid;
      const relative = signInUrl(returnPath), resolved = new URL(relative, "https://request.example.test");
      check(`invalid configured origin safely degrades: ${invalid}`, portalOrigin() === "" && relative.startsWith("/sign-in?") && resolved.origin === "https://request.example.test" && resolved.searchParams.get("redirect_url") === returnPath);
    }
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previous;
  }
}

// --- basePath asset resolution (Phase 13 regression) -----------------------
// Raw <img src> is not rewritten by Next under a basePath, which 404'd every
// listing plate in production. These lock the helper's behaviour.
check("asset gains the basePath prefix", assetPath("/photos/plate-01.svg") === "/dashboard/photos/plate-01.svg");
check("already-prefixed asset is untouched", assetPath("/dashboard/photos/p.svg") === "/dashboard/photos/p.svg");
check("absolute https URL passes through", assetPath("https://cdn.example.com/a.jpg") === "https://cdn.example.com/a.jpg");
check("protocol-relative URL passes through", assetPath("//cdn.example.com/a.jpg") === "//cdn.example.com/a.jpg");
check("data URL passes through", assetPath("data:image/png;base64,AAAA") === "data:image/png;base64,AAAA");
check("empty src stays empty", assetPath("") === "");
check("fallback plate is basePath-resolvable", assetPath(FALLBACK_PLATE) === `${BASE_PATH}/photos/plate-01.svg`);
check("relative (non-rooted) src is not mangled", assetPath("photos/p.svg") === "photos/p.svg");

// --- basePath route-handler resolution -------------------------------------
// Same trap one layer down: fetch() is not rewritten either, so a bare
// "/api/chat" resolves to the portal zone. Verified against a running server —
// /api/chat returns 404, /dashboard/api/chat returns 401.
check("api path gains the basePath prefix", apiPath("/api/profile") === "/dashboard/api/profile");
check("api chat path gains the basePath prefix", apiPath("/api/chat") === "/dashboard/api/chat");
check("already-prefixed api path is untouched", apiPath("/dashboard/api/profile") === "/dashboard/api/profile");
check("relative api path is not mangled", apiPath("api/profile") === "api/profile");
check("api path is basePath-consistent", apiPath("/api/x").startsWith(`${BASE_PATH}/`));

// --- Account management links leave the zone correctly ---------------------
{
  const section = readFileSync("components/settings/profile-section.tsx", "utf8");
  check("account settings links to the account route, not the landing page",
    section.includes("accountUrl()") && !section.includes("portalUrl()"));
  check("the account path is the one the portal actually serves",
    ACCOUNT_PATH === "/account");
  // The dashboard basePath must NOT be applied — /account is a portal route.
  check("the account url is not prefixed with the dashboard basePath",
    !accountUrl().includes(BASE_PATH));
  check("the account url ends at the account route",
    accountUrl().endsWith(ACCOUNT_PATH));
  check("an unset origin still yields a portal-root-relative path",
    accountUrl().startsWith("/") || /^https?:\/\//.test(accountUrl()));
}

// --- Middleware survives an unverifiable session ---------------------------
//
// The failure this covers actually happened in Preview: a browser presented a
// Clerk cookie minted by a different instance than the deployment's secret key
// belonged to, Clerk threw `jwk-kid-mismatch`, the throw escaped the
// middleware, and Vercel turned it into MIDDLEWARE_INVOCATION_FAILED — a 500
// on every route, including ones needing no session.
//
// Structural assertions: the recovery path cannot be exercised without a real
// Clerk instance, so this pins the SHAPE that makes the crash impossible.
{
  const mw = readFileSync("middleware.ts", "utf8");

  check("clerk's handler is wrapped rather than exported directly",
    mw.includes("const clerkHandler = clerkMiddleware(") &&
      /export default async function middleware\(/.test(mw));
  check("the wrapper catches a throw from clerk",
    /try \{[\s\S]{0,200}await clerkHandler\(req, event\)[\s\S]{0,200}\} catch/.test(mw));
  check("a verification failure recovers instead of propagating",
    mw.includes("return recoverFromAuthFailure(req)"));

  // The recovery must fail CLOSED — signed out, never through to content.
  check("recovery only ever redirects to sign-in or errors",
    mw.includes("NextResponse.redirect(") && mw.includes("status: 503"));
  check("recovery never calls next()",
    !/recoverFromAuthFailure[\s\S]{0,900}NextResponse\.next\(\)/.test(mw));

  // Clearing the JWT alone leaves Clerk's client-side hints claiming a session
  // still exists, which is its own loop.
  for (const cookie of ["__session", "__client_uat", "__clerk_db_jwt"]) {
    check(`recovery clears ${cookie}`, mw.includes(`"${cookie}"`));
  }
  check("all clerk session cookies are cleared together",
    /CLERK_SESSION_COOKIES[\s\S]{0,200}response\.cookies\.delete/.test(mw));

  // Loop guard: a browser that keeps re-presenting a bad cookie must not be
  // bounced forever.
  check("a reset marker guards against a redirect loop",
    mw.includes("RESET_MARKER") && mw.includes("req.cookies.get(RESET_MARKER)"));
  check("the second failure stops redirecting and explains itself",
    /req\.cookies\.get\(RESET_MARKER\)[\s\S]{0,400}status: 503/.test(mw));
  check("the marker expires so a later failure is treated as new",
    /maxAge: \d+/.test(mw));
  check("the marker is httpOnly so the page cannot forge it",
    /RESET_MARKER[\s\S]{0,300}httpOnly: true/.test(mw));

  // The error text can carry instance identifiers and the token's key id.
  check("the caught error is never logged or inspected",
    !/catch \(\s*\w+\s*\)[\s\S]{0,300}console\./.test(mw));
  check("recovery responses are never cached",
    (mw.match(/Cache-Control": "no-store/g) ?? []).length >= 2);

  // The authorization rules themselves must be untouched by the wrapper.
  check("the allowlist/session rules still run inside clerk's handler",
    /clerkHandler = clerkMiddleware\([\s\S]{0,600}const \{ userId \} = await auth\(\)/.test(mw));
  check("authorized parties are still passed to clerk",
    mw.includes("authorizedParties: getAuthorizedParties()"));

  // --- Missing Clerk configuration is a separate fault ---------------------
  //
  // An absent publishable key makes clerkMiddleware() throw on EVERY request.
  // The catch above already stops that becoming a 500, but routing it into
  // recoverFromAuthFailure answers the wrong question: it clears cookies that
  // were never at fault, bounces to a portal that thinks the visitor is signed
  // in and sends them back, then advises clearing cookies — which cannot help.
  // A deployment fault gets a terminal 503 instead.
  check("configuration is checked before clerk is invoked",
    /if \(!clerkIsConfigured\(\)\) return serviceUnavailable\(req\);[\s\S]{0,200}await clerkHandler\(req, event\)/.test(mw));
  check("an unconfigured deployment answers 503, not a sign-in redirect",
    /function serviceUnavailable[\s\S]{0,600}status: 503/.test(mw));
  check("the unconfigured response never redirects",
    !/function serviceUnavailable[\s\S]{0,600}NextResponse\.redirect/.test(mw));
  check("a configuration failure never becomes an access grant",
    !/function serviceUnavailable[\s\S]{0,600}NextResponse\.next\(\)/.test(mw));
  check("an unconfigured api route gets json rather than a text page",
    /function serviceUnavailable[\s\S]{0,300}pathname\.startsWith\("\/api\/"\)[\s\S]{0,120}NextResponse\.json/.test(mw));
  check("the unconfigured response is never cached",
    /function serviceUnavailable[\s\S]{0,200}Cache-Control": "no-store/.test(mw));
  // The catch stays as the backstop for whatever the check cannot anticipate.
  check("the catch still recovers from a thrown verification failure",
    mw.includes("return recoverFromAuthFailure(req)"));

  // The rule is restated here because lib/auth/dashboard-access pulls in
  // node:crypto, which the edge runtime cannot bundle. Duplication is only
  // safe while the two copies agree, so assert that they do — against the
  // real `hasClerkKeys`, not a second transcription of it.
  {
    const mwRule = mw.match(/function clerkIsConfigured\([\s\S]*?\n}/)?.[0] ?? "";
    check("middleware states the clerk-key rule locally", mwRule.length > 0);
    check("the local rule reads both clerk keys",
      mwRule.includes("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY") &&
        mwRule.includes("CLERK_SECRET_KEY"));
    check("the local rule treats whitespace as absent", mwRule.includes(".trim()"));

    // Evaluate the middleware's own source so a future edit to either copy
    // breaks this test rather than diverging silently in production. The
    // annotations are stripped rather than hand-transcribed, so what runs here
    // is the shipped rule and not a paraphrase of it.
    const localRule = new Function(
      `${stripTypeScriptTypes(mwRule)}; return clerkIsConfigured;`
    )() as (env: Record<string, string | undefined>) => boolean;

    const cases: Record<string, string | undefined>[] = [
      env(),
      { CLERK_SECRET_KEY: SK },
      { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: PK },
      { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: PK, CLERK_SECRET_KEY: "   " },
      { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "", CLERK_SECRET_KEY: SK },
      {},
    ];
    for (const [i, c] of cases.entries()) {
      check(`middleware and dashboard-access agree on clerk keys (case ${i})`,
        localRule(c) === hasClerkKeys(c));
    }
  }

  // --- Personal-workspace saves accept the origins middleware trusts --------
  //
  // The save route used to compare Origin with a literal production URL, so a
  // preview or local tab was refused and told its sign-in had changed. It now
  // checks `allowedOrigins()`, which restates middleware's authorized parties;
  // run middleware's own function so the two cannot drift apart.
  {
    const mwParties = mw.match(/function getAuthorizedParties\([\s\S]*?\n}/)?.[0] ?? "";
    check("middleware states its authorized parties locally", mwParties.length > 0);
    const middlewareParties = new Function(
      "process",
      `${stripTypeScriptTypes(mwParties)}; return getAuthorizedParties;`
    );
    const partiesFor = (e: Record<string, string | undefined>) =>
      (middlewareParties({ env: e }) as () => string[])().map(toSafeOrigin).filter(Boolean).sort();
    const cases: Record<string, string | undefined>[] = [
      { NEXT_PUBLIC_APP_URL: "https://app.fortmark.net" },
      { NEXT_PUBLIC_APP_URL: "https://app.fortmark.net/", CLERK_AUTHORIZED_PARTIES: "https://app.fortmark.net, https://other.example.test" },
      { NEXT_PUBLIC_APP_URL: "https://fortmark-app-preview.vercel.app", VERCEL_ENV: "preview", VERCEL_URL: "fortmark-dashboard-abc.vercel.app", VERCEL_BRANCH_URL: "fortmark-dashboard-git-x.vercel.app" },
      { NEXT_PUBLIC_APP_URL: "https://app.fortmark.net", VERCEL_ENV: "production", VERCEL_URL: "fortmark-dashboard.vercel.app" },
      { NODE_ENV: "development" },
      {},
    ];
    for (const [i, c] of cases.entries()) {
      check(`workspace save origins match middleware's authorized parties (case ${i})`,
        JSON.stringify(allowedOrigins(c).sort()) === JSON.stringify(partiesFor(c)));
    }
    const prod = { NEXT_PUBLIC_APP_URL: "https://app.fortmark.net" };
    check("the production origin may save", isAllowedOrigin("https://app.fortmark.net", prod));
    check("a preview deployment may save to itself",
      isAllowedOrigin("https://fortmark-dashboard-abc.vercel.app", cases[2]));
    check("localhost may save in development", isAllowedOrigin("http://localhost:3000", { NODE_ENV: "development" }));
    check("a Vercel URL is not trusted outside a preview build",
      !isAllowedOrigin("https://fortmark-dashboard.vercel.app", cases[3]));
    for (const hostile of [null, "", "null", "https://evil.example", "https://app.fortmark.net.evil.example", "http://app.fortmark.net", "https://app.fortmark.net/dashboard"]) {
      check(`an untrusted origin cannot save: ${JSON.stringify(hostile)}`, !isAllowedOrigin(hostile, prod));
    }
    check("nothing configured fails closed", allowedOrigins({}).length === 0);
    check("Production keeps the portal origin even if NEXT_PUBLIC_APP_URL is missing",
      isAllowedOrigin("https://app.fortmark.net", { VERCEL_ENV: "production" }));
    check("the portal-origin floor applies to Production only",
      !isAllowedOrigin("https://app.fortmark.net", { VERCEL_ENV: "preview" }) && !isAllowedOrigin("https://app.fortmark.net", {}));
    for (const hostile of ["https://evil.example", "http://app.fortmark.net", "https://app.fortmark.net.evil.example"]) {
      check(`the Production floor admits nothing else: ${hostile}`, !isAllowedOrigin(hostile, { VERCEL_ENV: "production" }));
    }
    const route = readFileSync("app/api/personal-workspace/route.ts", "utf8");
    check("the save route checks the shared origin allowlist, not a literal",
      route.includes('isAllowedOrigin(request.headers.get("origin"))') && !route.includes('"https://app.fortmark.net"'));
    check("a refused origin is reported with its own code, not as a sign-in change",
      /code:ORIGIN_NOT_ALLOWED\},\{status:403/.test(route));
  }
}

// --- Summary ---------------------------------------------------------------
const total = passed + failures.length;
console.log(`\n${passed}/${total} dashboard checks passed`);
if (failures.length > 0) {
  console.log("Failures:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
