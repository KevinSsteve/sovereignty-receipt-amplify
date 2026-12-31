import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { resolveAuthenticatedUser } from "../lib/auth/core.mjs";
import {
  MAX_REQUEST_BODY_BYTES,
  isJsonContentType,
  readBoundedBody,
} from "../lib/http/bounded-body.mjs";
import {
  ADMISSION_RESULTS,
  GUEST_SOURCE_HEADER,
  PIPELINE_FAILURES,
  failureResponse,
  isStructurallyValidGuestSource,
  runPreInvocationPipeline,
} from "../lib/inference/pipeline.mjs";
import {
  INFERENCE_POLICY,
  integrationConfigFromEnv,
  isApprovedIntegrationConfig,
  isApprovedPolicy,
} from "../lib/inference/policy.mjs";
import { preInvocationRequestFrom } from "../lib/inference/request-boundary.mjs";

// Synthetic values only: RFC 5737 / RFC 3849 documentation addresses.
const GUEST_ADDRESS = "198.51.100.10:46532";
const PROMPT_CANARY = "PROMPT-CANARY-7f3a";
const USER_ID = "user-canary-0001";
const ERROR_CANARY = "RAW-ERROR-CANARY";

const encoder = new TextEncoder();
const bodyOf = (value) =>
  typeof value === "string" ? encoder.encode(value) : value;
const json = (object) => JSON.stringify(object);

// No network: any fetch during these tests is recorded and refused.
let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("network disabled in tests");
};

// No console output: every console method is recorded.
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}

/**
 * A pull-based byte stream that records how many bytes were pulled and
 * whether it was cancelled.
 */
function byteStream(bytes, chunkSize = 1024) {
  const state = { bytesPulled: 0, cancelled: false };
  let offset = 0;
  const stream = new ReadableStream(
    {
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const chunk = bytes.slice(offset, offset + chunkSize);
        offset += chunk.length;
        state.bytesPulled += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

function makeRequest({
  method = "POST",
  contentType = "application/json",
  body = json({ prompt: PROMPT_CANARY }),
  guestSource = GUEST_ADDRESS,
} = {}) {
  const calls = { guestSourceReads: 0 };
  const { stream, state } =
    body === null ? { stream: null, state: null } : byteStream(bodyOf(body));
  const request = Object.freeze({
    method,
    contentType,
    body: stream,
    readGuestSource: () => {
      calls.guestSourceReads += 1;
      return guestSource;
    },
  });
  return { request, calls, streamState: state };
}

/**
 * Mock adapters with exact call recording.
 * session: "none" | "verified" | "invalid" | "throws" | a getUser()-style
 * lookup result passed through the real resolveAuthenticatedUser.
 */
function makeDeps({
  session = "none",
  policy = INFERENCE_POLICY,
  env = {
    BEDROCK_MODEL_ID: "openai.gpt-oss-20b-1:0",
    BEDROCK_REGION: "eu-west-1",
  },
  admission = ADMISSION_RESULTS.ADMITTED,
  inference = "ok",
} = {}) {
  const calls = {
    hasSessionCookie: [],
    lookup: [],
    configRead: [],
    admit: [],
    invoke: [],
    order: [],
  };
  const deps = {
    auth: {
      async hasSessionCookie(...args) {
        calls.hasSessionCookie.push(args);
        calls.order.push("hasSessionCookie");
        if (session === "cookie-throws") {
          throw new Error(ERROR_CANARY);
        }
        return session !== "none";
      },
      async lookupVerifiedUser(...args) {
        calls.lookup.push(args);
        calls.order.push("lookup");
        if (session === "verified") {
          return { userId: USER_ID };
        }
        if (session === "throws") {
          throw new Error(ERROR_CANARY);
        }
        if (typeof session === "object") {
          const identity = resolveAuthenticatedUser(session);
          return identity ? { userId: identity.userId } : null;
        }
        return null;
      },
    },
    policy,
    readIntegrationConfig(...args) {
      calls.configRead.push(args);
      calls.order.push("config");
      if (env === "throws") {
        throw new Error(ERROR_CANARY);
      }
      return integrationConfigFromEnv(env);
    },
    admission: {
      async admit(...args) {
        calls.admit.push(args);
        calls.order.push("admit");
        if (admission === "throws") {
          throw new Error(ERROR_CANARY);
        }
        return admission;
      },
    },
    inference: {
      async invoke(...args) {
        calls.invoke.push(args);
        calls.order.push("invoke");
        if (inference === "throws") {
          throw new Error(ERROR_CANARY);
        }
        return Object.freeze({
          ok: true,
          value: Object.freeze({ kind: "mock-inference" }),
        });
      },
    },
  };
  return { deps, calls };
}

const counts = (calls) => ({
  hasSessionCookie: calls.hasSessionCookie.length,
  lookup: calls.lookup.length,
  configRead: calls.configRead.length,
  admit: calls.admit.length,
  invoke: calls.invoke.length,
});

async function run(requestOptions = {}, depOptions = {}) {
  const {
    request,
    calls: requestCalls,
    streamState,
  } = makeRequest(requestOptions);
  const { deps, calls } = makeDeps(depOptions);
  const outcome = await runPreInvocationPipeline(request, deps);
  return { outcome, calls, requestCalls, streamState, deps };
}

const failed = (outcome, entry) => {
  assert.equal(outcome.ok, false);
  assert.equal(outcome.status, entry.status);
  assert.equal(outcome.error, entry.error);
  assert.deepEqual(Object.keys(outcome).sort(), ["error", "ok", "status"]);
};

const ZERO = {
  hasSessionCookie: 0,
  lookup: 0,
  configRead: 0,
  admit: 0,
  invoke: 0,
};

// ---------------------------------------------------------------- request

test("non-POST methods return 405 with zero downstream calls", async () => {
  for (const method of [
    "GET",
    "HEAD",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
    "post",
  ]) {
    const { outcome, calls, streamState } = await run({ method });
    failed(outcome, PIPELINE_FAILURES.METHOD_NOT_ALLOWED);
    assert.deepEqual(counts(calls), ZERO);
    assert.equal(streamState.bytesPulled, 0, "body is not read");
  }
  const response = failureResponse(PIPELINE_FAILURES.METHOD_NOT_ALLOWED);
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
  assert.equal(await response.text(), '{"error":"METHOD_NOT_ALLOWED"}');
});

test("content type must be JSON with at most a UTF-8 charset", async () => {
  for (const value of [
    "application/json",
    "Application/JSON",
    "application/json; charset=utf-8",
    "application/json;charset=UTF-8",
    'application/json; charset="utf-8"',
  ]) {
    assert.equal(isJsonContentType(value), true, value);
  }
  for (const value of [
    null,
    "",
    "text/plain",
    "application/json5",
    "application/jsonx",
    "application/ld+json",
    "text/json",
    "application/x-www-form-urlencoded",
    "multipart/form-data",
    "application/json; charset=utf-16",
    "application/json; charset=latin1",
    "application/json; charset=utf-8; boundary=x",
    "application/json; foo=bar",
    "application/json;",
    `application/json; ${"x".repeat(200)}`,
  ]) {
    assert.equal(isJsonContentType(value), false, String(value));
    const { outcome, calls, streamState } = await run({ contentType: value });
    failed(outcome, PIPELINE_FAILURES.INVALID_REQUEST);
    assert.deepEqual(counts(calls), ZERO);
    assert.equal(streamState.bytesPulled, 0);
  }
});

test("a body of exactly 32 KiB is read and accepted when valid", async () => {
  assert.equal(MAX_REQUEST_BODY_BYTES, 32768);
  const base = json({ prompt: "a" });
  const padded = base + " ".repeat(32768 - base.length);
  assert.equal(encoder.encode(padded).byteLength, 32768);
  const { outcome, calls, streamState } = await run({ body: padded });
  assert.equal(outcome.ok, true);
  assert.equal(streamState.bytesPulled, 32768);
  assert.equal(calls.invoke.length, 1);
  assert.equal(calls.invoke[0][0].prompt, "a");
});

test("byte 32 KiB + 1 cancels the stream and stops reading", async () => {
  const base = json({ prompt: "a" });
  const padded = base + " ".repeat(32769 - base.length);
  for (const chunkSize of [1, 1000, 32768, 65536]) {
    const { stream, state } = byteStream(encoder.encode(padded), chunkSize);
    const result = await readBoundedBody(stream);
    assert.deepEqual(result, { ok: false, error: "TOO_LARGE" });
    assert.equal(state.cancelled, true, `chunk ${chunkSize}`);
    assert.ok(state.bytesPulled <= 32768 + chunkSize);
    if (chunkSize === 1) {
      assert.equal(state.bytesPulled, 32769);
    }
  }
  const { outcome, calls, streamState } = await run({ body: padded });
  failed(outcome, PIPELINE_FAILURES.INVALID_REQUEST);
  assert.equal(streamState.cancelled, true);
  assert.deepEqual(counts(calls), ZERO);
});

test("an endless body is cancelled after the limit, never buffered whole", async () => {
  let pulled = 0;
  let cancelled = false;
  const endless = new ReadableStream(
    {
      pull(controller) {
        pulled += 4096;
        controller.enqueue(new Uint8Array(4096).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const result = await readBoundedBody(endless);
  assert.equal(result.ok, false);
  assert.equal(cancelled, true);
  assert.ok(pulled <= 32768 + 4096);
});

test("bytes are counted, not characters", async () => {
  // 10,000 three-byte characters: 30,000 bytes but 10,000 UTF-16 units,
  // so a character count would wrongly pass a 4,000-byte prompt check.
  const { outcome } = await run({ body: json({ prompt: "€".repeat(1334) }) });
  failed(outcome, PIPELINE_FAILURES.INVALID_REQUEST);
  const big = json({ prompt: "x" }) + " ".repeat(11000);
  const multibyte = `{"prompt":"€"}${" ".repeat(32768 - 16)}`;
  assert.equal(encoder.encode(multibyte).byteLength, 32768);
  assert.equal((await run({ body: multibyte })).outcome.ok, true);
  assert.equal((await run({ body: multibyte + " " })).outcome.ok, false);
  assert.equal((await run({ body: big })).outcome.ok, true);
});

test("a missing body, non-byte chunks and stream errors fail closed", async () => {
  const { outcome, calls } = await run({ body: null });
  failed(outcome, PIPELINE_FAILURES.INVALID_REQUEST);
  assert.deepEqual(counts(calls), ZERO);

  const stringChunks = new ReadableStream({
    start(controller) {
      controller.enqueue('{"prompt":"a"}');
      controller.close();
    },
  });
  assert.deepEqual(await readBoundedBody(stringChunks), {
    ok: false,
    error: "READ_FAILED",
  });

  const erroring = new ReadableStream({
    pull(controller) {
      controller.error(new Error(ERROR_CANARY));
    },
  });
  assert.deepEqual(await readBoundedBody(erroring), {
    ok: false,
    error: "READ_FAILED",
  });
});

test("malformed JSON, UTF-8, Unicode, shape and prompt size map to 400", async () => {
  const cases = {
    "malformed JSON": '{"prompt":',
    "trailing data": '{"prompt":"a"} x',
    "malformed UTF-8": Uint8Array.of(
      ...encoder.encode('{"prompt":"'),
      0xff,
      ...encoder.encode('"}'),
    ),
    "overlong UTF-8": Uint8Array.of(
      ...encoder.encode('{"prompt":"'),
      0xc0,
      0xaf,
      ...encoder.encode('"}'),
    ),
    "lone surrogate": '{"prompt":"\\ud800"}',
    "duplicate key": '{"prompt":"a","prompt":"b"}',
    array: '["a"]',
    string: '"a"',
    null: "null",
    "number prompt": '{"prompt":1}',
    "object prompt": '{"prompt":{}}',
    "empty prompt": '{"prompt":""}',
    "missing prompt": "{}",
    "unknown field": '{"prompt":"a","temperature_hint":"x"}',
    "unknown field only": '{"foo":"bar"}',
    "4,001-byte prompt": json({ prompt: "a".repeat(4001) }),
    "4,001-byte multibyte prompt": json({ prompt: "😀".repeat(1000) + "a" }),
    "empty body": "",
  };
  for (const [label, body] of Object.entries(cases)) {
    const { outcome, calls } = await run({ body });
    failed(outcome, PIPELINE_FAILURES.INVALID_REQUEST);
    assert.deepEqual(counts(calls), ZERO, label);
  }
});

test("a 4,000-byte prompt is accepted", async () => {
  for (const prompt of ["a".repeat(4000), "😀".repeat(1000)]) {
    const { outcome, calls } = await run({ body: json({ prompt }) });
    assert.equal(outcome.ok, true);
    assert.equal(calls.invoke[0][0].prompt, prompt);
  }
});

test("every override family returns 403 with zero downstream calls", async () => {
  const families = [
    "owner",
    "owner_id",
    "ownerId",
    "OWNER-ID",
    "user",
    "user_id",
    "userId",
    "role",
    "model",
    "modelId",
    "model_id",
    "profile",
    "profileId",
    "profile_id",
    "region",
    "Region",
    "sourceRegion",
    "project",
    "projectId",
    "projectIdentifier",
    "routing",
    "routingMode",
    "routing_mode",
    "inferenceProfile",
    "policy",
    "policyId",
    "provider",
    "application",
    "applicationId",
    "keyId",
    "key_id",
  ];
  for (const key of families) {
    for (const value of ["x", "eu.amazon.nova-2-lite-v1:0", 1, null, {}]) {
      const body = json({ prompt: "a", [key]: value });
      const { outcome, calls } = await run({ body });
      failed(outcome, PIPELINE_FAILURES.POLICY_DENIED);
      assert.deepEqual(counts(calls), ZERO, key);
    }
  }
  // An override alone, without a prompt, is still a policy denial.
  failed(
    (await run({ body: '{"model":"x"}' })).outcome,
    PIPELINE_FAILURES.POLICY_DENIED,
  );
});

// --------------------------------------------------------------- ordering

test("each failure stage stops every later stage (exact call counts)", async () => {
  const table = [
    [
      "method",
      { method: "GET" },
      {},
      PIPELINE_FAILURES.METHOD_NOT_ALLOWED,
      ZERO,
    ],
    [
      "content type",
      { contentType: "text/plain" },
      {},
      PIPELINE_FAILURES.INVALID_REQUEST,
      ZERO,
    ],
    ["parse", { body: "{" }, {}, PIPELINE_FAILURES.INVALID_REQUEST, ZERO],
    [
      "override",
      { body: json({ prompt: "a", model: "x" }) },
      {},
      PIPELINE_FAILURES.POLICY_DENIED,
      ZERO,
    ],
    [
      "invalid session",
      {},
      { session: "invalid" },
      PIPELINE_FAILURES.INVALID_SESSION,
      { hasSessionCookie: 1, lookup: 1, configRead: 0, admit: 0, invoke: 0 },
    ],
    [
      "config",
      {},
      { env: {} },
      PIPELINE_FAILURES.POLICY_UNAVAILABLE,
      { hasSessionCookie: 1, lookup: 0, configRead: 1, admit: 0, invoke: 0 },
    ],
    [
      "policy object",
      {},
      { policy: { ...INFERENCE_POLICY } },
      PIPELINE_FAILURES.POLICY_UNAVAILABLE,
      { hasSessionCookie: 1, lookup: 0, configRead: 0, admit: 0, invoke: 0 },
    ],
    [
      "guest source",
      { guestSource: null },
      {},
      PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE,
      { hasSessionCookie: 1, lookup: 0, configRead: 1, admit: 0, invoke: 0 },
    ],
    [
      "rate limited",
      {},
      { admission: "rate_limited" },
      PIPELINE_FAILURES.RATE_LIMITED,
      { hasSessionCookie: 1, lookup: 0, configRead: 1, admit: 1, invoke: 0 },
    ],
    [
      "admission unavailable",
      {},
      { admission: "unavailable" },
      PIPELINE_FAILURES.ADMISSION_UNAVAILABLE,
      { hasSessionCookie: 1, lookup: 0, configRead: 1, admit: 1, invoke: 0 },
    ],
    [
      "admission throws",
      {},
      { admission: "throws" },
      PIPELINE_FAILURES.ADMISSION_UNAVAILABLE,
      { hasSessionCookie: 1, lookup: 0, configRead: 1, admit: 1, invoke: 0 },
    ],
    [
      "admission invalid guest source",
      {},
      { admission: "invalid_guest_source" },
      PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE,
      { hasSessionCookie: 1, lookup: 0, configRead: 1, admit: 1, invoke: 0 },
    ],
    [
      "inference throws",
      {},
      { inference: "throws" },
      PIPELINE_FAILURES.INFERENCE_FAILED,
      { hasSessionCookie: 1, lookup: 0, configRead: 1, admit: 1, invoke: 1 },
    ],
  ];
  for (const [label, requestOptions, depOptions, entry, expected] of table) {
    const { outcome, calls } = await run(requestOptions, depOptions);
    failed(outcome, entry);
    assert.deepEqual(counts(calls), expected, label);
  }
});

test("unrecognized admission results never reach inference", async () => {
  for (const admission of [
    "",
    null,
    true,
    "ADMITTED",
    "admitted ",
    1,
    {},
    { result: "admitted" },
  ]) {
    const { outcome, calls } = await run({}, { admission });
    failed(outcome, PIPELINE_FAILURES.ADMISSION_UNAVAILABLE);
    assert.equal(calls.invoke.length, 0);
  }
});

test("inference runs exactly once, only after admission", async () => {
  for (const session of ["none", "verified"]) {
    const { outcome, calls } = await run({}, { session });
    assert.equal(outcome.ok, true);
    assert.equal(calls.invoke.length, 1);
    assert.equal(calls.admit.length, 1);
    const expected =
      session === "none"
        ? ["hasSessionCookie", "config", "admit", "invoke"]
        : ["hasSessionCookie", "lookup", "config", "admit", "invoke"];
    assert.deepEqual(calls.order, expected);
  }
});

test("the guest source is read after config and before admission", async () => {
  const { request, calls: requestCalls } = makeRequest();
  const { deps, calls } = makeDeps();
  const original = request.readGuestSource;
  const order = calls.order;
  const wrapped = Object.freeze({
    ...request,
    readGuestSource: () => {
      order.push("guestSource");
      return original();
    },
  });
  await runPreInvocationPipeline(wrapped, deps);
  assert.deepEqual(order, [
    "hasSessionCookie",
    "config",
    "guestSource",
    "admit",
    "invoke",
  ]);
  assert.equal(requestCalls.guestSourceReads, 1);
});

// ------------------------------------------------------------------- auth

test("a verified session gives an authenticated actor", async () => {
  const { outcome, calls, requestCalls } = await run(
    { guestSource: null },
    { session: "verified" },
  );
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.actor, { type: "authenticated", userId: USER_ID });
  assert.deepEqual(calls.admit[0], [
    { actorType: "authenticated", scope: "deployment_day" },
  ]);
  assert.equal(
    requestCalls.guestSourceReads,
    0,
    "authenticated needs no guest header",
  );
});

test("an absent session gives a guest actor with no lookup", async () => {
  const { outcome, calls } = await run();
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.actor, { type: "guest" });
  assert.equal(calls.lookup.length, 0);
});

test("a present but invalid, expired or unverified session is 401, never guest", async () => {
  const lookups = {
    invalid: "invalid",
    "lookup throws": "throws",
    "cookie check throws": "cookie-throws",
    expired: { data: { user: null } },
    "no data": { data: null, error: null },
    error: { data: null, error: { status: 401 } },
    unverified: { data: { user: { id: "u-1", emailVerified: false } } },
    "missing verification": { data: { user: { id: "u-1" } } },
    "empty id": { data: { user: { id: "", emailVerified: true } } },
  };
  for (const [label, session] of Object.entries(lookups)) {
    const { outcome, calls, requestCalls } = await run({}, { session });
    failed(outcome, PIPELINE_FAILURES.INVALID_SESSION);
    assert.equal(calls.configRead.length, 0, label);
    assert.equal(calls.admit.length, 0, label);
    assert.equal(calls.invoke.length, 0, label);
    assert.equal(requestCalls.guestSourceReads, 0, label);
  }
  // The real resolver accepts a verified lookup.
  const { outcome } = await run(
    {},
    { session: { data: { user: { id: "u-2", emailVerified: true } } } },
  );
  assert.deepEqual(outcome.actor, { type: "authenticated", userId: "u-2" });
});

test("request owner/user/role fields cannot change identity", async () => {
  for (const key of ["owner", "owner_id", "user", "userId", "role"]) {
    for (const session of ["none", "verified"]) {
      const { outcome, calls } = await run(
        { body: json({ prompt: "a", [key]: "attacker" }) },
        { session },
      );
      failed(outcome, PIPELINE_FAILURES.POLICY_DENIED);
      assert.equal(calls.hasSessionCookie.length, 0);
      assert.equal(calls.lookup.length, 0);
    }
  }
  // Auth and config adapters receive no arguments at all.
  const { calls } = await run({}, { session: "verified" });
  assert.deepEqual(calls.hasSessionCookie, [[]]);
  assert.deepEqual(calls.lookup, [[]]);
  assert.deepEqual(calls.configRead, [[]]);
});

// ----------------------------------------------------------- guest source

function realRequest(headerPairs, { body = json({ prompt: "a" }) } = {}) {
  const headers = new Headers([
    ["content-type", "application/json"],
    ...headerPairs,
  ]);
  const read = [];
  const spied = new Proxy(headers, {
    get(target, property) {
      if (property === "get") {
        return (name) => {
          read.push(String(name).toLowerCase());
          return target.get(name);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const request = new Request("https://example.test/api/infer", {
    method: "POST",
    headers,
    body,
  });
  Object.defineProperty(request, "headers", { value: spied });
  return { request, read };
}

test("guest requests need exactly one CloudFront-Viewer-Address value", async () => {
  assert.equal(GUEST_SOURCE_HEADER, "CloudFront-Viewer-Address");
  const cases = [
    ["missing", []],
    ["empty", [["cloudfront-viewer-address", ""]]],
    [
      "duplicate header",
      [
        ["cloudfront-viewer-address", GUEST_ADDRESS],
        ["cloudfront-viewer-address", "203.0.113.5:1"],
      ],
    ],
    [
      "comma list",
      [["cloudfront-viewer-address", `${GUEST_ADDRESS},203.0.113.5:1`]],
    ],
    [
      "comma space list",
      [["cloudfront-viewer-address", `${GUEST_ADDRESS}, 203.0.113.5:1`]],
    ],
    ["whitespace", [["cloudfront-viewer-address", "198.51.100.10 :1"]]],
    ["no port separator", [["cloudfront-viewer-address", "198.51.100.10"]]],
    ["letters", [["cloudfront-viewer-address", "example.test:443"]]],
    ["zone id", [["cloudfront-viewer-address", "[fe80::1%eth0]:1"]]],
    ["too long", [["cloudfront-viewer-address", `[${"a:".repeat(40)}1]:1`]]],
  ];
  for (const [label, pairs] of cases) {
    const { deps, calls } = makeDeps();
    const { request } = realRequest(pairs);
    const outcome = await runPreInvocationPipeline(
      preInvocationRequestFrom(request),
      deps,
    );
    failed(outcome, PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE);
    assert.equal(calls.admit.length, 0, label);
    assert.equal(calls.invoke.length, 0, label);
  }
});

test("a guest passes only the exact header value to admission", async () => {
  for (const value of [
    GUEST_ADDRESS,
    "[2001:db8::1]:46532",
    "[2001:DB8::1]:1",
  ]) {
    const { deps, calls } = makeDeps();
    const { request } = realRequest([
      ["cloudfront-viewer-address", value],
      ["x-forwarded-for", "192.0.2.1"],
      ["cookie", "a=b"],
    ]);
    const outcome = await runPreInvocationPipeline(
      preInvocationRequestFrom(request),
      deps,
    );
    assert.equal(outcome.ok, true);
    assert.deepEqual(calls.admit, [
      [{ actorType: "guest", cloudFrontViewerAddress: value }],
    ]);
    assert.ok(Object.isFrozen(calls.admit[0][0]));
    assert.equal(
      JSON.stringify(outcome).includes(value),
      false,
      "address not returned",
    );
    assert.equal(
      JSON.stringify(calls.invoke).includes(value),
      false,
      "address not sent to inference",
    );
  }
});

test("no X-Forwarded-For, Forwarded, X-Real-IP or True-Client-IP fallback", async () => {
  const { deps, calls } = makeDeps();
  const { request, read } = realRequest([
    ["x-forwarded-for", GUEST_ADDRESS],
    ["forwarded", `for=${GUEST_ADDRESS}`],
    ["x-real-ip", "198.51.100.10"],
    ["true-client-ip", "198.51.100.10"],
  ]);
  const outcome = await runPreInvocationPipeline(
    preInvocationRequestFrom(request),
    deps,
  );
  failed(outcome, PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE);
  assert.equal(calls.admit.length, 0);
  assert.deepEqual(read, ["content-type", "cloudfront-viewer-address"]);
});

test("authenticated requests without the header pass policy and admission", async () => {
  const { deps, calls } = makeDeps({ session: "verified" });
  const { request, read } = realRequest([]);
  const outcome = await runPreInvocationPipeline(
    preInvocationRequestFrom(request),
    deps,
  );
  assert.equal(outcome.ok, true);
  assert.equal(calls.admit.length, 1);
  assert.equal(calls.invoke.length, 1);
  assert.deepEqual(
    read,
    ["content-type"],
    "guest header not read for authenticated",
  );
});

test("structural guest-source check accepts address:port shapes only", () => {
  for (const value of [
    GUEST_ADDRESS,
    "[2001:db8::1]:46532",
    "[::ffff:198.51.100.10]:1",
  ]) {
    assert.equal(isStructurallyValidGuestSource(value), true, value);
  }
  for (const value of [
    null,
    undefined,
    1,
    "",
    "::",
    " 198.51.100.10:1",
    "198.51.100.10:1\n",
    "a,b:1",
    "x:1",
  ]) {
    assert.equal(isStructurallyValidGuestSource(value), false, String(value));
  }
});

test("a throwing guest-source reader fails closed", async () => {
  const { request } = makeRequest();
  const { deps, calls } = makeDeps();
  const throwing = Object.freeze({
    ...request,
    readGuestSource: () => {
      throw new Error(ERROR_CANARY);
    },
  });
  const outcome = await runPreInvocationPipeline(throwing, deps);
  failed(outcome, PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE);
  assert.equal(calls.admit.length, 0);
});

// ----------------------------------------------------------------- config

const approvedEnv = {
  BEDROCK_MODEL_ID: "openai.gpt-oss-20b-1:0",
  BEDROCK_REGION: "eu-west-1",
};

test("the exact integration configuration is accepted", async () => {
  assert.equal(isApprovedPolicy(INFERENCE_POLICY), true);
  assert.equal(
    isApprovedIntegrationConfig(
      integrationConfigFromEnv(approvedEnv),
      INFERENCE_POLICY,
    ),
    true,
  );
  const { outcome, calls } = await run({}, { env: approvedEnv });
  assert.equal(outcome.ok, true);
  assert.deepEqual(calls.invoke[0], [
    {
      modelId: "openai.gpt-oss-20b-1:0",
      sourceRegion: "eu-west-1",
      prompt: PROMPT_CANARY,
      maxOutputTokens: 512,
      stream: false,
    },
  ]);
});

test("any profile, other model, case variant or wrong Region config returns 503", async () => {
  const bad = {
    "old EU profile": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "eu.amazon.nova-2-lite-v1:0",
    },
    "global profile": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "global.openai.gpt-oss-20b-1:0",
    },
    "EU profile of the model": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "eu.openai.gpt-oss-20b-1:0",
    },
    "GovCloud profile": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "us-gov.openai.gpt-oss-20b-1:0",
    },
    "model ARN": {
      ...approvedEnv,
      BEDROCK_MODEL_ID:
        "arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0",
    },
    "other model": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "openai.gpt-oss-120b-1:0",
    },
    "Mantle model ID": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "openai.gpt-oss-20b",
    },
    "old direct model": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "amazon.nova-2-lite-v1:0",
    },
    "case variant": {
      ...approvedEnv,
      BEDROCK_MODEL_ID: "OpenAI.gpt-oss-20b-1:0",
    },
    whitespace: { ...approvedEnv, BEDROCK_MODEL_ID: " openai.gpt-oss-20b-1:0" },
    "wrong Region": { ...approvedEnv, BEDROCK_REGION: "eu-central-1" },
    "non-EU Region": { ...approvedEnv, BEDROCK_REGION: "us-east-1" },
    "absent model": { BEDROCK_REGION: "eu-west-1" },
    "absent Region": { BEDROCK_MODEL_ID: "openai.gpt-oss-20b-1:0" },
    "absent both": {},
    empty: { BEDROCK_MODEL_ID: "", BEDROCK_REGION: "" },
  };
  for (const [label, env] of Object.entries(bad)) {
    for (const session of ["none", "verified"]) {
      const { outcome, calls } = await run({}, { env, session });
      failed(outcome, PIPELINE_FAILURES.POLICY_UNAVAILABLE);
      assert.equal(calls.admit.length, 0, label);
      assert.equal(calls.invoke.length, 0, label);
    }
  }
  const { outcome, calls } = await run({}, { env: "throws" });
  failed(outcome, PIPELINE_FAILURES.POLICY_UNAVAILABLE);
  assert.equal(calls.admit.length + calls.invoke.length, 0);
  for (const config of [
    null,
    undefined,
    "x",
    { modelId: 1, region: "eu-west-1" },
  ]) {
    assert.equal(isApprovedIntegrationConfig(config, INFERENCE_POLICY), false);
  }
});

test("the policy is immutable and matches the pinned In-Region model observation", () => {
  const observed = JSON.parse(
    readFileSync(
      new URL("../infra/iam/bedrock-model.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(INFERENCE_POLICY.modelId, observed.model_id);
  assert.equal(INFERENCE_POLICY.sourceRegion, observed.source_region);
  assert.equal(INFERENCE_POLICY.routingMode, observed.routing_mode);
  assert.equal(observed.lifecycle, "ACTIVE");
  assert.deepEqual(observed.inference_types, ["ON_DEMAND"]);
  assert.deepEqual(Object.keys(INFERENCE_POLICY), [
    "policyId",
    "provider",
    "routingMode",
    "sourceRegion",
    "modelId",
    "profileId",
    "processingRegions",
    "requestedGeography",
    "maxOutputTokens",
    "streaming",
  ]);
  assert.equal(INFERENCE_POLICY.profileId, null);
  assert.deepEqual([...INFERENCE_POLICY.processingRegions], ["eu-west-1"]);
  assert.equal(INFERENCE_POLICY.provider, "amazon-bedrock");
  assert.equal(INFERENCE_POLICY.policyId, "eu-in-region-v1");
  assert.equal(INFERENCE_POLICY.requestedGeography, "EU");
  assert.ok(Object.isFrozen(INFERENCE_POLICY));
  assert.ok(Object.isFrozen(INFERENCE_POLICY.processingRegions));
  assert.throws(() => {
    INFERENCE_POLICY.maxOutputTokens = 4096;
  }, TypeError);
  assert.throws(() => {
    INFERENCE_POLICY.streaming = true;
  }, TypeError);
  assert.throws(() => {
    INFERENCE_POLICY.profileId = "eu.amazon.nova-2-lite-v1:0";
  }, TypeError);
  assert.throws(() => {
    INFERENCE_POLICY.processingRegions.push("eu-central-1");
  }, TypeError);
  assert.equal(INFERENCE_POLICY.maxOutputTokens, 512);
  assert.equal(INFERENCE_POLICY.streaming, false);
});

test("altered policies are rejected with zero admission and inference", async () => {
  const frozenCopy = (changes) => {
    const copy = { ...INFERENCE_POLICY, ...changes };
    if (Array.isArray(copy.processingRegions)) {
      Object.freeze(copy.processingRegions);
    }
    return Object.freeze(copy);
  };
  const altered = {
    "unfrozen copy": { ...INFERENCE_POLICY },
    "extra processing Region": frozenCopy({
      processingRegions: ["eu-west-1", "eu-central-1"],
    }),
    "no processing Region": frozenCopy({ processingRegions: [] }),
    "replaced processing Region": frozenCopy({
      processingRegions: ["eu-central-1"],
    }),
    "unfrozen processing Regions": Object.freeze({
      ...INFERENCE_POLICY,
      processingRegions: ["eu-west-1"],
    }),
    "larger output cap": frozenCopy({ maxOutputTokens: 1024 }),
    "string output cap": frozenCopy({ maxOutputTokens: "512" }),
    streaming: frozenCopy({ streaming: true }),
    "any profile": frozenCopy({ profileId: "eu.amazon.nova-2-lite-v1:0" }),
    "global profile": frozenCopy({
      profileId: "global.openai.gpt-oss-20b-1:0",
    }),
    "empty profile string": frozenCopy({ profileId: "" }),
    "other model": frozenCopy({ modelId: "openai.gpt-oss-120b-1:0" }),
    "old model": frozenCopy({ modelId: "amazon.nova-2-lite-v1:0" }),
    "cross-Region routing": frozenCopy({ routingMode: "cross-region" }),
    "wrong Region": frozenCopy({ sourceRegion: "eu-central-1" }),
    "wrong geography": frozenCopy({ requestedGeography: "GLOBAL" }),
    "wrong provider": frozenCopy({ provider: "other" }),
    "old policy id": frozenCopy({ policyId: "eu-only-v1" }),
    "wrong policy id": frozenCopy({ policyId: "eu-in-region-v2" }),
    "extra field": frozenCopy({ fallbackModelId: "openai.gpt-oss-120b-1:0" }),
    "missing field": Object.freeze(
      Object.fromEntries(
        Object.entries(INFERENCE_POLICY).filter(([k]) => k !== "streaming"),
      ),
    ),
    null: null,
    array: Object.freeze([]),
  };
  for (const [label, policy] of Object.entries(altered)) {
    assert.equal(isApprovedPolicy(policy), false, label);
    const { outcome, calls } = await run({}, { policy });
    failed(outcome, PIPELINE_FAILURES.POLICY_UNAVAILABLE);
    assert.equal(calls.admit.length + calls.invoke.length, 0, label);
  }
  const getter = {};
  for (const [key, value] of Object.entries(INFERENCE_POLICY)) {
    Object.defineProperty(getter, key, { get: () => value, enumerable: true });
  }
  assert.equal(
    isApprovedPolicy(Object.freeze(getter)),
    false,
    "accessor policy",
  );
});

test("streaming cannot be enabled and the output cap is fixed at 512", async () => {
  const { calls } = await run();
  assert.equal(calls.invoke[0][0].stream, false);
  assert.equal(calls.invoke[0][0].maxOutputTokens, 512);
  assert.ok(Object.isFrozen(calls.invoke[0][0]));
  for (const key of [
    "stream",
    "streaming",
    "maxTokens",
    "max_output_tokens",
    "outputCap",
  ]) {
    const { outcome, calls: c } = await run({
      body: json({ prompt: "a", [key]: true }),
    });
    assert.equal(outcome.ok, false);
    assert.equal(c.invoke.length, 0);
  }
});

// ------------------------------------------------------- response/privacy

test("failure responses have fixed statuses, bodies and headers", async () => {
  const expected = {
    METHOD_NOT_ALLOWED: 405,
    INVALID_REQUEST: 400,
    POLICY_DENIED: 403,
    INVALID_SESSION: 401,
    POLICY_UNAVAILABLE: 503,
    GUEST_SOURCE_UNAVAILABLE: 503,
    RATE_LIMITED: 429,
    ADMISSION_UNAVAILABLE: 503,
    INFERENCE_FAILED: 503,
    SERVICE_UNAVAILABLE: 503,
  };
  assert.deepEqual(
    Object.keys(PIPELINE_FAILURES).sort(),
    Object.keys(expected).sort(),
  );
  for (const [code, status] of Object.entries(expected)) {
    const response = failureResponse({ ok: false, status, error: code });
    assert.equal(response.status, status);
    assert.equal(await response.text(), `{"error":"${code}"}`);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(
      response.headers.get("allow"),
      code === "METHOD_NOT_ALLOWED" ? "POST" : null,
    );
  }
  for (const bogus of [
    null,
    {},
    { status: 200, error: "OK" },
    { status: 400, error: PROMPT_CANARY },
    { ok: true },
  ]) {
    const response = failureResponse(bogus);
    assert.equal(response.status, 503);
    assert.equal(await response.text(), '{"error":"SERVICE_UNAVAILABLE"}');
  }
});

test("failures never contain the prompt, user ID, address or raw errors", async () => {
  const scenarios = [
    [{ body: json({ prompt: PROMPT_CANARY, model: PROMPT_CANARY }) }, {}],
    [{ body: `{"prompt":"${PROMPT_CANARY}"` }, {}],
    [{}, { session: "throws" }],
    [{}, { env: "throws" }],
    [{}, { admission: "throws" }],
    [{}, { admission: "rate_limited" }],
    [{}, { inference: "throws" }],
    [{}, { session: "verified", inference: "throws" }],
    [{ guestSource: `${GUEST_ADDRESS},x` }, {}],
  ];
  for (const [requestOptions, depOptions] of scenarios) {
    const { outcome } = await run(requestOptions, depOptions);
    const response = failureResponse(outcome);
    const text =
      JSON.stringify(outcome) +
      (await response.text()) +
      JSON.stringify([...response.headers]);
    for (const canary of [
      PROMPT_CANARY,
      USER_ID,
      GUEST_ADDRESS,
      ERROR_CANARY,
      "Error",
      "stack",
    ]) {
      assert.equal(text.includes(canary), false, `${canary} leaked`);
    }
  }
});

test("the internal success outcome carries the prompt but failureResponse never echoes it", async () => {
  const { outcome } = await run({}, { session: "verified" });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.prompt, PROMPT_CANARY);
  assert.ok(Object.isFrozen(outcome));
  // Misusing the success outcome as a failure gives the fixed generic 503.
  const response = failureResponse(outcome);
  assert.equal(response.status, 503);
  const text = (await response.text()) + JSON.stringify([...response.headers]);
  assert.equal(
    text,
    '{"error":"SERVICE_UNAVAILABLE"}' + JSON.stringify([...response.headers]),
  );
  for (const canary of [PROMPT_CANARY, USER_ID]) {
    assert.equal(text.includes(canary), false, canary);
  }
});

test("the pipeline never throws, even with broken inputs", async () => {
  failed(
    await runPreInvocationPipeline(null, null),
    PIPELINE_FAILURES.SERVICE_UNAVAILABLE,
  );
  const { request } = makeRequest();
  failed(
    await runPreInvocationPipeline(request, {}),
    PIPELINE_FAILURES.INVALID_SESSION,
  );
  const { request: second } = makeRequest();
  const { deps } = makeDeps();
  const broken = { ...deps, readIntegrationConfig: undefined };
  failed(
    await runPreInvocationPipeline(second, broken),
    PIPELINE_FAILURES.POLICY_UNAVAILABLE,
  );
});

test("no request object or extra data reaches any adapter, and nothing is mutated", async () => {
  const { request } = makeRequest();
  const { deps, calls } = makeDeps({ session: "verified" });
  const snapshot = JSON.stringify(INFERENCE_POLICY);
  const outcome = await runPreInvocationPipeline(request, deps);
  assert.equal(outcome.ok, true);
  assert.deepEqual(Object.keys(outcome).sort(), [
    "actor",
    "ok",
    "prompt",
    "result",
  ]);
  assert.equal(outcome.prompt, PROMPT_CANARY, "the exact validated prompt");
  assert.deepEqual(Object.keys(calls.invoke[0][0]).sort(), [
    "maxOutputTokens",
    "modelId",
    "prompt",
    "sourceRegion",
    "stream",
  ]);
  assert.equal(calls.invoke[0].length, 1);
  assert.equal(calls.admit[0].length, 1);
  assert.equal(
    JSON.stringify(calls.invoke).includes(USER_ID),
    false,
    "no owner to inference",
  );
  assert.equal(
    JSON.stringify(calls.admit).includes(USER_ID),
    false,
    "no user ID to admission",
  );
  assert.equal(
    JSON.stringify(calls.admit).includes(PROMPT_CANARY),
    false,
    "no prompt to admission",
  );
  assert.equal(JSON.stringify(INFERENCE_POLICY), snapshot);
  assert.ok(Object.isFrozen(outcome) && Object.isFrozen(outcome.actor));
  for (const value of [...calls.invoke[0], ...calls.admit[0]]) {
    assert.equal(value instanceof Request, false);
    assert.equal(value instanceof Headers, false);
  }
});

test("no console output and no network call happened", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(fetchCalls, 0);
});
