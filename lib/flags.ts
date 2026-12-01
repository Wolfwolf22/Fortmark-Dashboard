import "server-only";

/**
 * Release 1 feature flags.
 *
 * Every flag defaults to **off**, and "off" must always mean "the dashboard
 * behaves exactly as it does today" — never "access is denied". The profile
 * features fail closed; the existing allowlist path is untouched by them.
 */

/** Any string map — lets tests pass a bare object without faking ProcessEnv. */
export type EnvLike = Record<string, string | undefined>;

function enabled(name: string, env: EnvLike = process.env): boolean {
  const v = env[name];
  if (typeof v !== "string") return false;
  const s = v.trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

/** Read/write FortMark user + profile rows. Off ⇒ no database traffic at all. */
export function profileDatabaseEnabled(env: EnvLike = process.env): boolean {
  return enabled("PROFILE_DATABASE_ENABLED", env);
}

/**
 * Permit Blob writes for profile photos.
 *
 * A SEPARATE gate from the profile UI on purpose. Vercel's managed Blob
 * connection scopes `BLOB_READ_WRITE_TOKEN` to Production *and* Preview and
 * offers no per-branch option, so the token exists in environments that must
 * never write to the store. Token presence therefore cannot be the switch —
 * if it were, connecting the store would have silently enabled uploads
 * everywhere at once.
 *
 * Deliberately strict: only the exact string "1" enables it. "true", "yes" and
 * "on" are all rejected, unlike the other flags, because this one governs
 * writes to shared external storage and a typo should fail closed rather than
 * guess generously.
 *
 * It authorizes nobody. Clerk authentication and the allowlist are still
 * required, and the caller must also pass `professionalProfileUiEnabled`,
 * which itself requires the database flag.
 */
export function profileImageUploadEnabled(env: EnvLike = process.env): boolean {
  return env.PROFILE_IMAGE_UPLOAD_ENABLED === "1";
}

/**
 * Render the top-bar identity, drawer and profile editor. Requires the
 * database flag — the UI has nothing to show without it, and enabling the UI
 * alone would render empty chrome.
 */
export function professionalProfileUiEnabled(env: EnvLike = process.env): boolean {
  return enabled("PROFESSIONAL_PROFILE_UI_ENABLED", env) && profileDatabaseEnabled(env);
}

/**
 * Read/write brokerage transactions in the database.
 *
 * Requires the profile database flag: transactions are owned by
 * `dashboard_users` rows, and without those there is nobody to own them.
 * Off ⇒ the transactions screen keeps the labelled sample set, except in
 * Production, where it reports not configured (see `transactionsSource`).
 */
export function transactionsDatabaseEnabled(env: EnvLike = process.env): boolean {
  return enabled("TRANSACTIONS_DATABASE_ENABLED", env) && profileDatabaseEnabled(env);
}

/**
 * Read/write brokerage contacts (leads, clients, past clients) in the database.
 * Requires the profile database flag for the same reason transactions do.
 * Off ⇒ the leads screen keeps the labelled sample set, except in
 * Production, where it reports not configured (see `contactsSource`).
 */
export function contactsDatabaseEnabled(env: EnvLike = process.env): boolean {
  return enabled("CONTACTS_DATABASE_ENABLED", env) && profileDatabaseEnabled(env);
}

/** Personal calendar data is independent of CRM and transaction source selection. */
export function calendarDatabaseEnabled(env: EnvLike = process.env): boolean {
  return enabled("CALENDAR_DB_ENABLED", env) && profileDatabaseEnabled(env);
}

/**
 * Show the generated sample brokerage on the Home dashboard.
 *
 * The one sanctioned way a fabricated operational number may reach a screen,
 * and it exists so that "demo this product" does not become a reason to let
 * fiction leak into the real path. Off — the default — a domain that is not
 * connected reports itself as not connected, and Home says so rather than
 * inventing a figure. On, Home serves the sample set and labels it on screen.
 *
 * Deliberately strict: only the exact string "1". A flag that makes the
 * dashboard state things that are not true should never be switched on by a
 * generous reading of a typo.
 *
 * It never overrides a live domain: where real records are configured, the
 * real numbers win and this flag changes nothing.
 */
export function sampleDashboardEnabled(env: EnvLike = process.env): boolean {
  return env.SAMPLE_DASHBOARD_ENABLED === "1";
}

/**
 * Permit AI-prepared actions — the model proposing a change for a human to
 * confirm. Off means the prepare tool is not offered to any provider and the
 * action routes refuse, so the assistant is read-only exactly as it was.
 *
 * Strict: only the exact string "1". This is the flag that lets a model's
 * suggestion become a row a person can commit, and a typo should fail closed.
 *
 * It grants nothing on its own. Every prepared action is still authorized at
 * preparation AND again at execution, still confirmed by a human through the
 * application's own control, and still executed by FortMark rather than by the
 * model.
 */
export function aiActionsEnabled(env: EnvLike = process.env): boolean {
  return env.AI_ACTIONS_ENABLED === "1";
}

/**
 * Hand dashboard authorization to the database.
 *
 * Hard-disabled in Release 1. The constant below is the guard: even if the
 * environment variable is set, this returns false, so a stray Vercel setting
 * cannot silently change who may enter the dashboard mid-release.
 */
const RELEASE_1_FORCES_ALLOWLIST_AUTHORITY = true;

export function databaseAccessControlEnabled(env: EnvLike = process.env): boolean {
  if (RELEASE_1_FORCES_ALLOWLIST_AUTHORITY) return false;
  return enabled("DATABASE_ACCESS_CONTROL_ENABLED", env);
}
