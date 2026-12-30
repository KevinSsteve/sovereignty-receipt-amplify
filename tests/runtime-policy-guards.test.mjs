import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// Source guards for the TEMPORARY Task 6.3 diagnostic (branch
// test/preview-runtime-policy). They read local files only.

const root = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(join(root, p), "utf8");
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(join(root, dir))) {
    const rel = join(dir, entry);
    if (statSync(join(root, rel)).isDirectory()) out.push(...walk(rel));
    else out.push(rel);
  }
  return out;
}
const SOURCE = /\.(tsx?|mjs|jsx?)$/;
const ROUTE = "app/api/diagnostics/runtime-policy/route.ts";
const DIAG_DIR = "lib/diagnostics/runtime-policy/";
const DIAG_FILES = walk("lib/diagnostics").filter((f) => SOURCE.test(f));
const APP_FILES = walk("app").filter((f) => SOURCE.test(f));
const LIB_FILES = walk("lib").filter((f) => SOURCE.test(f));
const DIAG_SOURCE = [ROUTE, ...DIAG_FILES];
const SERVER_ONLY_PACKAGES =
  /from\s+["'](@aws-sdk\/[^"']+|@aws-amplifygen3\/db-js|pg|@smithy\/[^"']+|@aws-crypto\/[^"']+)["']/;

test("the diagnostic route is not linked from application pages or navigation", () => {
  for (const file of APP_FILES.filter((f) => f !== ROUTE)) {
    assert.ok(!read(file).includes("/api/diagnostics"), file);
  }
});

test("diagnostic modules are imported only by the temporary route and each other", () => {
  for (const file of [...APP_FILES, ...LIB_FILES]) {
    if (file === ROUTE || file.startsWith(DIAG_DIR)) continue;
    assert.ok(!/diagnostics\/runtime-policy/.test(read(file)), file);
  }
  const route = read(ROUTE);
  assert.match(
    route,
    /import\("\.\.\/\.\.\/\.\.\/\.\.\/lib\/diagnostics\/runtime-policy\/aws-clients\.mjs"\)/,
  );
  assert.ok(
    !/^import .*aws-clients/m.test(route),
    "AWS clients are loaded only after the gate",
  );
});

test("no client component and no other server file imports AWS SDKs, db-js or pg", () => {
  for (const file of [...APP_FILES, ...LIB_FILES]) {
    const text = read(file);
    if (/^\s*["']use client["']/m.test(text)) {
      assert.ok(
        !SERVER_ONLY_PACKAGES.test(text) && !text.includes("diagnostics/"),
        file,
      );
    }
    if (file !== `${DIAG_DIR}aws-clients.mjs`) {
      assert.ok(
        !SERVER_ONLY_PACKAGES.test(text),
        `${file} imports a server-only AWS package`,
      );
    }
  }
});

test("no credential, account ID, ARN with an account, or production variable is committed", () => {
  for (const file of [
    ...DIAG_SOURCE,
    "tests/runtime-policy-diagnostic.test.mjs",
    "docs/evidence/security/preview-runtime-policy-test-plan.md",
  ]) {
    // The synthetic nonexistent key ID ends in twelve zeros: not an account.
    const text = read(file).replaceAll(
      "00000000-0000-4000-8000-000000000000",
      "<synthetic-key-id>",
    );
    assert.ok(!/(AKIA|ASIA)[0-9A-Z]{16}/.test(text), `${file}: access key`);
    assert.ok(
      !/aws_secret_access_key|aws_session_token/i.test(text),
      `${file}: secret`,
    );
    assert.ok(
      !/(?<![0-9])[0-9]{12}(?![0-9])/.test(text),
      `${file}: 12-digit literal`,
    );
    assert.ok(
      !/arn:aws:[a-z0-9-]+:[a-z0-9-]*:[0-9]{12}:/.test(text),
      `${file}: ARN with account`,
    );
  }
  for (const file of DIAG_SOURCE) {
    const text = read(file);
    assert.ok(!/PRODUCTION/.test(text), `${file}: production variable`);
    assert.ok(!/process\.env\.[A-Z_]*PROD/.test(text), file);
  }
});

test("request input cannot select an action, resource, Region or model", () => {
  const route = read(ROUTE);
  assert.match(route, /runMatrix\(awsClients, process\.env\)/);
  assert.ok(!/request\.json\(|formData\(|searchParams|nextUrl/.test(route));
  // After removing comments and the allowed uses, no other use of the gate
  // result remains (catches gate.x, (gate as any).x, spreads, passing it on).
  const routeCode = route
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/runtime-policy\/gate\.mjs/g, "")
    .replace(/\bevaluateGate\b/g, "")
    .replace(/\bconst gate = /g, "")
    .replace(/!gate\.ok\b/g, "")
    .replace(/\bgate\.nonce\b/g, "");
  assert.ok(
    !/\bgate\b/.test(routeCode),
    "only gate.ok and gate.nonce are used",
  );
  const matrix = read(`${DIAG_DIR}matrix.mjs`);
  assert.ok(
    !/nonce/.test(
      matrix
        .split("export async function runMatrix")[1]
        .split("export function logEvent")[0],
    ),
    "the nonce never reaches the matrix",
  );
  assert.match(
    matrix,
    /export async function runMatrix\(clients, env, options = \{\}\)/,
  );
});

test("no raw SDK error, request ID, prompt or model output is read, returned or logged", () => {
  for (const file of DIAG_FILES) {
    const text = read(file);
    assert.ok(
      // Error text, stacks, causes and SDK metadata are never read.
      !/(?<!\binput)\??\.(message|stack|cause)\b|\$metadata|requestId/.test(
        text.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""),
      ),
      file,
    );
    assert.ok(!/console\./.test(text), `${file} must not log`);
  }
  const clients = read(`${DIAG_DIR}aws-clients.mjs`);
  assert.ok(
    !/out\??\.output|\.content\[|for await/.test(clients),
    "model output is never read",
  );
  const route = read(ROUTE);
  assert.equal((route.match(/console\./g) || []).length, 1);
  assert.match(route, /console\.info\(logEvent\(results\)\)/);
});

test("only the reviewed non-destructive AWS operations exist", () => {
  const clients = read(`${DIAG_DIR}aws-clients.mjs`);
  const commands = [...clients.matchAll(/\b([A-Z][A-Za-z]+Command)\b/g)].map(
    (m) => m[1],
  );
  assert.deepEqual([...new Set(commands)].sort(), [
    "ConverseCommand",
    "ConverseStreamCommand",
    "SignCommand",
  ]);
  for (const file of DIAG_SOURCE) {
    const text = read(file);
    assert.ok(
      !/ScheduleKeyDeletion|DisableKey|PutKeyPolicy|CreateGrant|CreateAlias|CreateKey|AssumeRole|PassRole|PutRolePolicy|AttachRolePolicy|DeleteObject|Terminate/.test(
        text,
      ),
      file,
    );
  }
  const matrix = read(`${DIAG_DIR}matrix.mjs`);
  for (const action of [...matrix.matchAll(/Action: "([A-Za-z]+)"/g)].map(
    (m) => m[1],
  )) {
    assert.match(action, /^(Describe|Get|List)/, action);
  }
});

test("no role, permission-mode or integration change appears in repository code", () => {
  for (const file of [...APP_FILES, ...LIB_FILES]) {
    const text = read(file);
    assert.ok(
      !/role-permissions-mode|env edit|integration connect|--role-arn|var set|UpdateEnvironment|CreateIntegration/i.test(
        text,
      ),
      file,
    );
  }
});

test("Task 6.3 is not marked complete before live execution", () => {
  assert.match(
    read(".kiro/specs/sovereignty-receipt-mvp/tasks.md"),
    /^- \[ \] \*\*6\.3 /m,
  );
});

test("the temporary nature is stated in every diagnostic source file", () => {
  for (const file of DIAG_SOURCE) {
    assert.match(read(file), /TEMPORARY/);
    assert.match(
      read(file),
      /test\/preview-runtime-policy|must never be merged|MUST NOT be merged/,
    );
  }
});
