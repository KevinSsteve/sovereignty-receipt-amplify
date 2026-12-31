import assert from "node:assert/strict";
import test from "node:test";

import {
  AccessDeniedException,
  ConverseCommand,
  ThrottlingException,
} from "@aws-sdk/client-bedrock-runtime";

import {
  PIPELINE_FAILURES,
  runPreInvocationPipeline,
} from "../lib/inference/pipeline.mjs";
import { INFERENCE_POLICY } from "../lib/inference/policy.mjs";
import {
  ACCEPTED_STOP_REASONS,
  BEDROCK_SETTINGS,
  MAX_ANSWER_BYTES,
  buildConverseInput,
  categorizeError,
  createBedrockInference,
  parseConverseOutput,
  reasoningSize,
  validateInferenceInput,
} from "../lib/server/bedrock-inference.mjs";
import { createLazyValue } from "../lib/server/lazy-value.mjs";
import {
  createApplicationRequestId,
  isApplicationRequestId,
} from "../lib/server/request-id.mjs";
import {
  LOG_FIELDS,
  createLogger,
  formatLogLine,
} from "../lib/server/structured-log.mjs";

// Synthetic values only. No real ARN, account, request ID or content.
const PROMPT = "PROMPT-CANARY what is 2 + 2?";
const ANSWER = "ANSWER-CANARY 4";
const SECRET_TEXT =
  "arn:aws:bedrock:eu-west-1:SECRET-ACCOUNT:inference-profile/x req-SECRET token=SECRET";
const REQUEST_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("network disabled");
};
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}

const input = (overrides = {}) =>
  Object.freeze({
    modelId: "openai.gpt-oss-20b-1:0",
    sourceRegion: "eu-west-1",
    prompt: PROMPT,
    maxOutputTokens: 512,
    stream: false,
    ...overrides,
  });

function response({
  content = [{ text: ANSWER }],
  role = "assistant",
  requestId = REQUEST_ID,
  usage = { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
  stopReason = "end_turn",
  extra = {},
} = {}) {
  return {
    $metadata: {
      httpStatusCode: 200,
      requestId,
      attempts: 1,
      totalRetryDelay: 0,
    },
    output: { message: { role, content } },
    stopReason,
    usage,
    metrics: { latencyMs: 321 },
    ...extra,
  };
}

const REASONING_CANARY = "REASONING-CANARY never in the answer";
const REASONING = ({ text = REASONING_CANARY, signature } = {}) => ({
  reasoningContent: {
    reasoningText: signature === undefined ? { text } : { text, signature },
  },
});
const REDACTED = () => ({
  reasoningContent: { redactedContent: new Uint8Array([1, 2, 3, 4]) },
});

/** Mock Bedrock client recording every send. */
function mockClient(behavior = () => response()) {
  const log = { created: 0, sends: [] };
  const createClient = () => {
    log.created += 1;
    return {
      async send(command, options) {
        log.sends.push({ command, options });
        return behavior(command, options);
      },
    };
  };
  return { createClient, log };
}

function fakeTimers() {
  const log = { set: [], cleared: [] };
  return {
    log,
    timers: {
      setTimeout(fn, ms) {
        const id = { fn, ms };
        log.set.push(id);
        return id;
      },
      clearTimeout(id) {
        log.cleared.push(id);
      },
    },
  };
}

const sdkError = (name, extra = {}) =>
  Object.assign(new Error(SECRET_TEXT), {
    name,
    $metadata: { requestId: "req-SECRET" },
    $fault: "client",
    ...extra,
  });

// ------------------------------------------------------ request construction

test("one ConverseCommand with the exact direct model, prompt, cap and temperature", async () => {
  const { createClient, log } = mockClient();
  const { timers, log: t } = fakeTimers();
  const adapter = createBedrockInference({ createClient, timers });
  const result = await adapter.invoke(input());
  assert.equal(result.ok, true);
  assert.equal(log.sends.length, 1);
  const { command, options } = log.sends[0];
  assert.ok(command instanceof ConverseCommand);
  assert.deepEqual(command.input, {
    modelId: "openai.gpt-oss-20b-1:0",
    messages: [{ role: "user", content: [{ text: PROMPT }] }],
    inferenceConfig: { maxTokens: 512, temperature: 0 },
  });
  assert.equal(
    command.input.messages[0].content[0].text,
    PROMPT,
    "exact prompt string",
  );
  for (const key of [
    "system",
    "toolConfig",
    "guardrailConfig",
    "additionalModelRequestFields",
    "requestMetadata",
    "performanceConfig",
    "promptVariables",
    "serviceTier",
  ]) {
    assert.equal(key in command.input, false, key);
  }
  assert.ok(options.abortSignal instanceof AbortSignal);
  assert.equal(options.abortSignal.aborted, false);
  assert.deepEqual(Object.keys(options), ["abortSignal"]);
  assert.equal(t.set.length, 1);
  assert.equal(t.set[0].ms, 45_000);
  assert.ok(t.set[0].ms < 60_000, "below the Amplify compute limit");
  assert.deepEqual(t.cleared, [t.set[0]], "timer cleared");
});

test("settings: eu-west-1, one attempt, 512 tokens, temperature 0, 45 s", () => {
  assert.deepEqual(
    { ...BEDROCK_SETTINGS },
    {
      region: "eu-west-1",
      modelId: "openai.gpt-oss-20b-1:0",
      maxOutputTokens: 512,
      temperature: 0,
      maxAttempts: 1,
      timeoutMs: 45_000,
    },
  );
  assert.ok(Object.isFrozen(BEDROCK_SETTINGS));
  assert.equal(BEDROCK_SETTINGS.modelId, INFERENCE_POLICY.modelId);
  assert.equal(BEDROCK_SETTINGS.region, INFERENCE_POLICY.sourceRegion);
  assert.equal(
    BEDROCK_SETTINGS.maxOutputTokens,
    INFERENCE_POLICY.maxOutputTokens,
  );
});

test("the real client is configured with eu-west-1 and maxAttempts 1", async () => {
  const adapter = createBedrockInference();
  // No send: the client is created lazily, so inspect a built one directly.
  const { BedrockRuntimeClient } =
    await import("@aws-sdk/client-bedrock-runtime");
  const client = new BedrockRuntimeClient({
    region: BEDROCK_SETTINGS.region,
    maxAttempts: BEDROCK_SETTINGS.maxAttempts,
  });
  assert.equal(await client.config.region(), "eu-west-1");
  assert.equal(await client.config.maxAttempts(), 1);
  client.destroy();
  assert.equal(typeof adapter.invoke, "function");
});

test("the client is created lazily once and reused across calls", async () => {
  const { createClient, log } = mockClient();
  const adapter = createBedrockInference({
    createClient,
    timers: fakeTimers().timers,
  });
  assert.equal(log.created, 0, "no client at construction");
  await adapter.invoke(input());
  await adapter.invoke(input());
  await adapter.invoke(input({ prompt: "second" }));
  assert.equal(log.created, 1);
  assert.equal(log.sends.length, 3);
  assert.notEqual(
    log.sends[0].options.abortSignal,
    log.sends[1].options.abortSignal,
    "one controller per call",
  );
});

// ---------------------------------------------------------- input validation

test("the adapter revalidates its input and refuses before any send", async () => {
  const bad = {
    "old EU profile": input({ modelId: "eu.amazon.nova-2-lite-v1:0" }),
    "global profile": input({ modelId: "global.openai.gpt-oss-20b-1:0" }),
    "other model": input({ modelId: "openai.gpt-oss-120b-1:0" }),
    "model ARN": input({
      modelId:
        "arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0",
    }),
    "profileId instead of modelId": (() => {
      const { modelId, ...rest } = input();
      return { ...rest, profileId: modelId };
    })(),
    "wrong Region": input({ sourceRegion: "eu-central-1" }),
    "non-EU Region": input({ sourceRegion: "us-east-1" }),
    "max tokens 1024": input({ maxOutputTokens: 1024 }),
    "max tokens string": input({ maxOutputTokens: "512" }),
    streaming: input({ stream: true }),
    "empty prompt": input({ prompt: "" }),
    "oversized prompt": input({ prompt: "a".repeat(4001) }),
    "oversized multibyte prompt": input({ prompt: "😀".repeat(1000) + "a" }),
    "lone surrogate": input({ prompt: "a\ud800b" }),
    "non-string prompt": input({ prompt: 42 }),
    "extra field": {
      ...input(),
      fallbackModelId: "openai.gpt-oss-120b-1:0",
    },
    "missing field": {
      modelId: "openai.gpt-oss-20b-1:0",
      sourceRegion: "eu-west-1",
      prompt: PROMPT,
      maxOutputTokens: 512,
    },
    null: null,
    array: [],
    "class instance": Object.assign(Object.create({ x: 1 }), input()),
  };
  for (const [label, value] of Object.entries(bad)) {
    const { createClient, log } = mockClient();
    const result = await createBedrockInference({
      createClient,
      timers: fakeTimers().timers,
    }).invoke(value);
    assert.deepEqual(result, { ok: false, category: "invalid_input" }, label);
    assert.equal(log.sends.length + log.created, 0, label);
  }
  const getter = {};
  for (const [key, value] of Object.entries(input())) {
    Object.defineProperty(getter, key, { get: () => value, enumerable: true });
  }
  assert.equal(validateInferenceInput(getter), null, "accessor input refused");
  assert.equal(
    validateInferenceInput(input({ prompt: "a".repeat(4000) })),
    "a".repeat(4000),
  );
  assert.equal(
    validateInferenceInput(input({ prompt: "😀".repeat(1000) })),
    "😀".repeat(1000),
  );
});

// ------------------------------------------------------------- response parsing

test("one or several text blocks give the exact concatenated answer", () => {
  const one = parseConverseOutput(response());
  assert.deepEqual(one, {
    ok: true,
    value: {
      answer: ANSWER,
      providerRequestId: REQUEST_ID,
      inputTokens: 12,
      outputTokens: 5,
      stopReason: "end_turn",
    },
  });
  assert.ok(Object.isFrozen(one) && Object.isFrozen(one.value));
  assert.deepEqual(Object.keys(one.value).sort(), [
    "answer",
    "inputTokens",
    "outputTokens",
    "providerRequestId",
    "stopReason",
  ]);
  const many = parseConverseOutput(
    response({
      content: [
        { text: "  a" },
        { text: "" },
        { text: "b \n" },
        { text: "😀" },
      ],
    }),
  );
  assert.equal(
    many.value.answer,
    "  ab \n😀",
    "no trimming or inserted characters",
  );
  const untouched = "\r\n\t  café\u0301  ";
  assert.equal(
    parseConverseOutput(response({ content: [{ text: untouched }] })).value
      .answer,
    untouched,
  );
});

test("an empty text answer is valid (D5), alone or after reasoning", () => {
  for (const content of [
    [{ text: "" }],
    [{ text: "" }, { text: "" }],
    [REASONING(), { text: "" }],
    [REDACTED(), { text: "" }],
  ]) {
    for (const stopReason of ["end_turn", "max_tokens"]) {
      const result = parseConverseOutput(
        response({
          content,
          stopReason,
          usage: { inputTokens: 3, outputTokens: 0 },
        }),
      );
      assert.equal(result.ok, true);
      assert.equal(result.value.answer, "");
      assert.equal(result.value.stopReason, stopReason);
      assert.equal(result.value.outputTokens, 0);
      assert.ok(!JSON.stringify(result).includes(REASONING_CANARY));
    }
  }
});

test("zero text blocks are invalid: reasoning alone is not an answer", () => {
  for (const content of [
    [REASONING()],
    [REDACTED()],
    [REASONING(), REDACTED()],
    [REASONING({ signature: "SIG-CANARY-signature-value" })],
  ]) {
    assert.deepEqual(
      parseConverseOutput(
        response({ content, usage: { inputTokens: 3, outputTokens: 0 } }),
      ),
      { ok: false, category: "invalid_response" },
    );
  }
});

test("an unknown block next to an empty text answer stays invalid", () => {
  for (const content of [
    [{ text: "" }, { image: {} }],
    [{ toolUse: {} }, { text: "" }],
    [REASONING(), { text: "" }, { citationsContent: {} }],
  ]) {
    assert.deepEqual(parseConverseOutput(response({ content })), {
      ok: false,
      category: "invalid_response",
    });
  }
});

// ------------------------------------------------------------- reasoning

test("reasoningText blocks are validated and discarded; only text forms the answer", () => {
  const cases = [
    [REASONING(), { text: ANSWER }],
    [REASONING({ signature: "SIG-CANARY-signature-value" }), { text: ANSWER }],
    [{ text: "ANSWER-" }, REASONING(), { text: "CANARY 4" }],
    [REDACTED(), { text: ANSWER }],
    [REASONING(), REDACTED(), REASONING(), { text: ANSWER }],
  ];
  for (const content of cases) {
    const result = parseConverseOutput(response({ content }));
    assert.equal(result.ok, true);
    const text = JSON.stringify(result);
    for (const banned of [REASONING_CANARY, "SIG-CANARY", "reasoning"]) {
      assert.equal(text.includes(banned), false, banned);
    }
    assert.deepEqual(Object.keys(result.value).sort(), [
      "answer",
      "inputTokens",
      "outputTokens",
      "providerRequestId",
      "stopReason",
    ]);
  }
  assert.equal(
    parseConverseOutput(response({ content: cases[2] })).value.answer,
    "ANSWER-CANARY 4",
    "text blocks concatenate with no separator; reasoning is skipped",
  );
  assert.equal(
    parseConverseOutput(response({ content: cases[0] })).value.answer,
    ANSWER,
  );
});

test("reasoningContent must be an exact union with one valid member", () => {
  const runs = { count: 0 };
  const bad = {
    "both members": {
      reasoningContent: {
        reasoningText: { text: "r" },
        redactedContent: new Uint8Array([1]),
      },
    },
    "no member": { reasoningContent: {} },
    "unknown member": { reasoningContent: { other: { text: "r" } } },
    "extra member key": {
      reasoningContent: { reasoningText: { text: "r" }, extra: 1 },
    },
    "null value": { reasoningContent: null },
    "array value": { reasoningContent: [] },
    "string value": { reasoningContent: "r" },
    "null-prototype union": {
      reasoningContent: Object.assign(Object.create(null), {
        reasoningText: { text: "r" },
      }),
    },
    "missing text": { reasoningContent: { reasoningText: {} } },
    "only signature": {
      reasoningContent: { reasoningText: { signature: "s" } },
    },
    "non-string text": { reasoningContent: { reasoningText: { text: 1 } } },
    "lone surrogate text": {
      reasoningContent: { reasoningText: { text: "\ud800" } },
    },
    "oversized text": {
      reasoningContent: { reasoningText: { text: "r".repeat(64 * 1024 + 1) } },
    },
    "non-string signature": {
      reasoningContent: { reasoningText: { text: "r", signature: 1 } },
    },
    "oversized signature": {
      reasoningContent: {
        reasoningText: { text: "r", signature: "s".repeat(16 * 1024 + 1) },
      },
    },
    "extra reasoningText key": {
      reasoningContent: { reasoningText: { text: "r", trace: "x" } },
    },
    "reasoningText array": { reasoningContent: { reasoningText: ["r"] } },
    "reasoningText null-prototype": {
      reasoningContent: {
        reasoningText: Object.assign(Object.create(null), { text: "r" }),
      },
    },
    "accessor text": {
      reasoningContent: {
        reasoningText: Object.defineProperty({}, "text", {
          enumerable: true,
          get() {
            runs.count += 1;
            return "r";
          },
        }),
      },
    },
    "non-enumerable text": {
      reasoningContent: {
        reasoningText: Object.defineProperty({}, "text", { value: "r" }),
      },
    },
    "redacted string": { reasoningContent: { redactedContent: "AAAA" } },
    "redacted array": { reasoningContent: { redactedContent: [1, 2] } },
    "redacted empty": {
      reasoningContent: { redactedContent: new Uint8Array(0) },
    },
    "redacted oversized": {
      reasoningContent: { redactedContent: new Uint8Array(64 * 1024 + 1) },
    },
    "redacted fake typed array": {
      reasoningContent: {
        redactedContent: Object.setPrototypeOf(
          { length: 2 },
          Uint8Array.prototype,
        ),
      },
    },
    "redacted Uint16Array": {
      reasoningContent: { redactedContent: new Uint16Array(2) },
    },
    "redacted Proxy": {
      reasoningContent: { redactedContent: new Proxy(new Uint8Array(2), {}) },
    },
    "reasoning block extra key": {
      reasoningContent: { reasoningText: { text: "r" } },
      text: ANSWER,
    },
    "hostile union Proxy": {
      reasoningContent: new Proxy(
        { reasoningText: { text: "r" } },
        {
          ownKeys() {
            throw new Error(SECRET_TEXT);
          },
        },
      ),
    },
  };
  for (const [label, block] of Object.entries(bad)) {
    const result = parseConverseOutput(
      response({ content: [block, { text: ANSWER }] }),
    );
    assert.deepEqual(
      result,
      { ok: false, category: "invalid_response" },
      label,
    );
  }
  assert.equal(runs.count, 0, "no getter ran");
  assert.equal(reasoningSize({ reasoningText: { text: "abc" } }), 3);
  assert.equal(reasoningSize({ redactedContent: new Uint8Array(5) }), 5);
});

test("total reasoning is bounded and the block count includes reasoning", () => {
  const big = () => REASONING({ text: "r".repeat(64 * 1024) });
  assert.equal(
    parseConverseOutput(response({ content: [big(), { text: ANSWER }] })).ok,
    true,
  );
  assert.deepEqual(
    parseConverseOutput(
      response({ content: [big(), big(), big(), { text: ANSWER }] }),
    ),
    { ok: false, category: "invalid_response" },
  );
  const many = [
    ...Array.from({ length: 64 }, () => REASONING()),
    { text: ANSWER },
  ];
  assert.deepEqual(parseConverseOutput(response({ content: many })), {
    ok: false,
    category: "invalid_response",
  });
  assert.equal(
    parseConverseOutput(
      response({
        content: [
          ...Array.from({ length: 63 }, () => REASONING()),
          { text: ANSWER },
        ],
      }),
    ).ok,
    true,
  );
});

test("tool, image, citation, document and other blocks are still refused alongside reasoning", () => {
  for (const block of [
    { toolUse: { toolUseId: "t", name: "n", input: {} } },
    { image: { format: "png", source: { bytes: new Uint8Array(1) } } },
    { citationsContent: { content: [{ text: ANSWER }] } },
    {
      document: {
        name: "d",
        format: "txt",
        source: { bytes: new Uint8Array(1) },
      },
    },
    { guardContent: { text: { text: "x" } } },
    { $unknown: ["x", 1] },
  ]) {
    assert.deepEqual(
      parseConverseOutput(
        response({ content: [REASONING(), block, { text: ANSWER }] }),
      ),
      { ok: false, category: "invalid_response" },
    );
  }
});

test("the role must be exactly assistant; a missing role is refused", () => {
  const r = response();
  delete r.output.message.role;
  assert.deepEqual(parseConverseOutput(r), {
    ok: false,
    category: "invalid_response",
  });
  for (const role of ["user", "Assistant", "", null]) {
    assert.equal(
      parseConverseOutput(response({ role })).ok,
      false,
      String(role),
    );
  }
  assert.equal(parseConverseOutput(response({ role: "assistant" })).ok, true);
});

test("malformed, non-text and invalid responses are invalid_response", () => {
  const invalid = { ok: false, category: "invalid_response" };
  const cases = {
    "not an object": null,
    "missing output": { ...response(), output: undefined },
    "missing message": { ...response(), output: {} },
    "content not array": response({ content: { text: ANSWER } }),
    "empty content": response({ content: [] }),
    "too many blocks": response({
      content: Array.from({ length: 65 }, () => ({ text: "a" })),
    }),
    "tool use": response({
      content: [{ toolUse: { toolUseId: "t", name: "x", input: {} } }],
    }),
    "mixed text and tool": response({
      content: [
        { text: ANSWER },
        { toolUse: { toolUseId: "t", name: "x", input: {} } },
      ],
    }),
    "text plus extra key": response({ content: [{ text: ANSWER, image: {} }] }),
    "reasoning block": response({
      content: [{ reasoningContent: { reasoningText: { text: "x" } } }],
    }),
    "null block": response({ content: [null] }),
    "number text": response({ content: [{ text: 4 }] }),
    "lone surrogate answer": response({ content: [{ text: "a\udc00" }] }),
    "oversized answer": response({
      content: [{ text: "a".repeat(MAX_ANSWER_BYTES + 1) }],
    }),
    "oversized across blocks": response({
      content: [{ text: "a".repeat(MAX_ANSWER_BYTES) }, { text: "b" }],
    }),
    "missing request ID": response({ requestId: null }),
    "empty request ID": response({ requestId: "" }),
    "short request ID": response({ requestId: "abc" }),
    "request ID with space": response({ requestId: "0f8fad5b d9cb" }),
    "request ID with newline": response({ requestId: "0f8fad5b-d9cb\n469f" }),
    "long request ID": response({ requestId: "a".repeat(129) }),
    "missing usage": response({ usage: null }),
    "missing input tokens": response({ usage: { outputTokens: 1 } }),
    "negative tokens": response({
      usage: { inputTokens: -1, outputTokens: 1 },
    }),
    "float tokens": response({ usage: { inputTokens: 1.5, outputTokens: 1 } }),
    "string tokens": response({ usage: { inputTokens: "1", outputTokens: 1 } }),
    "unsafe tokens": response({
      usage: { inputTokens: 2 ** 53, outputTokens: 1 },
    }),
    "output over 512": response({
      usage: { inputTokens: 1, outputTokens: 513 },
    }),
    "missing stop reason": response({ stopReason: null }),
  };
  for (const [label, value] of Object.entries(cases)) {
    assert.deepEqual(parseConverseOutput(value), invalid, label);
  }
  assert.equal(
    parseConverseOutput(
      response({ usage: { inputTokens: 0, outputTokens: 512 } }),
    ).ok,
    true,
    "512 allowed",
  );
});

test("only end_turn and max_tokens stop reasons are accepted", () => {
  assert.deepEqual([...ACCEPTED_STOP_REASONS], ["end_turn", "max_tokens"]);
  for (const reason of ACCEPTED_STOP_REASONS) {
    assert.equal(
      parseConverseOutput(response({ stopReason: reason })).value.stopReason,
      reason,
    );
  }
  for (const reason of [
    "tool_use",
    "stop_sequence",
    "guardrail_intervened",
    "content_filtered",
    "malformed_model_output",
    "malformed_tool_use",
    "model_context_window_exceeded",
    "END_TURN",
    "",
    "unknown",
  ]) {
    assert.equal(
      parseConverseOutput(response({ stopReason: reason })).ok,
      false,
      reason,
    );
  }
});

test("no raw SDK metadata reaches the internal result", async () => {
  const { createClient } = mockClient(() =>
    response({
      extra: {
        additionalModelResponseFields: { secret: SECRET_TEXT },
        trace: { x: SECRET_TEXT },
      },
    }),
  );
  const result = await createBedrockInference({
    createClient,
    timers: fakeTimers().timers,
  }).invoke(input());
  const text = JSON.stringify(result);
  for (const leaked of [
    "$metadata",
    "httpStatusCode",
    "metrics",
    "latencyMs",
    "totalTokens",
    "attempts",
    "SECRET",
    "trace",
  ]) {
    assert.equal(text.includes(leaked), false, leaked);
  }
});

// ------------------------------------------------------------------- errors

test("SDK errors map to fixed categories by name only, with no leakage", async () => {
  const cases = [
    [sdkError("AccessDeniedException"), "access_denied"],
    [
      new AccessDeniedException({
        message: SECRET_TEXT,
        $metadata: { requestId: "req-SECRET" },
      }),
      "access_denied",
    ],
    [sdkError("ThrottlingException"), "throttled"],
    [
      new ThrottlingException({ message: SECRET_TEXT, $metadata: {} }),
      "throttled",
    ],
    [sdkError("ServiceQuotaExceededException"), "throttled"],
    [sdkError("ServiceUnavailableException"), "service_unavailable"],
    [sdkError("InternalServerException"), "service_unavailable"],
    [sdkError("ModelNotReadyException"), "service_unavailable"],
    [sdkError("ModelTimeoutException"), "timeout"],
    [sdkError("TimeoutError"), "timeout"],
    [sdkError("ValidationException"), "misconfigured"],
    [sdkError("ResourceNotFoundException"), "misconfigured"],
    [sdkError("ModelErrorException"), "error"],
    [Object.assign(new Error(SECRET_TEXT), { code: "ECONNRESET" }), "error"],
    [new TypeError(SECRET_TEXT), "error"],
    ["string thrown " + SECRET_TEXT, "error"],
    [null, "error"],
  ];
  for (const [error, category] of cases) {
    const { createClient, log } = mockClient(() => {
      throw error;
    });
    const { timers, log: t } = fakeTimers();
    const result = await createBedrockInference({
      createClient,
      timers,
    }).invoke(input());
    assert.deepEqual(
      result,
      { ok: false, category },
      String(error?.name ?? error),
    );
    assert.ok(Object.isFrozen(result));
    assert.equal(log.sends.length, 1, "no retry");
    assert.equal(t.cleared.length, 1, "timer cleared on failure");
    const text = JSON.stringify(result);
    for (const leaked of [
      "SECRET",
      "arn:",
      "req-",
      PROMPT,
      "message",
      "stack",
    ]) {
      assert.equal(text.includes(leaked), false, leaked);
    }
  }
  const getterError = {};
  let messageRead = false;
  Object.defineProperty(getterError, "name", { value: "ThrottlingException" });
  Object.defineProperty(getterError, "message", {
    get() {
      messageRead = true;
      return SECRET_TEXT;
    },
  });
  Object.defineProperty(getterError, "stack", {
    get() {
      messageRead = true;
      return SECRET_TEXT;
    },
  });
  assert.equal(categorizeError(getterError), "throttled");
  assert.equal(messageRead, false, "message and stack are never read");
});

test(
  "the timeout aborts the one call and maps to timeout without retry",
  { timeout: 5000 },
  async () => {
    const pending = [];
    const timers = {
      setTimeout(fn, ms) {
        pending.push({ fn, ms });
        return pending.length;
      },
      clearTimeout() {},
    };
    const { createClient, log } = mockClient(
      (command, options) =>
        new Promise((resolve, reject) => {
          options.abortSignal.addEventListener("abort", () =>
            reject(
              Object.assign(new Error(SECRET_TEXT), { name: "AbortError" }),
            ),
          );
          // Fire the adapter's timer now, as if 45 s had passed.
          queueMicrotask(() => pending[0].fn());
        }),
    );
    const result = await createBedrockInference({
      createClient,
      timers,
    }).invoke(input());
    assert.deepEqual(result, { ok: false, category: "timeout" });
    assert.equal(pending[0].ms, 45_000);
    assert.equal(log.sends.length, 1);
    assert.equal(log.sends[0].options.abortSignal.aborted, true);
  },
);

test("a client that cannot be created fails closed and is retried next call", async () => {
  let attempts = 0;
  const adapter = createBedrockInference({
    createClient: () => {
      attempts += 1;
      if (attempts === 1) throw new Error(SECRET_TEXT);
      return { send: async () => response() };
    },
    timers: fakeTimers().timers,
  });
  assert.deepEqual(await adapter.invoke(input()), {
    ok: false,
    category: "error",
  });
  assert.equal((await adapter.invoke(input())).ok, true);
});

// ------------------------------------------------- strictness regressions

test("regression: input with an extra symbol or non-enumerable key is refused", async () => {
  const withSymbol = { ...input(), [Symbol("extra")]: 1 };
  const hidden = { ...input() };
  Object.defineProperty(hidden, "hidden", { value: 1, enumerable: false });
  const hiddenSymbol = { ...input() };
  Object.defineProperty(hiddenSymbol, Symbol("hidden"), {
    value: 1,
    enumerable: false,
  });
  for (const value of [withSymbol, hidden, hiddenSymbol]) {
    assert.equal(validateInferenceInput(value), null);
    const { createClient, log } = mockClient();
    assert.deepEqual(
      await createBedrockInference({
        createClient,
        timers: fakeTimers().timers,
      }).invoke(value),
      { ok: false, category: "invalid_input" },
    );
    assert.equal(log.created + log.sends.length, 0);
  }
});

test("regression: a hostile input Proxy is refused without throwing", async () => {
  const thrower = () => {
    throw new Error(SECRET_TEXT);
  };
  const proxies = [
    new Proxy({ ...input() }, { ownKeys: thrower }),
    new Proxy({ ...input() }, { getOwnPropertyDescriptor: thrower }),
    new Proxy({ ...input() }, { getPrototypeOf: thrower }),
  ];
  for (const proxy of proxies) {
    assert.equal(validateInferenceInput(proxy), null);
    const { createClient, log } = mockClient();
    const result = await createBedrockInference({
      createClient,
      timers: fakeTimers().timers,
    }).invoke(proxy);
    assert.deepEqual(result, { ok: false, category: "invalid_input" });
    assert.equal(log.sends.length, 0);
  }
});

test("regression: input getters are never run", () => {
  let calls = 0;
  const getter = { ...input() };
  Object.defineProperty(getter, "prompt", {
    enumerable: true,
    get() {
      calls += 1;
      return PROMPT;
    },
  });
  assert.equal(validateInferenceInput(getter), null);
  assert.equal(calls, 0);
});

test("regression: inherited, accessor and extra-key text blocks are refused", () => {
  const invalid = { ok: false, category: "invalid_response" };
  let getterCalls = 0;
  const accessor = {};
  Object.defineProperty(accessor, "text", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return ANSWER;
    },
  });
  const inherited = Object.create({ text: ANSWER });
  const withSymbol = { text: ANSWER, [Symbol("extra")]: 1 };
  const hidden = { text: ANSWER };
  Object.defineProperty(hidden, "hidden", { value: 1, enumerable: false });
  const hiddenText = {};
  Object.defineProperty(hiddenText, "text", {
    value: ANSWER,
    enumerable: false,
  });
  const hostile = new Proxy(
    { text: ANSWER },
    {
      ownKeys() {
        throw new Error(SECRET_TEXT);
      },
    },
  );
  for (const [label, block] of Object.entries({
    accessor,
    inherited,
    withSymbol,
    hidden,
    hostile,
  })) {
    assert.deepEqual(
      parseConverseOutput(response({ content: [block] })),
      invalid,
      label,
    );
    assert.deepEqual(
      parseConverseOutput(response({ content: [{ text: "ok" }, block] })),
      invalid,
      `${label} after a valid block`,
    );
  }
  assert.equal(getterCalls, 0, "the text getter is never called");
  // The expected text field must be an own enumerable data property.
  assert.deepEqual(
    parseConverseOutput(response({ content: [hiddenText] })),
    invalid,
    "non-enumerable text",
  );
});

test("regression: an expected input field that is non-enumerable is refused", async () => {
  for (const key of [
    "modelId",
    "sourceRegion",
    "prompt",
    "maxOutputTokens",
    "stream",
  ]) {
    const value = { ...input() };
    const current = value[key];
    delete value[key];
    Object.defineProperty(value, key, { value: current, enumerable: false });
    assert.equal(validateInferenceInput(value), null, key);
    const { createClient, log } = mockClient();
    assert.deepEqual(
      await createBedrockInference({
        createClient,
        timers: fakeTimers().timers,
      }).invoke(value),
      { ok: false, category: "invalid_input" },
      key,
    );
    assert.equal(log.sends.length, 0);
  }
});

test("regression: revoked Proxies in the response are invalid_response, never thrown", async () => {
  const invalid = { ok: false, category: "invalid_response" };
  const revoked = () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  };
  const cases = {
    "revoked output": revoked(),
    "revoked content block": response({ content: [revoked()] }),
    "revoked block after a valid block": response({
      content: [{ text: "ok" }, revoked()],
    }),
    "revoked message": { ...response(), output: { message: revoked() } },
    "revoked output object": { ...response(), output: revoked() },
    "revoked metadata": { ...response(), $metadata: revoked() },
    "revoked usage": response({ usage: revoked() }),
    "throwing getter on output": Object.defineProperty(
      { ...response() },
      "output",
      {
        get() {
          throw new Error(SECRET_TEXT);
        },
      },
    ),
  };
  for (const [label, value] of Object.entries(cases)) {
    assert.deepEqual(parseConverseOutput(value), invalid, label);
  }
  // Through the adapter: a revoked block reaches the parser (invalid_response).
  // A wholly revoked output cannot even resolve, because promise resolution
  // reads its "then"; the rejection is the typed "error" category. Both are
  // typed failures, and the timer is cleared.
  for (const [value, category] of [
    [response({ content: [revoked()] }), "invalid_response"],
    [revoked(), "error"],
  ]) {
    const { createClient, log } = mockClient(() => value);
    const { timers, log: t } = fakeTimers();
    const result = await createBedrockInference({
      createClient,
      timers,
    }).invoke(input());
    assert.deepEqual(result, { ok: false, category });
    assert.equal(log.sends.length, 1);
    assert.deepEqual(t.cleared, [t.set[0]], "timer cleared");
    assert.equal(JSON.stringify(result).includes("SECRET"), false);
  }
});

test("regression: the byte limit is enforced per block before appending", () => {
  const exact = parseConverseOutput(
    response({
      content: [{ text: "a".repeat(MAX_ANSWER_BYTES - 4) }, { text: "😀" }],
    }),
  );
  assert.equal(exact.ok, true);
  assert.equal(exact.value.answer.length, MAX_ANSWER_BYTES - 4 + 2);
  assert.equal(
    parseConverseOutput(
      response({
        content: [{ text: "a".repeat(MAX_ANSWER_BYTES - 3) }, { text: "😀" }],
      }),
    ).ok,
    false,
  );
  // Empty blocks concatenate to the empty answer, which stays valid (D5).
  assert.equal(
    parseConverseOutput(response({ content: [{ text: "" }, { text: "" }] }))
      .value.answer,
    "",
  );
  assert.equal(
    parseConverseOutput(response({ content: [{ text: "" }, { text: "a" }] }))
      .value.answer,
    "a",
  );
});

test("regression: -0 token counts are refused", () => {
  for (const usage of [
    { inputTokens: -0, outputTokens: 1 },
    { inputTokens: 1, outputTokens: -0 },
  ]) {
    assert.deepEqual(parseConverseOutput(response({ usage })), {
      ok: false,
      category: "invalid_response",
    });
  }
  assert.equal(
    parseConverseOutput(
      response({ usage: { inputTokens: 0, outputTokens: 0 } }),
    ).ok,
    true,
  );
});

test("regression: an error whose name getter throws is a typed error with the timer cleared", async () => {
  const hostile = {};
  Object.defineProperty(hostile, "name", {
    get() {
      throw new Error(SECRET_TEXT);
    },
  });
  assert.equal(categorizeError(hostile), "error");
  const nameProxy = new Proxy(
    {},
    {
      get() {
        throw new Error(SECRET_TEXT);
      },
    },
  );
  assert.equal(categorizeError(nameProxy), "error");
  for (const thrown of [hostile, nameProxy]) {
    const { createClient, log } = mockClient(() => {
      throw thrown;
    });
    const { timers, log: t } = fakeTimers();
    const result = await createBedrockInference({
      createClient,
      timers,
    }).invoke(input());
    assert.deepEqual(result, { ok: false, category: "error" });
    assert.equal(log.sends.length, 1);
    assert.equal(t.set.length, 1);
    assert.deepEqual(t.cleared, [t.set[0]], "timer cleared");
  }
});

// ------------------------------------------------------------------- logger

test("the logger writes one JSON line with allowlisted, valid fields only", () => {
  const lines = [];
  const logger = createLogger({
    sink: (line) => lines.push(line),
    clock: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  assert.equal(
    logger.log({
      event: "inference.request",
      requestId: REQUEST_ID,
      route: "/api/infer",
      result: "INFERENCE_FAILED",
      durationMs: 1234,
      inputTokens: 12,
      outputTokens: 5,
      policyId: "eu-in-region-v1",
      receiptId: "9b2f0c1e-3a4d-4b5c-8d6e-7f8091a2b3c4",
      dependency: "throttled",
    }),
    true,
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes("\n"), false);
  assert.deepEqual(JSON.parse(lines[0]), {
    timestamp: "2026-12-30T12:00:00.000Z",
    event: "inference.request",
    requestId: REQUEST_ID,
    route: "/api/infer",
    result: "INFERENCE_FAILED",
    durationMs: 1234,
    inputTokens: 12,
    outputTokens: 5,
    policyId: "eu-in-region-v1",
    receiptId: "9b2f0c1e-3a4d-4b5c-8d6e-7f8091a2b3c4",
    dependency: "throttled",
  });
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

test("prohibited and unknown fields never appear, and getters are never invoked", () => {
  const lines = [];
  const logger = createLogger({
    sink: (line) => lines.push(line),
    clock: () => new Date(0),
  });
  const prohibited = {
    prompt: PROMPT,
    answer: ANSWER,
    response: ANSWER,
    text: PROMPT,
    email: "user@example.test",
    userId: "user-1",
    ownerId: "owner-1",
    owner_id: "owner-1",
    ip: "198.51.100.10",
    cloudFrontViewerAddress: "198.51.100.10:46532",
    pseudonym: "abc",
    actorKey: "abc",
    hmac: "abc",
    cookie: "a=b",
    token: "SECRET",
    authorization: "Bearer SECRET",
    session: "SECRET",
    backendUrl: "https://backend.example.invalid",
    publishableKey: "SECRET",
    error: SECRET_TEXT,
    message: SECRET_TEXT,
    stack: SECRET_TEXT,
    sdk: { $metadata: { requestId: "req-SECRET" } },
    providerRequestId: "req-SECRET",
    extra: "x",
  };
  let getterCalls = 0;
  const withGetters = { ...prohibited };
  for (const name of [...Object.keys(LOG_FIELDS), "prompt", "answer"]) {
    Object.defineProperty(withGetters, name, {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "x";
      },
    });
  }
  logger.log(prohibited);
  logger.log(withGetters);
  assert.equal(getterCalls, 0, "no getter invoked");
  for (const line of lines) {
    assert.deepEqual(Object.keys(JSON.parse(line)), ["timestamp"]);
    for (const leaked of [
      "PROMPT",
      "ANSWER",
      "SECRET",
      "user",
      "owner",
      "198.51",
      "Bearer",
      "a=b",
      "example",
    ]) {
      assert.equal(line.includes(leaked), false, leaked);
    }
  }
  const reads = [];
  const proxy = new Proxy(
    {},
    {
      ownKeys() {
        reads.push("ownKeys");
        return [];
      },
      getOwnPropertyDescriptor(target, name) {
        reads.push(String(name));
        return undefined;
      },
      get(target, name) {
        reads.push(`get:${String(name)}`);
        return undefined;
      },
    },
  );
  logger.log(proxy);
  assert.deepEqual(
    reads,
    Object.keys(LOG_FIELDS),
    "only allowlisted names are looked up, never enumerated or read",
  );
});

test("invalid values for allowed fields are omitted", () => {
  const lines = [];
  const logger = createLogger({
    sink: (line) => lines.push(line),
    clock: () => new Date(0),
  });
  logger.log({
    event: "other",
    requestId: "NOT-A-UUID",
    route: "/api/other",
    result: "PROMPT-CANARY",
    durationMs: -1,
    inputTokens: 1.5,
    outputTokens: "5",
    policyId: "eu-only-v1",
    receiptId: REQUEST_ID.toUpperCase(),
    dependency: "ThrottlingException",
  });
  assert.deepEqual(Object.keys(JSON.parse(lines[0])), ["timestamp"]);
  logger.log({ durationMs: 10 * 60 * 1000 + 1, inputTokens: 1_000_001 });
  assert.deepEqual(Object.keys(JSON.parse(lines[1])), ["timestamp"]);
});

test("the logger never throws and never logs a raw exception", () => {
  const throwingSink = createLogger({
    sink: () => {
      throw new Error(SECRET_TEXT);
    },
    clock: () => new Date(0),
  });
  assert.equal(throwingSink.log({ result: "OK" }), false);
  const badClock = createLogger({
    sink: () => assert.fail("no line"),
    clock: () => {
      throw new Error(SECRET_TEXT);
    },
  });
  assert.equal(badClock.log({ result: "OK" }), false);
  const invalidDate = createLogger({
    sink: () => assert.fail("no line"),
    clock: () => new Date(Number.NaN),
  });
  assert.equal(invalidDate.log({ result: "OK" }), false);
  const lines = [];
  const logger = createLogger({
    sink: (line) => lines.push(line),
    clock: () => new Date(0),
  });
  for (const value of [null, undefined, "string", 1]) {
    assert.equal(logger.log(value), false);
  }
  const hostile = new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        throw new Error(SECRET_TEXT);
      },
    },
  );
  assert.equal(logger.log(hostile), false);
  assert.deepEqual(lines, []);
  assert.equal(
    formatLogLine({ result: "OK" }, new Date(0)),
    '{"timestamp":"1970-01-01T00:00:00.000Z","result":"OK"}',
  );
});

test("the default sink uses console.info with the sanitized line only", () => {
  const before = consoleCalls.length;
  createLogger({ clock: () => new Date(0) }).log({
    result: "OK",
    prompt: PROMPT,
  });
  const calls = consoleCalls.splice(before);
  assert.deepEqual(calls, [
    ["info", ['{"timestamp":"1970-01-01T00:00:00.000Z","result":"OK"}']],
  ]);
});

// --------------------------------------------------------------- request ID

test("application request IDs are random lowercase UUID v4 values", () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i += 1) {
    const id = createApplicationRequestId();
    assert.ok(isApplicationRequestId(id), id);
    assert.match(
      id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    seen.add(id);
  }
  assert.equal(seen.size, 1000);
  assert.equal(
    createApplicationRequestId(() => REQUEST_ID),
    REQUEST_ID,
    "injected deterministic source",
  );
  assert.equal(
    createApplicationRequestId.length,
    0,
    "no caller input besides the test seam",
  );
});

test("an invalid or failing generator fails closed with null", () => {
  for (const generate of [
    () => REQUEST_ID.toUpperCase(),
    () => "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    () => "0f8fad5b-d9cb-469f-c165-70867728950e",
    () => "not-a-uuid",
    () => 42,
    () => null,
    () => {
      throw new Error(SECRET_TEXT);
    },
  ]) {
    assert.equal(createApplicationRequestId(generate), null);
  }
});

// -------------------------------------------------------- pipeline composition

function pipelineRequest() {
  return Object.freeze({
    method: "POST",
    contentType: "application/json",
    body: new Blob([JSON.stringify({ prompt: PROMPT })]).stream(),
    readGuestSource: () => "198.51.100.10:46532",
  });
}

function deps({ admission = "admitted", inference }) {
  const calls = { admit: 0 };
  return {
    calls,
    value: {
      auth: {
        hasSessionCookie: async () => false,
        lookupVerifiedUser: async () => null,
      },
      policy: INFERENCE_POLICY,
      readIntegrationConfig: () => ({
        modelId: "openai.gpt-oss-20b-1:0",
        region: "eu-west-1",
      }),
      admission: {
        admit: async () => {
          calls.admit += 1;
          return admission;
        },
      },
      inference,
    },
  };
}

test("pipeline + real adapter: success after admission returns the internal result", async () => {
  const { createClient, log } = mockClient();
  const adapter = createBedrockInference({
    createClient,
    timers: fakeTimers().timers,
  });
  const d = deps({ inference: adapter });
  const outcome = await runPreInvocationPipeline(pipelineRequest(), d.value);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.prompt, PROMPT);
  assert.deepEqual(outcome.result, {
    answer: ANSWER,
    providerRequestId: REQUEST_ID,
    inputTokens: 12,
    outputTokens: 5,
    stopReason: "end_turn",
  });
  assert.equal(d.calls.admit, 1);
  assert.equal(log.sends.length, 1);
  assert.equal(log.sends[0].command.input.messages[0].content[0].text, PROMPT);
});

test("pipeline + real adapter: no admission means no Bedrock call", async () => {
  for (const admission of [
    "rate_limited",
    "unavailable",
    "invalid_guest_source",
  ]) {
    const { createClient, log } = mockClient();
    const d = deps({
      admission,
      inference: createBedrockInference({
        createClient,
        timers: fakeTimers().timers,
      }),
    });
    const outcome = await runPreInvocationPipeline(pipelineRequest(), d.value);
    assert.equal(outcome.ok, false);
    assert.equal(log.created + log.sends.length, 0, admission);
  }
});

test("pipeline + real adapter: every adapter failure is a fixed 503 INFERENCE_FAILED", async () => {
  const failures = [
    [
      () => {
        throw sdkError("AccessDeniedException");
      },
      "access_denied",
    ],
    [
      () => {
        throw sdkError("ThrottlingException");
      },
      "throttled",
    ],
    [() => response({ content: [{ toolUse: {} }] }), "invalid_response"],
    [
      () => {
        throw new Error(SECRET_TEXT);
      },
      "error",
    ],
  ];
  for (const [behavior, category] of failures) {
    const { createClient } = mockClient(behavior);
    const d = deps({
      inference: createBedrockInference({
        createClient,
        timers: fakeTimers().timers,
      }),
    });
    const outcome = await runPreInvocationPipeline(pipelineRequest(), d.value);
    assert.deepEqual(outcome, {
      ok: false,
      status: 503,
      error: "INFERENCE_FAILED",
      category,
    });
    assert.equal(JSON.stringify(outcome).includes("SECRET"), false);
  }
  // A malformed or unknown typed failure carries no category.
  for (const result of [
    { ok: false, category: "SECRET" },
    { ok: false },
    { ok: "true", value: {} },
    { ok: true, value: null },
    undefined,
  ]) {
    const d = deps({ inference: { invoke: async () => result } });
    const outcome = await runPreInvocationPipeline(pipelineRequest(), d.value);
    assert.deepEqual(outcome, {
      ok: false,
      status: PIPELINE_FAILURES.INFERENCE_FAILED.status,
      error: "INFERENCE_FAILED",
    });
  }
});

test("the lazy value builds once, reuses, and does not cache a failure", () => {
  let builds = 0;
  const value = createLazyValue(() => {
    builds += 1;
    return { n: builds };
  });
  assert.equal(builds, 0, "nothing at creation");
  const first = value.get();
  assert.equal(value.get(), first);
  assert.equal(value.get(), first);
  assert.equal(builds, 1);
  let attempts = 0;
  const flaky = createLazyValue(() => {
    attempts += 1;
    if (attempts === 1) throw new Error("boom");
    return "ok";
  });
  assert.throws(() => flaky.get());
  assert.equal(flaky.get(), "ok");
  assert.equal(flaky.get(), "ok");
  assert.equal(attempts, 2);
});

test("buildConverseInput uses only the approved values", () => {
  assert.deepEqual(buildConverseInput("x"), {
    modelId: "openai.gpt-oss-20b-1:0",
    messages: [{ role: "user", content: [{ text: "x" }] }],
    inferenceConfig: { maxTokens: 512, temperature: 0 },
  });
});

test("no unexpected console output and no network call", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(fetchCalls, 0);
});
