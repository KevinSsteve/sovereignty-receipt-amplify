// Source guards for the Task 8.2 permanent POST /api/infer route. They read
// committed source text and fail if a forbidden mechanism appears.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { PIPELINE_FAILURES } from "../lib/inference/pipeline.mjs";
import { RECEIPT_FAILURES } from "../lib/server/authenticated-receipt.mjs";
import { INFER_FAILURES } from "../lib/server/infer-handler.mjs";
import { LOG_FIELDS } from "../lib/server/structured-log.mjs";
// TEMPORARY (branch test/at4-gpt-oss-runtime-policy only, DO NOT MERGE).
import { notAt4Harness } from "./helpers/at4-harness.mjs";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
function walk(directory) {
  const out = [];
  if (!existsSync(join(root, directory))) return out;
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

const ROUTE = "app/api/infer/route.ts";
const HANDLER = "lib/server/infer-handler.mjs";
const RUNTIME = "lib/server/receipt-runtime.mjs";
const importsOf = (path) =>
  [...code(path).matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);
function between(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `section ${start}`);
  return text.slice(from, to);
}
const topLevel = (path) =>
  code(path)
    .split("\n")
    .filter((line) => /^\S/.test(line) && !/^[})\]]/.test(line));

test("the only API routes are health and the permanent /api/infer", () => {
  const routes = walk("app/api").filter((path) =>
    /route\.(ts|js|mjs)$/.test(path),
  );
  // TEMPORARY (DO NOT MERGE): plus the AT-4 harness route on this branch.
  assert.deepEqual(routes.sort(), [
    "app/api/diagnostics/at4-runtime-policy/route.ts",
    "app/api/health/route.ts",
    ROUTE,
  ]);
});

test("the route is thin: dynamic, Node.js, one module-level composition", () => {
  const route = code(ROUTE);
  assert.doesNotMatch(read(ROUTE), /["']use (client|server)["']/);
  assert.match(route, /^export const dynamic = "force-dynamic";$/m);
  assert.match(route, /^export const runtime = "nodejs";$/m);
  assert.equal(route.match(/createInferHandler\(/g).length, 1);
  assert.equal(route.match(/createLogger\(\)/g).length, 1);
  assert.deepEqual(topLevel(ROUTE), [
    'import { createInferHandler } from "../../../lib/server/infer-handler.mjs";',
    'import { serverPreInvocationDeps } from "../../../lib/server/pre-invocation";',
    'import { serverReceiptRuntime } from "../../../lib/server/receipt-runtime.mjs";',
    'import { createLogger } from "../../../lib/server/structured-log.mjs";',
    'export const dynamic = "force-dynamic";',
    'export const runtime = "nodejs";',
    "const infer = createInferHandler({",
    "const handle = (request: Request) => infer.handle(request);",
    "export const POST = handle;",
    "export const GET = handle;",
    "export const PUT = handle;",
    "export const PATCH = handle;",
    "export const DELETE = handle;",
    "export const OPTIONS = handle;",
    "export const HEAD = handle;",
  ]);
  assert.doesNotMatch(
    route,
    /process\.env|searchParams|nextUrl|\.url\b|new Response|Response\.json|\banswer\b|stream|\.get\(/i,
  );
});

test("the handler imports only the boundary, pipeline, policy, validators and request ID", () => {
  assert.deepEqual(importsOf(HANDLER), [
    "../http/bounded-body.mjs",
    "../inference/policy.mjs",
    "../inference/pipeline.mjs",
    "../inference/request-boundary.mjs",
    "../schema/primitives.mjs",
    "../schema/receipt.mjs",
    "./authenticated-receipt-payload.mjs",
    "./request-id.mjs",
    "./strict-data.mjs",
  ]);
  assert.deepEqual(importsOf("lib/server/strict-data.mjs"), ["node:util"]);
});

test("the handler uses only the guest-capable receipt entry point (Task 10.1)", () => {
  const handler = code(HANDLER);
  assert.equal(handler.match(/runReceiptPreInvocationPipeline\(/g).length, 1);
  assert.doesNotMatch(
    handler,
    /runPreInvocationPipeline\b|runAuthenticatedPreInvocationPipeline\b/,
  );
  // Each actor reaches only its own receipt service, selected by the actor
  // type the pipeline derived: create() persists, createGuest() never stores.
  assert.equal(handler.match(/runtime\.create\(/g).length, 1);
  assert.equal(handler.match(/runtime\.createGuest\(/g).length, 1);
  assert.match(
    handler,
    /actorType === "authenticated"\s*\? await runtime\.create\(\{[\s\S]*?\}\)\s*: await runtime\.createGuest\(\{/,
  );
  assert.match(
    handler,
    /\(actorType !== "authenticated" && actorType !== "guest"\) \|\|\s*runtime === null/,
  );
  // The envelope's chain scope must match the actor.
  assert.match(
    handler,
    /const CHAIN_SCOPES = Object\.freeze\(\{ authenticated: "user", guest: "none" \}\);/,
  );
  assert.match(
    handler,
    /readConfirmedReceipt\(created, CHAIN_SCOPES\[actorType\]\)/,
  );
  assert.match(
    handler,
    /envelope\.value\.payload\.chain_scope !== expectedChainScope/,
  );
  // The handler never reads a guest address or pseudonym.
  assert.doesNotMatch(handler, /readGuestSource|viewer|pseudonym|hmac/i);
});

test("the handler does not directly read the URL, query, cookie values or arbitrary headers", () => {
  const handler = code(HANDLER);
  assert.doesNotMatch(
    handler,
    /request\.(url|headers|cookies|nextUrl|json|text|formData|arrayBuffer)|searchParams|URLSearchParams|cookies\(|process\.env|console\.|fetch\(/,
  );
  // The request reaches the pipeline only through the narrow view.
  assert.equal(handler.match(/preInvocationRequestFrom\(request\)/g).length, 1);
});

test("no streaming: every response body is one JSON string", () => {
  const handler = code(HANDLER);
  assert.doesNotMatch(
    handler,
    /ReadableStream|TransformStream|WritableStream|text\/event-stream|\.pipe\(|enqueue\(/,
  );
  const responses = handler.match(/new Response\(/g);
  assert.equal(responses.length, 2, "one failure and one success builder");
  for (const match of handler.matchAll(/new Response\(\s*([^,]+),/g)) {
    assert.match(match[1], /^JSON\.stringify\(/);
  }
});

test("receipt-or-nothing: the answer leaves only through the confirmed-receipt path", () => {
  const handler = code(HANDLER);
  // persisted is true only for the authenticated path; a guest is false.
  assert.equal(handler.match(/persisted:/g).length, 1);
  assert.match(
    handler,
    /persisted: actorType === "authenticated" \? true : false,/,
  );
  assert.equal(handler.match(/answer: value\.answer/g).length, 1);
  assert.equal(
    handler.match(/successResponse\(/g).length,
    2,
    "definition + one call",
  );
  const flow = handler.slice(handler.indexOf("async function handleOnce"));
  const check = flow.indexOf(
    "const confirmed = readConfirmedReceipt(created, CHAIN_SCOPES[actorType]);",
  );
  const success = flow.indexOf("successResponse(confirmed, actorType)");
  assert.ok(check > 0 && success > check);
  assert.equal(
    handler.match(/successResponse\(confirmed, actorType\)/g).length,
    1,
  );
  assert.match(flow, /if \(confirmed === null\) \{/);
  // After the strict read, nothing reads the runtime's original result.
  assert.doesNotMatch(flow.slice(check), /created\.value|created\.ok/);
  assert.match(
    flow,
    /const receiptId = confirmed\.envelope\.payload\.receipt_id;/,
  );
  // The strict reader: exact keys, the answer bounds, the v2 validator copy.
  const reader = between(
    handler,
    "export function readConfirmedReceipt",
    "function dependencyOf",
  );
  assert.match(reader, /readStrictData\(created, RESULT_KEYS\)/);
  assert.match(reader, /readStrictData\(top\.value, VALUE_KEYS\)/);
  assert.match(
    reader,
    /isBoundedUtf8String\(\s*value\.answer,\s*RECEIPT_SOURCE_LIMITS\.minAnswerBytes,\s*RECEIPT_SOURCE_LIMITS\.maxAnswerBytes,\s*\)/,
  );
  assert.match(
    reader,
    /const envelope = validateReceiptEnvelopeV2\(value\.envelope\);/,
  );
  assert.match(reader, /envelope: envelope\.value,/);
  assert.doesNotMatch(reader, /envelope: value\.envelope/);
  assert.match(
    handler,
    /const RESULT_KEYS = Object\.freeze\(\["ok", "value"\]\);\s*const VALUE_KEYS = Object\.freeze\(\["answer", "envelope"\]\);/,
  );
  assert.match(
    flow,
    /runtime\.create\(\{\s*actor: outcome\.actor,\s*prompt: outcome\.prompt,\s*result: outcome\.result,\s*\}\)/,
  );
  assert.equal(flow.match(/runtime\.create\(/g).length, 1);
  // The receipt runtime is requested exactly once, inside the readiness
  // callback, and that resolved runtime is retained for create().
  assert.equal(handler.match(/receiptRuntime\.get\(\)/g).length, 1);
  const readiness = between(
    handler,
    "const readiness = Object.freeze({",
    "\n    });",
  );
  assert.match(
    readiness,
    /async isReady\(\) \{\s*const resolved = await receiptRuntime\.get\(\);/,
  );
  assert.match(readiness, /\(await resolved\.isReady\(\)\) !== true/);
  assert.match(readiness, /runtime = resolved;\s*return true;/);
  assert.ok(
    flow.indexOf("receiptRuntime.get()") >
      flow.indexOf("const readiness = Object.freeze({"),
    "no get() before the readiness callback",
  );
  assert.match(flow, /runtime === null\s*\) \{/);
  // Content references are dropped after use.
  assert.match(flow, /outcome = null;/);
  assert.match(flow, /created = null;/);
});

test("public failures are the design's stable codes only", () => {
  const codes = Object.values(INFER_FAILURES).map((entry) => entry.error);
  assert.deepEqual(codes, [
    ...Object.values(PIPELINE_FAILURES).map((entry) => entry.error),
    "NO_RECEIPT",
    "RECEIPT_PERSISTENCE_FAILED",
  ]);
  for (const name of ["NO_RECEIPT", "RECEIPT_PERSISTENCE_FAILED"]) {
    assert.equal(INFER_FAILURES[name].status, 503);
    assert.ok(Object.values(RECEIPT_FAILURES).includes(name));
  }
  const design = read(".kiro/specs/sovereignty-receipt-mvp/design.md");
  // The two receipt codes are the design's stable errors (section 4.2).
  for (const name of ["NO_RECEIPT", "RECEIPT_PERSISTENCE_FAILED"]) {
    assert.ok(design.includes(`\`${name}\``), name);
  }
  // Failure bodies carry exactly error and request_id, and the same valid
  // application request ID goes into one header; none without a valid ID.
  const handler = code(HANDLER);
  assert.match(
    handler,
    /\? \{ error: entry\.error \}\s*: \{ error: entry\.error, request_id: requestId \};/,
  );
  assert.match(
    handler,
    /export const REQUEST_ID_HEADER = "X-Application-Request-Id";/,
  );
  assert.match(
    handler,
    /if \(requestId !== null\) \{\s*headers\[REQUEST_ID_HEADER\] = requestId;\s*\}/,
  );
  assert.match(
    handler,
    /const requestId = isApplicationRequestId\(candidate\)/,
  );
  assert.doesNotMatch(handler, /providerRequestId|provider_request_id/);
});

test("the logger accepts the receipt failure codes and nothing new", () => {
  const logger = code("lib/server/structured-log.mjs");
  assert.match(
    logger,
    /const RECEIPT_RESULT_CODES = Object\.freeze\(\[\s*"NO_RECEIPT",\s*"RECEIPT_PERSISTENCE_FAILED",\s*\]\);/,
  );
  for (const name of ["NO_RECEIPT", "RECEIPT_PERSISTENCE_FAILED", "OK"]) {
    assert.equal(LOG_FIELDS.result(name), true, name);
  }
  for (const name of ["SERVICE_UNAVAILABLE", "INVALID_SESSION"]) {
    assert.equal(LOG_FIELDS.result(name), true, name);
  }
  assert.equal(LOG_FIELDS.result("WEIRD"), false);
  // Task 8.2 adds exactly the three coarse dependency names.
  assert.match(
    logger,
    /"admission_unavailable",\s*"bedrock",\s*"kms",\s*"database",\s*\]\);/,
  );
  for (const name of ["bedrock", "kms", "database"]) {
    assert.equal(LOG_FIELDS.dependency(name), true, name);
  }
  assert.equal(LOG_FIELDS.dependency("dsql"), false);
  // The handler maps them in one place and never puts them in a response.
  const handler = code(HANDLER);
  assert.match(
    handler,
    /if \(entry === INFER_FAILURES\.INFERENCE_FAILED\) \{\s*return "bedrock";\s*\}\s*if \(entry === INFER_FAILURES\.ADMISSION_UNAVAILABLE\) \{\s*return "database";/,
  );
  assert.match(
    handler,
    /const RECEIPT_DEPENDENCIES = Object\.freeze\(\{\s*NO_RECEIPT: "kms",\s*RECEIPT_PERSISTENCE_FAILED: "database",\s*\}\);/,
  );
  const responses = between(
    handler,
    "export function inferFailureResponse",
    "function successResponse",
  );
  assert.doesNotMatch(responses, /dependency|bedrock|kms|database/);
  assert.deepEqual(Object.keys(LOG_FIELDS), [
    "event",
    "requestId",
    "route",
    "result",
    "durationMs",
    "inputTokens",
    "outputTokens",
    "policyId",
    "receiptId",
    "dependency",
  ]);
});

test("the runtime reads three named variables and imports the manifest statically", () => {
  const runtime = code(RUNTIME);
  assert.equal(runtime.match(/process\.env/g).length, 1);
  assert.match(
    runtime,
    /createReceiptRuntime\(\{ env: process\.env, manifest: KEY_MANIFEST_V1 \}\)/,
  );
  assert.match(
    runtime,
    /^import KEY_MANIFEST_V1 from "\.\.\/\.\.\/public\/keys\/v1\.json" with \{ type: "json" \};$/m,
  );
  assert.equal(
    runtime.match(/readVariable\(env, /g).length,
    4,
    "definition plus three reads",
  );
  assert.match(runtime, /readVariable\(env, KMS_KEY_ARN_ENV\)/);
  assert.match(runtime, /readVariable\(env, APPLICATION_VERSION_ENV\)/);
  assert.match(runtime, /readVariable\(env, SIGNING_KEY_ID_ENV\)/);
  assert.match(
    runtime,
    /export const SIGNING_KEY_ID_ENV = "SOVEREIGNTY_SIGNING_KEY_ID";/,
  );
  // Task 8.4: a strict 32-byte base64url key ID, with no fallback.
  assert.match(runtime, /!isBase64Url32\(signingKeyId\)/);
  assert.doesNotMatch(
    runtime,
    /fetch\(|console\.|AWS_|npm_package|VERCEL|GIT_|package\.json|Date\.now|new Date|deployment/i,
  );
  // Nothing runs at import except the async lazy value.
  const calls = topLevel(RUNTIME).filter(
    (line) =>
      !/^(import|export (async )?function|function|const [A-Z_]+ = |export const [A-Z_]+ = )/.test(
        line,
      ),
  );
  assert.deepEqual(calls, [
    "export const serverReceiptRuntime = createAsyncLazyValue(() =>",
  ]);
  // The active key passes importManifestKey before anything is built, and
  // the service receives the validated copy.
  assert.match(runtime, /importKey = importManifestKey,/);
  const build = runtime.slice(
    runtime.indexOf("export async function createReceiptRuntime"),
  );
  const importAt = build.indexOf("await importKey(");
  assert.ok(importAt > 0);
  assert.ok(build.indexOf("createStore()") > importAt);
  assert.ok(build.indexOf("createSigner({") > importAt);
  assert.match(build, /if \(!isImportedVerificationKey\(imported\)\) \{/);
  // The import result and the key, the store and the signer are each read
  // strictly before the service is built.
  assert.match(runtime, /readStrictData\(imported, IMPORT_RESULT_KEYS\)/);
  assert.match(runtime, /key instanceof globalThis\.CryptoKey/);
  assert.match(runtime, /key\.extractable === false/);
  assert.match(runtime, /algorithm\.namedCurve === "P-256"/);
  assert.match(runtime, /usages\[0\] === "verify"/);
  assert.match(runtime, /narrowFunctions\(createStore\(\), STORE_KEYS\)/);
  assert.match(
    runtime,
    /narrowFunctions\(\s*createSigner\(\{ keyArn, keyId \}\),\s*SIGNER_KEYS,?\s*\)/,
  );
  assert.match(build, /createSigner: signerFor,/);
  assert.match(build, /store: validatedStore,/);
  const order = [
    "receiptRuntimeConfigFrom(env)",
    "selectSigningKey(manifest, signingKeyId)",
    "await importKey(",
    "createStore()",
    "createSigner({ keyArn, keyId })",
    "createService({",
  ].map((marker) => build.indexOf(marker));
  assert.ok(
    order.every((at) => at > 0),
    "every step present",
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
    "fixed order",
  );
  assert.doesNotMatch(runtime, /selectActiveSigningKey/);
  assert.match(
    build,
    /const signerFor = \(requestedKeyId\) =>\s*requestedKeyId === keyId \? validatedSigner : null;/,
  );
  // Only the authenticated service receives the store.
  assert.match(
    build,
    /createGuestService\(\{\s*createSigner: signerFor,\s*manifest: validated,\s*keyId,\s*applicationVersion,\s*\}\)/,
  );
  assert.equal(build.match(/createStore\(\)/g).length, 1);
  assert.equal(build.match(/createSigner\(\{ keyArn, keyId \}\)/g).length, 1);
  assert.match(build, /manifest: validated,/);
  // Beyond the shape, the version rule refuses only the all-zero sentinel.
  assert.match(runtime, /const ALL_ZERO_VERSION = "0"\.repeat\(40\);/);
  assert.match(
    runtime,
    /return isApplicationVersion\(value\) && value !== ALL_ZERO_VERSION;/,
  );
  assert.doesNotMatch(runtime, /\\1\*/);
  for (const path of [...walk("app"), ...walk("lib")].filter(notAt4Harness)) {
    if (!/\.(ts|tsx|mjs|js)$/.test(path)) continue;
    assert.doesNotMatch(code(path), /fetch\([^)]*keys\/v1\.json/, path);
    if (path !== RUNTIME) {
      assert.doesNotMatch(
        code(path),
        /SOVEREIGNTY_KMS_KEY_ARN|SOVEREIGNTY_APPLICATION_VERSION|SOVEREIGNTY_SIGNING_KEY_ID/,
        path,
      );
    }
  }
});

test("no committed ARN, account ID or request ID in the new sources and evidence", () => {
  for (const path of [
    ROUTE,
    HANDLER,
    RUNTIME,
    "docs/evidence/receipts/authenticated-infer-route-local.md",
    "docs/evidence/receipts/authenticated-infer-route-live.md",
    "docs/evidence/receipts/receipt-chain-order-defect.md",
    "docs/evidence/receipts/receipt-failure-and-latency-live.md",
  ]) {
    const text = read(path);
    assert.doesNotMatch(text, /arn:aws:kms:[^`\s]*:[0-9]{12}:/, path);
    assert.doesNotMatch(
      text,
      /\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/,
      path,
    );
    assert.doesNotMatch(text, /\.rds\.amazonaws\.com|\.dsql\./, path);
  }
});

test("Tasks 8.2 and 8.3 are complete (local, live, defect and Task 8.3 records); Task 7.4 is superseded; Tasks 8.4, 9.1, 10.1 and 10.2 are complete (Release 1 preview gate)", () => {
  const tasks = read(".kiro/specs/sovereignty-receipt-mvp/tasks.md");
  for (const id of ["8.2", "8.3"]) {
    assert.match(
      tasks,
      new RegExp(`^- \\[x\\] \\*\\*${id.replace(".", "\\.")} `, "m"),
      `${id} complete`,
    );
  }
  assert.match(tasks, /^- \[x\] \*\*7\.4 /m, "7.4 superseded");
  assert.match(tasks, /\*\*Superseded \(2026-12-31\):\*\*/, "7.4 note");
  for (const id of ["8.4", "9.1", "10.1", "10.2"]) {
    assert.match(
      tasks,
      new RegExp(`^- \\[x\\] \\*\\*${id.replace(".", "\\.")} `, "m"),
      id,
    );
  }
  for (const doc of [
    "docs/release/production-readiness-plan.md",
    "docs/security/production-dependency-risk-review.md",
  ]) {
    assert.ok(tasks.includes(doc), doc);
    assert.equal(existsSync(join(root, doc)), true, doc);
  }
  assert.match(
    read("docs/security/production-dependency-risk-review.md"),
    /^\*\*Status:\*\* accepted for production with the six conditions in section 4, by Product Owner decision of 2027-01-01, recorded in Task 14\.1$/m,
  );
  assert.equal(existsSync(join(root, "app/api/infer/route.ts")), true);
  for (const doc of [
    "docs/evidence/receipts/authenticated-infer-route-live.md",
    "docs/evidence/receipts/receipt-chain-order-defect.md",
    "docs/evidence/receipts/receipt-failure-and-latency-live.md",
  ]) {
    assert.ok(tasks.includes(doc), doc);
    assert.equal(existsSync(join(root, doc)), true, doc);
  }
  assert.match(
    read("docs/evidence/receipts/receipt-failure-and-latency-live.md"),
    /\*\*Task 8\.3 live acceptance passes\.\*\*/,
  );
  assert.match(
    read("docs/evidence/receipts/receipt-chain-order-defect.md"),
    /\*\*Live validation passed\.\*\*/,
  );
  assert.match(
    tasks,
    /\*\*Reopened \(2026-12-31\): the chain stops at 10 receipts\.\*\*/,
  );
  assert.match(
    tasks,
    /\*\*Closed again \(2026-12-31\): the chain continues past 10 receipts\.\*\*/,
  );
  assert.equal(existsSync(join(root, ROUTE)), true);
  const LIVE = "docs/evidence/receipts/authenticated-infer-route-live.md";
  assert.ok(tasks.includes(LIVE));
  assert.equal(existsSync(join(root, LIVE)), true);
  assert.match(read(LIVE), /\*\*Task 8\.2 live acceptance passes\.\*\*/);
  assert.match(read(LIVE), /authenticated-only until Task 10\.1/);
  for (const id of ["8.4", "9.1", "10.1", "10.2"]) {
    assert.match(
      tasks,
      new RegExp(`^- \\[x\\] \\*\\*${id.replace(".", "\\.")} `, "m"),
      id,
    );
  }
  const EVIDENCE = "docs/evidence/receipts/authenticated-infer-route-local.md";
  assert.ok(tasks.includes(EVIDENCE));
  assert.equal(existsSync(join(root, EVIDENCE)), true);
  assert.match(read(EVIDENCE), /authenticated-only until Task 10\.1/);
});
