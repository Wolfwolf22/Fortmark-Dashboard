/** Route contract tests with synthetic caller and data-source configuration. */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const mocked = new Map([
  ["server-only", ""],
  ["next/server", "export const NextResponse = { json: (body, options) => Response.json(body, options) };"],
  ["auth/require-caller", `export async function requireCaller() {
    const state = globalThis.brokerAttentionHttpTest;
    return state.authenticated ? { ok: true, clerkUserId: "test-caller" }
      : { ok: false, response: Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "private, no-store" } }) };
  }`],
  ["flags", "export const transactionsDatabaseEnabled = () => globalThis.brokerAttentionHttpTest.database;"],
  ["transactions/service", `export async function resolveActor(clerkUserId) {
    const state = globalThis.brokerAttentionHttpTest;
    state.lookups.push(clerkUserId);
    return state.hasIdentity ? { ok: true, value: { actor: { userId: "test-assigned-id", role: state.role, brokerageKey: "fixture" }, db: {} } }
      : { ok: false, reason: "no_identity" };
  }`],
  ["transactions/broker-attention-service", `export async function getBrokerAttention(context) {
    const state = globalThis.brokerAttentionHttpTest;
    state.reads.push(context.actor);
    if (state.error) throw new Error("sensitive driver details");
    return ["admin", "broker"].includes(context.actor.role)
      ? { ok: true, value: state.payload }
      : { ok: false, reason: "forbidden" };
  }`],
]);

const { outputFiles } = await build({
  absWorkingDir: root, entryPoints: ["app/api/transactions/broker-attention/route.ts"],
  bundle: true, platform: "node", format: "esm", write: false,
  plugins: [{
    name: "synthetic-broker-attention-boundaries",
    setup(plugin) {
      plugin.onResolve({ filter: /.*/ }, ({ path }) => {
        const clean = path.replace(/\.ts$/, "").replace(/^@\/lib\//, "");
        const key = clean === "../service" || clean === "./service" ? "transactions/service"
          : clean === "../flags" || clean === "./flags" ? "flags" : clean;
        if (mocked.has(key)) return { path: key, namespace: "synthetic-attention" };
      });
      plugin.onLoad({ filter: /.*/, namespace: "synthetic-attention" }, ({ path }) => ({ contents: mocked.get(path), loader: "js" }));
    },
  }],
});
const { GET } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

const payload = { today: "2026-11-17", closingWindowDays: 7, items: [], hasMore: false };
const state = globalThis.brokerAttentionHttpTest = {
  authenticated: false, database: true, hasIdentity: true, role: "broker", lookups: [], reads: [], payload, error: false,
};
const endpoint = "http://localhost/api/transactions/broker-attention";
async function call(status, search = "") {
  const response = await GET(new Request(endpoint + search));
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  return response.json();
}

await call(401);
assert.equal(state.lookups.length, 0);
state.authenticated = true;
state.database = false;
await call(404);
state.database = true;
for (const search of ["?agentId=foreign", "?brokerage=foreign", "?includeDeleted=true"]) await call(400, search);
assert.equal(state.reads.length, 0, "the route does not pass caller-supplied query scope to the service");

state.hasIdentity = false;
await call(403);
assert.equal(state.reads.length, 0);
state.hasIdentity = true;
for (const role of ["agent", "transaction_coordinator", "member"]) {
  state.role = role;
  assert.deepEqual(await call(403), { error: "Forbidden" });
}
for (const role of ["broker", "admin"]) {
  state.role = role;
  assert.deepEqual(await call(200), payload);
  assert.deepEqual(state.reads.at(-1), { userId: "test-assigned-id", role, brokerageKey: "fixture" });
  assert.equal(state.lookups.at(-1), "test-caller");
}

state.error = true;
const errors = [], originalError = console.error;
console.error = (...args) => errors.push(args.join(" "));
try {
  assert.deepEqual(await call(503), { error: "Service unavailable" });
  assert.ok(errors.every(message => !message.includes("sensitive driver details")));
} finally {
  console.error = originalError;
  delete globalThis.brokerAttentionHttpTest;
}
console.log("PASS broker attention HTTP: authentication, sample fail-closed, fixed request scope, private caching and safe errors.");
