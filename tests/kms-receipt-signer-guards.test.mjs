// Source guards for the Task 8.1 KMS receipt signing adapter.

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

const ADAPTER = "lib/server/kms-receipt-signer.mjs";
const RUNTIME = "lib/server/receipt-runtime.mjs";
const ROUTE = "app/api/infer/route.ts";
const APP_AND_LIB = [...walk("app"), ...walk("lib")];
const adapter = code(ADAPTER);
function section(start, end) {
  const from = adapter.indexOf(start);
  const to = adapter.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `section ${start}`);
  return adapter.slice(from, to);
}

const HEALTH_ROUTE = "app/api/health/route.ts";
// Task 11.1: the health route imports exactly the health module, nothing else.
const healthRouteImports = () =>
  [...code(HEALTH_ROUTE).matchAll(/\bfrom\s+["']([^"']+)["']/g)].map(
    (m) => m[1],
  );

test("the KMS SDK is imported only by the server adapter, never by client code", () => {
  // Task 8.2: the runtime composition is the one module that imports the
  // adapter (to build the signer factory); nothing imports the SDK itself.
  for (const path of APP_AND_LIB) {
    if (path === ADAPTER) continue;
    if (path === RUNTIME) {
      assert.doesNotMatch(code(path), /@aws-sdk\/client-kms/, path);
      continue;
    }
    assert.doesNotMatch(
      code(path),
      /@aws-sdk\/client-kms|kms-receipt-signer/,
      path,
    );
  }
  assert.match(adapter, /from "@aws-sdk\/client-kms";/);
  assert.ok(ADAPTER.startsWith("lib/server/"));
  for (const path of APP_AND_LIB) {
    if (/^\s*["']use client["']/m.test(read(path))) {
      assert.doesNotMatch(code(path), /kms|lib\/server/i, path);
    }
  }
  const manifest = JSON.parse(read("package.json"));
  const kmsLibraries = Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  }).filter((name) => /kms/i.test(name));
  assert.deepEqual(kmsLibraries, ["@aws-sdk/client-kms"]);
  assert.equal(manifest.dependencies["@aws-sdk/client-kms"], "3.1199.0");
});

test("only KMSClient and SignCommand are imported; one Sign, one send", () => {
  const imported = adapter
    .match(/import \{([^}]*)\} from "@aws-sdk\/client-kms";/)[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  assert.deepEqual(imported.sort(), ["KMSClient", "SignCommand"]);
  assert.equal(adapter.match(/new SignCommand\(/g).length, 1);
  assert.equal(adapter.match(/\.send\(/g).length, 1, "one send site");
  assert.equal(adapter.match(/new KMSClient\(/g).length, 1);
  for (const path of APP_AND_LIB) {
    assert.doesNotMatch(
      code(path),
      /\b(GetPublicKey|Verify|DescribeKey|ListKeys|ListAliases|CreateKey|ScheduleKeyDeletion|PutKeyPolicy|Encrypt|Decrypt|GenerateDataKey|GenerateMac|ReEncrypt)Command\b/,
      path,
    );
  }
});

test("RAW only: no DIGEST anywhere in application code", () => {
  for (const path of APP_AND_LIB) {
    assert.doesNotMatch(code(path), /DIGEST/, path);
  }
  const build = section(
    "export function buildSignInput",
    "export function parseSignOutput",
  );
  assert.match(build, /MessageType:\s+\("RAW"\),/);
  assert.match(build, /SigningAlgorithm:\s+\("ECDSA_SHA_256"\),/);
});

test("the message is the canonical bytes: no pre-hash, never payload_hash", () => {
  assert.doesNotMatch(
    adapter,
    /sha256|subtle|digest\(|createHash|node:crypto|payloadHashFromCanonicalBytes|computePayloadHash/i,
  );
  assert.match(
    adapter,
    /new SignCommand\(buildSignInput\(arn, unsigned\.canonical_payload_bytes\)\)/,
  );
  const build = section(
    "export function buildSignInput",
    "export function parseSignOutput",
  );
  assert.match(
    build,
    /KeyId: keyArn,\s*Message: new Uint8Array\(canonicalPayloadBytes\),/,
  );
  assert.doesNotMatch(build, /payload_hash|hash/i);
  // payload_hash is used only as the envelope receipt_hash.
  assert.deepEqual(adapter.match(/payload_hash/g), ["payload_hash"]);
  assert.match(adapter, /receipt_hash: unsigned\.payload_hash,/);
});

test("one attempt, a 5 s abort timer, always cleared, no retry or fallback", () => {
  assert.match(adapter, /maxAttempts: 1,/);
  assert.doesNotMatch(
    adapter,
    /maxAttempts: (?!1,|KMS_SIGNING_SETTINGS\.maxAttempts,)/,
  );
  assert.match(adapter, /maxAttempts: KMS_SIGNING_SETTINGS\.maxAttempts,/);
  assert.match(adapter, /region: "eu-west-1",/);
  assert.match(adapter, /region: KMS_SIGNING_SETTINGS\.region,/);
  assert.match(adapter, /timeoutMs: 5_000,/);
  assert.match(adapter, /const controller = new AbortController\(\);/);
  assert.match(
    adapter,
    /\(\) => controller\.abort\(\),\s*KMS_SIGNING_SETTINGS\.timeoutMs,/,
  );
  assert.match(adapter, /\{ abortSignal: controller\.signal \}/);
  assert.match(adapter, /finally \{\s*timers\.clearTimeout\(timer\);/);
  assert.doesNotMatch(
    adapter,
    /fallback|retry|retries|retryStrategy|retryMode/i,
  );
  const regions = [
    ...adapter.matchAll(/["'`]([a-z]{2}(?:-gov)?-[a-z]+-\d)["'`]/g),
  ].map((m) => m[1]);
  assert.deepEqual([...new Set(regions)], ["eu-west-1"]);
});

test("no client is created at import: the only KMSClient is inside the default factory", () => {
  const factory = section(
    "export function createDefaultKmsClient",
    "export function createKmsReceiptSigner",
  );
  assert.match(factory, /new KMSClient\(/);
  assert.match(adapter, /client \?\?= createClient\(\);/);
  assert.doesNotMatch(adapter, /process\.env|import\.meta\.env/);
  // The factory runs only through the one lazy call site inside sign().
  assert.equal(adapter.match(/createClient\(\)/g).length, 1);
  assert.deepEqual(adapter.match(/createDefaultKmsClient\(\)/g), [
    "createDefaultKmsClient()",
  ]);
  assert.match(adapter, /export function createDefaultKmsClient\(\) \{/);
});

test("the adapter never logs and never reads an error's message, stack or metadata", () => {
  assert.doesNotMatch(
    adapter,
    /\bconsole\b|process\.(stdout|stderr)|createLogger|structured-log/,
  );
  assert.doesNotMatch(
    adapter,
    /\berror\)?\??\.(message|stack|cause|\$metadata|\$fault|\$response)\b/,
  );
  assert.doesNotMatch(
    adapter,
    /\.stack\b|\.cause\b|\$fault|\$response|\$metadata|requestId/,
  );
  const categorize = section(
    "export function categorizeSigningError",
    "export function createDefaultKmsClient",
  );
  assert.match(categorize, /\(error\)\.name\n/);
  assert.doesNotMatch(categorize, /message/);
  const catchBlock = section("} catch (error) {", "} finally {");
  assert.match(catchBlock, /categorizeSigningError\(error\)/);
  assert.doesNotMatch(catchBlock, /error\.\w/);
});

test("the response parser reads only KeyId, SigningAlgorithm and Signature", () => {
  const parser = section(
    "export function parseSignOutput",
    "export function categorizeSigningError",
  );
  const fields = [...parser.matchAll(/ownDataValue\(output, "(\w+)"\)/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(fields.sort(), ["KeyId", "Signature", "SigningAlgorithm"]);
  assert.doesNotMatch(
    parser,
    /output\.|output\[|Object\.(keys|entries|values|assign)|Reflect\.ownKeys|\.\.\.output|for \(const \w+ in/,
  );
  assert.match(parser, /\} catch \{\s*return failure\("invalid_response"\);/);
});

test("the KMS DER is validated, never normalized, re-encoded or replaced", () => {
  assert.doesNotMatch(
    adapter,
    /normalizeS|lowS|toBytes\(|fromBytes\(|"compact"|p256|@noble|derSignatureToP1363/,
  );
  assert.match(adapter, /if \(!derBytesToP1363\(der\)\.ok\) \{/);
  assert.equal(adapter.match(/derBytesToP1363\(/g).length, 1);
  assert.match(adapter, /value: encodeBase64Url\(der\),/);
  assert.equal(adapter.match(/encodeBase64Url\(/g).length, 1);
});

test("the success result is only the validated envelope; the key ARN is never returned", () => {
  // Two success shapes: the parser's private DER copy and the final envelope.
  assert.deepEqual(adapter.match(/ok: true, value: \w+(\.value)? \}/g), [
    "ok: true, value: der }",
    "ok: true, value: envelope.value }",
  ]);
  assert.equal(adapter.match(/ok: true/g).length, 2);
  assert.match(
    adapter,
    /return Object\.freeze\(\{ ok: true, value: envelope\.value \}\);/,
  );
  const envelope = section(
    "const envelope = validateReceiptEnvelopeV2({",
    "return Object.freeze({ ok: true",
  );
  assert.doesNotMatch(
    envelope,
    /\b(arn|keyArn|output|prompt|response|fields)\b|canonical_payload/i,
  );
  assert.match(envelope, /key_id: keyId,/);
  assert.doesNotMatch(
    adapter,
    /return output;|\.\.\.output|\.\.\.unsigned|\.\.\.prepared|canonical_payload:/,
  );
});

test("receipt-or-nothing: no app code reaches the signer; /api/infer only via the runtime", () => {
  assert.equal(existsSync(join(root, ROUTE)), true);
  // Task 10.2: the public page text names "AWS KMS" in its explanation and
  // claim limitation; its two files are held to the code-level pattern.
  const PAGE_FILES = ["app/page.tsx", "app/infer-form.tsx"];
  for (const path of walk("app")) {
    assert.doesNotMatch(
      code(path),
      PAGE_FILES.includes(path)
        ? /kms-receipt-signer|client-kms|createKmsReceiptSigner|KMSClient|SignCommand|KMS_KEY_ARN/
        : /kms|createKmsReceiptSigner/i,
      path,
    );
    if (path === HEALTH_ROUTE) {
      assert.deepEqual(healthRouteImports(), [
        "../../../lib/server/health-probe.mjs",
      ]);
    } else if (path !== ROUTE) {
      assert.doesNotMatch(code(path), /lib\/server/, path);
    }
  }
  // The key ARN reaches only the signer: the runtime never returns, logs or
  // exposes it.
  const runtime = code(RUNTIME);
  assert.doesNotMatch(runtime, /console\.|logger|\.log\(/);
  assert.equal(
    runtime.match(/\bkeyArn\b/g).length,
    6,
    "read, check, freeze (2), destructure, signer",
  );
});

test("the built browser bundle contains no KMS client code", () => {
  const files = walk(".next/static", /\.js$/);
  if (files.length === 0) return; // no build output in this checkout
  for (const path of files) {
    assert.doesNotMatch(
      read(path),
      /client-kms|SignCommand|kms-receipt-signer|kms\.eu-west-1/,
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
