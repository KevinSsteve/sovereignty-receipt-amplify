// Task 8.2: the POST /api/infer flow, end to end with mocks only: fake Auth,
// admission and inference, the real receipt runtime and receipt service, an
// in-memory store and a mocked KMS client. No database, no AWS, no network.

import assert from "node:assert/strict";
import test from "node:test";

import { verifyReceipt } from "../lib/crypto/receipt-verifier.mjs";
import { ADMISSION_RESULTS } from "../lib/inference/pipeline.mjs";
import { RECEIPT_FAILURES } from "../lib/server/authenticated-receipt.mjs";
import {
  INFER_FAILURES,
  createInferHandler,
} from "../lib/server/infer-handler.mjs";
import { createLazyValue } from "../lib/server/lazy-value.mjs";
import {
  APPLICATION_VERSION_ENV,
  KMS_KEY_ARN_ENV,
  createReceiptRuntime,
} from "../lib/server/receipt-runtime.mjs";
import { isApplicationRequestId } from "../lib/server/request-id.mjs";
import { createLogger } from "../lib/server/structured-log.mjs";
import {
  COOKIE_CANARY,
  ERROR_CANARY,
  RUNTIME_APP_VERSION,
  blockNetwork,
  captureConsole,
  fakeDeps,
  webRequest,
} from "./helpers/infer-fixtures.mjs";
import {
  ACCOUNT,
  ANSWER,
  KEY_ARN,
  OWNER,
  PROMPT,
  PROVIDER_REQUEST_ID,
  makeKey,
  manifestOf,
  memoryStore,
  mockKms,
} from "./helpers/receipt-fixtures.mjs";

const network = blockNetwork();
const consoleCalls = captureConsole();
const REQUEST_ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const QUERY_CANARY = "QUERY-CANARY";
const key = await makeKey("active");
const manifest = manifestOf(key);
const ENV = Object.freeze({
  [KMS_KEY_ARN_ENV]: KEY_ARN,
  [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
});
const CONTENT = new RegExp(
  [PROMPT, ANSWER, OWNER, ACCOUNT, PROVIDER_REQUEST_ID, ERROR_CANARY]
    .concat([COOKIE_CANARY, QUERY_CANARY, "arn:aws", RUNTIME_APP_VERSION])
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|"),
);

/**
 * One handler over fakes. `runtime` replaces the real receipt runtime when
 * given; otherwise the real one is built over the in-memory store and the
 * mocked KMS client.
 */
function setup({
  deps: depOptions = {},
  env = ENV,
  store = memoryStore(),
  kmsFail = null,
  runtime = null,
  requestId = () => REQUEST_ID,
  now = null,
} = {}) {
  const { deps, calls } = fakeDeps(depOptions);
  const kms = mockKms(key, { fail: kmsFail });
  const builds = { deps: 0, runtime: 0 };
  const lines = [];
  const handler = createInferHandler({
    preInvocation: createLazyValue(() => {
      builds.deps += 1;
      return deps;
    }),
    receiptRuntime: createLazyValue(() => {
      builds.runtime += 1;
      return (
        runtime ??
        createReceiptRuntime({
          env,
          manifest,
          createStore: () => store,
          createSigner: ({ keyId }) => kms.createSigner(keyId),
        })
      );
    }),
    logger: createLogger({
      sink: (line) => lines.push(line),
      clock: () => new Date(Date.UTC(2030, 0, 1)),
    }),
    seams: {
      ...(requestId === "default" ? {} : { createRequestId: requestId }),
      ...(now ? { now } : {}),
    },
  });
  return { handler, calls, kms, store, builds, lines };
}

async function call(handler, options) {
  const response = await handler.handle(webRequest(options));
  const text = await response.text();
  return { response, text, body: text === "" ? null : JSON.parse(text) };
}

function assertFixedHeaders(response) {
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
}

function assertFailure(
  { response, body, text },
  entry,
  requestId = REQUEST_ID,
) {
  assert.equal(response.status, entry.status, entry.error);
  assertFixedHeaders(response);
  assert.deepEqual(
    body,
    requestId === null
      ? { error: entry.error }
      : { error: entry.error, request_id: requestId },
  );
  assert.doesNotMatch(text, CONTENT);
  assert.doesNotMatch(text, /answer|receipt"|persisted/);
}

const logOf = (lines) => {
  assert.equal(lines.length, 1, "exactly one log line");
  assert.doesNotMatch(lines[0], CONTENT);
  return JSON.parse(lines[0]);
};

test("a verified session gets answer, verified envelope and persisted: true", async () => {
  const { handler, store, kms, lines, calls } = setup();
  const result = await call(handler);
  assert.equal(result.response.status, 200);
  assertFixedHeaders(result.response);
  assert.deepEqual(Object.keys(result.body), [
    "answer",
    "receipt",
    "persisted",
  ]);
  assert.equal(result.body.answer, ANSWER);
  assert.equal(result.body.persisted, true);
  assert.deepEqual(Object.keys(result.body.receipt).sort(), [
    "payload",
    "receipt_hash",
    "signature",
  ]);
  const verdict = await verifyReceipt(result.body.receipt, manifest);
  assert.equal(verdict.verified, true);
  assert.equal(result.body.receipt.payload.chain_scope, "user");
  assert.equal(result.body.receipt.payload.sequence, 1);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].owner_id, OWNER);
  assert.equal(
    store.rows[0].receipt_id,
    result.body.receipt.payload.receipt_id,
  );
  assert.equal(kms.log.sends.length, 1);
  assert.equal(calls.admit.length, 1);
  assert.equal(calls.invoke.length, 1);
  // The success body is exactly the contract: no request ID, owner or
  // provider detail beside the signed receipt.
  assert.doesNotMatch(result.text, /"request_id"|owner|userId|ERROR-CANARY/);
  assert.doesNotMatch(result.text, new RegExp(OWNER));
  const log = logOf(lines);
  assert.deepEqual(Object.keys(log), [
    "timestamp",
    "event",
    "requestId",
    "route",
    "result",
    "durationMs",
    "inputTokens",
    "outputTokens",
    "policyId",
    "receiptId",
  ]);
  assert.equal(log.result, "OK");
  assert.equal(log.requestId, REQUEST_ID);
  assert.equal(log.route, "/api/infer");
  assert.equal(log.event, "inference.request");
  assert.equal(log.policyId, "eu-in-region-v1");
  assert.equal(log.inputTokens, 12);
  assert.equal(log.outputTokens, 9);
  assert.equal(log.receiptId, result.body.receipt.payload.receipt_id);
});

test("the chain continues across requests from the same owner", async () => {
  const { handler, store } = setup();
  const first = await call(handler);
  const second = await call(handler);
  assert.equal(second.body.receipt.payload.sequence, 2);
  assert.equal(
    second.body.receipt.payload.previous_receipt_hash,
    first.body.receipt.receipt_hash,
  );
  assert.equal(store.rows.length, 2);
});

test("parallel requests produce a continuous unique sequence", async () => {
  const store = memoryStore({ barrier: 3 });
  const { handler } = setup({ store });
  const results = await Promise.all([
    call(handler),
    call(handler),
    call(handler),
  ]);
  for (const result of results) assert.equal(result.response.status, 200);
  assert.deepEqual(store.rows.map((row) => row.sequence).sort(), [1, 2, 3]);
});

test("the response waits for the confirmed insert", async () => {
  const base = memoryStore();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const events = [];
  const store = {
    ...base,
    rows: base.rows,
    readLatest: (ownerId) => base.readLatest(ownerId),
    async insertComplete(row) {
      events.push("insert-started");
      await gate;
      const inserted = await base.insertComplete(row);
      events.push(`insert-${inserted}`);
      return inserted;
    },
  };
  const { handler } = setup({ store });
  const pending = handler.handle(webRequest()).then((response) => {
    events.push("response");
    return response;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(events, ["insert-started"]);
  release();
  const response = await pending;
  assert.deepEqual(events, ["insert-started", "insert-inserted", "response"]);
  assert.equal(response.status, 200);
});

test("no session cookie is 401 before admission, Bedrock, KMS and the database", async () => {
  const { handler, calls, kms, store, lines } = setup({
    deps: { session: "none" },
  });
  const result = await call(handler);
  assertFailure(result, INFER_FAILURES.INVALID_SESSION);
  assert.equal(calls.lookup.length, 0);
  assert.equal(calls.admit.length, 0);
  assert.equal(calls.invoke.length, 0);
  assert.equal(kms.log.sends.length, 0);
  assert.equal(store.log.reads, 0);
  assert.equal(logOf(lines).result, "INVALID_SESSION");
});

test("an invalid session is 401 and never downgraded to guest", async () => {
  for (const session of ["invalid", "throws", "cookie-throws"]) {
    const { handler, calls, store } = setup({ deps: { session } });
    assertFailure(await call(handler), INFER_FAILURES.INVALID_SESSION);
    assert.equal(calls.admit.length, 0);
    assert.equal(store.log.reads, 0);
  }
});

const INVALID_RUNTIME = [
  ["no variables", {}],
  ["a missing ARN", { [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION }],
  ["a missing version", { [KMS_KEY_ARN_ENV]: KEY_ARN }],
  [
    "an alias ARN",
    { ...ENV, [KMS_KEY_ARN_ENV]: `arn:aws:kms:eu-west-1:${ACCOUNT}:alias/x` },
  ],
  [
    "an all-zero version",
    { ...ENV, [APPLICATION_VERSION_ENV]: "0".repeat(40) },
  ],
];
for (const [label, env] of INVALID_RUNTIME) {
  test(`${label} fails closed with 503 before admission and Bedrock`, async () => {
    const { handler, calls, kms, store, lines } = setup({ env });
    assertFailure(await call(handler), INFER_FAILURES.SERVICE_UNAVAILABLE);
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
    assert.equal(kms.log.sends.length, 0);
    assert.equal(store.log.reads, 0);
    assert.equal(logOf(lines).result, "SERVICE_UNAVAILABLE");
  });
}

test("a KMS failure is 503 NO_RECEIPT with no answer and no row", async () => {
  const { handler, store, lines } = setup({ kmsFail: "AccessDeniedException" });
  assertFailure(await call(handler), INFER_FAILURES.NO_RECEIPT);
  assert.equal(store.rows.length, 0);
  const log = logOf(lines);
  assert.equal(log.result, "NO_RECEIPT");
  assert.equal(log.receiptId, undefined);
});

test("exhausted conflicts are 503 RECEIPT_PERSISTENCE_FAILED", async () => {
  const store = memoryStore({ conflictAlways: true });
  const { handler, kms, lines } = setup({ store });
  assertFailure(await call(handler), INFER_FAILURES.RECEIPT_PERSISTENCE_FAILED);
  assert.equal(store.rows.length, 0);
  assert.equal(kms.log.sends.length, 3, "re-signed on each attempt");
  assert.equal(logOf(lines).result, "RECEIPT_PERSISTENCE_FAILED");
});

test("a failing store is 503 RECEIPT_PERSISTENCE_FAILED", async () => {
  for (const store of [
    {
      rows: [],
      log: { reads: 0 },
      readLatest: async () => {
        throw new Error(ERROR_CANARY);
      },
      insertComplete: async () => "inserted",
    },
    {
      ...memoryStore(),
      insertComplete: async () => "unavailable",
    },
  ]) {
    const { handler } = setup({ store });
    assertFailure(
      await call(handler),
      INFER_FAILURES.RECEIPT_PERSISTENCE_FAILED,
    );
  }
});

test("pipeline failures return their fixed status and code plus the request ID", async () => {
  const cases = [
    [{ method: "GET" }, {}, INFER_FAILURES.METHOD_NOT_ALLOWED],
    [{ method: "PUT" }, {}, INFER_FAILURES.METHOD_NOT_ALLOWED],
    [{ body: "{" }, {}, INFER_FAILURES.INVALID_REQUEST],
    [
      { body: JSON.stringify({ prompt: "" }) },
      {},
      INFER_FAILURES.INVALID_REQUEST,
    ],
    [
      { body: JSON.stringify({ prompt: PROMPT, owner_id: "x" }) },
      {},
      INFER_FAILURES.POLICY_DENIED,
    ],
    [
      { body: JSON.stringify({ prompt: PROMPT, region: "us-east-1" }) },
      {},
      INFER_FAILURES.POLICY_DENIED,
    ],
    [
      {},
      { admission: ADMISSION_RESULTS.RATE_LIMITED },
      INFER_FAILURES.RATE_LIMITED,
    ],
    [{}, { admission: "throws" }, INFER_FAILURES.ADMISSION_UNAVAILABLE],
    [{}, { inference: "throws" }, INFER_FAILURES.INFERENCE_FAILED],
    [{}, { policy: {} }, INFER_FAILURES.POLICY_UNAVAILABLE],
  ];
  for (const [requestOptions, depOptions, entry] of cases) {
    const { handler, store, kms, lines } = setup({ deps: depOptions });
    const result = await call(handler, requestOptions);
    assertFailure(result, entry);
    assert.equal(
      result.response.headers.get("allow"),
      entry === INFER_FAILURES.METHOD_NOT_ALLOWED ? "POST" : null,
    );
    assert.equal(store.log.reads, 0, entry.error);
    assert.equal(kms.log.sends.length, 0, entry.error);
    assert.equal(logOf(lines).result, entry.error);
  }
});

test("dependency categories are logged from the fixed sets only", async () => {
  const inference = setup({
    deps: {
      inference: { ok: false, category: "throttled", detail: ERROR_CANARY },
    },
  });
  assertFailure(await call(inference.handler), INFER_FAILURES.INFERENCE_FAILED);
  assert.equal(logOf(inference.lines).dependency, "throttled");
  const admission = setup({ deps: { admission: "throws" } });
  await call(admission.handler);
  assert.equal(logOf(admission.lines).dependency, "admission_unavailable");
});

test("the receipt runtime receives exactly { actor, prompt, result }", async () => {
  const inputs = [];
  const readinessArgs = [];
  const runtime = Object.freeze({
    isReady(...args) {
      readinessArgs.push(args);
      return true;
    },
    async create(...args) {
      inputs.push(args);
      return { ok: false, error: RECEIPT_FAILURES.NO_RECEIPT };
    },
  });
  const { handler } = setup({ runtime });
  assertFailure(await call(handler), INFER_FAILURES.NO_RECEIPT);
  assert.deepEqual(readinessArgs, [[]], "readiness receives nothing");
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].length, 1);
  const [input] = inputs[0];
  assert.deepEqual(Object.keys(input), ["actor", "prompt", "result"]);
  assert.deepEqual(input.actor, { type: "authenticated", userId: OWNER });
  assert.equal(input.prompt, PROMPT);
  assert.equal(input.result.answer, ANSWER);
});

for (const [label, created, entry] of [
  [
    "an unknown error code",
    { ok: false, error: "WEIRD" },
    INFER_FAILURES.SERVICE_UNAVAILABLE,
  ],
  [
    "SERVICE_UNAVAILABLE",
    { ok: false, error: "SERVICE_UNAVAILABLE" },
    INFER_FAILURES.SERVICE_UNAVAILABLE,
  ],
  [
    "a success without an envelope",
    { ok: true, value: { answer: ANSWER } },
    INFER_FAILURES.SERVICE_UNAVAILABLE,
  ],
  [
    "a success without an answer",
    { ok: true, value: { envelope: {} } },
    INFER_FAILURES.SERVICE_UNAVAILABLE,
  ],
  [
    "ok: 'true'",
    { ok: "true", value: { answer: ANSWER, envelope: {} } },
    INFER_FAILURES.SERVICE_UNAVAILABLE,
  ],
  ["null", null, INFER_FAILURES.SERVICE_UNAVAILABLE],
]) {
  test(`a receipt runtime returning ${label} releases no answer`, async () => {
    const runtime = Object.freeze({
      isReady: () => true,
      create: async () => created,
    });
    const { handler, lines } = setup({ runtime });
    assertFailure(await call(handler), entry);
    assert.equal(logOf(lines).result, entry.error);
  });
}

test("a throwing receipt runtime is 503 with the request ID", async () => {
  const runtime = Object.freeze({
    isReady: () => true,
    create: async () => {
      throw new Error(ERROR_CANARY);
    },
  });
  const { handler, lines } = setup({ runtime });
  assertFailure(await call(handler), INFER_FAILURES.SERVICE_UNAVAILABLE);
  assert.equal(logOf(lines).result, "SERVICE_UNAVAILABLE");
});

test("a throwing composition is 503 with the request ID and no pipeline call", async () => {
  const lines = [];
  for (const [preInvocation, receiptRuntime] of [
    [
      {
        get: () => {
          throw new Error(ERROR_CANARY);
        },
      },
      createLazyValue(() => ({})),
    ],
    [
      createLazyValue(() => fakeDeps().deps),
      {
        get: () => {
          throw new Error(ERROR_CANARY);
        },
      },
    ],
  ]) {
    const handler = createInferHandler({
      preInvocation,
      receiptRuntime,
      logger: createLogger({ sink: (line) => lines.push(line) }),
      seams: { createRequestId: () => REQUEST_ID },
    });
    assertFailure(await call(handler), INFER_FAILURES.SERVICE_UNAVAILABLE);
  }
  assert.equal(lines.length, 2);
});

test("an unusable request ID generator fails closed without a request ID", async () => {
  for (const requestId of [
    () => null,
    () => {
      throw new Error(ERROR_CANARY);
    },
  ]) {
    const { handler, calls, lines } = setup({ requestId });
    assertFailure(
      await call(handler),
      INFER_FAILURES.SERVICE_UNAVAILABLE,
      null,
    );
    assert.equal(calls.hasSessionCookie.length, 0);
    const log = logOf(lines);
    assert.equal(log.requestId, undefined);
    assert.equal(log.result, "SERVICE_UNAVAILABLE");
  }
});

test("each request gets its own application request ID by default", async () => {
  const { handler } = setup({
    deps: { session: "none" },
    requestId: "default",
  });
  const a = await call(handler);
  const b = await call(handler);
  assert.ok(isApplicationRequestId(a.body.request_id));
  assert.ok(isApplicationRequestId(b.body.request_id));
  assert.notEqual(a.body.request_id, b.body.request_id);
});

test("duration comes from one monotonic measurement per request", async () => {
  const readings = [1000.2, 1042.6];
  const { handler, lines } = setup({
    deps: { session: "none" },
    now: () => readings.shift(),
  });
  await call(handler);
  assert.equal(logOf(lines).durationMs, 42);
  assert.equal(readings.length, 0, "exactly two readings");
});

test("dependencies are built once per instance and reused across requests", async () => {
  const { handler, builds } = setup();
  await call(handler);
  await call(handler, { body: "{" });
  await call(handler);
  assert.deepEqual(builds, { deps: 1, runtime: 1 });
});

test("cookies, other headers and the query string never reach a response or a log", async () => {
  const { handler, lines } = setup();
  const result = await call(handler, {
    url: `https://example.invalid/api/infer?prompt=${QUERY_CANARY}`,
    headers: {
      cookie: `session=${COOKIE_CANARY}`,
      "x-forwarded-for": "203.0.113.7",
      "cloudfront-viewer-address": "198.51.100.10:46532",
    },
  });
  assert.equal(result.response.status, 200);
  assert.doesNotMatch(
    result.text,
    new RegExp(`${COOKIE_CANARY}|${QUERY_CANARY}|203\\.0\\.113|198\\.51`),
  );
  assert.doesNotMatch(lines.join("\n"), CONTENT);
  assert.doesNotMatch(lines.join("\n"), /203\.0\.113|198\.51/);
});

test("nothing prints to the console and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.equal(network.fetchCalls, 0);
});
