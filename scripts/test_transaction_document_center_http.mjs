/** Exercise the real HTTP routes with synthetic identity, metadata, and private storage. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "fortmark-document-center-http-"));
const mocks = new Map([
  ["server-only", ""],
  ["next/server", `export const NextResponse = { json: (body, options) => Response.json(body, options) };`],
  ["auth/require-caller", `export async function requireCaller() {
    const state = globalThis.documentCenterHttp;
    return state.auth ? { ok: true, clerkUserId: "synthetic" } : { ok: false, response: Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "private, no-store" } }) };
  }`],
  ["flags", `export const transactionsDatabaseEnabled = () => globalThis.documentCenterHttp.source === "db";`],
  ["transactions/service", `export async function resolveActor() {
    const state = globalThis.documentCenterHttp;
    state.actorResolutions++;
    return { ok: true, value: { actor: { role: state.role, userId: state.ownerId, brokerageKey: "fortmark" }, db: {} } };
  }`],
  ["transactions/document-center-service", `
    export async function readDocumentCenter(_ctx, id) {
      const state = globalThis.documentCenterHttp;
      state.calls.push(["read", id]);
      if (state.throwRead) throw Error("Private PDF secret and provider credential");
      return { ok: true, value: state.center };
    }
    export async function createDocumentVersion(_ctx, id, input, file) {
      const state = globalThis.documentCenterHttp;
      state.calls.push(["upload", id, input, file]);
      return { ok: true, value: state.center };
    }
    export async function getDocumentVersionDownload(_ctx, id, versionId) {
      const state = globalThis.documentCenterHttp;
      state.calls.push(["authorize", id, versionId]);
      if (state.permission === "denied" || state.permission === "lost" && state.gets > 0) return { ok: false, reason: "not_found" };
      if (state.permission === "path-changed" && state.gets > 0) return { ok: true, value: { ...state.metadata, storagePath: state.metadata.storagePath + ".changed" } };
      return { ok: true, value: state.metadata };
    }
  `],
  ["transactions/transaction-file-storage", `export function createTransactionFileStorage() {
    const state = globalThis.documentCenterHttp;
    state.providers++;
    return { enabled: true, async get(path) {
      state.gets++;
      state.calls.push(["get", path]);
      if (state.storageFailure) return { ok: false, reason: state.storageFailure };
      const stream = new ReadableStream({ start(controller) { controller.enqueue(state.pdf); }, cancel() { state.canceled++; } });
      if (state.permission === "allowed" && !state.sizeMismatch) {
        const complete = new ReadableStream({ start(controller) { controller.enqueue(state.pdf); controller.close(); } });
        return { ok: true, sizeBytes: state.pdf.length, stream: complete };
      }
      return { ok: true, sizeBytes: state.pdf.length + Number(state.sizeMismatch), stream };
    } };
  }`],
]);

const entry = String.raw`
import assert from 'node:assert/strict';
import * as collection from './app/api/transactions/[id]/documents/route';
import * as download from './app/api/transactions/[id]/documents/versions/[versionId]/route';
import { MAX_TRANSACTION_ATTACHMENT_BYTES } from './lib/transactions/attachment-format';
import { readClosingDocumentForm } from './lib/transactions/document-center-http';

const ownerId = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const documentId = '33333333-3333-4333-8333-333333333333';
const versionId = '44444444-4444-4444-8444-444444444444';
const context = { params: Promise.resolve({ id, versionId }) };
const url = 'http://localhost/api/transactions/' + id + '/documents';
const revision = '2026-11-17T18:00:00.000Z';
const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const state = globalThis.documentCenterHttp = {
  auth: true, source: 'db', role: 'agent', permission: 'allowed', ownerId, pdf,
  actorResolutions: 0, providers: 0, gets: 0, canceled: 0, calls: [], sizeMismatch: false, storageFailure: '', throwRead: false,
  center: { canUpload: true, updatedAt: revision, documents: [], unresolvedReturns: [] },
  metadata: { contentType: 'application/pdf', filename: 'Original "synthetic" ñ.pdf', sizeBytes: pdf.length, storagePath: 'transaction-files/' + id + '/' + versionId + '.pdf' },
};
const reset = () => Object.assign(state, { actorResolutions: 0, providers: 0, gets: 0, canceled: 0, calls: [] });
function post({ mutate, bytes = pdf, replacement = false } = {}) {
  const body = new FormData();
  body.set('requestId', id);
  body.set('expectedUpdatedAt', revision);
  if (replacement) body.set('documentId', documentId);
  else body.set('title', 'Original closing statement');
  body.set('file', new Blob([bytes], { type: 'image/svg+xml' }), 'Synthetic.pdf');
  mutate?.(body);
  return new Request(url, { method: 'POST', body });
}
function assertPrivate(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
}
const versionRequest = () => new Request(url + '/versions/' + versionId);

async function run() {
  const parsings = [await readClosingDocumentForm(post()), await readClosingDocumentForm(post({ replacement: true }))];
  assert.deepEqual(parsings[0], { ok: true, input: { requestId: id, expectedUpdatedAt: revision, title: 'Original closing statement' }, file: { name: 'Synthetic.pdf', bytes: pdf } });
  assert.deepEqual(parsings[1], { ok: true, input: { requestId: id, expectedUpdatedAt: revision, documentId }, file: { name: 'Synthetic.pdf', bytes: pdf } });
  for (const mutate of [form => form.append('title', 'duplicate'), form => form.set('documentId', documentId), form => form.set('storagePath', 'user/controlled'), form => form.delete('file'), form => form.set('file', 'fake')]) {
    assert.deepEqual(await readClosingDocumentForm(post({ mutate })), { ok: false, reason: 'invalid_attachment' });
  }
  assert.deepEqual(await readClosingDocumentForm(post({ bytes: new Uint8Array(MAX_TRANSACTION_ATTACHMENT_BYTES + 1) })), { ok: false, reason: 'file_too_large' });
  const lies = new Request(url, {
    method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=fake', 'content-length': '1' }, duplex: 'half',
    body: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(MAX_TRANSACTION_ATTACHMENT_BYTES + 32_769)); controller.close(); } }),
  });
  assert.deepEqual(await readClosingDocumentForm(lies), { ok: false, reason: 'file_too_large' });

  state.auth = false;
  assertPrivate(await collection.GET(new Request(url), context), 401);
  assertPrivate(await collection.POST(post(), context), 401);
  assertPrivate(await download.GET(versionRequest(), context), 401);
  assert.equal(state.actorResolutions, 0);
  assert.equal(state.providers, 0);
  state.auth = true;

  state.source = 'sample';
  assertPrivate(await collection.GET(new Request(url), context), 404);
  assertPrivate(await collection.POST(post(), context), 404);
  assertPrivate(await download.GET(versionRequest(), context), 404);
  assert.equal(state.actorResolutions, 0);
  assert.equal(state.providers, 0);
  state.source = 'db';

  assertPrivate(await download.GET(versionRequest(), { params: Promise.resolve({ id, versionId: 'forged' }) }), 404);
  assertPrivate(await download.GET(new Request(url + '?filename=private'), context), 400);
  assert.equal(state.actorResolutions, 0);
  assert.equal(state.providers, 0);
  state.role = 'member';
  assertPrivate(await collection.POST(post(), context), 403);
  assert.deepEqual(state.calls, []);
  state.role = 'agent';

  const list = await collection.GET(new Request(url), context);
  assertPrivate(list, 200);
  assert.deepEqual(await list.json(), state.center);
  assert.equal(state.providers, 0);
  assertPrivate(await collection.POST(new Request(url, { method: 'POST', body: '{}' }), context), 400);
  assert.equal(state.providers, 0);
  const upload = await collection.POST(post({ replacement: true }), context);
  assertPrivate(upload, 200);
  assert.deepEqual(await upload.json(), state.center);
  assert.deepEqual(state.calls, [['read', id], ['upload', id, parsings[1].input, parsings[1].file]]);

  reset();
  state.permission = 'denied';
  const denied = await download.GET(versionRequest(), context);
  assertPrivate(denied, 404);
  assert.deepEqual(await denied.json(), { error: 'Not found' });
  assert.equal(state.providers, 0);
  assert.equal(state.gets, 0);

  for (const permission of ['lost', 'path-changed']) {
    reset();
    state.permission = permission;
    assertPrivate(await download.GET(versionRequest(), context), 404);
    assert.equal(state.canceled, 1, 'a fetched object is canceled when authorization changes while awaiting storage');
  }
  state.permission = 'allowed';

  reset();
  state.sizeMismatch = true;
  assertPrivate(await download.GET(versionRequest(), context), 503);
  assert.equal(state.canceled, 1);
  state.sizeMismatch = false;
  for (const [reason, status] of [['not_found', 404], ['not_configured', 503], ['unavailable', 503]]) {
    state.storageFailure = reason;
    assertPrivate(await download.GET(versionRequest(), context), status);
  }
  state.storageFailure = '';

  reset();
  const saved = await download.GET(versionRequest(), context);
  assertPrivate(saved, 200);
  assert.equal(saved.headers.get('content-type'), 'application/pdf');
  assert.equal(saved.headers.get('content-length'), String(pdf.length));
  assert.equal(saved.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(saved.headers.get('content-security-policy'), 'sandbox');
  assert.equal(saved.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.match(saved.headers.get('content-disposition'), /^attachment; .*Original%20%22synthetic%22%20%C3%B1\.pdf$/);
  assert.equal(saved.headers.has('location'), false);
  assert.ok(!JSON.stringify([...saved.headers]).includes(state.metadata.storagePath));
  assert.deepEqual(new Uint8Array(await saved.arrayBuffer()), pdf);
  assert.deepEqual(state.calls, [['authorize', id, versionId], ['get', state.metadata.storagePath], ['authorize', id, versionId]]);

  const previousMetadata = state.metadata;
  for (const [type, ext, bytes] of [
    ['image/png', 'png', new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ioAAAAASUVORK5CYII=', 'base64'))],
    ['image/jpeg', 'jpg', new Uint8Array([255, 216, 255, 224, 0, 0, 0, 0, 0, 0, 255, 217])],
  ]) {
    state.pdf = bytes;
    state.metadata = { contentType: type, filename: 'Evidence.' + ext, sizeBytes: bytes.length, storagePath: 'transaction-files/' + id + '/' + versionId + '.' + ext };
    const evidence = await download.GET(versionRequest(), context);
    assertPrivate(evidence, 200);
    assert.equal(evidence.headers.get('content-type'), type);
    assert.equal(evidence.headers.get('content-length'), String(bytes.length));
    assert.equal(evidence.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(evidence.headers.get('content-security-policy'), 'sandbox');
    assert.equal(evidence.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.ok(evidence.headers.get('content-disposition').includes('Evidence.' + ext));
    assert.deepEqual(new Uint8Array(await evidence.arrayBuffer()), bytes);
  }
  state.pdf = pdf;
  state.metadata = previousMetadata;

  state.throwRead = true;
  const unexpected = await collection.GET(new Request(url), context);
  assertPrivate(unexpected, 503);
  assert.doesNotMatch(await unexpected.text(), /Private PDF|provider credential/);
  console.log('PASS Document Center HTTP: bounded multipart, authorized private PDF and image responses, post-fetch access check, and safe failure handling.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
`;

try {
  const result = await build({
    stdin: { contents: entry, resolveDir: root, loader: "ts" }, bundle: true, platform: "node", format: "cjs", write: false,
    plugins: [{ name: "document-center-http-test-boundaries", setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => {
        const key = args.path === "./service.ts" && args.importer.endsWith("/lib/transactions/http.ts")
          ? "transactions/service" : [...mocks.keys()].find(name => args.path.replace(/\.ts$/, "").endsWith(name));
        return key ? { path: key, namespace: "synthetic-document-center" } : undefined;
      });
      builder.onLoad({ filter: /.*/, namespace: "synthetic-document-center" }, args => ({ contents: mocks.get(args.path), loader: "ts" }));
    } }],
  });
  const bundle = join(directory, "document-center-http.cjs");
  writeFileSync(bundle, result.outputFiles[0].contents);
  const run = spawnSync(process.execPath, [bundle], { encoding: "utf8", timeout: 30000 });
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  assert.equal(run.status, 0, "Document Center HTTP checks");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
