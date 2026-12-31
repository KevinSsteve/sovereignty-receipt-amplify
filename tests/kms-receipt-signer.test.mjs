import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { SignCommand } from "@aws-sdk/client-kms";
import { p256 } from "@noble/curves/nist.js";

import { encodeBase64 } from "../lib/crypto/base64.mjs";
import {
  canonicalizeReceiptPayloadV1,
  canonicalizeReceiptPayloadV2,
  computeReceiptPayloadHash,
} from "../lib/crypto/canonical-payload.mjs";
import { createContentBinding } from "../lib/crypto/content-binding.mjs";
import { spkiFingerprint } from "../lib/crypto/key-manifest.mjs";
import { verifyReceipt } from "../lib/crypto/receipt-verifier.mjs";
import { decodeStrictBase64Url } from "../lib/schema/primitives.mjs";
import {
  KMS_SIGNING_SETTINGS,
  SIGNING_FAILURE_CATEGORIES,
  buildSignInput,
  categorizeSigningError,
  createDefaultKmsClient,
  createKmsReceiptSigner,
  isApprovedKeyArn,
  parseSignOutput,
  validateSignInput,
} from "../lib/server/kms-receipt-signer.mjs";

// Synthetic values only. The account component is built at runtime and is
// not a real account; the key UUID is synthetic. No network is used.
const ACCOUNT = "9".repeat(12);
const KEY_UUID = "00000000-0000-4000-8000-0000000000a1";
const KEY_ARN = `arn:aws:kms:eu-west-1:${ACCOUNT}:key/${KEY_UUID}`;
const OTHER_ARN = `arn:aws:kms:eu-west-1:${ACCOUNT}:key/00000000-0000-4000-8000-0000000000b2`;
const PROMPT = "PROMPT-CANARY what is 2 + 2?";
const RESPONSE = "RESPONSE-CANARY 4";
const SECRET_TEXT = "SECRET-CANARY message stack metadata req-SECRET";
const N = p256.Point.Fn.ORDER;

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("network disabled");
};
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}

// ---------- a local P-256 signer standing in for KMS ----------
const SPKI_PREFIX = Uint8Array.from(
  "3059301306072a8648ce3d020106082a8648ce3d030107034200"
    .match(/../g)
    .map((x) => parseInt(x, 16)),
);
const SECRET_KEY = p256.utils.randomSecretKey();
const SPKI = new Uint8Array([
  ...SPKI_PREFIX,
  ...p256.getPublicKey(SECRET_KEY, false),
]);
const KEY_ID = await spkiFingerprint(SPKI);
const MANIFEST = {
  schema_version: "1.0",
  keys: [
    {
      key_id: KEY_ID,
      key_spec: "ECC_NIST_P256",
      key_usage: "SIGN_VERIFY",
      algorithm: "ECDSA_SHA_256",
      spki_der: encodeBase64(SPKI),
      status: "active",
      valid_from: "2030-01-01T00:00:00.000Z",
    },
  ],
};

/** ECDSA_SHA_256 over the message, as KMS does for RAW (SHA-256 inside). */
function signDer(message, { highS = false } = {}) {
  const low = p256.Signature.fromBytes(
    p256.sign(message, SECRET_KEY, { lowS: true }),
    "compact",
  );
  const s = highS ? N - low.s : low.s;
  return new p256.Signature(low.r, s).toBytes("der");
}
const isHighS = (der) => p256.Signature.fromBytes(der, "der").s > N / 2n;

async function payloadFor({
  prompt = PROMPT,
  response = RESPONSE,
  keyId = KEY_ID,
  overrides = {},
} = {}) {
  const binding = (await createContentBinding({ prompt, response })).value;
  return {
    schema_version: "2.0",
    receipt_id: "00000000-0000-4000-8000-00000000d001",
    issued_at: "2030-01-01T00:00:00.000Z",
    chain_scope: "user",
    sequence: 1,
    previous_receipt_hash: null,
    application: {
      name: "Sovereignty Receipt",
      version: "0".repeat(40),
      region: "eu-west-1",
    },
    inference: {
      provider: "amazon-bedrock",
      routing_mode: "in-region",
      source_region: "eu-west-1",
      profile_id: null,
      model_id: "openai.gpt-oss-20b-1:0",
      requested_geography: "EU",
      provider_request_id: "synthetic-request-id",
    },
    policy: { id: "eu-in-region-v1", decision: "allow" },
    usage: { input_tokens: 3, output_tokens: 2 },
    content_binding: { ...binding },
    signing: { algorithm: "ECDSA_SHA_256", key_id: keyId },
    ...overrides,
  };
}
const signInput = async (options) => ({
  payload: await payloadFor(options),
  prompt: options?.prompt ?? PROMPT,
  response: options?.response ?? RESPONSE,
});

function kmsOutput(command, overrides = {}) {
  return {
    $metadata: {
      httpStatusCode: 200,
      requestId: "req-SECRET",
      attempts: 1,
      totalRetryDelay: 0,
    },
    KeyId: KEY_ARN,
    SigningAlgorithm: "ECDSA_SHA_256",
    Signature: signDer(command.input.Message),
    Unknown: SECRET_TEXT,
    ...overrides,
  };
}

/** Mock KMS client recording every creation and send. */
function mockClient(behavior = (command) => kmsOutput(command)) {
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

const sdkError = (name) =>
  Object.assign(new Error(SECRET_TEXT), {
    name,
    $metadata: { requestId: "req-SECRET" },
    $fault: "client",
    cause: SECRET_TEXT,
  });

function signer(behavior, extra = {}) {
  const client = mockClient(behavior);
  const clock = fakeTimers();
  const instance = createKmsReceiptSigner({
    keyArn: KEY_ARN,
    keyId: KEY_ID,
    createClient: client.createClient,
    timers: clock.timers,
    ...extra,
  });
  return { instance, client, clock };
}

const isDeepFrozen = (value) =>
  value === null ||
  typeof value !== "object" ||
  (Object.isFrozen(value) && Object.values(value).every(isDeepFrozen));

// ---------------- success path ----------------
test("one exact SignCommand: key ARN, canonical bytes, RAW, ECDSA_SHA_256", async () => {
  const { instance, client } = signer();
  const input = await signInput();
  const result = await instance.sign(input);
  assert.equal(result.ok, true);
  assert.equal(client.log.sends.length, 1);
  const [{ command, options }] = client.log.sends;
  assert.ok(command instanceof SignCommand);
  assert.deepEqual(Object.keys(command.input).sort(), [
    "KeyId",
    "Message",
    "MessageType",
    "SigningAlgorithm",
  ]);
  assert.equal(command.input.KeyId, KEY_ARN);
  assert.equal(command.input.MessageType, "RAW");
  assert.equal(command.input.SigningAlgorithm, "ECDSA_SHA_256");
  const canonical = canonicalizeReceiptPayloadV2(input.payload).value;
  assert.ok(command.input.Message instanceof Uint8Array);
  assert.deepEqual(command.input.Message, canonical.bytes);
  assert.equal(new TextDecoder().decode(command.input.Message), canonical.text);
  // The only extra send option is the abort signal.
  assert.deepEqual(Object.keys(options), ["abortSignal"]);
  assert.ok(options.abortSignal instanceof AbortSignal);
});

test("the message is the canonical bytes, never payload_hash or a digest", async () => {
  const { instance, client } = signer();
  const input = await signInput();
  const result = await instance.sign(input);
  const message = client.log.sends[0].command.input.Message;
  const hash = (await computeReceiptPayloadHash(input.payload)).value;
  assert.equal(result.value.receipt_hash, hash);
  assert.notDeepEqual(message, new TextEncoder().encode(hash));
  assert.notDeepEqual(
    message,
    decodeStrictBase64Url(hash, {
      maxEncodedLength: 43,
      minBytes: 32,
      maxBytes: 32,
    }),
  );
  assert.ok(message.length > 32);
  assert.notEqual(client.log.sends[0].command.input.MessageType, "DIGEST");
});

test("the command owns a copy of the canonical bytes", () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const built = buildSignInput(KEY_ARN, bytes);
  assert.deepEqual(built.Message, bytes);
  assert.notEqual(built.Message, bytes);
  bytes[0] = 9;
  assert.equal(built.Message[0], 1);
});

test("the envelope is strict, deeply frozen and verifies against the manifest", async () => {
  const { instance } = signer();
  const input = await signInput();
  const result = await instance.sign(input);
  assert.deepEqual(Object.keys(result).sort(), ["ok", "value"]);
  assert.ok(Object.isFrozen(result));
  assert.ok(isDeepFrozen(result.value));
  assert.deepEqual(Object.keys(result.value), [
    "payload",
    "receipt_hash",
    "signature",
  ]);
  assert.deepEqual(Object.keys(result.value.signature), [
    "algorithm",
    "encoding",
    "value",
    "key_id",
  ]);
  assert.equal(result.value.signature.algorithm, "ECDSA_SHA_256");
  assert.equal(result.value.signature.encoding, "DER");
  assert.equal(result.value.signature.key_id, KEY_ID);
  assert.equal(
    result.value.receipt_hash,
    (await computeReceiptPayloadHash(input.payload)).value,
  );
  assert.deepEqual(
    { ...(await verifyReceipt(result.value, MANIFEST)) },
    {
      verified: true,
      schema: "valid",
      payload_hash: "match",
      key: "found",
      signature: "valid",
    },
  );
  // Later mutation of the caller's payload cannot change the envelope.
  input.payload.usage.input_tokens = 999;
  assert.equal(result.value.payload.usage.input_tokens, 3);
});

test("high-S DER is accepted and stored exactly as returned", async () => {
  let returned;
  const { instance } = signer((command) => {
    returned = signDer(command.input.Message, { highS: true });
    return kmsOutput(command, { Signature: returned });
  });
  const result = await instance.sign(await signInput());
  assert.equal(result.ok, true);
  assert.ok(isHighS(returned));
  const stored = decodeStrictBase64Url(result.value.signature.value, {
    maxEncodedLength: 128,
    minBytes: 1,
    maxBytes: 80,
  });
  assert.deepEqual(stored, returned);
  assert.equal((await verifyReceipt(result.value, MANIFEST)).verified, true);
});

test("the returned DER is copied: later mutation of the SDK bytes changes nothing", async () => {
  let returned;
  const { instance } = signer((command) => {
    returned = signDer(command.input.Message);
    return kmsOutput(command, { Signature: returned });
  });
  const result = await instance.sign(await signInput());
  const before = result.value.signature.value;
  returned[returned.length - 1] ^= 1;
  assert.equal(result.value.signature.value, before);
});

test("the real Task 6.2 KMS DER (high-S) passes the response parser unchanged", () => {
  const vector = JSON.parse(
    readFileSync(
      new URL("./vectors/kms/preview-kms-vector-v1.json", import.meta.url),
      "utf8",
    ),
  );
  const der = decodeStrictBase64Url(vector.envelope.signature.value, {
    maxEncodedLength: 128,
    minBytes: 1,
    maxBytes: 80,
  });
  assert.ok(isHighS(der));
  const parsed = parseSignOutput(
    { KeyId: KEY_ARN, SigningAlgorithm: "ECDSA_SHA_256", Signature: der },
    KEY_ARN,
  );
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, der);
  assert.notEqual(parsed.value, der);
});

test("no raw SDK field, key ARN, prompt, response or canonical text in the result", async () => {
  const { instance } = signer();
  const input = await signInput();
  const result = await instance.sign(input);
  const text = JSON.stringify(result);
  for (const banned of [
    KEY_ARN,
    ACCOUNT,
    PROMPT,
    RESPONSE,
    SECRET_TEXT,
    "req-SECRET",
    "$metadata",
    "Unknown",
    "KeyId",
    "SigningAlgorithm",
    "canonical",
  ]) {
    assert.equal(text.includes(banned), false, banned);
  }
  const canonical = canonicalizeReceiptPayloadV2(input.payload).value.text;
  assert.equal(text.includes(canonical), false);
});

test("the largest schema-valid payload stays below the RAW limit and signs", async () => {
  const input = await signInput({
    overrides: {
      inference: {
        provider: "amazon-bedrock",
        routing_mode: "in-region",
        source_region: "eu-west-1",
        profile_id: null,
        model_id: "openai.gpt-oss-20b-1:0",
        requested_geography: "EU",
        provider_request_id: "r".repeat(128),
      },
      usage: {
        input_tokens: Number.MAX_SAFE_INTEGER,
        output_tokens: Number.MAX_SAFE_INTEGER,
      },
      sequence: Number.MAX_SAFE_INTEGER,
      previous_receipt_hash: "A".repeat(43),
    },
  });
  const size = canonicalizeReceiptPayloadV2(input.payload).value.bytes.length;
  assert.ok(size < 4096, `largest schema-valid payload is ${size} bytes`);
  const { instance, client } = signer();
  assert.equal((await instance.sign(input)).ok, true);
  assert.equal(client.log.sends[0].command.input.Message.length, size);
});

test("new receipts only: a schema 1.0 payload is refused before any client exists", async () => {
  const v2 = await signInput();
  const v1 = {
    ...v2,
    payload: {
      ...v2.payload,
      schema_version: "1.0",
      inference: {
        provider: "amazon-bedrock",
        profile_id: "eu.amazon.nova-2-lite-v1:0",
        model_id: "amazon.nova-2-lite-v1:0",
        requested_geography: "EU",
        provider_request_id: "synthetic-request-id",
      },
      policy: { id: "eu-only-v1", decision: "allow" },
    },
  };
  assert.equal(
    canonicalizeReceiptPayloadV1(v1.payload).ok,
    true,
    "a valid v1 payload",
  );
  const { instance, client } = signer();
  assert.deepEqual(await instance.sign(v1), {
    ok: false,
    category: "invalid_input",
  });
  assert.equal(client.log.created, 0);
  assert.equal((await instance.sign(v2)).value.payload.schema_version, "2.0");
});

// ---------------- client, timeout, attempts ----------------
test("the client is lazy, created once and reused; no client at build time", async () => {
  const { instance, client } = signer();
  assert.equal(client.log.created, 0);
  await instance.sign(await signInput());
  await instance.sign(await signInput());
  assert.equal(client.log.created, 1);
  assert.equal(client.log.sends.length, 2);
});

test("a failed client creation is not cached", async () => {
  let attempts = 0;
  const clock = fakeTimers();
  const instance = createKmsReceiptSigner({
    keyArn: KEY_ARN,
    keyId: KEY_ID,
    createClient: () => {
      attempts += 1;
      if (attempts === 1) throw sdkError("CredentialsProviderError");
      return { send: async (command) => kmsOutput(command) };
    },
    timers: clock.timers,
  });
  assert.deepEqual(await instance.sign(await signInput()), {
    ok: false,
    category: "error",
  });
  assert.equal((await instance.sign(await signInput())).ok, true);
  assert.equal(attempts, 2);
  assert.equal(clock.log.cleared.length, 2);
});

test("the real client is configured with eu-west-1 and maxAttempts 1, without sending", async () => {
  assert.deepEqual(
    { ...KMS_SIGNING_SETTINGS },
    {
      region: "eu-west-1",
      maxAttempts: 1,
      timeoutMs: 5000,
      messageType: "RAW",
      signingAlgorithm: "ECDSA_SHA_256",
    },
  );
  const client = createDefaultKmsClient();
  assert.equal(await client.config.region(), "eu-west-1");
  assert.equal(await client.config.maxAttempts(), 1);
  client.destroy();
  assert.equal(fetchCalls, 0);
});

test("one send per sign, with no retry after any failure", async () => {
  for (const behavior of [
    () => {
      throw sdkError("ThrottlingException");
    },
    () => {
      throw sdkError("KMSInternalException");
    },
    () => ({ KeyId: KEY_ARN }),
  ]) {
    const { instance, client } = signer(behavior);
    const result = await instance.sign(await signInput());
    assert.equal(result.ok, false);
    assert.equal(client.log.sends.length, 1);
  }
});

test("timeout: 5,000 ms, abort maps to timeout, timer always cleared", async () => {
  const clock = fakeTimers();
  const instance = createKmsReceiptSigner({
    keyArn: KEY_ARN,
    keyId: KEY_ID,
    timers: clock.timers,
    createClient: () => ({
      send: (command, { abortSignal }) =>
        new Promise((_, reject) => {
          abortSignal.addEventListener("abort", () =>
            reject(sdkError("SomethingUnmapped")),
          );
          clock.log.set.at(-1).fn();
          // Firing the timer must abort; otherwise fail instead of hanging.
          if (!abortSignal.aborted) reject(sdkError("NotAborted"));
        }),
    }),
  });
  assert.deepEqual(await instance.sign(await signInput()), {
    ok: false,
    category: "timeout",
  });
  assert.equal(clock.log.set.length, 1);
  assert.equal(clock.log.set[0].ms, 5000);
  assert.deepEqual(clock.log.cleared, clock.log.set);
});

test("a response that arrives after the abort is a timeout", async () => {
  const clock = fakeTimers();
  const instance = createKmsReceiptSigner({
    keyArn: KEY_ARN,
    keyId: KEY_ID,
    timers: clock.timers,
    createClient: () => ({
      async send(command) {
        clock.log.set.at(-1).fn();
        return kmsOutput(command);
      },
    }),
  });
  assert.deepEqual(await instance.sign(await signInput()), {
    ok: false,
    category: "timeout",
  });
  assert.deepEqual(clock.log.cleared, clock.log.set);
});

test("the timer is cleared on success, error and invalid response", async () => {
  for (const behavior of [
    (command) => kmsOutput(command),
    () => {
      throw sdkError("AccessDeniedException");
    },
    (command) => kmsOutput(command, { KeyId: OTHER_ARN }),
  ]) {
    const { instance, clock } = signer(behavior);
    await instance.sign(await signInput());
    assert.equal(clock.log.set.length, 1);
    assert.deepEqual(clock.log.cleared, clock.log.set);
  }
});

// ---------------- configuration ----------------
test("configuration: only a eu-west-1 commercial KMS key ARN and a 32-byte key ID", async () => {
  assert.equal(isApprovedKeyArn(KEY_ARN), true);
  for (const bad of [
    `arn:aws:kms:eu-west-1:${ACCOUNT}:alias/receipts`,
    "alias/receipts",
    KEY_UUID,
    `arn:aws-us-gov:kms:eu-west-1:${ACCOUNT}:key/${KEY_UUID}`,
    `arn:aws-cn:kms:eu-west-1:${ACCOUNT}:key/${KEY_UUID}`,
    `arn:aws:kms:eu-central-1:${ACCOUNT}:key/${KEY_UUID}`,
    `arn:aws:sns:eu-west-1:${ACCOUNT}:key/${KEY_UUID}`,
    `arn:aws:kms:eu-west-1:${ACCOUNT.slice(1)}:key/${KEY_UUID}`,
    `arn:aws:kms:eu-west-1:${ACCOUNT}9:key/${KEY_UUID}`,
    `arn:aws:kms:eu-west-1:${ACCOUNT}:key/mrk-${"0".repeat(32)}`,
    `arn:aws:kms:eu-west-1:${ACCOUNT}:key/${KEY_UUID.toUpperCase()}`,
    `${KEY_ARN}\n`,
    ` ${KEY_ARN}`,
    `${KEY_ARN}/x`,
    KEY_ARN.replace("a1", "a１"),
    "",
    null,
    undefined,
    42,
    { toString: () => KEY_ARN },
    "a".repeat(10_000),
  ]) {
    assert.equal(isApprovedKeyArn(bad), false, String(bad).slice(0, 80));
    const { instance, client } = signer(undefined, { keyArn: bad });
    assert.deepEqual(await instance.sign(await signInput()), {
      ok: false,
      category: "misconfigured",
    });
    assert.equal(client.log.created, 0);
  }
  for (const badId of [
    KEY_ID + "=",
    KEY_ID.slice(1),
    KEY_ID + "A",
    KEY_ID.replace(/.$/, "+"),
    "",
    null,
    new TextEncoder().encode(KEY_ID),
  ]) {
    const { instance, client } = signer(undefined, { keyId: badId });
    assert.deepEqual(await instance.sign(await signInput()), {
      ok: false,
      category: "misconfigured",
    });
    assert.equal(client.log.created, 0);
  }
});

test("the payload key_id must equal the configured key ID, or nothing is sent", async () => {
  const other = await spkiFingerprint(new Uint8Array([...SPKI].reverse()));
  const { instance, client } = signer();
  assert.deepEqual(await instance.sign(await signInput({ keyId: other })), {
    ok: false,
    category: "invalid_input",
  });
  assert.equal(client.log.created, 0);
  assert.equal(client.log.sends.length, 0);
});

// ---------------- input ----------------
test("input: exact plain object of own enumerable data properties", async () => {
  const good = await signInput();
  assert.ok(validateSignInput(good));
  const getterRuns = { count: 0 };
  const cases = [
    null,
    undefined,
    "x",
    [],
    [good.payload, good.prompt, good.response],
    Object.assign(Object.create(null), good),
    Object.assign(Object.create({}), good),
    { ...good, extra: 1 },
    { payload: good.payload, prompt: good.prompt },
    { ...good, [Symbol("s")]: 1 },
    Object.defineProperty({ ...good }, "hidden", { value: 1 }),
    Object.defineProperty(
      { payload: good.payload, prompt: good.prompt },
      "response",
      {
        value: good.response,
        enumerable: false,
      },
    ),
    Object.defineProperty(
      { payload: good.payload, prompt: good.prompt },
      "response",
      {
        enumerable: true,
        get() {
          getterRuns.count += 1;
          return RESPONSE;
        },
      },
    ),
    { ...good, prompt: 1 },
    { ...good, response: null },
    new Proxy(good, {
      ownKeys() {
        throw new Error(SECRET_TEXT);
      },
    }),
    new Proxy(good, {
      getPrototypeOf() {
        throw new Error(SECRET_TEXT);
      },
    }),
    new Proxy(good, {
      getOwnPropertyDescriptor() {
        throw new Error(SECRET_TEXT);
      },
    }),
    (() => {
      const { proxy, revoke } = Proxy.revocable({ ...good }, {});
      revoke();
      return proxy;
    })(),
  ];
  for (const candidate of cases) {
    assert.equal(validateSignInput(candidate), null);
    const { instance, client } = signer();
    assert.deepEqual(await instance.sign(candidate), {
      ok: false,
      category: "invalid_input",
    });
    assert.equal(client.log.created, 0);
  }
  assert.equal(getterRuns.count, 0, "no getter ran");
});

test("invalid payload, schema, binding or size: invalid_input with no client", async () => {
  const good = await signInput();
  const cases = [
    { ...good, prompt: PROMPT + "!" },
    { ...good, response: RESPONSE + "!" },
    { ...good, prompt: "\ud800" },
    { ...good, payload: { ...good.payload, schema_version: "3.0" } },
    { ...good, payload: { ...good.payload, schema_version: "1.0" } },
    { ...good, payload: { ...good.payload, extra: true } },
    {
      ...good,
      payload: {
        ...good.payload,
        signing: { algorithm: "ECDSA_SHA_384", key_id: KEY_ID },
      },
    },
    {
      ...good,
      payload: {
        ...good.payload,
        content_binding: {
          ...good.payload.content_binding,
          salt: "A".repeat(43),
        },
      },
    },
    {
      ...good,
      payload: {
        ...good.payload,
        inference: {
          ...good.payload.inference,
          provider_request_id: "r".repeat(5000),
        },
      },
    },
    { ...good, payload: null },
    {
      ...good,
      payload: new Proxy(good.payload, {
        ownKeys() {
          throw new Error(SECRET_TEXT);
        },
      }),
    },
  ];
  for (const candidate of cases) {
    const { instance, client, clock } = signer();
    assert.deepEqual(await instance.sign(candidate), {
      ok: false,
      category: "invalid_input",
    });
    assert.equal(client.log.created, 0);
    assert.equal(clock.log.set.length, 0);
  }
});

// ---------------- response ----------------
test("response: wrong or missing KeyId, algorithm or signature is invalid_response", async () => {
  const cases = [
    (c) => kmsOutput(c, { KeyId: OTHER_ARN }),
    (c) => kmsOutput(c, { KeyId: KEY_UUID }),
    (c) => kmsOutput(c, { KeyId: undefined }),
    (c) => kmsOutput(c, { SigningAlgorithm: "ECDSA_SHA_384" }),
    (c) => kmsOutput(c, { SigningAlgorithm: undefined }),
    (c) => kmsOutput(c, { Signature: undefined }),
    (c) => kmsOutput(c, { Signature: Array.from(signDer(c.input.Message)) }),
    (c) => kmsOutput(c, { Signature: signDer(c.input.Message).buffer }),
    (c) =>
      kmsOutput(c, {
        Signature: new DataView(signDer(c.input.Message).buffer),
      }),
    (c) => kmsOutput(c, { Signature: encodeBase64(signDer(c.input.Message)) }),
    (c) => kmsOutput(c, { Signature: new Uint16Array(4) }),
    (c) => kmsOutput(c, { Signature: new Uint8Array(0) }),
    (c) => kmsOutput(c, { Signature: new Uint8Array(81) }),
    () => null,
    () => undefined,
    () => "signature",
  ];
  for (const behavior of cases) {
    const { instance, client } = signer(behavior);
    assert.deepEqual(await instance.sign(await signInput()), {
      ok: false,
      category: "invalid_response",
    });
    assert.equal(client.log.sends.length, 1);
  }
});

test("response: accessors, inherited fields, fake typed arrays and Proxies refuse without running getters", async () => {
  const runs = { count: 0 };
  const good = (c) => kmsOutput(c);
  const cases = [
    (c) =>
      Object.defineProperty(good(c), "KeyId", {
        enumerable: true,
        get() {
          runs.count += 1;
          return KEY_ARN;
        },
      }),
    (c) =>
      Object.defineProperty(good(c), "Signature", {
        enumerable: true,
        get() {
          runs.count += 1;
          return signDer(c.input.Message);
        },
      }),
    (c) =>
      Object.defineProperty(good(c), "SigningAlgorithm", {
        value: "ECDSA_SHA_256",
        enumerable: false,
      }),
    (c) => Object.assign(Object.create(good(c)), {}),
    (c) =>
      kmsOutput(c, {
        Signature: Object.setPrototypeOf(
          { length: 70, 0: 0x30 },
          Uint8Array.prototype,
        ),
      }),
    (c) => kmsOutput(c, { Signature: new Proxy(signDer(c.input.Message), {}) }),
    (c) =>
      new Proxy(good(c), {
        getOwnPropertyDescriptor() {
          throw new Error(SECRET_TEXT);
        },
      }),
  ];
  for (const behavior of cases) {
    const { instance } = signer(behavior);
    assert.deepEqual(await instance.sign(await signInput()), {
      ok: false,
      category: "invalid_response",
    });
  }
  assert.equal(runs.count, 0, "no getter ran");
});

test("response: malformed or non-canonical DER is invalid_response", async () => {
  const mutate = (fn) => (c) => {
    const der = new Uint8Array(signDer(c.input.Message));
    return kmsOutput(c, { Signature: fn(der) });
  };
  const longForm = (der) => {
    // Re-encode the SEQUENCE length in non-minimal long form.
    const body = der.slice(2);
    return new Uint8Array([0x30, 0x81, body.length, ...body]);
  };
  const cases = [
    mutate((der) => der.slice(0, der.length - 1)),
    mutate((der) => new Uint8Array([...der, 0])),
    mutate((der) => {
      der[0] = 0x31;
      return der;
    }),
    mutate(longForm),
    mutate((der) => {
      // Non-minimal INTEGER r: an extra 0x00 before a positive leading byte.
      const sig = p256.Signature.fromBytes(der, "der");
      const r = sig.r.toString(16).padStart(64, "0");
      const s = sig.s.toString(16).padStart(64, "0");
      const bytes = (h) => h.match(/../g).map((x) => parseInt(x, 16));
      const rb = [0, 0, ...bytes(r)];
      const sb = [0, ...bytes(s)];
      const body = [0x02, rb.length, ...rb, 0x02, sb.length, ...sb];
      return new Uint8Array([0x30, body.length, ...body]);
    }),
    () => new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01]),
    mutate(() =>
      new p256.Signature(N - 1n, N - 1n).toBytes("der").fill(0, 0, 1),
    ),
  ];
  for (const behavior of cases) {
    const { instance } = signer((c) => {
      const out = behavior(c);
      return out instanceof Uint8Array ? kmsOutput(c, { Signature: out }) : out;
    });
    assert.deepEqual(await instance.sign(await signInput()), {
      ok: false,
      category: "invalid_response",
    });
  }
});

test("parseSignOutput is total and returns only a private DER copy", () => {
  const der = signDer(new Uint8Array([1]));
  const ok = parseSignOutput(
    {
      KeyId: KEY_ARN,
      SigningAlgorithm: "ECDSA_SHA_256",
      Signature: der,
      $metadata: { requestId: "req-SECRET" },
    },
    KEY_ARN,
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(Object.keys(ok), ["ok", "value"]);
  assert.ok(ok.value instanceof Uint8Array);
  for (const hostile of [
    new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error(SECRET_TEXT);
        },
      },
    ),
    Symbol("x"),
    () => {},
    (() => {
      // Resolving a revoked Proxy from send() rejects before parsing (an
      // `error`); the parser itself must still be total for it.
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      return proxy;
    })(),
  ]) {
    assert.deepEqual(parseSignOutput(hostile, KEY_ARN), {
      ok: false,
      category: "invalid_response",
    });
  }
});

// ---------------- errors ----------------
test("every error name maps to its fixed category; anything else is error", async () => {
  const expected = {
    AccessDeniedException: "access_denied",
    ThrottlingException: "throttled",
    LimitExceededException: "throttled",
    AbortError: "timeout",
    TimeoutError: "timeout",
    DependencyTimeoutException: "timeout",
    KMSInternalException: "service_unavailable",
    ServiceUnavailableException: "service_unavailable",
    DisabledException: "misconfigured",
    KMSInvalidStateException: "misconfigured",
    NotFoundException: "misconfigured",
    InvalidKeyUsageException: "misconfigured",
    ValidationException: "misconfigured",
    InvalidKeyIdException: "error",
    IncorrectKeyException: "error",
    UnknownError: "error",
    toString: "error",
    "": "error",
  };
  for (const [name, category] of Object.entries(expected)) {
    assert.equal(categorizeSigningError(sdkError(name)), category, name);
    const { instance } = signer(() => {
      throw sdkError(name);
    });
    assert.deepEqual(await instance.sign(await signInput()), {
      ok: false,
      category,
    });
  }
  assert.equal(categorizeSigningError(sdkError("__proto__")), "error");
  for (const category of new Set(Object.values(expected))) {
    assert.ok(SIGNING_FAILURE_CATEGORIES.includes(category));
  }
});

test("hostile errors: a throwing name getter, a Proxy, primitives", async () => {
  const reads = [];
  const hostile = [
    Object.defineProperty(new Error(SECRET_TEXT), "name", {
      get() {
        throw new Error(SECRET_TEXT);
      },
    }),
    new Proxy(new Error(SECRET_TEXT), {
      get(target, key) {
        reads.push(key);
        if (key === "name") throw new Error(SECRET_TEXT);
        return undefined;
      },
    }),
    "AccessDeniedException",
    null,
    undefined,
    42,
  ];
  for (const error of hostile) {
    assert.equal(categorizeSigningError(error), "error");
    const { instance } = signer(() => {
      throw error;
    });
    assert.deepEqual(await instance.sign(await signInput()), {
      ok: false,
      category: "error",
    });
  }
  // The adapter only ever asked for `name`: never message, stack, cause or metadata.
  assert.deepEqual([...new Set(reads)], ["name"]);
});

test("a throwing timer never escapes: sign() returns error", async () => {
  const instance = createKmsReceiptSigner({
    keyArn: KEY_ARN,
    keyId: KEY_ID,
    createClient: () => ({ send: async (c) => kmsOutput(c) }),
    timers: {
      setTimeout() {
        throw new Error(SECRET_TEXT);
      },
      clearTimeout() {},
    },
  });
  assert.deepEqual(await instance.sign(await signInput()), {
    ok: false,
    category: "error",
  });
});

test("failure results carry only ok and a fixed category", async () => {
  const { instance } = signer(() => {
    throw sdkError("AccessDeniedException");
  });
  const result = await instance.sign(await signInput());
  assert.deepEqual(Object.keys(result), ["ok", "category"]);
  assert.ok(Object.isFrozen(result));
  assert.equal(JSON.stringify(result).includes("SECRET"), false);
});

test("the signer object is frozen and exposes only sign", () => {
  const { instance } = signer();
  assert.ok(Object.isFrozen(instance));
  assert.deepEqual(Object.keys(instance), ["sign"]);
});

// Registered last: it checks everything above.
test("nothing was logged and no network call happened", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(fetchCalls, 0);
});
