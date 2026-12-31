// TEMPORARY (branch test/gpt-oss-m5e-runtime-acceptance only, DO NOT MERGE).
// Source guards for the M5-E runtime-acceptance diagnostic: isolation, no
// logging, no other system, no caller control, one call, no serialization of
// SDK output, and the permanent code left byte-identical to merged main.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const sha256 = (path) =>
  createHash("sha256")
    .update(readFileSync(join(root, path)))
    .digest("hex");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
function walk(directory, pattern = /\.(ts|tsx|mjs|js|jsx)$/) {
  const out = [];
  if (!existsSync(join(root, directory))) return out;
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory())
      out.push(...walk(path, pattern));
    else if (pattern.test(name)) out.push(path);
  }
  return out;
}

const DIR = "lib/diagnostics/gpt-oss-runtime";
const ROUTE = "app/api/diagnostics/gpt-oss-runtime/route.ts";
const MODULES = Object.freeze({
  gate: `${DIR}/gate.mjs`,
  metadata: `${DIR}/block-metadata.mjs`,
  client: `${DIR}/bedrock-client.mjs`,
  runtime: `${DIR}/runtime.mjs`,
  handler: `${DIR}/handler.mjs`,
});
const DIAGNOSTIC = [ROUTE, ...Object.values(MODULES)];

/** Every module specifier, static or dynamic. */
const imports = (path) =>
  [...code(path).matchAll(/from "([^"]+)"|import\("([^"]+)"\)/g)].map(
    (m) => m[1] ?? m[2],
  );

test("exactly the reviewed diagnostic files exist, each marked DO NOT MERGE", () => {
  assert.deepEqual(walk(DIR).sort(), Object.values(MODULES).sort());
  assert.deepEqual(walk("app/api/diagnostics"), [ROUTE]);
  for (const path of DIAGNOSTIC) {
    assert.match(read(path), /DO NOT MERGE/, path);
  }
});

test("each diagnostic file imports exactly its reviewed modules", () => {
  const expected = {
    [ROUTE]: [
      "../../../../lib/diagnostics/gpt-oss-runtime/handler.mjs",
      "../../../../lib/diagnostics/gpt-oss-runtime/runtime.mjs",
    ],
    [MODULES.gate]: [
      "node:crypto",
      "../../http/bounded-body.mjs",
      "../../schema/strict-json.mjs",
    ],
    [MODULES.metadata]: [],
    [MODULES.client]: [
      "@aws-sdk/client-bedrock-runtime",
      "../../inference/policy.mjs",
      "./block-metadata.mjs",
    ],
    [MODULES.runtime]: [
      "../../inference/policy.mjs",
      "../../server/bedrock-inference.mjs",
      "./bedrock-client.mjs",
    ],
    [MODULES.handler]: [
      "../../inference/policy.mjs",
      "../../inference/provider-request-id.mjs",
      "../../server/request-id.mjs",
      "./block-metadata.mjs",
      "./gate.mjs",
    ],
  };
  for (const [path, list] of Object.entries(expected)) {
    assert.deepEqual(imports(path), list, path);
  }
});

test("the route is thin: force-dynamic, Node.js, runtime loaded only by dynamic import", () => {
  const route = code(ROUTE);
  assert.match(route, /export const dynamic = "force-dynamic";/);
  assert.match(route, /export const runtime = "nodejs";/);
  assert.match(
    route,
    /loadRuntime: \(\) =>\s*import\("\.\.\/\.\.\/\.\.\/\.\.\/lib\/diagnostics\/gpt-oss-runtime\/runtime\.mjs"\),/,
  );
  assert.doesNotMatch(
    route,
    /from "[^"]*runtime\.mjs"/,
    "no static runtime import",
  );
  for (const method of ["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    assert.match(route, new RegExp(`export const ${method} = refuse;`), method);
  }
  assert.equal(route.match(/export async function POST\(/g).length, 1);
  assert.doesNotMatch(
    route,
    /@aws-sdk|bedrock|lib\/server|lib\/inference|answer|kms/i,
  );
  // Nothing AWS-related is reachable by static import from the route.
  for (const path of [MODULES.handler, MODULES.gate, MODULES.metadata]) {
    assert.doesNotMatch(
      code(path),
      /@aws-sdk|bedrock-inference|bedrock-client|runtime\.mjs/,
      path,
    );
  }
});

test("no logging in any diagnostic file", () => {
  for (const path of DIAGNOSTIC) {
    const text = code(path);
    assert.doesNotMatch(text, /\bconsole\./, path);
    assert.doesNotMatch(
      text,
      /structured-log|logEvent|createLogger|process\.stdout|process\.stderr/,
      path,
    );
  }
});

test("no database, KMS, Auth, admission, receipt, signer, persistence, CloudTrail, Support or fetch", () => {
  const banned =
    /db-js|["']pg["']|client-kms|kms-receipt-signer|receipt-signing-key|authenticated-receipt|receipt-store|usage-admission|guest-|lib\/auth|auth-js|pre-invocation|pipeline\.mjs|client-cloudtrail|LookupEvents|cloudtrail|client-support|\bfetch\s*\(|node:(http|https|net|tls|dgram)|api\/infer|insert into|select /i;
  for (const path of DIAGNOSTIC) {
    assert.doesNotMatch(code(path), banned, path);
  }
});

test("only the approved environment variable names are read", () => {
  const names = new Set();
  for (const path of DIAGNOSTIC) {
    for (const m of code(path).matchAll(/"([A-Z][A-Z0-9_]{5,})"/g))
      names.add(m[1]);
  }
  assert.deepEqual([...names].sort(), [
    "AMPLIFY_BACKEND_BRANCH_ARN",
    "SOVEREIGNTY_M5E_DIAGNOSTIC_ENABLED",
    "SOVEREIGNTY_M5E_DIAGNOSTIC_EXPIRES_AT",
    "SOVEREIGNTY_M5E_DIAGNOSTIC_TOKEN",
  ]);
  // process.env is touched only by the route, and handed over whole; the
  // handler reads it only through the gate constants and the existing
  // integrationConfigFromEnv (BEDROCK_MODEL_ID, BEDROCK_REGION).
  assert.deepEqual(
    DIAGNOSTIC.filter((path) => /process\.env/.test(code(path))),
    [ROUTE],
  );
  const handler = code(MODULES.handler);
  assert.match(handler, /integrationConfigFromEnv\(deps\.env\)/);
  assert.doesNotMatch(handler, /deps\.env\[|deps\.env\.[A-Za-z]/);
  const gate = code(MODULES.gate);
  for (const m of gate.matchAll(/env\[([^\]]+)\]/g)) {
    assert.match(m[1], /^(DIAGNOSTIC_ENV|PLATFORM_ENV)\.[A-Z_]+$/, m[1]);
  }
});

test("the token is read from the dedicated header only, compared in constant time", () => {
  const gate = code(MODULES.gate);
  assert.match(
    gate,
    /export const TOKEN_HEADER = "x-sovereignty-diagnostic-token";/,
  );
  assert.equal(
    gate.match(/header\(/g).length,
    2,
    "token header and content type",
  );
  assert.match(gate, /header\(TOKEN_HEADER\)/);
  assert.match(gate, /header\("content-type"\)/);
  assert.match(gate, /timingSafeEqual\(x, y\)/);
  assert.match(gate, /compare = sameToken/);
  assert.doesNotMatch(gate, /searchParams|\.url\b|cookie|authorization/i);
  // Order: method, enablement, ARN, expiry, token syntax, comparison, type.
  const start = gate.indexOf("export function evaluatePreBodyGate");
  const order = [
    'method !== "POST"',
    "DIAGNOSTIC_ENV.ENABLED",
    "PREVIEW_BRANCH_ARN.test",
    "isExpiryCurrentlyValid(env, now)",
    "TOKEN.test(configured)",
    "compare(configured, presented)",
    "isJsonContentType(",
  ].map((needle) => gate.indexOf(needle, start));
  assert.ok(
    order.every((i) => i > start),
    JSON.stringify(order),
  );
  assert.deepEqual(
    [...order].sort((x, y) => x - y),
    order,
    "gate order",
  );
  // The one shared expiry rule: strict instant, strictly before, <= horizon.
  assert.match(
    gate,
    /export function isExpiryCurrentlyValid\(env, now\) \{\s*const expiry = parseExpiry\(env\[DIAGNOSTIC_ENV\.EXPIRES_AT\]\);\s*if \(!Number\.isFinite\(now\) \|\| expiry === null\) return false;\s*return now < expiry && expiry - now <= MAX_EXPIRY_HORIZON_MS;\s*\}/,
  );
  assert.equal(gate.match(/parseExpiry\(env/g).length, 1, "one expiry rule");
});

test("handler order: post-body expiry recheck before budget, config, ID, load and invoke", () => {
  const handler = code(MODULES.handler);
  const start = handler.indexOf(
    "export async function handleGptOssRuntimeDiagnostic",
  );
  const order = [
    "evaluatePreBodyGate(",
    "evaluateBody(request.body)",
    "isExpiryCurrentlyValid(deps.env, deps.now())",
    "deps.budget.take()",
    "integrationConfigFromEnv(deps.env)",
    "createApplicationRequestId(deps.generateId)",
    "deps.loadRuntime()",
    "invocation.invokeOnce()",
  ].map((needle) => handler.indexOf(needle, start));
  assert.ok(
    order.every((i) => i > start),
    JSON.stringify(order),
  );
  assert.deepEqual(
    [...order].sort((x, y) => x - y),
    order,
    "handler order",
  );
  assert.equal(handler.match(/isExpiryCurrentlyValid\(/g).length, 1);
  assert.match(
    handler,
    /if \(!isExpiryCurrentlyValid\(deps\.env, deps\.now\(\)\)\) \{\s*return notFoundResponse\(\);\s*\}/,
    "the recheck refuses with the generic 404",
  );
});

test("tripwires are installed before the SDK, the adapter or any diagnostic module is evaluated", () => {
  const TEST = "tests/m5e-gpt-oss-runtime-diagnostic.test.mjs";
  const text = code(TEST);
  const statics = [...text.matchAll(/^import [^;]* from "([^"]+)";/gm)].map(
    (m) => m[1],
  );
  assert.deepEqual(statics, [
    "node:assert/strict",
    "node:http",
    "node:https",
    "node:net",
    "node:test",
    "node:tls",
  ]);
  const trips = [
    "globalThis.fetch = async () => trip();",
    "tls.connect = trip;",
    "net.createConnection = trip;",
    "console[method] = (...args) => consoleCalls.push([method, args]);",
  ].map((needle) => text.indexOf(needle));
  assert.ok(
    trips.every((i) => i > 0),
    JSON.stringify(trips),
  );
  const lastTrip = Math.max(...trips);
  const firstDynamic = text.indexOf("await import(");
  assert.ok(
    firstDynamic > lastTrip,
    "tripwires before the first dynamic import",
  );
  for (const spec of [
    "@aws-sdk/client-bedrock-runtime",
    "../lib/diagnostics/gpt-oss-runtime/gate.mjs",
    "../lib/diagnostics/gpt-oss-runtime/handler.mjs",
    "../lib/diagnostics/gpt-oss-runtime/runtime.mjs",
    "../lib/diagnostics/gpt-oss-runtime/bedrock-client.mjs",
    "../lib/diagnostics/gpt-oss-runtime/block-metadata.mjs",
    "../lib/server/bedrock-inference.mjs",
    "../app/api/diagnostics/gpt-oss-runtime/route.ts",
  ]) {
    const at = text.indexOf(`"${spec}"`);
    assert.ok(at > lastTrip, `${spec} loaded after the tripwires`);
  }
});

test("no caller control: fixed prompt, policy values, nothing from the body", () => {
  const runtime = code(MODULES.runtime);
  assert.match(
    runtime,
    /export const FIXED_PROMPT = "What is 17 \+ 25\? Reply with only the number\.";/,
  );
  assert.match(
    runtime,
    /inference\.invoke\(\{\s*modelId: INFERENCE_POLICY\.modelId,\s*sourceRegion: INFERENCE_POLICY\.sourceRegion,\s*prompt: FIXED_PROMPT,\s*maxOutputTokens: INFERENCE_POLICY\.maxOutputTokens,\s*stream: false,\s*\}\)/,
  );
  assert.match(runtime, /createClient: \(\) => observed\.client,/);
  const handler = code(MODULES.handler);
  assert.doesNotMatch(handler, /body\.(nonce|prompt|model|region|token)|nonce/);
  const gate = code(MODULES.gate);
  assert.doesNotMatch(gate, /return Object\.freeze\(\{ ok: true, nonce/);
  for (const path of DIAGNOSTIC) {
    assert.doesNotMatch(
      code(path),
      /temperature|maxTokens|inferenceConfig|system:|toolConfig|guardrail|additionalModelRequestFields|profileId|inference-profile/i,
      path,
    );
  }
});

test("one call: one send site, one invoke, no retry loop, no streaming", () => {
  const client = code(MODULES.client);
  assert.equal(
    client.match(/\.send\(/g).length,
    1,
    "exactly one call site: the one real send",
  );
  assert.equal(client.match(/async send\(command, options\)/g).length, 1);
  assert.equal(client.match(/real\.send\(/g).length, 1);
  assert.match(client, /if \(state\.sends !== 0\) \{\s*throw/);
  assert.match(client, /maxAttempts: 1,/);
  assert.match(client, /region: INFERENCE_POLICY\.sourceRegion,/);
  assert.doesNotMatch(client, /ConverseCommand|new ConverseCommand/);
  assert.equal(code(MODULES.runtime).match(/\.invoke\(/g).length, 1);
  assert.match(code(MODULES.runtime), /if \(used\) \{\s*throw/);
  assert.equal(code(MODULES.handler).match(/invokeOnce\(\)/g).length, 1);
  for (const path of [
    MODULES.client,
    MODULES.runtime,
    MODULES.handler,
    MODULES.gate,
    ROUTE,
  ]) {
    assert.doesNotMatch(
      code(path),
      /\bfor\s*\(|\bwhile\s*\(|\bretry|setInterval|setTimeout/i,
      path,
    );
  }
  for (const path of DIAGNOSTIC) {
    assert.doesNotMatch(
      code(path),
      /ConverseStream|InvokeModelWithResponseStream|InvokeModelCommand|stream: true/,
      path,
    );
  }
});

test("no SDK output serialization; the answer value is never read", () => {
  for (const path of DIAGNOSTIC) {
    const count = (code(path).match(/JSON\.stringify\(/g) ?? []).length;
    assert.equal(count, path === MODULES.handler ? 1 : 0, path);
  }
  const handler = code(MODULES.handler);
  assert.match(handler, /JSON\.stringify\(response\)/);
  assert.match(
    handler,
    /const response = \{\s*applicationRequestId,\s*providerRequestId: success\.providerRequestId,\s*invocationStartedAt:/,
  );
  // "answer" appears exactly once: as a key name in RESULT_KEYS.
  assert.equal(handler.match(/\banswer\b/g).length, 1);
  assert.match(handler, /"answer",\s*"inputTokens",/);
  assert.doesNotMatch(
    handler,
    /\$metadata|\.output\b|reasoningText|redactedContent|signature/,
  );
  const metadata = code(MODULES.metadata);
  assert.doesNotMatch(
    metadata,
    /JSON|createHash|\.text\b|reasoningText|redactedContent|signature|toString\(/,
  );
  assert.match(metadata, /Reflect\.ownKeys\(/);
});

test("no permanent code imports the diagnostic", () => {
  const permanent = [...walk("app"), ...walk("lib")].filter(
    (path) => !DIAGNOSTIC.includes(path),
  );
  assert.ok(permanent.length > 20);
  for (const path of permanent) {
    assert.doesNotMatch(
      read(path),
      /lib\/diagnostics|gpt-oss-runtime|SOVEREIGNTY_M5E_/,
      path,
    );
  }
});

test("permanent adapter, policy, composition, packages and configuration are byte-identical to main", () => {
  // SHA-256 of each file at merged main 081f8e0fa2be753de0ec59b80b3177f783703f89.
  const pinned = {
    "lib/server/bedrock-inference.mjs":
      "49231b86ed8fffac1cd292d7e49f3fc169aaee32581e25905f91d429455f594e",
    "lib/server/pre-invocation.ts":
      "eafd0f7d711e5860f237a1ecba4f9cb3e374afcda2a6700a3cf82e1dee0ba59c",
    "lib/inference/policy.mjs":
      "ed4d43f15c340d2408bf74e178bc3f20f29990f036569b1fa75cf5e91e414b24",
    "package.json":
      "bff6584ee98c0bdd0a32b1a7e0ee9d224b5afb4fb32ca8eeff0b459f01309b2c",
    "package-lock.json":
      "1264cb9929aad3ff24613656d2b396c2ffe37e81838f90fd4bba306c4443b2ea",
    "amplify.jsonc":
      "d874011a76408aa1a5d7027b2e46f5f488abc4bf3c1ed905a9b8dca290565172",
    "next.config.ts":
      "ab4c61f6ee100ae43610a18512f1ebcec842bb2405431e1009266173f21cf772",
  };
  for (const [path, hash] of Object.entries(pinned)) {
    assert.equal(sha256(path), hash, path);
  }
});

test("/api/infer stays absent and only the diagnostic route was added", () => {
  assert.equal(existsSync(join(root, "app/api/infer")), false);
  const routes = walk("app", /^route\.(ts|tsx|js|mjs)$/).sort();
  assert.deepEqual(routes, [
    "app/api/diagnostics/gpt-oss-runtime/route.ts",
    "app/api/health/route.ts",
  ]);
});

test("the built browser bundle contains no diagnostic code", () => {
  const files = walk(".next/static", /\.js$/);
  if (files.length === 0) return; // no build output in this checkout
  for (const path of files) {
    assert.doesNotMatch(
      read(path),
      /SOVEREIGNTY_M5E_|x-sovereignty-diagnostic-token|What is 17 \+ 25|gpt-oss-runtime|BedrockRuntimeClient/,
      path,
    );
  }
});
