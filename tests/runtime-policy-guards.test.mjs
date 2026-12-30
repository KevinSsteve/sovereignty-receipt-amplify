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
  const handler = read(`${DIAG_DIR}handler.mjs`);
  assert.match(
    route,
    /handleDiagnosticRequest\(request, \{\s*env: process\.env,/,
  );
  assert.match(
    handler,
    /\(deps\.runMatrix \?\? runMatrix\)\(clients, deps\.env\)/,
  );
  // The test seams are never wired by the route: production uses the real matrix and builder.
  assert.ok(
    !/runMatrix|responseBody/.test(route),
    "the route passes no matrix or response seam",
  );
  for (const [name, text] of [
    ["route", route],
    ["handler", handler],
  ]) {
    // No full-body read and no other request input than the bounded nonce.
    assert.ok(
      !/\.(text|json|formData|arrayBuffer|blob|bytes)\(\)|searchParams|nextUrl/.test(
        text,
      ),
      `${name} reads the request another way`,
    );
  }
  // After removing comments and the allowed uses, no other use of the gate
  // results remains (catches body.x, (body as any).x, spreads, passing it on).
  const handlerCode = handler
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\bconst pre = /g, "")
    .replace(/!pre\.ok\b/g, "")
    .replace(/\bconst body = /g, "")
    .replace(/!body\.ok\b/g, "")
    .replace(/\bbody\.nonce\b/g, "")
    .replace(/\brequest\.body\b/g, "");
  assert.ok(
    !/\b(pre|body)\b/.test(handlerCode),
    "only pre.ok, body.ok and body.nonce are used",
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

test("the body is read only through the bounded reader, after the pre-body gate", () => {
  const handler = read(`${DIAG_DIR}handler.mjs`)
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const preAt = handler.indexOf("evaluatePreBodyGate({");
  const bodyAt = handler.indexOf("request.body");
  const loadAt = handler.indexOf("deps.loadClients()");
  assert.ok(
    preAt > 0 && bodyAt > preAt && loadAt > bodyAt,
    "pre-body gate, then body, then clients",
  );
  assert.equal((handler.match(/request\.body/g) || []).length, 1);
  assert.match(handler, /readBoundedBytes\(request\.body\)/);
  const gate = read(`${DIAG_DIR}gate.mjs`);
  assert.match(gate, /await reader\.cancel\(\)/);
  assert.match(gate, /value\.byteLength > maxBytes/);
  assert.ok(
    !/request\.body|\.text\(\)/.test(
      gate.split("export async function readBoundedBytes")[0],
    ),
    "the pre-body gate never touches the body",
  );
});

test("the undocumented environment-name variable is not relied on", () => {
  for (const file of [
    ...DIAG_SOURCE,
    "tests/runtime-policy-diagnostic.test.mjs",
    "tests/runtime-policy-gate.test.mjs",
    "docs/evidence/security/preview-runtime-policy-test-plan.md",
  ]) {
    assert.ok(!read(file).includes("AMPLIFY_ENVIRONMENT_NAME"), file);
  }
});

test("temporary branch: no phone, SMS or OTP flow and the audit exception is documented", () => {
  const PHONE = /phone|sms|otp|msisdn|mobile[-_ ]?number/i;
  for (const file of DIAG_SOURCE) {
    assert.ok(!PHONE.test(read(file)), file);
  }
  const pkg = JSON.parse(read("package.json"));
  for (const name of Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
  })) {
    assert.ok(!/phone|sms|otp|twilio|sns/i.test(name), name);
  }
  // The temporary dependencies are exactly the reviewed set, exactly pinned.
  const temporary = {
    "@aws-amplifygen3/db-js": "1.0.0",
    "@aws-crypto/sha256-js": "5.2.0",
    "@aws-sdk/client-bedrock-runtime": "3.1199.0",
    "@aws-sdk/client-kms": "3.1199.0",
    "@aws-sdk/credential-providers": "3.1199.0",
    "@smithy/signature-v4": "5.8.0",
    pg: "8.23.1",
  };
  for (const [name, version] of Object.entries(temporary))
    assert.equal(pkg.dependencies[name], version, name);
  const plan = read(
    "docs/evidence/security/preview-runtime-policy-test-plan.md",
  );
  assert.match(plan, /Temporary audit exception/);
  assert.match(plan, /GHSA-q747-mqgr-4gh7/);
  assert.match(plan, /expires when PR #18 is closed/);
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
  assert.match(route, /log: \(line: string\) => console\.info\(line\)/);
  const handler = read(`${DIAG_DIR}handler.mjs`);
  assert.match(handler, /deps\.log\(logEvent\(results\)\)/);
  assert.equal(
    (handler.match(/deps\.log\(/g) || []).length,
    1,
    "one log event",
  );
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

test("post-gate boundary: one fixed 503, no rethrow, no error logging, no partial results", () => {
  const handler = read(`${DIAG_DIR}handler.mjs`);
  const code = handler
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  // The fixed body, used only by the one unavailable response.
  assert.match(
    code,
    /export const UNAVAILABLE_BODY = '\{"error":"diagnostic_unavailable"\}';/,
  );
  assert.match(
    code,
    /new Response\(UNAVAILABLE_BODY, \{ status: 503, headers: NO_STORE \}\)/,
  );
  assert.equal((code.match(/status: 503/g) || []).length, 1);
  // No rethrow anywhere; every catch is binding-free, so no thrown value is read.
  assert.ok(!/\bthrow\b/.test(code), "the handler never throws or rethrows");
  assert.ok(!/catch\s*\(/.test(code), "catch blocks bind no error value");
  // The post-gate try covers every stage and its catch returns only the 503.
  const post = code.slice(
    code.lastIndexOf("try {", code.indexOf("deps.loadClients()")),
  );
  const tryAt = 0;
  const catchAt = post.indexOf("} catch {");
  const tryBody = post.slice(tryAt, catchAt);
  for (const stage of [
    "deps.loadClients()",
    "runMatrix)(clients, deps.env)",
    "deps.log(logEvent(results))",
    "responseBody)(body.nonce, results)",
    "status: 200",
  ]) {
    assert.ok(
      tryBody.includes(stage),
      `${stage} is inside the post-gate boundary`,
    );
  }
  assert.match(
    post.slice(catchAt),
    /^\} catch \{\s*return unavailableResponse\(\);\s*\}/,
  );
  // The success response exists only inside that boundary, after the log.
  assert.equal((code.match(/status: 200/g) || []).length, 1);
  assert.ok(tryBody.indexOf("deps.log(") < tryBody.indexOf("status: 200"));
});

test("only one console call exists in diagnostic code, and it is the fixed info event", () => {
  for (const file of DIAG_SOURCE) {
    const text = read(file);
    assert.ok(
      !/console\.(error|warn|debug|trace|log|dir|table)\b/.test(text),
      `${file} uses a forbidden console method`,
    );
  }
  const all = DIAG_SOURCE.map(read).join("\n");
  assert.equal((all.match(/console\./g) || []).length, 1);
  assert.match(read(ROUTE), /log: \(line: string\) => console\.info\(line\)/);
});
