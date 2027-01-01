// Tasks 8.2, 8.4 and 10.1: the POST /api/infer flow, end to end with mocks
// only, for signed-in users and guests: fake Auth,
// admission and inference, the real receipt runtime and receipt service, an
// in-memory store and a mocked KMS client. No database, no AWS, no network.

// Tripwires first: installed before any module under test evaluates.
import { consoleCalls, network } from "./helpers/tripwires.mjs";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { verifyReceipt } from "../lib/crypto/receipt-verifier.mjs";
import { ADMISSION_RESULTS } from "../lib/inference/pipeline.mjs";
import { RECEIPT_FAILURES } from "../lib/server/authenticated-receipt.mjs";
import {
  INFER_FAILURES,
  REQUEST_ID_HEADER,
  createInferHandler,
  readConfirmedReceipt,
} from "../lib/server/infer-handler.mjs";
import {
  createAsyncLazyValue,
  createLazyValue,
} from "../lib/server/lazy-value.mjs";
import {
  APPLICATION_VERSION_ENV,
  KMS_KEY_ARN_ENV,
  SIGNING_KEY_ID_ENV,
  createReceiptRuntime,
} from "../lib/server/receipt-runtime.mjs";
import { isApplicationRequestId } from "../lib/server/request-id.mjs";
import { createLogger } from "../lib/server/structured-log.mjs";
import {
  COOKIE_CANARY,
  ERROR_CANARY,
  GUEST_ADDRESS,
  RUNTIME_APP_VERSION,
  fakeDeps,
  narrowStore,
  webRequest,
} from "./helpers/infer-fixtures.mjs";
import {
  ACCOUNT,
  ANSWER,
  KEY_ARN,
  OWNER,
  PROMPT,
  PROVIDER_REQUEST_ID,
  inferenceResult,
  makeKey,
  manifestOf,
  memoryStore,
  mockKms,
} from "./helpers/receipt-fixtures.mjs";

const REQUEST_ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const QUERY_CANARY = "QUERY-CANARY";
const key = await makeKey("active");
const manifest = manifestOf(key);
const ENV = Object.freeze({
  [KMS_KEY_ARN_ENV]: KEY_ARN,
  [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
  [SIGNING_KEY_ID_ENV]: key.keyId,
});
/** A guest request: no session cookie, one CloudFront viewer address. */
const GUEST = Object.freeze({ deps: { session: "none" } });
const guestHeaders = (address = GUEST_ADDRESS) => ({
  "cloudfront-viewer-address": address,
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
  createStore = null,
  createSigner = null,
} = {}) {
  const { deps, calls } = fakeDeps(depOptions);
  const kms = mockKms(key, { fail: kmsFail });
  const builds = { deps: 0, runtime: 0, gets: 0 };
  const lines = [];
  const lazyRuntime = createAsyncLazyValue(async () => {
    builds.runtime += 1;
    return (
      runtime ??
      createReceiptRuntime({
        env,
        manifest,
        createStore: createStore ?? (() => narrowStore(store)),
        createSigner: createSigner ?? (({ keyId }) => kms.createSigner(keyId)),
      })
    );
  });
  const handler = createInferHandler({
    preInvocation: createLazyValue(() => {
      builds.deps += 1;
      return deps;
    }),
    receiptRuntime: Object.freeze({
      get() {
        builds.gets += 1;
        calls.order.push("runtime.get");
        return lazyRuntime.get();
      },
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
  assert.equal(response.headers.get(REQUEST_ID_HEADER), requestId);
  assert.doesNotMatch(text, /bedrock|kms|database|dependency/i);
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

test("a guest gets answer, verified envelope and persisted: false, and nothing is stored", async () => {
  const { handler, store, kms, lines, calls } = setup(GUEST);
  const result = await call(handler, { headers: guestHeaders() });
  assert.equal(result.response.status, 200);
  assertFixedHeaders(result.response);
  assert.deepEqual(Object.keys(result.body), [
    "answer",
    "receipt",
    "persisted",
  ]);
  assert.equal(result.body.answer, ANSWER);
  assert.equal(result.body.persisted, false);
  const payload = result.body.receipt.payload;
  assert.equal(payload.schema_version, "2.0");
  assert.equal(payload.chain_scope, "none");
  assert.equal(payload.sequence, null);
  assert.equal(payload.previous_receipt_hash, null);
  assert.equal(payload.signing.key_id, key.keyId);
  assert.equal(result.body.receipt.signature.key_id, key.keyId);
  const verdict = await verifyReceipt(result.body.receipt, manifest);
  assert.equal(verdict.verified, true);
  // Zero store calls: no read, no insert, no row.
  assert.deepEqual(store.log, { reads: 0, inserts: 0, conflicts: 0 });
  assert.equal(store.rows.length, 0);
  assert.equal(kms.log.sends.length, 1);
  // Guest admission: the viewer address only, never a session lookup.
  assert.equal(calls.lookup.length, 0);
  assert.deepEqual(calls.admit, [
    { actorType: "guest", cloudFrontViewerAddress: GUEST_ADDRESS },
  ]);
  assert.deepEqual(calls.order, [
    "hasSessionCookie",
    "config",
    "runtime.get",
    "admit",
    "invoke",
  ]);
  // No address, pseudonym, owner or content in the body or the log.
  assert.doesNotMatch(result.text, /198\.51|owner|userId|"request_id"/);
  const log = logOf(lines);
  assert.doesNotMatch(lines[0], /198\.51|46532|pseudonym|address/i);
  assert.equal(log.result, "OK");
  assert.equal(log.receiptId, payload.receipt_id);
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
});

test("each guest receipt is fresh and unchained; still nothing is stored", async () => {
  const { handler, store } = setup(GUEST);
  const first = await call(handler, { headers: guestHeaders() });
  const second = await call(handler, { headers: guestHeaders() });
  for (const result of [first, second]) {
    assert.equal(result.response.status, 200);
    assert.equal(result.body.persisted, false);
    assert.equal(result.body.receipt.payload.sequence, null);
    assert.equal(result.body.receipt.payload.previous_receipt_hash, null);
  }
  assert.notEqual(
    first.body.receipt.payload.receipt_id,
    second.body.receipt.payload.receipt_id,
  );
  assert.deepEqual(store.log, { reads: 0, inserts: 0, conflicts: 0 });
});

test("a missing, repeated or malformed viewer address is 503 GUEST_SOURCE_UNAVAILABLE before admission", async () => {
  const requests = [
    webRequest(),
    webRequest({ headers: guestHeaders("") }),
    webRequest({ headers: guestHeaders("not-an-address") }),
    webRequest({ headers: guestHeaders("198.51.100.10") }),
    webRequest({ headers: guestHeaders(`${"1".repeat(70)}:1`) }),
    webRequest({ headers: guestHeaders("198.51.100.10:1, 203.0.113.7:2") }),
    (() => {
      const headers = new Headers({ "content-type": "application/json" });
      headers.append("cloudfront-viewer-address", GUEST_ADDRESS);
      headers.append("cloudfront-viewer-address", "203.0.113.7:2");
      return new Request("https://example.invalid/api/infer", {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: PROMPT }),
      });
    })(),
  ];
  for (const request of requests) {
    const { handler, calls, kms, store, lines } = setup(GUEST);
    const response = await handler.handle(request);
    const text = await response.text();
    assertFailure(
      { response, text, body: JSON.parse(text) },
      INFER_FAILURES.GUEST_SOURCE_UNAVAILABLE,
    );
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
    assert.equal(kms.log.sends.length, 0);
    assert.equal(store.log.reads, 0);
    assert.doesNotMatch(lines[0], /198\.51|203\.0\.113/);
    assert.equal(logOf(lines).result, "GUEST_SOURCE_UNAVAILABLE");
  }
});

test("an address the admission adapter refuses is 503 GUEST_SOURCE_UNAVAILABLE with no Bedrock call", async () => {
  const { handler, calls, kms, store } = setup({
    deps: {
      session: "none",
      admission: ADMISSION_RESULTS.INVALID_GUEST_SOURCE,
    },
  });
  assertFailure(
    await call(handler, { headers: guestHeaders() }),
    INFER_FAILURES.GUEST_SOURCE_UNAVAILABLE,
  );
  assert.equal(calls.admit.length, 1);
  assert.equal(calls.invoke.length, 0);
  assert.equal(kms.log.sends.length, 0);
  assert.equal(store.log.reads, 0);
});

test("a rate-limited guest is 429 with no Bedrock, KMS or store call", async () => {
  const { handler, calls, kms, store, lines } = setup({
    deps: { session: "none", admission: ADMISSION_RESULTS.RATE_LIMITED },
  });
  assertFailure(
    await call(handler, { headers: guestHeaders() }),
    INFER_FAILURES.RATE_LIMITED,
  );
  assert.equal(calls.admit.length, 1);
  assert.equal(calls.invoke.length, 0);
  assert.equal(kms.log.sends.length, 0);
  assert.equal(store.log.reads, 0);
  assert.equal(logOf(lines).result, "RATE_LIMITED");
});

test("a guest signing failure is 503 NO_RECEIPT with no answer and no store call", async () => {
  const { handler, store, kms, lines } = setup({
    ...GUEST,
    kmsFail: "AccessDeniedException",
  });
  const result = await call(handler, { headers: guestHeaders() });
  assertFailure(result, INFER_FAILURES.NO_RECEIPT);
  assert.equal(kms.log.sends.length, 1);
  assert.deepEqual(store.log, { reads: 0, inserts: 0, conflicts: 0 });
  const log = logOf(lines);
  assert.equal(log.result, "NO_RECEIPT");
  assert.equal(log.dependency, "kms");
  assert.equal(log.receiptId, undefined);
});

test("a guest signature by another key is 503 NO_RECEIPT", async () => {
  const other = await makeKey("active");
  const otherKms = mockKms(other);
  const { handler, store } = setup({
    ...GUEST,
    createSigner: ({ keyId }) => otherKms.createSigner(keyId),
  });
  assertFailure(
    await call(handler, { headers: guestHeaders() }),
    INFER_FAILURES.NO_RECEIPT,
  );
  assert.equal(otherKms.log.sends.length, 1);
  assert.equal(store.log.reads, 0);
});

test("a guest is refused with 503 before the guest source and admission when the runtime is not ready", async () => {
  for (const env of [
    {},
    { ...ENV, [SIGNING_KEY_ID_ENV]: "A".repeat(43) },
    {
      [KMS_KEY_ARN_ENV]: KEY_ARN,
      [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
    },
  ]) {
    const { handler, calls, kms, store, lines } = setup({ ...GUEST, env });
    assertFailure(
      await call(handler, { headers: guestHeaders() }),
      INFER_FAILURES.SERVICE_UNAVAILABLE,
    );
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
    assert.equal(kms.log.sends.length, 0);
    assert.equal(store.log.reads, 0);
    assert.equal(logOf(lines).result, "SERVICE_UNAVAILABLE");
  }
});

test("each actor reaches only its own receipt service", async () => {
  const seen = { create: [], createGuest: [] };
  const runtime = Object.freeze({
    isReady: () => true,
    async create(input) {
      seen.create.push(input);
      return { ok: false, error: RECEIPT_FAILURES.NO_RECEIPT };
    },
    async createGuest(input) {
      seen.createGuest.push(input);
      return { ok: false, error: RECEIPT_FAILURES.NO_RECEIPT };
    },
  });
  await call(setup({ runtime }).handler);
  assert.equal(seen.create.length, 1);
  assert.equal(seen.createGuest.length, 0);
  await call(setup({ ...GUEST, runtime }).handler, {
    headers: guestHeaders(),
  });
  assert.equal(seen.create.length, 1);
  assert.equal(seen.createGuest.length, 1);
  const [input] = seen.createGuest;
  assert.deepEqual(Object.keys(input), ["actor", "prompt", "result"]);
  assert.deepEqual(input.actor, { type: "guest" });
  assert.equal(input.prompt, PROMPT);
});

test("an invalid session is 401 and never downgraded to guest", async () => {
  for (const session of ["invalid", "throws", "cookie-throws"]) {
    // Even with a valid guest source present, the request stays 401.
    for (const headers of [{}, guestHeaders()]) {
      const { handler, calls, store, kms, builds } = setup({
        deps: { session },
      });
      assertFailure(
        await call(handler, { headers }),
        INFER_FAILURES.INVALID_SESSION,
      );
      assert.equal(calls.admit.length, 0);
      assert.equal(calls.invoke.length, 0);
      assert.equal(kms.log.sends.length, 0);
      assert.equal(store.log.reads, 0);
      assert.equal(builds.gets, 0);
    }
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
  [
    "a missing signing key ID",
    {
      [KMS_KEY_ARN_ENV]: KEY_ARN,
      [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
    },
  ],
  ["a malformed signing key ID", { ...ENV, [SIGNING_KEY_ID_ENV]: "preview" }],
  [
    "an unknown signing key ID",
    { ...ENV, [SIGNING_KEY_ID_ENV]: "A".repeat(43) },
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

test("dependency categories are logged coarsely and never returned", async () => {
  const cases = [
    [
      { deps: { inference: { ok: false, category: "throttled" } } },
      INFER_FAILURES.INFERENCE_FAILED,
      "bedrock",
    ],
    [
      { deps: { inference: "throws" } },
      INFER_FAILURES.INFERENCE_FAILED,
      "bedrock",
    ],
    [
      { deps: { admission: "throws" } },
      INFER_FAILURES.ADMISSION_UNAVAILABLE,
      "database",
    ],
    [{ kmsFail: "AccessDeniedException" }, INFER_FAILURES.NO_RECEIPT, "kms"],
    [
      { store: memoryStore({ conflictAlways: true }) },
      INFER_FAILURES.RECEIPT_PERSISTENCE_FAILED,
      "database",
    ],
    [{ env: {} }, INFER_FAILURES.SERVICE_UNAVAILABLE, undefined],
    [
      { deps: { session: "invalid" } },
      INFER_FAILURES.INVALID_SESSION,
      undefined,
    ],
    [
      { deps: { session: "none" } },
      INFER_FAILURES.GUEST_SOURCE_UNAVAILABLE,
      undefined,
    ],
    [
      { deps: { admission: ADMISSION_RESULTS.RATE_LIMITED } },
      INFER_FAILURES.RATE_LIMITED,
      undefined,
    ],
  ];
  for (const [options, entry, dependency] of cases) {
    const { handler, lines } = setup(options);
    const result = await call(handler);
    assertFailure(result, entry);
    assert.equal(logOf(lines).dependency, dependency, entry.error);
  }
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
    async createGuest() {
      throw new Error("a signed-in user never reaches the guest service");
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
      createGuest: async () => created,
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
    createGuest: async () => {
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
  // The invalid body never reaches readiness, so it never calls get().
  assert.deepEqual(builds, { deps: 1, runtime: 1, gets: 2 });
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

test("early refusals never initialize or even request the receipt runtime", async () => {
  const cases = [
    ["non-POST", { method: "GET" }, {}, INFER_FAILURES.METHOD_NOT_ALLOWED],
    ["invalid body", { body: "{" }, {}, INFER_FAILURES.INVALID_REQUEST],
    [
      "policy override",
      { body: JSON.stringify({ prompt: PROMPT, model: "x" }) },
      {},
      INFER_FAILURES.POLICY_DENIED,
    ],
    [
      "invalid session",
      {},
      { session: "invalid" },
      INFER_FAILURES.INVALID_SESSION,
    ],
    ["policy failure", {}, { policy: {} }, INFER_FAILURES.POLICY_UNAVAILABLE],
    [
      "integration failure",
      {},
      { env: { BEDROCK_MODEL_ID: "other", BEDROCK_REGION: "eu-west-1" } },
      INFER_FAILURES.POLICY_UNAVAILABLE,
    ],
  ];
  for (const [label, requestOptions, depOptions, entry] of cases) {
    const { handler, builds, calls } = setup({ deps: depOptions });
    assertFailure(await call(handler, requestOptions), entry);
    assert.equal(builds.gets, 0, label);
    assert.equal(builds.runtime, 0, label);
    assert.equal(calls.admit.length, 0, label);
  }
});

test("the runtime is requested once, after Auth, policy and integration", async () => {
  const { handler, builds, calls } = setup();
  const result = await call(handler);
  assert.equal(result.response.status, 200);
  assert.equal(builds.gets, 1);
  assert.deepEqual(calls.order, [
    "hasSessionCookie",
    "lookup",
    "config",
    "runtime.get",
    "admit",
    "invoke",
  ]);
});

test("the runtime resolved by readiness is the one that creates the receipt", async () => {
  const runtimes = [];
  const makeRuntime = () => {
    const entry = { creates: 0 };
    entry.runtime = Object.freeze({
      isReady: () => true,
      async create() {
        entry.creates += 1;
        return { ok: false, error: RECEIPT_FAILURES.NO_RECEIPT };
      },
      async createGuest() {
        entry.creates += 1;
        return { ok: false, error: RECEIPT_FAILURES.NO_RECEIPT };
      },
    });
    runtimes.push(entry);
    return entry.runtime;
  };
  const { deps } = fakeDeps();
  const handler = createInferHandler({
    preInvocation: createLazyValue(() => deps),
    // A getter that would hand out a different runtime on every call.
    receiptRuntime: Object.freeze({ get: async () => makeRuntime() }),
    logger: createLogger({ sink: () => {} }),
    seams: { createRequestId: () => REQUEST_ID },
  });
  assertFailure(await call(handler), INFER_FAILURES.NO_RECEIPT);
  assert.equal(runtimes.length, 1, "get() called exactly once");
  assert.equal(runtimes[0].creates, 1);
});

test("concurrent first requests share one runtime initialization", async () => {
  let builds = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const store = memoryStore();
  const kms = mockKms(key);
  const lazy = createAsyncLazyValue(async () => {
    builds += 1;
    await gate;
    return createReceiptRuntime({
      env: ENV,
      manifest,
      createStore: () => narrowStore(store),
      createSigner: ({ keyId }) => kms.createSigner(keyId),
    });
  });
  const { deps } = fakeDeps();
  const handler = createInferHandler({
    preInvocation: createLazyValue(() => deps),
    receiptRuntime: lazy,
    logger: createLogger({ sink: () => {} }),
    seams: { createRequestId: () => REQUEST_ID },
  });
  const pending = [call(handler), call(handler), call(handler)];
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(builds, 1);
  release();
  const results = await Promise.all(pending);
  for (const result of results) assert.equal(result.response.status, 200);
  assert.equal(builds, 1);
  assert.deepEqual(store.rows.map((row) => row.sequence).sort(), [1, 2, 3]);
});

for (const [label, get] of [
  [
    "rejects",
    async () => {
      throw new Error(ERROR_CANARY);
    },
  ],
  [
    "throws synchronously",
    () => {
      throw new Error(ERROR_CANARY);
    },
  ],
  ["resolves to a malformed runtime", async () => ({ isReady: () => true })],
  [
    "resolves to a runtime without a guest service",
    async () => ({ isReady: () => true, create: async () => null }),
  ],
  [
    "resolves to a not-ready runtime",
    async () => ({ isReady: () => false, create: async () => null }),
  ],
  [
    "resolves to an async not-ready runtime",
    async () => ({ isReady: async () => false, create: async () => null }),
  ],
]) {
  test(`a receipt runtime getter that ${label} is 503 before admission`, async () => {
    const { deps, calls } = fakeDeps();
    const lines = [];
    const handler = createInferHandler({
      preInvocation: createLazyValue(() => deps),
      receiptRuntime: Object.freeze({ get }),
      logger: createLogger({ sink: (line) => lines.push(line) }),
      seams: { createRequestId: () => REQUEST_ID },
    });
    assertFailure(await call(handler), INFER_FAILURES.SERVICE_UNAVAILABLE);
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
    const log = logOf(lines);
    assert.equal(log.result, "SERVICE_UNAVAILABLE");
    assert.equal(log.dependency, undefined);
  });
}

test("a runtime whose isReady resolves to true is awaited and used", async () => {
  const inputs = [];
  const runtime = Object.freeze({
    isReady: async () => true,
    async create(input) {
      inputs.push(input);
      return { ok: false, error: RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED };
    },
    createGuest: async () => null,
  });
  const { handler, calls } = setup({ runtime });
  assertFailure(await call(handler), INFER_FAILURES.RECEIPT_PERSISTENCE_FAILED);
  assert.equal(calls.admit.length, 1);
  assert.equal(inputs.length, 1);
});

test("HEAD is 405 with Allow, fixed headers and the request-ID header", async () => {
  const { handler, builds } = setup();
  const response = await handler.handle(
    new Request("https://example.invalid/api/infer", { method: "HEAD" }),
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get(REQUEST_ID_HEADER), REQUEST_ID);
  assert.equal(builds.gets, 0);
});

test("the request-ID header matches the body on every failure; no provider ID in headers", async () => {
  const { handler } = setup({
    deps: { session: "none" },
    requestId: "default",
  });
  const result = await call(handler);
  assert.ok(isApplicationRequestId(result.body.request_id));
  assert.equal(
    result.response.headers.get(REQUEST_ID_HEADER),
    result.body.request_id,
  );
  const success = await call(setup().handler);
  assert.equal(success.response.status, 200);
  for (const [name, value] of success.response.headers) {
    assert.doesNotMatch(
      `${name}: ${value}`,
      new RegExp(`${PROVIDER_REQUEST_ID}|request-id`, "i"),
    );
  }
});

test("an invalid generated request ID is treated as none: no header, no body field", async () => {
  for (const requestId of [
    () => "not-a-uuid",
    () => REQUEST_ID.toUpperCase(),
    () => 42,
  ]) {
    const { handler, calls } = setup({ requestId });
    const result = await call(handler);
    assertFailure(result, INFER_FAILURES.SERVICE_UNAVAILABLE, null);
    assert.equal(calls.hasSessionCookie.length, 0);
  }
});

// --- Strict reading of the receipt runtime's success result ---

/** One real, strictly valid v2 envelope and answer from the real service. */
async function realReceipt() {
  const kms = mockKms(key);
  const runtime = await createReceiptRuntime({
    env: ENV,
    manifest,
    createStore: () => narrowStore(memoryStore()),
    createSigner: ({ keyId }) => kms.createSigner(keyId),
  });
  const created = await runtime.create({
    actor: { type: "authenticated", userId: OWNER },
    prompt: PROMPT,
    result: inferenceResult(),
  });
  assert.equal(created.ok, true);
  return {
    answer: created.value.answer,
    envelope: JSON.parse(JSON.stringify(created.value.envelope)),
  };
}
const REAL = await realReceipt();
const V1_ENVELOPE = JSON.parse(
  readFileSync(
    new URL("./vectors/kms/preview-kms-vector-v1.json", import.meta.url),
    "utf8",
  ),
).envelope;

/** A fake ready runtime whose create() returns `result`. */
const returning = (result) =>
  Object.freeze({
    isReady: () => true,
    create: async () => result,
    createGuest: async () => result,
  });

const accessor = (object, name, value) => {
  Object.defineProperty(object, name, {
    get: () => value,
    enumerable: true,
  });
  return object;
};

const MALFORMED_SUCCESS = [
  [
    "a malformed envelope",
    () => ({ ok: true, value: { answer: ANSWER, envelope: {} } }),
  ],
  [
    "a schema-v1 envelope",
    () => ({ ok: true, value: { answer: ANSWER, envelope: V1_ENVELOPE } }),
  ],
  [
    "an extra envelope field",
    () => ({
      ok: true,
      value: { answer: ANSWER, envelope: { ...REAL.envelope, extra: 1 } },
    }),
  ],
  [
    "an extra payload field",
    () => ({
      ok: true,
      value: {
        answer: ANSWER,
        envelope: {
          ...REAL.envelope,
          payload: { ...REAL.envelope.payload, owner_id: OWNER },
        },
      },
    }),
  ],
  [
    "an extra result field",
    () => ({ ok: true, value: { ...REAL }, persisted: true }),
  ],
  [
    "an extra value field",
    () => ({ ok: true, value: { ...REAL, persisted: true } }),
  ],
  ["a missing envelope", () => ({ ok: true, value: { answer: ANSWER } })],
  [
    "a missing answer",
    () => ({ ok: true, value: { envelope: REAL.envelope } }),
  ],
  ["a missing value", () => ({ ok: true })],
  ["ok: 'true'", () => ({ ok: "true", value: { ...REAL } })],
  [
    "an accessor answer",
    () => ({
      ok: true,
      value: accessor({ envelope: REAL.envelope }, "answer", ANSWER),
    }),
  ],
  [
    "an accessor envelope",
    () => ({
      ok: true,
      value: accessor({ answer: ANSWER }, "envelope", REAL.envelope),
    }),
  ],
  ["an accessor value", () => accessor({ ok: true }, "value", { ...REAL })],
  [
    "a symbol on the value",
    () => ({ ok: true, value: { ...REAL, [Symbol("x")]: 1 } }),
  ],
  [
    "a symbol on the result",
    () => ({ ok: true, value: { ...REAL }, [Symbol("x")]: 1 }),
  ],
  ["an array value", () => ({ ok: true, value: [REAL.answer, REAL.envelope] })],
  ["an array result", () => [true, { ...REAL }]],
  [
    "a class-instance value",
    () => {
      class Value {
        constructor() {
          this.answer = REAL.answer;
          this.envelope = REAL.envelope;
        }
      }
      return { ok: true, value: new Value() };
    },
  ],
  [
    "a class-instance result",
    () => {
      class Result {
        constructor() {
          this.ok = true;
          this.value = { ...REAL };
        }
      }
      return new Result();
    },
  ],
  ["a Proxy value", () => ({ ok: true, value: new Proxy({ ...REAL }, {}) })],
  ["a Proxy result", () => new Proxy({ ok: true, value: { ...REAL } }, {})],
  [
    "a revoked Proxy value",
    () => {
      const { proxy, revoke } = Proxy.revocable({ ...REAL }, {});
      revoke();
      return { ok: true, value: proxy };
    },
  ],
  [
    "an invalid Unicode answer",
    () => ({ ok: true, value: { ...REAL, answer: "lone \uD800 surrogate" } }),
  ],
  [
    "an oversized answer",
    () => ({ ok: true, value: { ...REAL, answer: "a".repeat(16 * 1024 + 1) } }),
  ],
  ["a non-string answer", () => ({ ok: true, value: { ...REAL, answer: 42 } })],
  [
    "a failure with an extra field",
    () => ({ ok: false, error: "NO_RECEIPT", detail: ERROR_CANARY }),
  ],
  [
    "a failure with an accessor error",
    () => accessor({ ok: false }, "error", "NO_RECEIPT"),
  ],
];
for (const [label, build] of MALFORMED_SUCCESS) {
  test(`a complete-looking runtime result with ${label} is 503 SERVICE_UNAVAILABLE`, async () => {
    const { handler, lines } = setup({ runtime: returning(build()) });
    const result = await call(handler);
    assertFailure(result, INFER_FAILURES.SERVICE_UNAVAILABLE);
    assert.equal(result.body.answer, undefined);
    assert.equal(result.body.receipt, undefined);
    assert.equal(result.body.persisted, undefined);
    const log = logOf(lines);
    assert.equal(log.result, "SERVICE_UNAVAILABLE");
    assert.equal(log.receiptId, undefined);
  });
}

test("a strict v2 envelope and answer are returned as the validated copy", async () => {
  const { handler, lines } = setup({
    runtime: returning({ ok: true, value: { ...REAL } }),
  });
  const result = await call(handler);
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body, {
    answer: REAL.answer,
    receipt: REAL.envelope,
    persisted: true,
  });
  assert.equal(logOf(lines).receiptId, REAL.envelope.payload.receipt_id);
});

test("the empty answer is valid (decision D5)", async () => {
  const { handler } = setup({
    runtime: returning({ ok: true, value: { ...REAL, answer: "" } }),
  });
  const result = await call(handler);
  assert.equal(result.response.status, 200);
  assert.equal(result.body.answer, "");
  assert.equal(result.body.persisted, true);
});

test("the answer at exactly 16 KiB of UTF-8 is valid", async () => {
  const answer = "é".repeat(8 * 1024);
  const { handler } = setup({
    runtime: returning({ ok: true, value: { ...REAL, answer } }),
  });
  const result = await call(handler);
  assert.equal(result.response.status, 200);
  assert.equal(result.body.answer, answer);
});

test("the runtime's original envelope object is never serialized", async () => {
  // The validator copies through property descriptors and never runs [[Get]];
  // JSON.stringify of the original would. Every [[Get]] is recorded.
  const gets = [];
  const watched = (value) =>
    typeof value === "object" && value !== null
      ? new Proxy(
          Object.fromEntries(
            Object.entries(value).map(([name, inner]) => [
              name,
              watched(inner),
            ]),
          ),
          {
            get(target, name, receiver) {
              gets.push(String(name));
              return Reflect.get(target, name, receiver);
            },
          },
        )
      : value;
  const { handler } = setup({
    runtime: returning({
      ok: true,
      value: { answer: REAL.answer, envelope: watched(REAL.envelope) },
    }),
  });
  const result = await call(handler);
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.receipt, REAL.envelope);
  assert.deepEqual(gets, [], "the original envelope was never read by [[Get]]");
});

test("readConfirmedReceipt returns a fresh frozen pair with a deeply frozen envelope", () => {
  const original = { ok: true, value: { ...REAL } };
  const confirmed = readConfirmedReceipt(original);
  assert.deepEqual(Object.keys(confirmed), ["answer", "envelope"]);
  assert.ok(Object.isFrozen(confirmed));
  assert.ok(Object.isFrozen(confirmed.envelope));
  assert.ok(Object.isFrozen(confirmed.envelope.payload));
  assert.ok(Object.isFrozen(confirmed.envelope.signature));
  assert.notEqual(confirmed.envelope, REAL.envelope);
  assert.equal(readConfirmedReceipt(null), null);
});

/** One real guest envelope and answer from the real guest service. */
async function realGuestReceipt() {
  const kms = mockKms(key);
  const runtime = await createReceiptRuntime({
    env: ENV,
    manifest,
    createStore: () => narrowStore(memoryStore()),
    createSigner: ({ keyId }) => kms.createSigner(keyId),
  });
  const created = await runtime.createGuest({
    actor: { type: "guest" },
    prompt: PROMPT,
    result: inferenceResult(),
  });
  assert.equal(created.ok, true);
  return {
    answer: created.value.answer,
    envelope: JSON.parse(JSON.stringify(created.value.envelope)),
  };
}
const REAL_GUEST = await realGuestReceipt();

test("the envelope's chain scope must match the actor", async () => {
  assert.equal(
    readConfirmedReceipt({ ok: true, value: { ...REAL_GUEST } }, "none")
      ?.envelope.payload.chain_scope,
    "none",
  );
  assert.equal(
    readConfirmedReceipt({ ok: true, value: { ...REAL_GUEST } }, "user"),
    null,
  );
  assert.equal(
    readConfirmedReceipt({ ok: true, value: { ...REAL_GUEST } }),
    null,
    "the default expects a stored, chained receipt",
  );
  assert.equal(
    readConfirmedReceipt({ ok: true, value: { ...REAL } }, "none"),
    null,
  );
  // A signed-in user never receives a guest receipt, and a guest never
  // receives a chained one.
  const signedIn = setup({
    runtime: returning({ ok: true, value: { ...REAL_GUEST } }),
  });
  assertFailure(
    await call(signedIn.handler),
    INFER_FAILURES.SERVICE_UNAVAILABLE,
  );
  const guest = setup({
    ...GUEST,
    runtime: returning({ ok: true, value: { ...REAL } }),
  });
  assertFailure(
    await call(guest.handler, { headers: guestHeaders() }),
    INFER_FAILURES.SERVICE_UNAVAILABLE,
  );
  // The matching pairs succeed, with persisted set by the actor.
  const okGuest = await call(
    setup({
      ...GUEST,
      runtime: returning({ ok: true, value: { ...REAL_GUEST } }),
    }).handler,
    { headers: guestHeaders() },
  );
  assert.equal(okGuest.response.status, 200);
  assert.deepEqual(okGuest.body, {
    answer: REAL_GUEST.answer,
    receipt: REAL_GUEST.envelope,
    persisted: false,
  });
});

// --- Malformed store and signer products fail closed before admission ---

const MALFORMED_PRODUCTS = [
  ["undefined", () => undefined],
  ["null", () => null],
  ["an empty object", () => ({})],
  [
    "a throwing factory",
    () => {
      throw new Error(ERROR_CANARY);
    },
  ],
  ["a Proxy", (valid) => new Proxy(valid, {})],
  ["an extra field", (valid) => ({ ...valid, extra: () => {} })],
  [
    "a non-function method",
    (valid) => Object.fromEntries(Object.keys(valid).map((name) => [name, 1])),
  ],
  [
    "an accessor method",
    (valid) => {
      const out = {};
      for (const [name, fn] of Object.entries(valid)) {
        Object.defineProperty(out, name, { get: () => fn, enumerable: true });
      }
      return out;
    },
  ],
];

for (const [label, product] of MALFORMED_PRODUCTS) {
  test(`a store product that is ${label} stops before admission, Bedrock, KMS and the database`, async () => {
    const connections = { connector: 0 };
    const store = memoryStore();
    const { handler, calls, kms } = setup({
      createStore: () =>
        product({
          readLatest: (ownerId) => {
            connections.connector += 1;
            return store.readLatest(ownerId);
          },
          insertComplete: (row) => {
            connections.connector += 1;
            return store.insertComplete(row);
          },
        }),
    });
    assertFailure(await call(handler), INFER_FAILURES.SERVICE_UNAVAILABLE);
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
    assert.equal(kms.log.sends.length, 0);
    assert.equal(connections.connector, 0);
    assert.equal(store.log.reads, 0);
  });

  test(`a signer product that is ${label} stops before admission, Bedrock, KMS and the database`, async () => {
    const store = memoryStore();
    const kms = mockKms(key);
    const { handler, calls } = setup({
      store,
      createSigner: ({ keyId }) => {
        const real = kms.createSigner(keyId);
        return product({ sign: (input) => real.sign(input) });
      },
    });
    assertFailure(await call(handler), INFER_FAILURES.SERVICE_UNAVAILABLE);
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
    assert.equal(kms.log.sends.length, 0);
    assert.equal(store.log.reads, 0);
  });
}

test("nothing prints to the console and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.deepEqual(network.attempts, []);
});
