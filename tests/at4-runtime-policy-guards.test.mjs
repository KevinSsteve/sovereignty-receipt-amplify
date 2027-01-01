// TEMPORARY (branch test/at4-gpt-oss-runtime-policy only, DO NOT MERGE):
// static guards for the AT-4 harness. They replace, for these files only,
// the permanent guards that tests/helpers/at4-harness.mjs exempts them from.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { AT4_HARNESS_FILES, AT4_ROUTE } from "./helpers/at4-harness.mjs";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
const importsOf = (path) =>
  [...code(path).matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);
function walk(dir) {
  const out = [];
  for (const name of readdirSync(join(root, dir))) {
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}
const DIR = "lib/diagnostics/at4-runtime-policy";

test("exactly the listed harness files exist, each marked DO NOT MERGE", () => {
  assert.deepEqual(
    [...walk(DIR), ...walk("app/api/diagnostics")].sort(),
    [...AT4_HARNESS_FILES].sort(),
  );
  for (const path of AT4_HARNESS_FILES) {
    assert.match(read(path), /DO NOT MERGE|MUST NOT be merged/, path);
  }
});

test("the route is POST-only and loads the AWS clients only by dynamic import", () => {
  const route = code(AT4_ROUTE);
  assert.deepEqual(importsOf(AT4_ROUTE), [
    "../../../../lib/diagnostics/at4-runtime-policy/handler.mjs",
  ]);
  assert.equal(route.match(/await import\(/g).length, 1);
  assert.match(
    route,
    /await import\(\s*"\.\.\/\.\.\/\.\.\/\.\.\/lib\/diagnostics\/at4-runtime-policy\/aws-clients\.mjs"\s*\)/,
  );
  assert.match(route, /^export async function POST\(request: Request\)/m);
  for (const method of ["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    assert.match(route, new RegExp(`^export const ${method} = refuse;$`, "m"));
  }
  assert.match(route, /^const budget = \{ used: false \};$/m);
  assert.equal(route.match(/console\.info\(line\)/g).length, 1);
});

test("imports: only the handler chain is static; AWS SDKs only in aws-clients", () => {
  assert.deepEqual(importsOf(`${DIR}/handler.mjs`), [
    "./gate.mjs",
    "./matrix.mjs",
  ]);
  assert.deepEqual(importsOf(`${DIR}/gate.mjs`), [
    "node:crypto",
    "../../http/bounded-body.mjs",
    "../../schema/strict-json.mjs",
  ]);
  assert.deepEqual(importsOf(`${DIR}/matrix.mjs`), [
    "../../crypto/der-signature.mjs",
    "./gate.mjs",
  ]);
  assert.deepEqual(importsOf(`${DIR}/aws-clients.mjs`), [
    "@aws-crypto/sha256-js",
    "@aws-amplifygen3/db-js",
    "@aws-sdk/client-bedrock-runtime",
    "@aws-sdk/client-kms",
    "@aws-sdk/credential-providers",
    "@smithy/signature-v4",
    "pg",
  ]);
  // No permanent server, auth or receipt module, and no other app file
  // reaches the harness.
  for (const path of AT4_HARNESS_FILES) {
    assert.doesNotMatch(
      code(path),
      /lib\/server|\/server\/|lib\/auth|from "[^"]*receipt/,
      path,
    );
  }
  for (const path of [...walk("app"), ...walk("lib")]) {
    if (AT4_HARNESS_FILES.includes(path)) continue;
    assert.doesNotMatch(read(path), /at4-runtime-policy/, path);
  }
});

test("the only commands and SQL are the fixed ones", () => {
  const clients = code(`${DIR}/aws-clients.mjs`);
  assert.deepEqual(
    [...clients.matchAll(/new (\w+Command)\(/g)].map((m) => m[1]).sort(),
    ["ConverseCommand", "ConverseStreamCommand", "SignCommand"],
  );
  assert.equal(clients.match(/\.query\(/g).length, 1);
  assert.match(clients, /export const DB_QUERY = "select 1 as ok";/);
  assert.match(clients, /maxAttempts: 1/g);
  assert.equal(clients.match(/maxAttempts: 1/g).length, 2);
  for (const path of AT4_HARNESS_FILES) {
    assert.doesNotMatch(
      code(path),
      /\b(insert\s+into|update\s+\w+\s+set|delete\s+from|InvokeModel|ScheduleKeyDeletion|PutKeyPolicy|CreateGrant)\b/i,
      path,
    );
  }
});

test("nothing from the request selects a target; the rows are fixed", () => {
  const matrix = code(`${DIR}/matrix.mjs`);
  const handler = code(`${DIR}/handler.mjs`);
  // The handler passes only the server env to the matrix, never the request.
  assert.match(handler, /runMatrix\)\(clients, deps\.env\)/);
  assert.doesNotMatch(matrix, /\brequest\b|\bnonce\b|\bheaders?\b/i);
  assert.doesNotMatch(handler, /nonce/);
  // Only the fixed targets appear.
  assert.deepEqual(
    [
      ...new Set([...matrix.matchAll(/modelId: "([^"]+)"/g)].map((m) => m[1])),
    ].sort(),
    [
      "amazon.nova-2-lite-v1:0",
      "eu.amazon.nova-2-lite-v1:0",
      "global.amazon.nova-2-lite-v1:0",
    ],
  );
  assert.match(
    matrix,
    /export const APPROVED_MODEL_ID = "openai\.gpt-oss-20b-1:0";/,
  );
  assert.deepEqual(
    [
      ...new Set(
        [...matrix.matchAll(/region: "([a-z0-9-]+)"/g)].map((m) => m[1]),
      ),
    ].sort(),
    ["eu-west-1", "us-east-1", "us-west-2"],
  );
});

test("nothing sensitive is returned or logged", () => {
  const all = AT4_HARNESS_FILES.map((p) => code(p)).join("\n");
  assert.doesNotMatch(all, /console\.(log|error|warn|debug)/);
  const clients = code(`${DIR}/aws-clients.mjs`);
  assert.doesNotMatch(
    clients,
    /output\.message|\.content\[|outputTokens|inputTokens|\$metadata|requestId/,
  );
  const handler = code(`${DIR}/handler.mjs`);
  assert.match(handler, /\} catch \{\n\s*return unavailableResponse\(\);/);
  assert.doesNotMatch(handler, /catch \(\w+\)/);
});

test("the gate compares tokens only through sameToken (SHA-256 digests and timingSafeEqual)", () => {
  const gate = code(`${DIR}/gate.mjs`);
  assert.match(gate, /compare = sameToken,/);
  assert.match(
    gate,
    /if \(!compare\(configured, presented\)\) return REFUSED;/,
  );
  assert.match(gate, /return timingSafeEqual\(x, y\);/);
  assert.doesNotMatch(gate, /(configured|presented)\s*[!=]==/);
  assert.doesNotMatch(gate, /[!=]==\s*(configured|presented)/);
});
