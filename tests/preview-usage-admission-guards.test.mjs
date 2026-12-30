// TEMPORARY source guards for the preview-only Task 7.2 admission harness.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

function walk(directory) {
  const out = [];
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

const HARNESS_CODE = [
  "lib/diagnostics/usage-admission/admission-loader.mjs",
  "lib/diagnostics/usage-admission/gate.mjs",
  "lib/diagnostics/usage-admission/handler.mjs",
  "lib/diagnostics/usage-admission/phases.mjs",
  "lib/diagnostics/usage-admission/timeout-probe.mjs",
  "app/api/diagnostics/usage-admission/route.ts",
];
const TEMPORARY_FILES = [
  ...HARNESS_CODE,
  "tests/preview-usage-admission-diagnostic.test.mjs",
  "tests/preview-usage-admission-guards.test.mjs",
  "docs/evidence/inference/usage-admission-preview-test-plan.md",
];

test("every temporary file carries the do-not-merge marker, and no other harness file exists", () => {
  for (const path of TEMPORARY_FILES) {
    assert.match(read(path), /DO NOT MERGE/, path);
  }
  const present = [
    ...walk("lib/diagnostics"),
    ...walk("app/api/diagnostics"),
  ].filter((path) => /\.(mjs|ts|tsx|js)$/.test(path));
  assert.deepEqual(present.sort(), [...HARNESS_CODE].sort());
  assert.match(
    read("tests/usage-admission-guards.test.mjs"),
    /TEMPORARY \(branch test\/preview-usage-admission only, DO NOT MERGE\)/,
  );
});

test("temporary code is imported only by temporary code and is never linked in the UI", () => {
  for (const path of [...walk("app"), ...walk("lib")]) {
    if (HARNESS_CODE.includes(path) || !/\.(mjs|ts|tsx|js)$/.test(path))
      continue;
    assert.doesNotMatch(
      read(path),
      /diagnostics\/usage-admission|\/api\/diagnostics/,
      path,
    );
  }
});

test("phases are fixed: no client count, key, address, SQL or window", () => {
  const phases = code("lib/diagnostics/usage-admission/phases.mjs");
  // Exactly 10: larger reopens the relay-capacity risk, below 6 cannot show
  // the sixth-request denial, and anything but a literal is not fixed.
  assert.match(phases, /export const GUEST_BURST_SIZE = 10;/);
  assert.equal((phases.match(/GUEST_BURST_SIZE/g) ?? []).length, 2);
  assert.match(phases, /export const AUTHENTICATED_BATCH_SIZE = 20;/);
  assert.match(phases, /Array\.from\(\{ length: GUEST_BURST_SIZE \}/);
  assert.match(phases, /index < AUTHENTICATED_BATCH_SIZE;/);
  const admits = [
    ...phases.matchAll(
      /(?<!function )timedAdmit\(\s*admission,\s*([^,]+?),\s*clock,?\s*\)/g,
    ),
  ].map((m) => m[1].trim());
  assert.deepEqual(
    admits.sort(),
    [
      "AUTHENTICATED",
      "AUTHENTICATED",
      "guestRequest(guestSource())",
      "request",
    ].sort(),
  );
  assert.match(phases, /const request = guestRequest\(guestSource\(\)\);/);

  const handler = code("lib/diagnostics/usage-admission/handler.mjs");
  const bodyFields = [...handler.matchAll(/\bbody\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(bodyFields)].sort(), ["nonce", "ok", "phase"]);
  assert.deepEqual(
    [...handler.matchAll(/headers\.get\(([^)]*)\)/g)].map((m) => m[1]),
    ["name", "GUEST_SOURCE_HEADER"],
  );
  assert.match(
    handler,
    /const GUEST_SOURCE_HEADER = "CloudFront-Viewer-Address";/,
  );

  const gate = code("lib/diagnostics/usage-admission/gate.mjs");
  assert.match(
    gate,
    /keys\.length !== 2 \|\| keys\[0\] !== "nonce" \|\| keys\[1\] !== "phase"/,
  );
  assert.match(gate, /export const MAX_BODY_BYTES = 512;/);
});

test("the only SQL is the fixed read-only probe, never parameterized by input", () => {
  const all = HARNESS_CODE.map(code).join("\n");
  assert.doesNotMatch(
    all,
    /\b(insert\s+into|update\s+[\w."]+\s+set|delete\s+from|truncate|begin|commit|alter|drop|grant|create\s+table|usage_counters|admit_request)\b/i,
  );
  const probe = code("lib/diagnostics/usage-admission/timeout-probe.mjs");
  assert.match(
    probe,
    /export const TIMEOUT_PROBE_SQL = "select pg_sleep\(5\)";/,
  );
  const queries = [...all.matchAll(/\.query\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(queries, ["TIMEOUT_PROBE_SQL"]);
  assert.equal((all.match(/\bselect\b/gi) ?? []).length, 1);
});

test("nothing logs or returns the raw address, pseudonym or key", () => {
  for (const path of HARNESS_CODE) {
    const text = code(path);
    assert.doesNotMatch(text, /\bconsole\s*\.|process\.(stdout|stderr)/, path);
    assert.doesNotMatch(
      text,
      /guestPseudonym|createHmac|SOVEREIGNTY_GUEST_HMAC_KEY|actor_key|actorKey/,
      path,
    );
  }
  const phases = code("lib/diagnostics/usage-admission/phases.mjs");
  const response = phases.slice(phases.indexOf("export function responseBody"));
  assert.doesNotMatch(response, /cloudFrontViewerAddress|guestSource|header/i);
});

test("the adapter is a module-level lazy singleton, never built per request", () => {
  const route = code("app/api/diagnostics/usage-admission/route.ts");
  const post = route.slice(route.indexOf("export async function POST"));
  const top = route.slice(0, route.indexOf("export async function POST"));
  assert.match(top, /^const admission = createLazySingleton\(/m);
  assert.match(top, /^const timeoutProbe = createLazySingleton\(/m);
  assert.doesNotMatch(
    post,
    /createAdmission|createTimeoutProbe|createLazySingleton|import\(/,
  );
  assert.match(post, /admission,\s*timeoutProbe,/);
  const staticImports = [
    ...route.matchAll(/^import[\s\S]*?from\s+"([^"]+)";/gm),
  ].map((m) => m[1]);
  assert.deepEqual(staticImports, [
    "../../../../lib/diagnostics/usage-admission/handler.mjs",
  ]);
  const handler = code("lib/diagnostics/usage-admission/handler.mjs");
  assert.doesNotMatch(
    handler,
    /createAdmission|createUsageAdmissionAdapter|createTimeoutProbe|import\(|db-js|["']pg["']/,
  );
  assert.match(handler, /promise \?\?= /);
});

test("no background work, production resource, Bedrock or KMS", () => {
  for (const path of HARNESS_CODE) {
    const text = code(path);
    assert.doesNotMatch(
      text,
      /setInterval|setTimeout|\.unref\(|waitUntil|\bafter\(|child_process|spawn\(|nohup|queueMicrotask/,
      path,
    );
    assert.doesNotMatch(text, /production/i, path);
    assert.doesNotMatch(
      text,
      /bedrock|\bkms\b|@aws-sdk|Converse|InvokeModel|SignCommand|lib\/inference/i,
      path,
    );
  }
  assert.match(
    code("lib/diagnostics/usage-admission/gate.mjs"),
    /environment\\\/preview\\\/branch\\\/source-upload\$\//,
  );
  assert.equal(existsSync(join(root, "app/api/infer")), false);
  assert.match(
    read(".kiro/specs/sovereignty-receipt-mvp/tasks.md"),
    /^- \[ \] \*\*7\.2 /m,
  );
});

test("the gate checks expiry before the token and refuses with one 404", () => {
  const gate = code("lib/diagnostics/usage-admission/gate.mjs");
  const order = [
    'method !== "POST"',
    "DIAGNOSTIC_ENV.ENABLED",
    "PREVIEW_BRANCH_ARN.test",
    "parseExpiry(env",
    "sameToken(configured",
    "isJsonContentType(",
  ].map((needle) => gate.indexOf(needle));
  assert.ok(order.every((index) => index > 0));
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
  assert.match(
    gate,
    /export const MAX_EXPIRY_HORIZON_MS = 2 \* 60 \* 60 \* 1000;/,
  );
});
