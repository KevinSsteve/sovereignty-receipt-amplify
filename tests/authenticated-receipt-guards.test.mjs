// Source guards for the Task 8.2 local receipt persistence flow.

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
  if (!existsSync(join(root, directory))) return out;
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory()) out.push(...walk(path));
    else if (/\.(ts|tsx|mjs|js|jsx)$/.test(name)) out.push(path);
  }
  return out;
}

const STORE = "lib/server/receipt-store.mjs";
const ORCHESTRATOR = "lib/server/authenticated-receipt.mjs";
const PAYLOAD = "lib/server/authenticated-receipt-payload.mjs";
const SIGNING_KEY = "lib/server/receipt-signing-key.mjs";
// Task 10.1: the guest receipt service uses the payload builder and key
// selection, and never the store (tests/guest-receipt.test.mjs).
const GUEST_SERVICE = "lib/server/guest-receipt.mjs";
const NEW_MODULES = [STORE, ORCHESTRATOR, PAYLOAD, SIGNING_KEY, GUEST_SERVICE];
const APP_AND_LIB = [...walk("app"), ...walk("lib")];
const store = code(STORE);
const orchestrator = code(ORCHESTRATOR);

function between(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `section ${start}`);
  return text.slice(from, to);
}

// Task 8.2 wires the permanent route. It is the only app file that reaches
// lib/server, and it reaches the receipt modules only through the runtime
// composition, which is the only lib module that imports them.
const ROUTE = "app/api/infer/route.ts";
const RUNTIME = "lib/server/receipt-runtime.mjs";
const ROUTE_IMPORTS = [
  "../../../lib/server/infer-handler.mjs",
  "../../../lib/server/pre-invocation",
  "../../../lib/server/receipt-runtime.mjs",
  "../../../lib/server/structured-log.mjs",
];
const importsOf = (path) =>
  [...code(path).matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);

test("only /api/infer reaches the receipt modules, through the runtime composition", () => {
  assert.equal(existsSync(join(root, ROUTE)), true);
  assert.deepEqual(importsOf(ROUTE), ROUTE_IMPORTS);
  assert.deepEqual(
    readdirSync(join(root, "app/api/infer")),
    ["route.ts"],
    "one route file only",
  );
  for (const path of walk("app")) {
    if (path === ROUTE) continue;
    if (path === "app/api/health/route.ts") {
      // Task 11.1: the health route imports exactly the health module.
      assert.deepEqual(importsOf(path), [
        "../../../lib/server/health-probe.mjs",
      ]);
      continue;
    }
    assert.doesNotMatch(
      code(path),
      /authenticated-receipt|guest-receipt|receipt-store|receipt-signing-key|kms-receipt-signer|receipt-runtime|infer-handler|lib\/server/,
      path,
    );
  }
  assert.doesNotMatch(code(GUEST_SERVICE), /receipt-store|db-js|\bpg\b/);
  assert.doesNotMatch(
    code(ROUTE),
    /authenticated-receipt|receipt-store|receipt-signing-key|kms-receipt-signer/,
  );
  for (const path of APP_AND_LIB) {
    if (/^\s*["']use client["']/m.test(read(path))) {
      assert.doesNotMatch(
        code(path),
        /receipt-store|authenticated-receipt|receipt-runtime|infer-handler/,
        path,
      );
    }
  }
  // In lib, only the receipt modules themselves and the runtime composition
  // import the orchestrator, store or key selection. The handler imports
  // exactly one name from the payload module, the answer bounds, and
  // nothing from the store, orchestrator or key selection.
  const HANDLER = "lib/server/infer-handler.mjs";
  assert.deepEqual(
    [
      ...code(HANDLER).matchAll(
        /import \{([^}]*)\} from "\.\/authenticated-receipt[^"]*"/g,
      ),
    ].map((m) => m[1].trim()),
    ["RECEIPT_SOURCE_LIMITS"],
  );
  assert.doesNotMatch(
    code(HANDLER),
    /authenticated-receipt\.mjs|receipt-store|receipt-signing-key/,
  );
  for (const path of APP_AND_LIB) {
    if (
      NEW_MODULES.includes(path) ||
      path === RUNTIME ||
      path === ROUTE ||
      path === HANDLER
    ) {
      continue;
    }
    assert.doesNotMatch(
      code(path),
      /authenticated-receipt|receipt-store|receipt-signing-key/,
      path,
    );
  }
  // Only the route imports the runtime composition.
  for (const path of APP_AND_LIB) {
    if (path === ROUTE) continue;
    assert.doesNotMatch(code(path), /receipt-runtime/, path);
  }
});

test("SQL exists only in the store, and only the two approved statements", () => {
  const sqlish =
    /\b(select\s+[\w*(]|insert\s+into|update\s+\w+\s+set|delete\s+from|truncate\s|create\s+table|alter\s+table|drop\s+table|pg_advisory)/i;
  for (const path of APP_AND_LIB) {
    if (path === STORE || path === "lib/server/usage-admission.mjs") continue;
    if (path === "lib/server/health-probe.mjs") {
      // Task 11.1: the constant readiness probe, and nothing else.
      assert.equal(code(path).match(sqlish)?.[0], "select 1");
      assert.match(
        code(path),
        /export const HEALTH_SQL = "select 1 as ready";/,
      );
      continue;
    }
    assert.doesNotMatch(code(path), sqlish, path);
  }
  const literals = [...store.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
  assert.equal(
    literals.length,
    2,
    "exactly two template literals: the statements",
  );
  for (const literal of literals) {
    assert.doesNotMatch(literal, /\$\{/, "no interpolation in SQL");
  }
  assert.equal(
    store.match(
      /export const RECEIPT_READ_LATEST_SQL = `select r\.sequence::text as sequence, r\.payload_hash\n from public\.receipts as r\n where r\.owner_id = \$1::text\n order by r\.sequence desc\n limit 1`;/g,
    )?.length,
    1,
  );
  assert.equal(
    store.match(
      /export const RECEIPT_INSERT_SQL = `insert into public\.receipts\n \(receipt_id, owner_id, sequence, previous_receipt_hash,\n  canonical_payload, payload_hash, signature_der, key_id\)\n values\n \(\$1::uuid, \$2::text, \$3::bigint, \$4::text,\n  \$5::text, \$6::text, \$7::text, \$8::text\)\n on conflict \(owner_id, sequence\) do nothing\n returning receipt_id::text as receipt_id`;/g,
    )?.length,
    1,
  );
  // Only these two constants are ever passed as SQL.
  const sqlArgs = [...store.matchAll(/(?<!function )runFixed\(\s*(\w+),/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(sqlArgs.sort(), [
    "RECEIPT_INSERT_SQL",
    "RECEIPT_READ_LATEST_SQL",
  ]);
  assert.equal(store.match(/client\.query\(/g).length, 1, "one query site");
  assert.match(store, /client\.query\(sql, parameters\)/);
  assert.doesNotMatch(store, /\+\s*["'`]|["'`]\s*\+|\.concat\(|\.join\(/);
});

test("no mutation, DDL, lock, transaction, Data API or generic query", () => {
  for (const path of NEW_MODULES) {
    const text = code(path);
    assert.doesNotMatch(
      text,
      /\b(update|delete|truncate|drop|alter|grant|revoke)\s+(from\s+|table\s+|public\.|on\s+)/i,
      path,
    );
    assert.doesNotMatch(text, /pg_advisory|advisory/i, path);
    assert.doesNotMatch(
      text,
      /\b(begin|commit|rollback|savepoint)\b\s*;?["'`]/i,
      path,
    );
    assert.doesNotMatch(
      text,
      /createDataClient|generateClient|data-js|graphql/i,
      path,
    );
  }
  const exposed = store.slice(store.lastIndexOf("  return Object.freeze({"));
  const methods = [...exposed.matchAll(/^\s{4}async (\w+)\(/gm)].map(
    (m) => m[1],
  );
  assert.deepEqual(methods.sort(), ["insertComplete", "readLatest"]);
  assert.doesNotMatch(
    store,
    /\bquery\s*:|\bexecute\s*\(|\bexport function runFixed/,
  );
  assert.match(store, /^ {2}async function runFixed\(/m, "runFixed is private");
});

test("the store uses db-js and pg with one client per operation, ended in finally", () => {
  assert.match(store, /from "@aws-amplifygen3\/db-js";/);
  assert.match(store, /import pg from "pg";/);
  assert.match(store, /connector \?\?= createConnector\(\);/);
  assert.equal(store.match(/new PgClient\(/g).length, 1);
  assert.match(
    store,
    /finally \{\s*if \(client\) \{\s*try \{\s*await client\.end\(\);/,
  );
  assert.doesNotMatch(store, /new pg\.Pool|Pool\(|process\.env|console|logger/);
  for (const [name, value] of [
    ["connectionTimeoutMillis", 5000],
    ["statementTimeoutMillis", 3000],
    ["queryTimeoutMillis", 4000],
  ]) {
    assert.match(store, new RegExp(`${name}: ${value},`));
  }
  assert.match(store, /applicationName: "sovereignty-receipt-persistence",/);
  // A conflict is detected from zero returned rows only, never from errors.
  assert.doesNotMatch(
    store,
    /23505|unique_violation|\.code\b|\.detail\b|\.constraint\b|\.message\b/,
  );
});

test("receipt inserts happen only through the store", () => {
  for (const path of APP_AND_LIB) {
    if (path === STORE) continue;
    assert.doesNotMatch(code(path), /public\.receipts|insert into/i, path);
  }
  assert.equal(orchestrator.match(/store\.insertComplete\(/g).length, 1);
  assert.equal(orchestrator.match(/store\.readLatest\(/g).length, 1);
});

test("at most three attempts; only a confirmed conflict retries", () => {
  assert.match(orchestrator, /export const MAX_RECEIPT_ATTEMPTS = 3;/);
  assert.match(
    orchestrator,
    /for \(let attempt = 1; attempt <= MAX_RECEIPT_ATTEMPTS; attempt \+= 1\) \{/,
  );
  assert.equal(
    orchestrator.match(/\bfor \(/g).length,
    1,
    "only the attempt loop",
  );
  assert.doesNotMatch(orchestrator, /\bwhile\s*\(|setTimeout|retry\(|\bdo \{/);
  const loop = between(
    orchestrator,
    "for (let attempt = 1;",
    "async create(input)",
  );
  assert.equal(loop.match(/\bcontinue;/g).length, 1);
  assert.match(
    loop,
    /if \(inserted === INSERT_RESULTS\.CONFLICT\) \{\s*continue;\s*\}\s*return failure\(RECEIPT_FAILURES\.RECEIPT_PERSISTENCE_FAILED\);/,
  );
});

test("the answer is returned only after a confirmed insert", () => {
  assert.equal(orchestrator.match(/ok: true,/g).length, 1, "one success shape");
  assert.equal(
    orchestrator.match(/\{ answer: built\.value\.answer, envelope \}/g).length,
    1,
  );
  assert.match(
    orchestrator,
    /if \(inserted === INSERT_RESULTS\.INSERTED\) \{\s*return Object\.freeze\(\{\s*ok: true,\s*value: Object\.freeze\(\{ answer: built\.value\.answer, envelope \}\),\s*\}\);/,
  );
  const insertAt = orchestrator.indexOf("store.insertComplete(row)");
  const successAt = orchestrator.indexOf("ok: true,");
  assert.ok(insertAt > 0 && successAt > insertAt);
  // Failures carry only a fixed error code.
  assert.match(
    orchestrator,
    /function failure\(error\) \{\s*return Object\.freeze\(\{ ok: false, error \}\);/,
  );
});

test("every signature is verified against the manifest before the row is built", () => {
  const signAt = orchestrator.indexOf("signer.sign(");
  const verifyAt = orchestrator.indexOf(
    "await verifySignedEnvelope(signedResult.value, key)",
  );
  const rowAt = orchestrator.indexOf("deriveReceiptRow({\n        envelope");
  const insertAt = orchestrator.indexOf("store.insertComplete(row)");
  assert.ok(
    signAt > 0 && verifyAt > signAt && rowAt > verifyAt && insertAt > rowAt,
  );
  assert.match(
    orchestrator,
    /const envelope = await verifySignedEnvelope\(signedResult\.value, key\);\s*if \(envelope === null\) \{\s*return failure\(RECEIPT_FAILURES\.NO_RECEIPT\);/,
  );
  const signingKey = code(SIGNING_KEY);
  // One strict frozen copy is validated, verified and returned.
  assert.match(
    signingKey,
    /const validated = validateReceiptEnvelopeV2\(envelope\);\s*if \(!validated\.ok\) \{\s*return null;\s*\}\s*const copy = validated\.value;\s*const verdict = await verifyReceipt\(copy, signingKey\.manifest\);/,
  );
  assert.match(signingKey, /return copy;/);
  assert.doesNotMatch(signingKey, /verifyReceipt\(envelope/);
  assert.match(signingKey, /v\.verified === true &&/);
  // Task 8.4: the configured key ID selects exactly one manifest key, which
  // must be active; no other key is a fallback.
  assert.match(
    signingKey,
    /export function selectSigningKey\(manifest, keyId\) \{\s*try \{\s*if \(!isBase64Url32\(keyId\)\) \{\s*return MISCONFIGURED;/,
  );
  assert.match(
    signingKey,
    /const matching = validated\.value\.keys\.filter\(\s*\(key\) => key\.key_id === keyId,?\s*\);\s*if \(matching\.length !== 1 \|\| matching\[0\]\.status !== "active"\) \{\s*return MISCONFIGURED;/,
  );
  assert.doesNotMatch(
    signingKey,
    /selectActiveSigningKey|\[0\]\.key_id\s*\?\?|\.find\(/,
  );
  assert.match(
    signingKey,
    /copy\.signature\.key_id !== signingKey\.keyId \|\|\s*copy\.payload\.signing\.key_id !== signingKey\.keyId/,
  );
  assert.doesNotMatch(signingKey, /fetch\(|http|process\.env/i);
});

test("no stale envelope: each attempt builds, signs and compares a fresh payload", () => {
  const loop = between(
    orchestrator,
    "for (let attempt = 1;",
    "async create(input)",
  );
  for (const step of [
    "store.readLatest(ownerId)",
    "nextChainPosition(",
    "buildAuthenticatedReceiptPayload(",
    "signer.sign(",
  ]) {
    assert.ok(loop.includes(step), step);
  }
  // Nothing signed survives an iteration: no variable outside the loop holds it.
  const beforeLoop = orchestrator.slice(
    0,
    orchestrator.indexOf("for (let attempt = 1;"),
  );
  assert.doesNotMatch(
    beforeLoop.slice(beforeLoop.indexOf("async function createOnce")),
    /let (envelope|signed|row|built)/,
  );
  assert.match(
    orchestrator,
    /if \(canonical\.value\.text !== built\.value\.text\) \{\s*return null;/,
  );
});

test("the owner comes only from the authoritative actor; no request data", () => {
  for (const path of NEW_MODULES) {
    assert.doesNotMatch(
      code(path),
      /\b(request|headers?|cookies?|body|req)\s*\.|getHeader|readGuestSource|CloudFront/,
      path,
    );
  }
  assert.match(orchestrator, /const ownerId = source\.ownerId;/);
  const payload = code(PAYLOAD);
  assert.match(
    payload,
    /if \(actor === null \|\| actor\.type !== "authenticated"\) \{/,
  );
  assert.match(payload, /ownerId:\s+\(actor\.userId\),/);
});

test("prompt and answer never reach a row, SQL, logger or error", () => {
  for (const path of NEW_MODULES) {
    const text = code(path);
    assert.doesNotMatch(
      text,
      /\bconsole\b|createLogger|structured-log|process\.(stdout|stderr)/,
      path,
    );
    assert.doesNotMatch(
      text,
      /\berror\)?\??\.(message|stack|cause)\b|\$metadata/,
      path,
    );
  }
  const derive = between(
    orchestrator,
    "export async function deriveReceiptRow",
    "export function createAuthenticatedReceiptService",
  );
  assert.doesNotMatch(
    derive,
    /\bprompt\b|\banswer\b/,
    "no content input to the row",
  );
  const rowBuild = between(derive, "return Object.freeze({", "});");
  assert.doesNotMatch(rowBuild, /prompt|answer/);
  assert.deepEqual(
    [...rowBuild.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]),
    [
      "receipt_id",
      "owner_id",
      "sequence",
      "previous_receipt_hash",
      "canonical_payload",
      "payload_hash",
      "signature_der",
      "key_id",
    ],
  );
  assert.doesNotMatch(store, /prompt|answer/);
});

test("no substring content heuristic exists; the guarantee is structural", () => {
  for (const path of NEW_MODULES) {
    const text = code(path);
    assert.doesNotMatch(text, /CONTENT_CANARY|containsContent/, path);
    assert.doesNotMatch(text, /\.includes\((prompt|answer|text)\b/, path);
  }
});

test("after signing only the validated copy is used for the row, insert and result", () => {
  const loop = between(
    orchestrator,
    "for (let attempt = 1;",
    "async create(input)",
  );
  const call = "await verifySignedEnvelope(signedResult.value, key)";
  const afterVerify = loop.slice(loop.indexOf(call) + call.length);
  assert.doesNotMatch(afterVerify, /signedResult|\bsigned\b/);
  assert.equal(loop.match(/signedResult\.value/g).length, 1);
  assert.match(afterVerify, /deriveReceiptRow\(\{\s*envelope,/);
  assert.match(afterVerify, /\{ answer: built\.value\.answer, envelope \}/);
});

test("the receipt service input is exactly the pipeline fields { actor, prompt, result }", () => {
  assert.match(
    orchestrator,
    /const CREATE_KEYS = Object\.freeze\(\["actor", "prompt", "result"\]\);/,
  );
  assert.match(
    code(PAYLOAD),
    /const SOURCE_KEYS = Object\.freeze\(\["actor", "prompt", "result"\]\);/,
  );
  for (const path of NEW_MODULES) {
    assert.doesNotMatch(code(path), /\binferenceResult\b/, path);
  }
  assert.match(
    code("lib/inference/pipeline.mjs"),
    /return Object\.freeze\(\{ ok: true, actor, prompt, result \}\);/,
  );
});

test("one provider request ID contract, shared by the adapter and the receipt layer", () => {
  const shared = code("lib/inference/provider-request-id.mjs");
  assert.match(
    shared,
    /const PROVIDER_REQUEST_ID = \/\^\[A-Za-z0-9\]\[A-Za-z0-9\._:-\]\{7,127\}\$\/;/,
  );
  for (const path of ["lib/server/bedrock-inference.mjs", PAYLOAD]) {
    const text = code(path);
    assert.match(
      text,
      /import \{ isProviderRequestId \} from "\.\.\/inference\/provider-request-id\.mjs";/,
      path,
    );
    assert.doesNotMatch(text, /PROVIDER_REQUEST_ID|\\x21|\\x7e/, path);
  }
});

test("the store validates signature_der with the strict DER parser before connecting", () => {
  assert.match(
    store,
    /import \{ derBytesToP1363 \} from "\.\.\/crypto\/der-signature\.mjs";/,
  );
  assert.match(store, /return der !== null && derBytesToP1363\(der\)\.ok;/);
  assert.match(
    store,
    /!isStrictDerSignatureValue\(values\.signature_der\) \|\|/,
  );
  // Validation only: the stored value is the original text.
  assert.match(store, /values\.signature_der,\s*values\.key_id,\s*\];/);
  assert.doesNotMatch(store, /normalizeS|lowS|toBytes\(|encodeBase64Url/);
});

test("no module reads the environment or fetches the manifest", () => {
  for (const path of NEW_MODULES) {
    assert.doesNotMatch(
      code(path),
      /process\.env|import\.meta\.env|fetch\(/,
      path,
    );
  }
});

test("Tasks 8.2 and 8.3 are complete with live evidence; Task 7.4 is superseded; Tasks 8.4, 9.1, 10.1 and 10.2 are complete (Release 1 preview gate)", () => {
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
  // Release 1 preview gate: the four Release 1 tasks carry the evidence link,
  // and the evidence file exists.
  assert.ok(tasks.includes("docs/evidence/release/release-1-preview.md"));
  assert.equal(
    existsSync(join(root, "docs/evidence/release/release-1-preview.md")),
    true,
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
});
