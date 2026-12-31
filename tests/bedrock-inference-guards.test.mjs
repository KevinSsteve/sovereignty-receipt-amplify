// Source guards for the Task 7.3 Bedrock adapter, logger and composition.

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
    else if (/\.(ts|tsx|mjs|js|jsx)$/.test(name)) out.push(path);
  }
  return out;
}

const ADAPTER = "lib/server/bedrock-inference.mjs";
const LOGGER = "lib/server/structured-log.mjs";
const APP_AND_LIB = [...walk("app"), ...walk("lib")];

// TEMPORARY (branch test/gpt-oss-m5e-runtime-acceptance only, DO NOT MERGE):
// the M5-E observed client wraps one real BedrockRuntimeClient. Exactly this
// file may import the SDK, and only BedrockRuntimeClient. The exemption
// disappears with the branch, which is never merged.
const TEMPORARY_SDK_IMPORT =
  "lib/diagnostics/gpt-oss-runtime/bedrock-client.mjs";

test("the Bedrock SDK is imported only by the server adapter", () => {
  assert.match(read(TEMPORARY_SDK_IMPORT), /DO NOT MERGE/);
  assert.deepEqual(
    [
      ...code(TEMPORARY_SDK_IMPORT).matchAll(
        /import \{([^}]*)\} from "@aws-sdk\/client-bedrock-runtime";/g,
      ),
    ].map((m) => m[1].trim()),
    ["BedrockRuntimeClient"],
  );
  assert.doesNotMatch(
    code(TEMPORARY_SDK_IMPORT),
    /ConverseCommand|new ConverseCommand/,
  );
  for (const path of APP_AND_LIB) {
    if (path === ADAPTER || path === TEMPORARY_SDK_IMPORT) continue;
    assert.doesNotMatch(
      code(path),
      /@aws-sdk\/client-bedrock|@aws-sdk\/client-bedrock-runtime/,
      path,
    );
  }
  assert.match(code(ADAPTER), /from "@aws-sdk\/client-bedrock-runtime";/);
  for (const path of APP_AND_LIB) {
    if (/^\s*["']use client["']/m.test(read(path))) {
      assert.doesNotMatch(
        code(path),
        /bedrock|structured-log|request-id|lib\/server/i,
        path,
      );
    }
  }
});

test("no streaming or other invocation command exists anywhere", () => {
  // The IAM generator names the streaming action once, only to deny it
  // (DenyBedrockStreaming). That exact deny is the single exemption.
  const IAM = "lib/security/execution-role-policy.mjs";
  const STREAM_DENY =
    /Sid: "DenyBedrockStreaming",\s*Effect: "Deny",\s*Action: \["bedrock:InvokeModelWithResponseStream"\],/;
  assert.match(code(IAM), STREAM_DENY);
  assert.equal(code(IAM).match(/InvokeModelWithResponseStream/g).length, 1);
  for (const path of APP_AND_LIB) {
    const text =
      path === IAM ? code(path).replace(STREAM_DENY, "") : code(path);
    assert.doesNotMatch(
      text,
      /ConverseStream|InvokeModelWithResponseStream|InvokeModelCommand|StartAsyncInvoke|ApplyGuardrail/,
      path,
    );
  }
  const adapter = code(ADAPTER);
  const imported = adapter
    .match(/import \{([^}]*)\} from "@aws-sdk\/client-bedrock-runtime";/)[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  assert.deepEqual(imported.sort(), [
    "BedrockRuntimeClient",
    "ConverseCommand",
  ]);
  assert.equal(adapter.match(/new ConverseCommand\(/g).length, 1);
  assert.equal(adapter.match(/\.send\(/g).length, 1, "one send site");
});

test("only the approved direct model and Region appear: no profile, fallback or retry", () => {
  const adapter = code(ADAPTER);
  const profiles = [
    ...adapter.matchAll(
      /["'`]((?:global|eu|us|apac|jp|au|ca|us-gov)\.[a-z0-9.-]+:\d+)["'`]/g,
    ),
  ].map((m) => m[1]);
  assert.deepEqual(profiles, [], "no inference profile ID");
  const models = [
    ...adapter.matchAll(
      /["'`]((?:amazon|anthropic|meta|mistral|cohere|ai21|deepseek|openai|qwen|writer)\.[a-z0-9.-]+:\d+)["'`]/g,
    ),
  ].map((m) => m[1]);
  assert.deepEqual(models, ["openai.gpt-oss-20b-1:0"]);
  assert.doesNotMatch(adapter, /inference-profile|profileId|nova/i);
  const regions = [
    ...adapter.matchAll(/["'`]([a-z]{2}(?:-gov)?-[a-z]+-\d)["'`]/g),
  ].map((m) => m[1]);
  assert.deepEqual([...new Set(regions)], ["eu-west-1"]);
  assert.doesNotMatch(
    adapter,
    /fallback|retry|retries|retryStrategy|retryMode/i,
  );
  assert.match(adapter, /maxAttempts: 1,/);
  assert.match(adapter, /maxAttempts: BEDROCK_SETTINGS\.maxAttempts,/);
  assert.match(adapter, /maxTokens: BEDROCK_SETTINGS\.maxOutputTokens,/);
  assert.match(adapter, /modelId: BEDROCK_SETTINGS\.modelId,/);
  assert.match(adapter, /timeoutMs: 45_000,/);
  assert.match(
    adapter,
    /\(\) => controller\.abort\(\),\s*BEDROCK_SETTINGS\.timeoutMs,/,
  );
  assert.match(adapter, /finally \{\s*timers\.clearTimeout\(timer\);/);
});

test("the adapter never logs and never reads an error's message, stack or metadata", () => {
  const adapter = code(ADAPTER);
  assert.doesNotMatch(
    adapter,
    /\bconsole\b|process\.(stdout|stderr)|createLogger|structured-log/,
  );
  // Response fields such as output.message are read; error fields never are.
  assert.doesNotMatch(
    adapter,
    /\berror\)?\??\.(message|stack|cause|\$metadata|\$fault|\$response)\b/,
  );
  assert.doesNotMatch(adapter, /\.stack\b|\.cause\b|\$fault|\$response/);
  const categorize = adapter.slice(
    adapter.indexOf("export function categorizeError"),
    adapter.indexOf("export function createBedrockInference"),
  );
  assert.doesNotMatch(categorize, /\$metadata|requestId|message/);
  assert.match(categorize, /\(error\)\.name\n/);
  const catchBlock = adapter.slice(
    adapter.indexOf("} catch (error) {"),
    adapter.indexOf("} finally {"),
  );
  assert.match(catchBlock, /categorizeError\(error\)/);
  assert.doesNotMatch(catchBlock, /error\.\w/);
});

test("the internal result carries only the five fields", () => {
  const adapter = code(ADAPTER);
  assert.match(
    adapter,
    /value: Object\.freeze\(\{\s*answer,\s*providerRequestId: requestId,\s*inputTokens,\s*outputTokens,\s*stopReason,\s*\}\),/,
  );
  assert.equal(adapter.match(/ok: true,/g).length, 1, "one success shape");
  assert.doesNotMatch(
    adapter,
    /return output;|return response;|\.\.\.response|\.\.\.output|\.\.\.usage/,
  );
});

test("console appears only in the logger's default sink", () => {
  const uses = APP_AND_LIB.filter(
    (path) => !path.startsWith("lib/diagnostics/"),
  ).flatMap((path) =>
    [...code(path).matchAll(/console\.(\w+)\(([^)]*)\)/g)].map(
      (m) => `${path}: ${m[1]}(${m[2]})`,
    ),
  );
  assert.deepEqual(uses, [`${LOGGER}: info(line)`]);
});

test("the logger has one explicit allowlist and never enumerates its input", () => {
  const logger = code(LOGGER);
  assert.match(logger, /export const LOG_FIELDS = Object\.freeze\(\{/);
  assert.doesNotMatch(
    logger,
    /Object\.(keys|entries|values)\(fields\)|for \(const \w+ in fields\)|\.\.\.fields|JSON\.stringify\(fields\)/,
  );
  assert.match(logger, /Object\.getOwnPropertyDescriptor\(fields, name\)/);
  assert.match(logger, /"value" in descriptor/);
  const allow = logger.slice(
    logger.indexOf("export const LOG_FIELDS"),
    logger.indexOf("});", logger.indexOf("export const LOG_FIELDS")),
  );
  for (const banned of [
    "prompt",
    "answer",
    "email",
    "userId",
    "owner",
    "ip",
    "token",
    "cookie",
    "session",
    "message",
    "stack",
    "error",
  ]) {
    assert.doesNotMatch(allow, new RegExp(`\\b${banned}\\b\\s*:`, "i"), banned);
  }
});

test("receipt-or-nothing: no app route can expose an answer before Task 8", () => {
  assert.equal(existsSync(join(root, "app/api/infer")), false);
  for (const path of walk("app")) {
    const text = code(path);
    assert.doesNotMatch(
      text,
      /bedrock-inference|createBedrockInference|serverPreInvocationDeps|runPreInvocationPipeline|lib\/server|lib\/inference/,
      path,
    );
    assert.doesNotMatch(text, /\banswer\b|providerRequestId/, path);
  }
  const pipeline = code("lib/inference/pipeline.mjs");
  assert.match(
    pipeline,
    /return Object\.freeze\(\{ ok: true, actor, prompt, result \}\);/,
  );
  assert.doesNotMatch(pipeline, /new Response\([^)]*result/);
});

test("Task 7.4 is not marked complete", () => {
  assert.match(
    read(".kiro/specs/sovereignty-receipt-mvp/tasks.md"),
    /^- \[ \] \*\*7\.4 /m,
  );
});
