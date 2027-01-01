// Source guards for the Task 7.1 pre-invocation pipeline. They read the
// committed source text and fail if a forbidden mechanism appears.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");

const TASK_7_1_FILES = [
  "lib/http/bounded-body.mjs",
  "lib/inference/pipeline.mjs",
  "lib/inference/policy.mjs",
  "lib/inference/request-boundary.mjs",
];

/** Source without comments, so guards test code rather than prose. */
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

function walk(directory) {
  const out = [];
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory()) {
      out.push(...walk(path));
    } else {
      out.push(path);
    }
  }
  return out;
}

test("Task 7.1 modules import only relative project modules", () => {
  for (const path of TASK_7_1_FILES) {
    const imports = [
      ...read(path).matchAll(
        /\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g,
      ),
    ].map((match) => match[1] ?? match[2]);
    for (const specifier of imports) {
      assert.ok(
        specifier.startsWith("./") || specifier.startsWith("../"),
        `${path} imports ${specifier}`,
      );
    }
    assert.doesNotMatch(read(path), /require\s*\(/, path);
  }
});

test("no AWS SDK, db-js, Bedrock or KMS call exists in Task 7.1 code", () => {
  for (const path of TASK_7_1_FILES) {
    const text = code(path);
    assert.doesNotMatch(
      text,
      /@aws-sdk|db-js|@aws-amplifygen3\/db|client-bedrock|client-kms/i,
      path,
    );
    assert.doesNotMatch(
      text,
      /\b(Converse|ConverseStream|InvokeModel|InvokeModelWithResponseStream|SignCommand)\b/,
      path,
    );
    assert.doesNotMatch(
      text,
      /\bfetch\s*\(|XMLHttpRequest|WebSocket|node:(http|https|net|tls|dgram)/,
      path,
    );
    assert.doesNotMatch(
      text,
      /process\.env/,
      `${path} reads the environment directly`,
    );
  }
});

test("nothing in Task 7.1 code logs", () => {
  for (const path of TASK_7_1_FILES) {
    assert.doesNotMatch(
      code(path),
      /\bconsole\s*\.|process\.(stdout|stderr)/,
      path,
    );
  }
});

test("streaming cannot appear", () => {
  for (const path of TASK_7_1_FILES) {
    const text = code(path);
    assert.doesNotMatch(
      text,
      /stream\s*:\s*true|streaming\s*:\s*true|ResponseStream|ConverseStream/i,
      path,
    );
  }
  assert.match(code("lib/inference/pipeline.mjs"), /stream:\s*false,/);
  assert.match(code("lib/inference/policy.mjs"), /record\.streaming === false/);
});

test("the only model/profile literal is the approved one (no fallback)", () => {
  for (const path of TASK_7_1_FILES) {
    const text = code(path);
    const profiles = [
      ...text.matchAll(
        /["'`]((?:global|eu|us|apac|jp|au|ca|us-gov)\.[a-z0-9.-]+:\d+)["'`]/g,
      ),
    ].map((m) => m[1]);
    assert.deepEqual(profiles, [], `${path}: no inference profile literal`);
    const models = [
      ...text.matchAll(
        /["'`]((?:amazon|anthropic|meta|mistral|cohere|ai21|deepseek|openai|qwen|writer)\.[a-z0-9.-]+:\d+)["'`]/g,
      ),
    ].map((m) => m[1]);
    for (const model of models) {
      assert.equal(model, "openai.gpt-oss-20b-1:0", `${path}: ${model}`);
    }
    assert.doesNotMatch(text, /fallback/i, path);
  }
});

test("inference input is built only from the approved policy", () => {
  const pipeline = code("lib/inference/pipeline.mjs");
  const block = pipeline.slice(
    pipeline.indexOf("const input = Object.freeze({"),
  );
  const literal = block.slice(0, block.indexOf("});") + 3);
  assert.match(literal, /modelId: approved\.modelId,/);
  assert.doesNotMatch(literal, /profile/i);
  assert.match(literal, /sourceRegion: approved\.sourceRegion,/);
  assert.match(literal, /maxOutputTokens: approved\.maxOutputTokens,/);
  assert.match(literal, /stream: false,/);
  assert.doesNotMatch(
    literal,
    /config\.|parsed\.value\.(model|profile|region)|request\./,
  );
  // The integration configuration is only compared, never used as a value.
  assert.equal(pipeline.match(/\bconfig\b/g).length, 3);
});

test("admission is the only gate to inference, and it comes first", () => {
  const pipeline = code("lib/inference/pipeline.mjs");
  const admit = pipeline.indexOf("deps.admission.admit(");
  const invoke = pipeline.indexOf("deps.inference.invoke(");
  assert.ok(admit > 0 && invoke > admit);
  assert.equal(
    pipeline.split("deps.inference.invoke(").length,
    2,
    "one invoke call site",
  );
  assert.equal(
    pipeline.split("deps.admission.admit(").length,
    2,
    "one admit call site",
  );
  const between = pipeline.slice(admit, invoke);
  assert.match(
    between,
    /if \(admission !== ADMISSION_RESULTS\.ADMITTED\) \{\s*return fail/,
  );
});

test("only CloudFront-Viewer-Address is used as a guest source", () => {
  for (const path of TASK_7_1_FILES) {
    assert.doesNotMatch(
      code(path),
      /x-forwarded-for|["'`]forwarded["'`]|x-real-ip|true-client-ip|x-client-ip|cf-connecting-ip|fastly-client-ip/i,
      path,
    );
  }
  const boundary = code("lib/inference/request-boundary.mjs");
  const gets = [...boundary.matchAll(/headers\.get\(([^)]*)\)/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(gets, ['"content-type"', "GUEST_SOURCE_HEADER"]);
  assert.match(
    code("lib/inference/pipeline.mjs"),
    /GUEST_SOURCE_HEADER = "CloudFront-Viewer-Address";/,
  );
});

test("the raw guest address goes only to the admission request", () => {
  const pipeline = code("lib/inference/pipeline.mjs");
  const uses = pipeline.match(/cloudFrontViewerAddress/g) ?? [];
  assert.equal(uses.length, 1);
  const successReturn = pipeline.slice(
    pipeline.lastIndexOf("return Object.freeze({ ok: true"),
  );
  assert.match(
    successReturn,
    /^return Object\.freeze\(\{ ok: true, actor, prompt, result \}\);/,
  );
  assert.doesNotMatch(
    pipeline,
    /\bsource\b[^;]*\b(insert|persist|store|write)\b/i,
  );
});

test("the only public inference route is the receipt-or-nothing path (Tasks 8.2, 10.1)", () => {
  // The route reaches the pipeline only through lib/server/infer-handler.mjs,
  // which uses the guest-capable receipt entry point (Task 10.1).
  const ROUTE = "app/api/infer/route.ts";
  assert.equal(existsSync(join(root, ROUTE)), true);
  assert.doesNotMatch(
    read(ROUTE),
    /lib\/inference|runPreInvocationPipeline|runAuthenticatedPreInvocationPipeline/,
  );
  const handler = code("lib/server/infer-handler.mjs");
  assert.equal(handler.match(/runReceiptPreInvocationPipeline\(/g).length, 1);
  assert.doesNotMatch(
    handler,
    /runPreInvocationPipeline\(|runAuthenticatedPreInvocationPipeline\(/,
  );
  for (const path of walk("app")) {
    if (path === ROUTE) continue;
    if (/\.(ts|tsx|mjs|js)$/.test(path)) {
      assert.doesNotMatch(
        read(path),
        /lib\/inference|pre-invocation|runPreInvocationPipeline/,
        path,
      );
    }
  }
});

test("Task 7.4 is marked complete only as superseded", () => {
  // Task 7.2 completed with live preview evidence and Task 7.3 with local
  // implementation evidence on 2026-12-30. Task 7.4 was superseded on
  // 2026-12-31 (Task 7.M and Task 8.3).
  const tasks = read(".kiro/specs/sovereignty-receipt-mvp/tasks.md");
  assert.match(tasks, /^- \[x\] \*\*7\.4 /m);
  assert.match(tasks, /\*\*Superseded \(2026-12-31\):\*\*/);
});

test("the body reader never buffers the whole request through the platform", () => {
  const all = TASK_7_1_FILES.map(code).join("\n");
  assert.doesNotMatch(all, /\.(text|json|arrayBuffer|blob|formData)\s*\(\s*\)/);
  assert.match(
    code("lib/http/bounded-body.mjs"),
    /total \+ value\.byteLength > maxBytes/,
  );
});
