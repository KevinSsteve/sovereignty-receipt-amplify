// TEMPORARY (branch test/gpt-oss-m5e-runtime-acceptance only, DO NOT MERGE).
// Behaviour of the M5-E runtime-acceptance diagnostic, with injected fakes
// only: the real permanent adapter and the observed client run against a
// fake "real" Bedrock client. No AWS, no network; every outbound channel is
// tripwired below and checked at the end.

import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import test from "node:test";
import tls from "node:tls";

// ---------------------------------------------------------------- tripwires
// Installed BEFORE the SDK, the permanent adapter and any diagnostic module
// is evaluated: those are loaded below with dynamic import, so their module
// evaluation is covered too. Only Node built-ins are imported statically.
const network = { calls: 0 };
const trip = () => {
  network.calls += 1;
  throw new Error("network disabled in tests");
};
globalThis.fetch = async () => trip();
for (const mod of [http, https]) {
  mod.request = trip;
  mod.get = trip;
}
net.connect = trip;
net.createConnection = trip;
tls.connect = trip;
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}

// ---------------------------------------------------------------- modules
const { ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
const { createObservedBedrockClient } =
  await import("../lib/diagnostics/gpt-oss-runtime/bedrock-client.mjs");
const { BLOCK_KINDS, deriveBlockMetadata } =
  await import("../lib/diagnostics/gpt-oss-runtime/block-metadata.mjs");
const {
  DIAGNOSTIC_ENV,
  MAX_BODY_BYTES,
  MAX_EXPIRY_HORIZON_MS,
  PLATFORM_ENV,
  TOKEN_HEADER,
  evaluateBody,
  evaluatePreBodyGate,
  isExpiryCurrentlyValid,
  parseExpiry,
  sameToken,
} = await import("../lib/diagnostics/gpt-oss-runtime/gate.mjs");
const {
  BLOCK_KEYS,
  NOT_FOUND_BODY,
  SUCCESS_KEYS,
  UNAVAILABLE_BODY,
  createInvocationBudget,
  handleGptOssRuntimeDiagnostic,
} = await import("../lib/diagnostics/gpt-oss-runtime/handler.mjs");
const { FIXED_PROMPT, createDiagnosticInvocation } =
  await import("../lib/diagnostics/gpt-oss-runtime/runtime.mjs");
const { INFERENCE_POLICY } = await import("../lib/inference/policy.mjs");
const { buildConverseInput } =
  await import("../lib/server/bedrock-inference.mjs");
// The Next.js route itself (Node strips the TypeScript annotations).
const route = await import("../app/api/diagnostics/gpt-oss-runtime/route.ts");

// ---------------------------------------------------------------- fixtures
const NOW = Date.UTC(2030, 0, 1, 12, 0, 0, 0);
const TOKEN = "Synthetic_test_token_0123456789_abcdefghijk"; // 43 chars
const NONCE = "NONCE_CANARY_0123456789";
const ARN = `arn:aws:amplifygen3:eu-west-1:${"1".repeat(12)}:app/sovereignty-receipt/environment/preview/branch/source-upload`;
const APP_REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const PROVIDER_REQUEST_ID = "synthetic-provider-request-0001";
const ANSWER_CANARY = "ANSWER-CANARY-42";
const REASONING_CANARY = "REASONING-CANARY never returned";
const SIGNATURE_CANARY = "SIGNATURE-CANARY-value";

const ENV = Object.freeze({
  [DIAGNOSTIC_ENV.ENABLED]: "true",
  [DIAGNOSTIC_ENV.TOKEN]: TOKEN,
  [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(NOW + 60 * 60 * 1000).toISOString(),
  [PLATFORM_ENV.BACKEND_BRANCH_ARN]: ARN,
  BEDROCK_MODEL_ID: INFERENCE_POLICY.modelId,
  BEDROCK_REGION: INFERENCE_POLICY.sourceRegion,
});

const REASONING = () => ({
  reasoningContent: {
    reasoningText: { text: REASONING_CANARY, signature: SIGNATURE_CANARY },
  },
});
const REDACTED = () => ({
  reasoningContent: { redactedContent: new Uint8Array([9, 8, 7, 6]) },
});

function sdkResponse({
  content = [REASONING(), { text: ANSWER_CANARY }],
  requestId = PROVIDER_REQUEST_ID,
  stopReason = "end_turn",
  usage = { inputTokens: 21, outputTokens: 34, totalTokens: 55 },
} = {}) {
  return {
    $metadata: { httpStatusCode: 200, requestId, attempts: 1 },
    output: { message: { role: "assistant", content } },
    stopReason,
    usage,
    metrics: { latencyMs: 400 },
  };
}

/** A fake "real" Bedrock client recording every creation and send. */
function fakeReal(behavior = () => sdkResponse()) {
  const log = { created: 0, sends: [] };
  return {
    log,
    createRealClient: () => {
      log.created += 1;
      return {
        async send(command, options) {
          log.sends.push({ command, options });
          return behavior(command, options);
        },
      };
    },
  };
}

function request({
  method = "POST",
  url = "https://preview.example.test/api/diagnostics/gpt-oss-runtime",
  headers = {
    [TOKEN_HEADER]: TOKEN,
    "content-type": "application/json",
  },
  body = JSON.stringify({ nonce: NONCE }),
} = {}) {
  return new Request(url, {
    method,
    headers,
    ...(method === "GET" || method === "HEAD" ? {} : { body }),
  });
}

/** Deps with the real runtime module and a fake real client. */
function deps({ env = ENV, fake = fakeReal(), budget } = {}) {
  const loads = { count: 0 };
  let wall = NOW;
  let mono = 100;
  return {
    fake,
    loads,
    deps: {
      env,
      now: () => {
        const value = wall;
        wall += 925;
        return value;
      },
      monotonic: () => {
        const value = mono;
        mono += 850.4;
        return value;
      },
      budget: budget ?? createInvocationBudget(),
      generateId: () => APP_REQUEST_ID,
      loadRuntime: async () => {
        loads.count += 1;
        return {
          createDiagnosticInvocation: () =>
            createDiagnosticInvocation({
              createRealClient: fake.createRealClient,
            }),
        };
      },
    },
  };
}

async function run(req, options = {}) {
  const d = deps(options);
  const res = await handleGptOssRuntimeDiagnostic(req, d.deps);
  return { res, text: await res.text(), ...d };
}

const refused = async (req, options) => {
  const r = await run(req, options);
  assert.equal(r.res.status, 404);
  assert.equal(r.text, NOT_FOUND_BODY);
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  assert.equal(r.loads.count, 0, "a refused request never loads the runtime");
  assert.equal(r.fake.log.created, 0, "a refused request creates no client");
  assert.equal(r.fake.log.sends.length, 0);
  return r;
};

const unavailable = (r) => {
  assert.equal(r.res.status, 503);
  assert.equal(r.text, UNAVAILABLE_BODY);
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  assert.equal(r.res.headers.get("content-type"), "application/json");
  assert.equal(r.res.headers.get("x-content-type-options"), "nosniff");
};

const gate = (overrides = {}) =>
  evaluatePreBodyGate({
    method: "POST",
    env: ENV,
    header: (name) =>
      ({ [TOKEN_HEADER]: TOKEN, "content-type": "application/json" })[name] ??
      null,
    now: NOW,
    ...overrides,
  });

// ---------------------------------------------------------------- gate
test("gate: only exact POST passes", () => {
  assert.equal(gate().ok, true);
  for (const method of [
    "GET",
    "HEAD",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
    "post",
    "Post",
    "POST ",
    "",
  ]) {
    assert.equal(gate({ method }).ok, false, method);
  }
});

test("gate: non-POST requests through the handler are the generic 404", async () => {
  for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    await refused(request({ method }));
  }
});

test("gate: enablement must be exactly true", async () => {
  for (const value of [undefined, "", "TRUE", "True", "1", "yes", " true"]) {
    const env = { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: value };
    assert.equal(gate({ env }).ok, false, String(value));
    await refused(request(), { env });
  }
});

test("gate: exact preview source-upload branch ARN for this app and Region", async () => {
  const bad = [
    undefined,
    "",
    "not-an-arn",
    ARN.replace("eu-west-1", "eu-central-1"),
    ARN.replace("app/sovereignty-receipt/", "app/other-app/"),
    ARN.replace("/environment/preview/", "/environment/production/"),
    ARN.replace("/branch/source-upload", "/branch/production"),
    ARN.replace("1".repeat(12), "1".repeat(11)),
    `${ARN}/extra`,
    ` ${ARN}`,
    ARN.replace("amplifygen3", "amplify"),
  ];
  for (const value of bad) {
    const env = { ...ENV, [PLATFORM_ENV.BACKEND_BRANCH_ARN]: value };
    assert.equal(gate({ env }).ok, false, String(value));
    await refused(request(), { env });
  }
});

test("gate: strict absolute expiry, in the future and at most two hours ahead", async () => {
  const at = (ms) => new Date(ms).toISOString();
  const bad = [
    undefined,
    "",
    "2030-01-01 13:00:00Z",
    "2030-01-01T13:00:00+01:00",
    "2030-01-01T13:00:00",
    "2030-02-30T00:00:00Z",
    "2030-01-01T13:00:00.5Z",
    at(NOW),
    at(NOW - 1),
    at(NOW + MAX_EXPIRY_HORIZON_MS + 1000),
  ];
  for (const value of bad) {
    const env = { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: value };
    assert.equal(gate({ env }).ok, false, String(value));
    await refused(request(), { env });
  }
  assert.equal(parseExpiry("2030-01-01T13:00:00Z"), Date.UTC(2030, 0, 1, 13));
  const edge = {
    ...ENV,
    [DIAGNOSTIC_ENV.EXPIRES_AT]: at(NOW + MAX_EXPIRY_HORIZON_MS),
  };
  assert.equal(gate({ env: edge }).ok, true, "exactly two hours is accepted");
  assert.equal(gate({ now: Number.NaN }).ok, false);
});

test("gate: expiry is checked before the token is compared", () => {
  let compared = 0;
  const compare = (a, b) => {
    compared += 1;
    return sameToken(a, b);
  };
  for (const value of [undefined, new Date(NOW - 1).toISOString()]) {
    const env = { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: value };
    assert.equal(gate({ env, compare }).ok, false);
  }
  assert.equal(compared, 0, "no token comparison for a bad expiry");
  assert.equal(gate({ compare }).ok, true);
  assert.equal(compared, 1);
});

test("gate: token syntax, constant-time comparison and wrong tokens", async () => {
  let compared = [];
  const compare = (a, b) => {
    compared.push([a.length, b.length]);
    return sameToken(a, b);
  };
  const header = (token) => (name) =>
    ({ [TOKEN_HEADER]: token, "content-type": "application/json" })[name] ??
    null;
  for (const presented of [
    "",
    "short",
    `${TOKEN}!`,
    TOKEN.slice(0, 42),
    `${TOKEN} `,
    "x".repeat(129),
  ]) {
    assert.equal(gate({ header: header(presented), compare }).ok, false);
  }
  assert.deepEqual(compared, [], "malformed tokens never reach comparison");
  const wrong = `${TOKEN.slice(0, -1)}X`;
  assert.equal(gate({ header: header(wrong), compare }).ok, false);
  assert.deepEqual(compared, [[43, 43]]);
  for (const configured of [undefined, "", "short"]) {
    const env = { ...ENV, [DIAGNOSTIC_ENV.TOKEN]: configured };
    assert.equal(gate({ env }).ok, false, String(configured));
    await refused(request(), { env });
  }
  assert.equal(sameToken(TOKEN, TOKEN), true);
  assert.equal(sameToken(TOKEN, wrong), false);
  assert.equal(sameToken(TOKEN, `${TOKEN}extra`), false);
  await refused(
    request({
      headers: { [TOKEN_HEADER]: wrong, "content-type": "application/json" },
    }),
  );
});

test("gate: the token is accepted only in the dedicated header", async () => {
  const json = { "content-type": "application/json" };
  const url = "https://preview.example.test/api/diagnostics/gpt-oss-runtime";
  await refused(
    request({ headers: json, url: `${url}?${TOKEN_HEADER}=${TOKEN}` }),
  );
  await refused(request({ headers: json, url: `${url}?token=${TOKEN}` }));
  await refused(request({ headers: json, url: `${url}/${TOKEN}` }));
  await refused(
    request({
      headers: json,
      body: JSON.stringify({ nonce: NONCE, token: TOKEN }),
    }),
  );
  await refused(
    request({ headers: json, body: JSON.stringify({ token: TOKEN }) }),
  );
  await refused(
    request({ headers: { ...json, cookie: `${TOKEN_HEADER}=${TOKEN}` } }),
  );
  await refused(
    request({ headers: { ...json, authorization: `Bearer ${TOKEN}` } }),
  );
  await refused(
    request({ headers: { ...json, "x-sovereignty-token": TOKEN } }),
  );
  await refused(
    request({ headers: { ...json, [`${TOKEN_HEADER}-2`]: TOKEN } }),
  );
});

test("gate: strict JSON content type", async () => {
  for (const type of [
    undefined,
    "",
    "text/plain",
    "application/json; charset=latin1",
    "application/json;charset=utf-8;x=1",
    "application/x-www-form-urlencoded",
  ]) {
    const headers = { [TOKEN_HEADER]: TOKEN };
    if (type !== undefined) headers["content-type"] = type;
    await refused(request({ headers }));
  }
});

test("body: exactly { nonce } with a bounded value, strict JSON and fatal UTF-8", async () => {
  const bytes = (text) => new TextEncoder().encode(text);
  const bodies = [
    "",
    "   ",
    "{",
    "null",
    "[]",
    '"nonce"',
    "{}",
    `{"nonce":"${NONCE}","nonce":"${NONCE}"}`,
    `{"nonce":"${NONCE}"} trailing`,
    `{"nonce":"${NONCE}"}{}`,
    `{"nonce":"${NONCE}","extra":1}`,
    `{"Nonce":"${NONCE}"}`,
    '{"nonce":"short"}',
    `{"nonce":"${"a".repeat(65)}"}`,
    '{"nonce":"has space in it ok?"}',
    '{"nonce":1234567890123456}',
    '{"nonce":null}',
    `{"nonce":"${NONCE}","prompt":"x"}`,
    `{"nonce":"${NONCE}","modelId":"x"}`,
    `{"nonce":"${"a".repeat(MAX_BODY_BYTES)}"}`,
  ];
  for (const text of bodies) {
    assert.equal((await evaluateBody(new Response(text).body)).ok, false, text);
    await refused(request({ body: text }));
  }
  const invalidUtf8 = Uint8Array.from([
    ...bytes('{"nonce":"'),
    0xff,
    0xfe,
    ...bytes('"}'),
  ]);
  assert.equal((await evaluateBody(new Response(invalidUtf8).body)).ok, false);
  await refused(request({ body: invalidUtf8 }));
  assert.equal(
    (await evaluateBody(null)).ok,
    false,
    "a missing body is refused",
  );
  const ok = await evaluateBody(
    new Response(JSON.stringify({ nonce: NONCE })).body,
  );
  assert.deepEqual({ ...ok }, { ok: true }, "the nonce is not carried forward");
});

// ---------------------------------------------------------------- wrapper
test("wrapper: forwards the exact command and options, one send, raw response unchanged", async () => {
  const raw = sdkResponse();
  const fake = fakeReal(() => raw);
  const observed = createObservedBedrockClient({
    createRealClient: fake.createRealClient,
  });
  assert.equal(fake.log.created, 0, "no real client before the first send");
  const command = { marker: "command" };
  const options = { abortSignal: new AbortController().signal };
  const out = await observed.client.send(command, options);
  assert.equal(out, raw, "raw response object identity preserved");
  assert.equal(fake.log.created, 1);
  assert.equal(fake.log.sends.length, 1);
  assert.equal(fake.log.sends[0].command, command, "same command identity");
  assert.equal(fake.log.sends[0].options, options, "same options identity");
  await assert.rejects(observed.client.send(command, options));
  assert.equal(
    fake.log.sends.length,
    1,
    "a second send never reaches the client",
  );
  const seen = observed.observation();
  assert.equal(seen.sends, 1);
  assert.deepEqual(
    { ...seen.metadata, kinds: [...seen.metadata.kinds] },
    {
      total: 2,
      kinds: ["reasoningContent", "text"],
      reasoningContent: 1,
      text: 1,
    },
  );
  assert.ok(
    Object.isFrozen(seen.metadata) && Object.isFrozen(seen.metadata.kinds),
  );
  assert.deepEqual(raw, sdkResponse(), "the response is not mutated");
});

test("metadata: key names only, ordered, approved kinds; anything else is null", () => {
  const meta = (content) => deriveBlockMetadata(sdkResponse({ content }));
  const plain = (m) => ({ ...m, kinds: [...m.kinds] });
  assert.deepEqual(
    plain(
      meta([
        REASONING(),
        REDACTED(),
        { text: "a" },
        REASONING(),
        { text: "b" },
      ]),
    ),
    {
      total: 5,
      kinds: [
        "reasoningContent",
        "reasoningContent",
        "text",
        "reasoningContent",
        "text",
      ],
      reasoningContent: 3,
      text: 2,
    },
  );
  assert.deepEqual(plain(meta([{ text: "42" }])), {
    total: 1,
    kinds: ["text"],
    reasoningContent: 0,
    text: 1,
  });
  for (const content of [
    [],
    [{ toolUse: {} }],
    [{ text: "a", extra: 1 }],
    [{}],
    [null],
    ["text"],
    [{ image: {} }, { text: "a" }],
    Array.from({ length: 65 }, () => ({ text: "a" })),
  ]) {
    assert.equal(meta(content), null, JSON.stringify(content).slice(0, 40));
  }
  assert.equal(deriveBlockMetadata(null), null);
  assert.equal(
    deriveBlockMetadata({ output: { message: { content: "x" } } }),
    null,
  );
  const getter = sdkResponse();
  Object.defineProperty(getter.output.message, "content", {
    enumerable: true,
    get() {
      throw new Error("never read through a getter");
    },
  });
  assert.equal(deriveBlockMetadata(getter), null);
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.equal(deriveBlockMetadata(proxy), null);
  assert.deepEqual([...BLOCK_KINDS], ["reasoningContent", "text"]);
  const text = JSON.stringify(meta([REASONING(), { text: ANSWER_CANARY }]));
  for (const canary of [ANSWER_CANARY, REASONING_CANARY, SIGNATURE_CANARY]) {
    assert.equal(text.includes(canary), false, canary);
  }
});

// ---------------------------------------------------------------- end to end
test("accepted request: the real adapter builds the ConverseCommand and sends it once", async () => {
  const r = await run(request());
  assert.equal(r.res.status, 200, r.text);
  assert.equal(r.loads.count, 1);
  assert.equal(r.fake.log.created, 1);
  assert.equal(r.fake.log.sends.length, 1, "one underlying send");
  const { command, options } = r.fake.log.sends[0];
  assert.ok(command instanceof ConverseCommand, "the adapter's own command");
  assert.deepEqual(command.input, buildConverseInput(FIXED_PROMPT));
  assert.equal(command.input.modelId, INFERENCE_POLICY.modelId);
  assert.equal(command.input.messages[0].content[0].text, FIXED_PROMPT);
  assert.deepEqual(Object.keys(command.input).sort(), [
    "inferenceConfig",
    "messages",
    "modelId",
  ]);
  assert.ok(options.abortSignal instanceof AbortSignal);
  assert.deepEqual(Object.keys(options), ["abortSignal"]);
});

test("success response: exact keys, nested block keys, headers, timestamps and IDs", async () => {
  const r = await run(request());
  assert.equal(r.res.status, 200);
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  assert.equal(r.res.headers.get("content-type"), "application/json");
  assert.equal(r.res.headers.get("x-content-type-options"), "nosniff");
  const body = JSON.parse(r.text);
  assert.deepEqual(Object.keys(body), [...SUCCESS_KEYS]);
  assert.deepEqual(Object.keys(body.blocks), [...BLOCK_KEYS]);
  assert.equal(body.applicationRequestId, APP_REQUEST_ID);
  assert.equal(body.providerRequestId, PROVIDER_REQUEST_ID);
  // `now` was read for the gate (NOW), the post-body recheck (NOW + 925),
  // then invocation start and end.
  assert.equal(body.invocationStartedAt, new Date(NOW + 1850).toISOString());
  assert.equal(body.invocationEndedAt, new Date(NOW + 2775).toISOString());
  assert.equal(body.durationMs, 850);
  assert.equal(body.inputTokens, 21);
  assert.equal(body.outputTokens, 34);
  assert.equal(body.stopReason, "end_turn");
  assert.deepEqual(body.blocks, {
    total: 2,
    kinds: ["reasoningContent", "text"],
    reasoningContent: 1,
    text: 1,
  });
  for (const canary of [
    NONCE,
    FIXED_PROMPT,
    "17 + 25",
    ANSWER_CANARY,
    REASONING_CANARY,
    SIGNATURE_CANARY,
    TOKEN,
    ARN,
    "1".repeat(12),
    "answer",
    "reasoningText",
    "redactedContent",
    "$metadata",
    "latencyMs",
    "arn:",
    INFERENCE_POLICY.modelId,
  ]) {
    assert.equal(r.text.includes(canary), false, canary);
  }
});

test("multiple approved reasoning and text blocks are reported in order", async () => {
  const fake = fakeReal(() =>
    sdkResponse({
      content: [
        REASONING(),
        REDACTED(),
        { text: "4" },
        REASONING(),
        { text: "2" },
      ],
    }),
  );
  const r = await run(request(), { fake });
  assert.equal(r.res.status, 200, r.text);
  assert.deepEqual(JSON.parse(r.text).blocks, {
    total: 5,
    kinds: [
      "reasoningContent",
      "reasoningContent",
      "text",
      "reasoningContent",
      "text",
    ],
    reasoningContent: 3,
    text: 2,
  });
  assert.equal(fake.log.sends.length, 1);
});

test("failures are the one fixed 503 with no retry", async () => {
  const cases = {
    "no reasoning block (adapter accepts, diagnostic refuses)": () =>
      sdkResponse({ content: [{ text: ANSWER_CANARY }] }),
    "no text block (adapter refuses)": () =>
      sdkResponse({ content: [REASONING()] }),
    "unknown block (adapter refuses)": () =>
      sdkResponse({ content: [REASONING(), { toolUse: {} }, { text: "a" }] }),
    "malformed reasoning (adapter refuses)": () =>
      sdkResponse({
        content: [{ reasoningContent: { reasoningText: {} } }, { text: "a" }],
      }),
    "both reasoning members (adapter refuses)": () =>
      sdkResponse({
        content: [
          {
            reasoningContent: {
              reasoningText: { text: "x" },
              redactedContent: new Uint8Array([1]),
            },
          },
          { text: "a" },
        ],
      }),
    "unaccepted stop reason": () =>
      sdkResponse({ stopReason: "guardrail_intervened" }),
    "bad provider request ID": () => sdkResponse({ requestId: "" }),
    "SDK error": () => {
      throw Object.assign(new Error(`SECRET ${ANSWER_CANARY}`), {
        name: "ThrottlingException",
      });
    },
    "access denied": () => {
      throw Object.assign(new Error("denied"), {
        name: "AccessDeniedException",
      });
    },
  };
  for (const [label, behavior] of Object.entries(cases)) {
    const fake = fakeReal(behavior);
    const r = await run(request(), { fake });
    unavailable(r);
    assert.equal(
      fake.log.sends.length,
      1,
      `${label}: exactly one send, no retry`,
    );
    for (const canary of [
      ANSWER_CANARY,
      REASONING_CANARY,
      SIGNATURE_CANARY,
      "SECRET",
      PROVIDER_REQUEST_ID,
    ]) {
      assert.equal(r.text.includes(canary), false, `${label}: ${canary}`);
    }
  }
});

test("integration model or Region mismatch stops before any client or runtime load", async () => {
  for (const [key, value] of [
    ["BEDROCK_MODEL_ID", "openai.gpt-oss-120b-1:0"],
    ["BEDROCK_MODEL_ID", `eu.${INFERENCE_POLICY.modelId}`],
    ["BEDROCK_MODEL_ID", undefined],
    ["BEDROCK_REGION", "eu-central-1"],
    ["BEDROCK_REGION", undefined],
  ]) {
    const fake = fakeReal();
    const r = await run(request(), { env: { ...ENV, [key]: value }, fake });
    unavailable(r);
    assert.equal(r.loads.count, 0, `${key}=${value}`);
    assert.equal(fake.log.created, 0);
    assert.equal(fake.log.sends.length, 0);
  }
});

test("one accepted invocation per instance: a second accepted request never sends", async () => {
  const budget = createInvocationBudget();
  const fake = fakeReal();
  const first = await run(request(), { fake, budget });
  assert.equal(first.res.status, 200);
  const second = await run(request(), { fake, budget });
  unavailable(second);
  assert.equal(second.loads.count, 0);
  assert.equal(fake.log.sends.length, 1);
  const invocation = createDiagnosticInvocation({
    createRealClient: fakeReal().createRealClient,
  });
  await invocation.invokeOnce();
  await assert.rejects(
    invocation.invokeOnce(),
    "invokeOnce refuses a second call",
  );
});

test("a bad application request ID generator fails closed before any send", async () => {
  const d = deps();
  d.deps.generateId = () => "not-a-uuid";
  const res = await handleGptOssRuntimeDiagnostic(request(), d.deps);
  assert.equal(res.status, 503);
  assert.equal(d.fake.log.sends.length, 0);
  assert.equal(d.loads.count, 0);
});

test("a runtime load failure is the fixed 503", async () => {
  const d = deps();
  d.deps.loadRuntime = async () => {
    throw new Error(`load ${ANSWER_CANARY}`);
  };
  const res = await handleGptOssRuntimeDiagnostic(request(), d.deps);
  assert.equal(res.status, 503);
  assert.equal(await res.text(), UNAVAILABLE_BODY);
});

test("stored diagnostic state holds counts and kinds only", async () => {
  const fake = fakeReal();
  const invocation = createDiagnosticInvocation({
    createRealClient: fake.createRealClient,
  });
  const result = await invocation.invokeOnce();
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.value).sort(), [
    "answer",
    "inputTokens",
    "outputTokens",
    "providerRequestId",
    "stopReason",
  ]);
  assert.equal("reasoning" in result.value, false);
  const state = JSON.stringify(invocation.observation());
  for (const canary of [
    ANSWER_CANARY,
    REASONING_CANARY,
    SIGNATURE_CANARY,
    PROVIDER_REQUEST_ID,
  ]) {
    assert.equal(state.includes(canary), false, canary);
  }
});

// ---------------------------------------------------------------- expiry recheck
const EXPIRY = NOW + 60 * 60 * 1000;
const EXPIRY_ENV = Object.freeze({
  ...ENV,
  [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(EXPIRY).toISOString(),
});

/**
 * A request body whose reading advances the injected clock: no timer, no
 * sleep. `clock.t` is what `now()` returns.
 */
function clockedBody(clock, advanceTo) {
  const bytes = new TextEncoder().encode(JSON.stringify({ nonce: NONCE }));
  return new ReadableStream({
    pull(controller) {
      clock.t = advanceTo;
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** Deps whose wall clock is driven by `clock.t`, and that count every now(). */
function clockedDeps(
  clock,
  { budget = createInvocationBudget(), fake = fakeReal() } = {},
) {
  const d = deps({ env: EXPIRY_ENV, fake, budget });
  d.reads = [];
  d.deps.now = () => {
    d.reads.push(clock.t);
    return clock.t;
  };
  return d;
}

const clockedRequest = (clock, advanceTo) =>
  new Request("https://preview.example.test/api/diagnostics/gpt-oss-runtime", {
    method: "POST",
    headers: { [TOKEN_HEADER]: TOKEN, "content-type": "application/json" },
    body: clockedBody(clock, advanceTo),
    duplex: "half",
  });

test("post-body expiry recheck: a body finished after expiry is refused before anything else", async () => {
  const clock = { t: EXPIRY - 1 };
  const budget = createInvocationBudget();
  const fake = fakeReal();
  const d = clockedDeps(clock, { budget, fake });
  const res = await handleGptOssRuntimeDiagnostic(
    clockedRequest(clock, EXPIRY + 250),
    d.deps,
  );
  assert.equal(res.status, 404);
  assert.equal(await res.text(), NOT_FOUND_BODY);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(
    d.reads,
    [EXPIRY - 1, EXPIRY + 250],
    "pre-body then post-body clock read",
  );
  assert.equal(d.loads.count, 0, "no runtime load");
  assert.equal(fake.log.created, 0, "no client creation");
  assert.equal(fake.log.sends.length, 0, "no send");
  // The budget was not consumed: a later, independently valid request on the
  // same budget still goes through.
  const later = { t: NOW };
  const ok = await handleGptOssRuntimeDiagnostic(
    clockedRequest(later, NOW + 10),
    clockedDeps(later, { budget, fake }).deps,
  );
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(fake.log.sends.length, 1);
});

test("post-body expiry recheck: exactly at expiry is refused too", async () => {
  const clock = { t: EXPIRY - 1 };
  const d = clockedDeps(clock);
  const res = await handleGptOssRuntimeDiagnostic(
    clockedRequest(clock, EXPIRY),
    d.deps,
  );
  assert.equal(res.status, 404);
  assert.equal(d.loads.count, 0);
  assert.equal(d.fake.log.sends.length, 0);
});

test("a request whose body completes just before expiry proceeds", async () => {
  const clock = { t: EXPIRY - 2 };
  const d = clockedDeps(clock);
  const res = await handleGptOssRuntimeDiagnostic(
    clockedRequest(clock, EXPIRY - 1),
    d.deps,
  );
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(d.reads.slice(0, 2), [EXPIRY - 2, EXPIRY - 1]);
  assert.equal(d.loads.count, 1);
  assert.equal(d.fake.log.sends.length, 1);
});

test("clock progression: valid before expiry, refused at and after it, never reactivated", () => {
  const valid = (now) => isExpiryCurrentlyValid(EXPIRY_ENV, now);
  assert.equal(
    valid(EXPIRY - MAX_EXPIRY_HORIZON_MS - 1),
    false,
    "too far ahead at that time",
  );
  assert.equal(
    valid(EXPIRY - MAX_EXPIRY_HORIZON_MS),
    true,
    "exactly two hours ahead",
  );
  assert.equal(valid(EXPIRY - 60 * 60 * 1000), true);
  assert.equal(valid(EXPIRY - 1), true);
  assert.equal(valid(EXPIRY), false, "exactly at expiry");
  for (const after of [
    1,
    1000,
    60_000,
    MAX_EXPIRY_HORIZON_MS,
    24 * 60 * 60 * 1000,
    365 * 24 * 60 * 60 * 1000,
  ]) {
    assert.equal(valid(EXPIRY + after), false, `+${after} ms`);
  }
  // The same through the full pre-body gate.
  for (const [now, expected] of [
    [EXPIRY - 1, true],
    [EXPIRY, false],
    [EXPIRY + 1, false],
    [EXPIRY + MAX_EXPIRY_HORIZON_MS, false],
  ]) {
    assert.equal(
      gate({ env: EXPIRY_ENV, now }).ok,
      expected,
      String(now - EXPIRY),
    );
  }
  // The far-future value is still refused at the current time.
  const far = {
    ...ENV,
    [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(
      NOW + 24 * 60 * 60 * 1000,
    ).toISOString(),
  };
  assert.equal(isExpiryCurrentlyValid(far, NOW), false);
});

// ---------------------------------------------------------------- one-call boundary
test("concurrency, one shared budget: two concurrent accepted calls make at most one send", async () => {
  const fake = fakeReal();
  const d = deps({ fake });
  const [a, b] = await Promise.all([
    handleGptOssRuntimeDiagnostic(request(), d.deps),
    handleGptOssRuntimeDiagnostic(request(), d.deps),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 503], "one success and one fixed 503");
  const failed = a.status === 503 ? a : b;
  assert.equal(await failed.text(), UNAVAILABLE_BODY);
  assert.ok(d.loads.count <= 1, `runtime loads: ${d.loads.count}`);
  assert.ok(fake.log.created <= 1, `client creations: ${fake.log.created}`);
  assert.ok(fake.log.sends.length <= 1, `sends: ${fake.log.sends.length}`);
  assert.equal(fake.log.sends.length, 1, "no retry");
});

test("concurrency, one shared budget: a post-gate failure still leaves one send and one fixed 503", async () => {
  const fake = fakeReal(() => sdkResponse({ content: [{ text: "42" }] }));
  const d = deps({ fake });
  const results = await Promise.all([
    handleGptOssRuntimeDiagnostic(request(), d.deps),
    handleGptOssRuntimeDiagnostic(request(), d.deps),
  ]);
  for (const res of results) {
    assert.equal(res.status, 503);
    assert.equal(await res.text(), UNAVAILABLE_BODY);
  }
  assert.ok(d.loads.count <= 1);
  assert.equal(fake.log.sends.length, 1, "one send, no retry");
});

test("residual boundary: two independent budgets (two instances) each allow one invocation", async () => {
  // Intentional, documented limitation: the budget is per server instance.
  // This is NOT a deployment-wide lock; M5-E4 controls that operationally.
  const fakeA = fakeReal();
  const fakeB = fakeReal();
  const a = await run(request(), {
    fake: fakeA,
    budget: createInvocationBudget(),
  });
  const b = await run(request(), {
    fake: fakeB,
    budget: createInvocationBudget(),
  });
  assert.equal(a.res.status, 200);
  assert.equal(b.res.status, 200);
  assert.equal(fakeA.log.sends.length, 1);
  assert.equal(fakeB.log.sends.length, 1);
  assert.equal(
    fakeA.log.sends.length + fakeB.log.sends.length,
    2,
    "one per instance",
  );
});

// ---------------------------------------------------------------- route exports
test("route: every explicitly exported non-POST method is the generic no-store 404", async () => {
  assert.deepEqual(Object.keys(route).sort(), [
    "DELETE",
    "GET",
    "HEAD",
    "OPTIONS",
    "PATCH",
    "POST",
    "PUT",
    "dynamic",
    "runtime",
  ]);
  assert.equal(route.dynamic, "force-dynamic");
  assert.equal(route.runtime, "nodejs");
  for (const method of ["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    const res = await route[method]();
    assert.equal(res.status, 404, method);
    assert.equal(res.headers.get("cache-control"), "no-store", method);
    assert.equal(res.headers.get("content-type"), "application/json", method);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", method);
    // HEAD: status and headers only; a body need not be delivered over HTTP.
    if (method !== "HEAD")
      assert.equal(await res.text(), NOT_FOUND_BODY, method);
  }
});

test("route: POST without the diagnostic variables is the generic 404 and loads nothing", async () => {
  for (const name of [
    ...Object.values(DIAGNOSTIC_ENV),
    PLATFORM_ENV.BACKEND_BRANCH_ARN,
  ]) {
    assert.equal(process.env[name], undefined, `${name} unset in tests`);
  }
  const res = await route.POST(request());
  assert.equal(res.status, 404);
  assert.equal(await res.text(), NOT_FOUND_BODY);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

// Registered last: it checks everything above.
test("no console output and zero network calls", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(network.calls, 0);
});
