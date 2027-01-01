import assert from "node:assert/strict";
import test from "node:test";

import { verifyContentBinding } from "../lib/crypto/content-binding.mjs";
import {
  RECEIPT_PAYLOAD_CONSTANTS,
  RECEIPT_SOURCE_LIMITS,
  buildAuthenticatedReceiptPayload,
  isChainPosition,
  validateReceiptSource,
} from "../lib/server/authenticated-receipt-payload.mjs";
import {
  isFullyVerified,
  selectSigningKey,
  verifySignedEnvelope,
} from "../lib/server/receipt-signing-key.mjs";
import {
  ANSWER,
  APP_VERSION,
  OWNER,
  PROMPT,
  PROVIDER_REQUEST_ID,
  actor,
  inferenceResult,
  makeKey,
  manifestOf,
  mockKms,
  seams,
} from "./helpers/receipt-fixtures.mjs";

const KEY_ID = "K".repeat(42) + "A";
const HASH = "H".repeat(42) + "A";
const SECRET = "SECRET-CANARY";

const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}

const input = (overrides = {}) => ({
  actor: actor(),
  prompt: PROMPT,
  result: inferenceResult(),
  applicationVersion: APP_VERSION,
  sequence: 1,
  previousReceiptHash: null,
  keyId: KEY_ID,
  ...overrides,
});

const INVALID = { ok: false, category: "invalid_input" };

test("builds a strict frozen payload v2 with the fixed server-owned values", async () => {
  const built = await buildAuthenticatedReceiptPayload(input(), seams());
  assert.equal(built.ok, true);
  const { payload } = built.value;
  assert.ok(Object.isFrozen(built.value) && Object.isFrozen(payload));
  assert.deepEqual(
    { ...payload, content_binding: "<binding>" },
    {
      schema_version: "2.0",
      receipt_id: "00000000-0000-4000-8000-000000000001",
      issued_at: "2030-01-01T00:00:00.000Z",
      chain_scope: "user",
      sequence: 1,
      previous_receipt_hash: null,
      application: {
        name: "Sovereignty Receipt",
        version: APP_VERSION,
        region: "eu-west-1",
      },
      inference: {
        provider: "amazon-bedrock",
        routing_mode: "in-region",
        source_region: "eu-west-1",
        profile_id: null,
        model_id: "openai.gpt-oss-20b-1:0",
        requested_geography: "EU",
        provider_request_id: PROVIDER_REQUEST_ID,
      },
      policy: { id: "eu-in-region-v1", decision: "allow" },
      usage: { input_tokens: 12, output_tokens: 9 },
      content_binding: "<binding>",
      signing: { algorithm: "ECDSA_SHA_256", key_id: KEY_ID },
    },
  );
  // The binding covers the exact prompt and answer.
  const verdict = await verifyContentBinding(payload.content_binding, {
    prompt: PROMPT,
    response: ANSWER,
  });
  assert.deepEqual({ ...verdict.value }, { input: "match", output: "match" });
  assert.equal(built.value.ownerId, OWNER);
  assert.equal(built.value.prompt, PROMPT);
  assert.equal(built.value.answer, ANSWER);
  assert.equal(JSON.stringify(payload).includes(PROMPT), false);
  assert.equal(JSON.stringify(payload).includes(ANSWER), false);
  assert.equal(JSON.stringify(payload).includes(OWNER), false);
  assert.equal(RECEIPT_PAYLOAD_CONSTANTS.chainScope, "user");
});

test("every build has a fresh receipt ID, issued_at and salt by default", async () => {
  const a = await buildAuthenticatedReceiptPayload(input());
  const b = await buildAuthenticatedReceiptPayload(input());
  assert.equal(a.ok && b.ok, true);
  assert.notEqual(a.value.payload.receipt_id, b.value.payload.receipt_id);
  assert.notEqual(
    a.value.payload.content_binding.salt,
    b.value.payload.content_binding.salt,
  );
  assert.match(
    a.value.payload.issued_at,
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
  );
});

test("a later sequence carries its predecessor hash", async () => {
  const built = await buildAuthenticatedReceiptPayload(
    input({ sequence: 2, previousReceiptHash: HASH }),
    seams(),
  );
  assert.equal(built.value.payload.sequence, 2);
  assert.equal(built.value.payload.previous_receipt_hash, HASH);
});

test("chain position rules", () => {
  assert.equal(isChainPosition(1, null), true);
  assert.equal(isChainPosition(2, HASH), true);
  assert.equal(isChainPosition(Number.MAX_SAFE_INTEGER, HASH), true);
  for (const [sequence, previous] of [
    [1, HASH],
    [2, null],
    [2, HASH + "="],
    [2, "short"],
    [0, null],
    [-1, null],
    [1.5, null],
    [Number.MAX_SAFE_INTEGER + 1, HASH],
    ["2", HASH],
    [-0, null],
  ]) {
    assert.equal(isChainPosition(sequence, previous), false, `${sequence}`);
  }
});

test("invalid values are refused with one fixed category and no content", async () => {
  const cases = {
    "guest actor": { actor: { type: "guest" } },
    "actor extra field": {
      actor: { type: "authenticated", userId: OWNER, email: "x" },
    },
    "empty userId": { actor: actor("") },
    "lone surrogate userId": { actor: actor("\ud800") },
    "userId over 512 bytes": { actor: actor("é".repeat(257)) },
    "empty prompt": { prompt: "" },
    "prompt over 4000 bytes": { prompt: "a".repeat(4001) },
    "lone surrogate prompt": { prompt: "a\udc00" },
    "answer over 16 KiB": {
      result: inferenceResult({ answer: "a".repeat(16 * 1024 + 1) }),
    },
    "lone surrogate answer": {
      result: inferenceResult({ answer: "\ud800" }),
    },
    "short provider ID": {
      result: inferenceResult({ providerRequestId: "short" }),
    },
    "provider ID with space": {
      result: inferenceResult({ providerRequestId: "has a space x" }),
    },
    "provider ID over 128": {
      result: inferenceResult({ providerRequestId: "a".repeat(129) }),
    },
    "non-ASCII provider ID": {
      result: inferenceResult({ providerRequestId: "requestidé0" }),
    },
    "negative tokens": {
      result: inferenceResult({ inputTokens: -1 }),
    },
    "output tokens over 512": {
      result: inferenceResult({ outputTokens: 513 }),
    },
    "fractional tokens": {
      result: inferenceResult({ inputTokens: 1.5 }),
    },
    "stop reason": {
      result: inferenceResult({ stopReason: "tool_use" }),
    },
    "result extra field": {
      result: { ...inferenceResult(), raw: SECRET },
    },
    "uppercase version": { applicationVersion: "A".repeat(40) },
    "short version": { applicationVersion: "a".repeat(39) },
    "sequence 1 with predecessor": { previousReceiptHash: HASH },
    "sequence 2 without predecessor": { sequence: 2 },
    "padded key ID": { keyId: KEY_ID + "=" },
    "short key ID": { keyId: "K".repeat(42) },
  };
  for (const [name, overrides] of Object.entries(cases)) {
    const result = await buildAuthenticatedReceiptPayload(
      input(overrides),
      seams(),
    );
    assert.deepEqual(result, INVALID, name);
    assert.ok(Object.isFrozen(result));
  }
});

test("seams that produce invalid values are refused", async () => {
  const s = seams();
  for (const bad of [
    { ...s, generateReceiptId: () => "00000000-0000-4000-8000-00000000000A" },
    { ...s, generateReceiptId: () => "00000000-0000-1000-8000-000000000001" },
    { ...s, clock: () => new Date(NaN) },
    { ...s, clock: () => new Date(Date.UTC(10000, 0, 1)) },
    { ...s, randomBytes: () => new Uint8Array(31) },
    {
      ...s,
      randomBytes: () => {
        throw new Error(SECRET);
      },
    },
  ]) {
    assert.deepEqual(
      await buildAuthenticatedReceiptPayload(input(), bad),
      INVALID,
    );
  }
});

test("input objects: exact plain data only; getters never run; Proxies fail closed", async () => {
  const runs = { count: 0 };
  const getterActor = Object.defineProperty(
    { type: "authenticated" },
    "userId",
    {
      enumerable: true,
      get() {
        runs.count += 1;
        return OWNER;
      },
    },
  );
  const cases = [
    null,
    [],
    { ...input(), extra: 1 },
    Object.assign(Object.create(null), input()),
    { ...input(), [Symbol("s")]: 1 },
    input({ actor: getterActor }),
    input({
      actor: Object.assign(Object.create({ type: "authenticated" }), {
        userId: OWNER,
      }),
    }),
    input({
      result: new Proxy(inferenceResult(), {
        ownKeys() {
          throw new Error(SECRET);
        },
      }),
    }),
    new Proxy(input(), {
      getPrototypeOf() {
        throw new Error(SECRET);
      },
    }),
    (() => {
      const { proxy, revoke } = Proxy.revocable(input(), {});
      revoke();
      return proxy;
    })(),
  ];
  for (const candidate of cases) {
    assert.deepEqual(
      await buildAuthenticatedReceiptPayload(candidate, seams()),
      INVALID,
    );
  }
  assert.equal(runs.count, 0);
});

test("the owner ID is used exactly as given: no trim or normalization", () => {
  for (const userId of [" spaced ", "e\u0301", "\u00e9", "😀"]) {
    const source = validateReceiptSource({
      actor: actor(userId),
      prompt: PROMPT,
      result: inferenceResult(),
    });
    assert.equal(source.ownerId, userId);
  }
  // An empty answer is a valid receipt input (decision D5).
  assert.equal(RECEIPT_SOURCE_LIMITS.minAnswerBytes, 0);
  const empty = validateReceiptSource({
    actor: actor(),
    prompt: PROMPT,
    result: inferenceResult({ answer: "", outputTokens: 0 }),
  });
  assert.notEqual(empty, null);
  assert.equal(empty.result.answer, "");
});

// ---------------- signing-key selection (Task 8.4) ----------------
const MISCONFIGURED = { ok: false, category: "misconfigured" };

test("selectSigningKey: the configured active key; retired keys stay for history", async () => {
  const active = await makeKey("active");
  const retired = await makeKey("retired", "2029-01-01T00:00:00.000Z");
  const selected = selectSigningKey(manifestOf(retired, active), active.keyId);
  assert.equal(selected.ok, true);
  assert.equal(selected.value.keyId, active.keyId);
  assert.equal(selected.value.manifest.keys.length, 2);
  assert.ok(Object.isFrozen(selected.value.manifest));
  assert.ok(Object.isFrozen(selected.value));
});

test("selectSigningKey: two active keys, each selected by its own ID", async () => {
  const preview = await makeKey("active");
  const production = await makeKey("active", "2030-06-01T00:00:00.000Z");
  const retired = await makeKey("retired", "2029-01-01T00:00:00.000Z");
  const manifest = manifestOf(preview, retired, production);
  for (const key of [preview, production]) {
    const selected = selectSigningKey(manifest, key.keyId);
    assert.equal(selected.ok, true);
    assert.equal(selected.value.keyId, key.keyId);
    assert.equal(selected.value.manifest.keys.length, 3);
  }
});

test("selectSigningKey: missing, malformed, unknown or retired IDs fail closed with no fallback", async () => {
  const active = await makeKey("active");
  const second = await makeKey("active");
  const retired = await makeKey("retired", "2029-01-01T00:00:00.000Z");
  const unknown = await makeKey("active");
  const manifest = manifestOf(retired, active, second);
  for (const keyId of [
    undefined,
    null,
    "",
    42,
    {},
    [active.keyId],
    unknown.keyId,
    retired.keyId,
    `${active.keyId}=`,
    ` ${active.keyId}`,
    active.keyId.slice(1),
    `${active.keyId}A`,
    active.keyId.replace(/.$/, "B"),
    active.keyId.toLowerCase() === active.keyId
      ? active.keyId.toUpperCase()
      : active.keyId.toLowerCase(),
    "K".repeat(42) + "B",
    new String(active.keyId),
  ]) {
    assert.deepEqual(
      selectSigningKey(manifest, keyId),
      MISCONFIGURED,
      String(keyId),
    );
  }
});

test("selectSigningKey: an invalid manifest fails closed for any key ID", async () => {
  const active = await makeKey("active");
  const retired = await makeKey("retired", "2029-01-01T00:00:00.000Z");
  for (const bad of [
    manifestOf(retired),
    { schema_version: "1.0", keys: [] },
    { ...manifestOf(active), extra: 1 },
    manifestOf(active, active),
    null,
    new Proxy(manifestOf(active), {
      ownKeys() {
        throw new Error(SECRET);
      },
    }),
  ]) {
    assert.deepEqual(selectSigningKey(bad, active.keyId), MISCONFIGURED);
  }
});

test("verifySignedEnvelope: a fully valid envelope from the other active key is refused", async () => {
  const selected = await makeKey("active");
  const other = await makeKey("active", "2030-06-01T00:00:00.000Z");
  const manifest = manifestOf(selected, other);
  const signOwn = async (key) => {
    const built = await buildAuthenticatedReceiptPayload(
      {
        actor: actor(),
        prompt: PROMPT,
        result: inferenceResult(),
        applicationVersion: APP_VERSION,
        sequence: 1,
        previousReceiptHash: null,
        keyId: key.keyId,
      },
      seams(),
    );
    const signed = await mockKms(key)
      .createSigner(key.keyId)
      .sign({ payload: built.value.payload, prompt: PROMPT, response: ANSWER });
    assert.equal(signed.ok, true);
    return signed.value;
  };
  // Signed by the second key under its own key ID: it fully verifies
  // against the manifest, so only the selected-key comparison refuses it.
  const foreign = await signOwn(other);
  const asSelected = selectSigningKey(manifest, selected.keyId);
  const asOther = selectSigningKey(manifest, other.keyId);
  assert.equal(asSelected.ok && asOther.ok, true);
  assert.notEqual(await verifySignedEnvelope(foreign, asOther.value), null);
  assert.equal(await verifySignedEnvelope(foreign, asSelected.value), null);
  // The selected key's own envelope passes.
  const own = await signOwn(selected);
  assert.notEqual(await verifySignedEnvelope(own, asSelected.value), null);
  assert.equal(await verifySignedEnvelope(own, asOther.value), null);
});

test("isFullyVerified requires every verdict exactly", () => {
  const good = {
    verified: true,
    schema: "valid",
    payload_hash: "match",
    key: "found",
    signature: "valid",
  };
  assert.equal(isFullyVerified(good), true);
  for (const [field, value] of [
    ["verified", "true"],
    ["schema", "invalid"],
    ["payload_hash", "mismatch"],
    ["key", "fingerprint_mismatch"],
    ["signature", "invalid"],
  ]) {
    assert.equal(isFullyVerified({ ...good, [field]: value }), false, field);
  }
  assert.equal(isFullyVerified(null), false);
  assert.equal(
    isFullyVerified(
      new Proxy(good, {
        get() {
          throw new Error(SECRET);
        },
      }),
    ),
    false,
  );
});

test("nothing was logged", () => {
  assert.deepEqual(consoleCalls, []);
});
