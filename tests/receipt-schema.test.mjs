import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  RECEIPT_ERRORS,
  parseReceiptEnvelopeV1,
  parseReceiptPayloadV1,
  validateReceiptEnvelopeV1,
  validateReceiptPayloadV1,
} from "../lib/schema/receipt.mjs";

// Synthetic metadata only. 43-character values decode to 32 bytes.
const KEY_ID = "S".repeat(42) + "A";
const SALT = "s".repeat(42) + "A";
const IN_HASH = "i".repeat(42) + "A";
const OUT_HASH = "o".repeat(42) + "A";
const PREV_HASH = "p".repeat(42) + "A";
const RECEIPT_HASH = "r".repeat(42) + "A";
const SIGNATURE = "MEUCIQ" + "A".repeat(90); // 96 chars -> 72 bytes

function guestPayload() {
  return {
    schema_version: "1.0",
    receipt_id: "3f2c1b7e-9d4a-4c1e-8b2f-6a5d4c3b2a10",
    issued_at: "2030-01-31T23:59:59.999Z",
    chain_scope: "none",
    sequence: null,
    previous_receipt_hash: null,
    application: {
      name: "Sovereignty Receipt",
      version: "0123456789abcdef0123456789abcdef01234567",
      region: "eu-west-1",
    },
    inference: {
      provider: "amazon-bedrock",
      profile_id: "eu.synthetic-profile-v1",
      model_id: "synthetic.model-v1:0",
      requested_geography: "EU",
      provider_request_id: "00000000-synthetic-request",
    },
    policy: { id: "eu-only-v1", decision: "allow" },
    usage: { input_tokens: 12, output_tokens: 0 },
    content_binding: {
      algorithm: "SHA-256",
      text_encoding: "UTF-8",
      salt: SALT,
      input_hash: IN_HASH,
      output_hash: OUT_HASH,
    },
    signing: { algorithm: "ECDSA_SHA_256", key_id: KEY_ID },
  };
}
const firstUserPayload = () => ({
  ...guestPayload(),
  chain_scope: "user",
  sequence: 1,
  previous_receipt_hash: null,
});
const laterUserPayload = () => ({
  ...guestPayload(),
  chain_scope: "user",
  sequence: 7,
  previous_receipt_hash: PREV_HASH,
});
const envelope = (payload = laterUserPayload()) => ({
  payload,
  receipt_hash: RECEIPT_HASH,
  signature: {
    algorithm: "ECDSA_SHA_256",
    encoding: "DER",
    value: SIGNATURE,
    key_id: KEY_ID,
  },
});

const okPayload = (p) => validateReceiptPayloadV1(p).ok;
const okEnvelope = (e) => validateReceiptEnvelopeV1(e).ok;
const clone = (v) => JSON.parse(JSON.stringify(v));
function withPath(base, path, value, remove = false) {
  const copy = clone(base);
  let node = copy;
  for (const key of path.slice(0, -1)) node = node[key];
  const last = path.at(-1);
  if (remove) delete node[last];
  else node[last] = value;
  return copy;
}

const NESTED = {
  application: ["name", "version", "region"],
  inference: [
    "provider",
    "profile_id",
    "model_id",
    "requested_geography",
    "provider_request_id",
  ],
  policy: ["id", "decision"],
  usage: ["input_tokens", "output_tokens"],
  content_binding: [
    "algorithm",
    "text_encoding",
    "salt",
    "input_hash",
    "output_hash",
  ],
  signing: ["algorithm", "key_id"],
};

test("valid guest, first-user and later-user payloads pass, also from raw JSON", () => {
  for (const make of [guestPayload, firstUserPayload, laterUserPayload]) {
    const payload = make();
    const result = validateReceiptPayloadV1(payload);
    assert.equal(result.ok, true);
    assert.deepEqual(result.value, payload);
    assert.deepEqual(
      parseReceiptPayloadV1(JSON.stringify(payload)).value,
      payload,
    );
    assert.deepEqual(
      parseReceiptPayloadV1(new TextEncoder().encode(JSON.stringify(payload)))
        .value,
      payload,
    );
  }
});

test("each missing field fails at every level", () => {
  for (const key of Object.keys(guestPayload())) {
    assert.equal(
      okPayload(withPath(guestPayload(), [key], 0, true)),
      false,
      key,
    );
  }
  for (const [parent, keys] of Object.entries(NESTED)) {
    for (const key of keys) {
      assert.equal(
        okPayload(withPath(guestPayload(), [parent, key], 0, true)),
        false,
        `${parent}.${key}`,
      );
    }
  }
});

test("each extra field fails at every level, including forbidden content fields", () => {
  const forbidden = [
    "prompt",
    "response",
    "answer",
    "completion",
    "content",
    "email",
    "owner_id",
    "ownerId",
    "user_id",
    "userId",
    "ip",
    "ip_address",
    "client_ip",
    "session",
    "token",
    "password",
    "effective_region",
    "extra",
  ];
  for (const field of forbidden) {
    assert.equal(
      okPayload(withPath(guestPayload(), [field], "synthetic")),
      false,
      field,
    );
    for (const parent of Object.keys(NESTED)) {
      assert.equal(
        okPayload(withPath(guestPayload(), [parent, field], "synthetic")),
        false,
        `${parent}.${field}`,
      );
    }
    assert.equal(
      okEnvelope(withPath(envelope(), [field], "synthetic")),
      false,
      `envelope.${field}`,
    );
    assert.equal(
      okEnvelope(withPath(envelope(), ["signature", field], "synthetic")),
      false,
      `signature.${field}`,
    );
  }
  // A forbidden field is also refused when it comes from raw JSON.
  const raw = JSON.stringify({ ...guestPayload(), prompt: "synthetic" });
  assert.equal(parseReceiptPayloadV1(raw).error, "INVALID_RECEIPT");
});

test("wrong literals fail", () => {
  const cases = [
    [["schema_version"], "1"],
    [["schema_version"], 1],
    [["schema_version"], "2.0"],
    [["chain_scope"], "guest"],
    [["chain_scope"], "USER"],
    [["application", "name"], "sovereignty receipt"],
    [["application", "region"], "eu-central-1"],
    [["inference", "provider"], "bedrock"],
    [["inference", "requested_geography"], "eu"],
    [["policy", "id"], "eu-only-v2"],
    [["policy", "decision"], "deny"],
    [["content_binding", "algorithm"], "sha-256"],
    [["content_binding", "text_encoding"], "utf-8"],
    [["signing", "algorithm"], "ECDSA_SHA_384"],
  ];
  for (const [path, value] of cases) {
    assert.equal(
      okPayload(withPath(guestPayload(), path, value)),
      false,
      path.join("."),
    );
  }
});

test("receipt_id must be a canonical lowercase UUID v4", () => {
  for (const id of [
    "3F2C1B7E-9D4A-4C1E-8B2F-6A5D4C3B2A10",
    "3f2c1b7e-9d4a-1c1e-8b2f-6a5d4c3b2a10",
    "3f2c1b7e-9d4a-4c1e-cb2f-6a5d4c3b2a10",
    "3f2c1b7e9d4a4c1e8b2f6a5d4c3b2a10",
    "{3f2c1b7e-9d4a-4c1e-8b2f-6a5d4c3b2a10}",
    "3f2c1b7e-9d4a-4c1e-8b2f-6a5d4c3b2a1",
    "",
    42,
  ]) {
    assert.equal(
      okPayload(withPath(guestPayload(), ["receipt_id"], id)),
      false,
      String(id),
    );
  }
});

test("issued_at: exact millisecond RFC 3339 UTC with calendar validation", () => {
  assert.equal(
    okPayload(
      withPath(guestPayload(), ["issued_at"], "2028-02-29T00:00:00.000Z"),
    ),
    true,
  );
  assert.equal(
    okPayload(
      withPath(guestPayload(), ["issued_at"], "2000-02-29T12:00:00.000Z"),
    ),
    true,
  );
  for (const ts of [
    "2030-02-29T00:00:00.000Z",
    "1900-02-29T00:00:00.000Z",
    "2030-04-31T00:00:00.000Z",
    "2030-13-01T00:00:00.000Z",
    "2030-00-10T00:00:00.000Z",
    "2030-01-00T00:00:00.000Z",
    "2030-01-01T24:00:00.000Z",
    "2030-01-01T00:60:00.000Z",
    "2030-12-31T23:59:60.000Z",
    "2030-01-01T00:00:00Z",
    "2030-01-01T00:00:00.00Z",
    "2030-01-01T00:00:00.0000Z",
    "2030-01-01T00:00:00.000z",
    "2030-01-01T00:00:00.000+00:00",
    "2030-01-01 00:00:00.000Z",
    "0000-01-01T00:00:00.000Z",
    "2030-1-01T00:00:00.000Z",
    "",
    1893456000000,
  ]) {
    assert.equal(
      okPayload(withPath(guestPayload(), ["issued_at"], ts)),
      false,
      String(ts),
    );
  }
});

test("chain invariants", () => {
  const bad = [
    { chain_scope: "none", sequence: 1, previous_receipt_hash: null },
    { chain_scope: "none", sequence: null, previous_receipt_hash: PREV_HASH },
    { chain_scope: "user", sequence: null, previous_receipt_hash: null },
    { chain_scope: "user", sequence: 0, previous_receipt_hash: null },
    { chain_scope: "user", sequence: -1, previous_receipt_hash: null },
    { chain_scope: "user", sequence: 1, previous_receipt_hash: PREV_HASH },
    { chain_scope: "user", sequence: 2, previous_receipt_hash: null },
    { chain_scope: "user", sequence: 2, previous_receipt_hash: "short" },
    {
      chain_scope: "user",
      sequence: 2,
      previous_receipt_hash: PREV_HASH + "=",
    },
    { chain_scope: "user", sequence: 1.5, previous_receipt_hash: PREV_HASH },
    { chain_scope: "user", sequence: "2", previous_receipt_hash: PREV_HASH },
    {
      chain_scope: "user",
      sequence: Number.MAX_SAFE_INTEGER + 1,
      previous_receipt_hash: PREV_HASH,
    },
    {
      chain_scope: "user",
      sequence: Infinity,
      previous_receipt_hash: PREV_HASH,
    },
    { chain_scope: "user", sequence: 2n, previous_receipt_hash: PREV_HASH },
  ];
  for (const patch of bad) {
    assert.equal(
      okPayload({ ...guestPayload(), ...patch }),
      false,
      JSON.stringify(patch, (_, v) => (typeof v === "bigint" ? "bigint" : v)),
    );
  }
  assert.equal(
    okPayload({
      ...guestPayload(),
      chain_scope: "user",
      sequence: Number.MAX_SAFE_INTEGER,
      previous_receipt_hash: PREV_HASH,
    }),
    true,
  );
  // Raw JSON: unsafe integer and float sequence are refused by the scanner.
  const raw = (seq) =>
    JSON.stringify({ ...laterUserPayload(), sequence: 0 }).replace(
      '"sequence":0',
      `"sequence":${seq}`,
    );
  assert.equal(
    parseReceiptPayloadV1(raw("9007199254740993")).error,
    "INVALID_RECEIPT",
  );
  assert.equal(parseReceiptPayloadV1(raw("2.0")).error, "INVALID_RECEIPT");
  assert.equal(parseReceiptPayloadV1(raw("2e0")).error, "INVALID_RECEIPT");
  assert.equal(parseReceiptPayloadV1(raw("7")).ok, true);
});

test("token counts are non-negative safe integers, never floats, strings or -0", () => {
  for (const value of [
    -1,
    1.5,
    "12",
    -0,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    null,
    true,
    1n,
  ]) {
    for (const field of ["input_tokens", "output_tokens"]) {
      assert.equal(
        okPayload(withPath(guestPayload(), ["usage", field], value)),
        false,
        `${field}=${String(value)}`,
      );
    }
  }
  const negZero = guestPayload();
  negZero.usage.output_tokens = -0;
  assert.equal(okPayload(negZero), false);
  const raw = JSON.stringify(guestPayload()).replace(
    '"output_tokens":0',
    '"output_tokens":-0',
  );
  assert.equal(parseReceiptPayloadV1(raw).error, "INVALID_RECEIPT");
  const rawFloat = JSON.stringify(guestPayload()).replace(
    '"input_tokens":12',
    '"input_tokens":12.0',
  );
  assert.equal(parseReceiptPayloadV1(rawFloat).error, "INVALID_RECEIPT");
  assert.equal(
    okPayload(
      withPath(
        guestPayload(),
        ["usage", "input_tokens"],
        Number.MAX_SAFE_INTEGER,
      ),
    ),
    true,
  );
});

test("application version and inference strings are bounded printable ASCII", () => {
  for (const v of [
    "0123456789ABCDEF0123456789ABCDEF01234567",
    "0123456789abcdef",
    "g".repeat(40),
    "0".repeat(41),
  ]) {
    assert.equal(
      okPayload(withPath(guestPayload(), ["application", "version"], v)),
      false,
      v,
    );
  }
  for (const p of [
    "us.synthetic",
    "global.synthetic",
    "EU.synthetic",
    "eu.",
    "eu",
    "",
    "eu.é",
    "eu.\n",
    "eu." + "x".repeat(254),
  ]) {
    assert.equal(
      okPayload(withPath(guestPayload(), ["inference", "profile_id"], p)),
      false,
      p,
    );
  }
  assert.equal(
    okPayload(
      withPath(
        guestPayload(),
        ["inference", "profile_id"],
        "eu." + "x".repeat(253),
      ),
    ),
    true,
  );
  for (const [field, max] of [
    ["model_id", 256],
    ["provider_request_id", 512],
  ]) {
    assert.equal(
      okPayload(
        withPath(guestPayload(), ["inference", field], "x".repeat(max)),
      ),
      true,
    );
    assert.equal(
      okPayload(
        withPath(guestPayload(), ["inference", field], "x".repeat(max + 1)),
      ),
      false,
    );
    assert.equal(
      okPayload(withPath(guestPayload(), ["inference", field], "")),
      false,
    );
    assert.equal(
      okPayload(withPath(guestPayload(), ["inference", field], "a\u0000b")),
      false,
    );
    assert.equal(
      okPayload(withPath(guestPayload(), ["inference", field], "ü")),
      false,
    );
    assert.equal(
      okPayload(withPath(guestPayload(), ["inference", field], 5)),
      false,
    );
  }
});

test("salt, hashes and key id must be strict 32-byte base64url", () => {
  const bad = [
    "",
    "A".repeat(42),
    "A".repeat(44),
    "A".repeat(42) + "B",
    "A".repeat(42) + "=",
    "A".repeat(41) + "+A",
    "A".repeat(41) + "/A",
    "A".repeat(21) + " " + "A".repeat(21),
    "A".repeat(42) + "\n",
    "A".repeat(41) + "*A",
    42,
    null,
  ];
  for (const path of [
    ["content_binding", "salt"],
    ["content_binding", "input_hash"],
    ["content_binding", "output_hash"],
    ["signing", "key_id"],
  ]) {
    for (const value of bad) {
      assert.equal(
        okPayload(withPath(guestPayload(), path, value)),
        false,
        `${path.join(".")}=${JSON.stringify(value)}`,
      );
    }
  }
});

test("objects that are arrays, null, class instances, or have accessors fail", () => {
  for (const parent of Object.keys(NESTED)) {
    for (const value of [[], null, "x", 1]) {
      assert.equal(
        okPayload(withPath(guestPayload(), [parent], value)),
        false,
        parent,
      );
    }
  }
  assert.equal(okPayload([guestPayload()]), false);
  assert.equal(okPayload(null), false);
  assert.equal(
    okPayload(Object.assign(new (class Receipt {})(), guestPayload())),
    false,
  );
  let invoked = false;
  const sneaky = guestPayload();
  Object.defineProperty(sneaky, "receipt_id", {
    enumerable: true,
    get() {
      invoked = true;
      return "3f2c1b7e-9d4a-4c1e-8b2f-6a5d4c3b2a10";
    },
  });
  assert.equal(okPayload(sneaky), false);
  assert.equal(invoked, false);
  const withSymbol = guestPayload();
  withSymbol[Symbol("x")] = 1;
  assert.equal(okPayload(withSymbol), false);
  const nullProto = Object.assign(Object.create(null), guestPayload());
  assert.equal(okPayload(nullProto), true);
});

test("invalid Unicode in raw receipts is INVALID_UNICODE", () => {
  const raw = JSON.stringify(guestPayload()).replace(
    "synthetic.model-v1:0",
    "synthetic\\ud800",
  );
  assert.equal(parseReceiptPayloadV1(raw).error, "INVALID_UNICODE");
  const rawLone = JSON.stringify(guestPayload()).replace(
    "synthetic.model-v1:0",
    "synthetic\ud800",
  );
  assert.equal(parseReceiptPayloadV1(rawLone).error, "INVALID_UNICODE");
  // A lone surrogate in an in-memory value fails the printable-ASCII rule.
  assert.equal(
    okPayload(withPath(guestPayload(), ["inference", "model_id"], "x\ud800")),
    false,
  );
});

test("the validated payload is isolated from later input mutation", () => {
  const input = laterUserPayload();
  const result = validateReceiptPayloadV1(input);
  assert.equal(result.ok, true);
  input.inference.model_id = "mutated";
  input.usage.output_tokens = 999;
  input.content_binding = null;
  input.extra = "x";
  assert.equal(result.value.inference.model_id, "synthetic.model-v1:0");
  assert.equal(result.value.usage.output_tokens, 0);
  assert.equal(result.value.content_binding.salt, SALT);
  assert.equal("extra" in result.value, false);
  assert.ok(Object.isFrozen(result.value));
  for (const key of Object.keys(NESTED))
    assert.ok(Object.isFrozen(result.value[key]), key);
  assert.throws(() => {
    "use strict";
    result.value.inference.model_id = "x";
  }, TypeError);
  // The caller's object was not modified by validation.
  const untouched = guestPayload();
  const before = JSON.stringify(untouched);
  validateReceiptPayloadV1(untouched);
  assert.equal(JSON.stringify(untouched), before);
  assert.equal(Object.isFrozen(untouched), false);
});

test("valid envelope passes; output is frozen and isolated", () => {
  const input = envelope();
  const result = validateReceiptEnvelopeV1(input);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, input);
  assert.deepEqual(parseReceiptEnvelopeV1(JSON.stringify(input)).value, input);
  input.signature.value = "AA";
  assert.equal(result.value.signature.value, SIGNATURE);
  assert.ok(
    Object.isFrozen(result.value.signature) &&
      Object.isFrozen(result.value.payload),
  );
  assert.equal(okEnvelope(envelope(guestPayload())), true);
});

test("envelope: key ids must match; hash, algorithm and encoding are strict", () => {
  const other = "T".repeat(42) + "A";
  assert.equal(
    okEnvelope(withPath(envelope(), ["signature", "key_id"], other)),
    false,
  );
  assert.equal(
    okEnvelope(withPath(envelope(), ["payload", "signing", "key_id"], other)),
    false,
  );
  for (const h of ["", "r".repeat(43), RECEIPT_HASH + "=", "r".repeat(44), 1]) {
    assert.equal(
      okEnvelope(withPath(envelope(), ["receipt_hash"], h)),
      false,
      String(h),
    );
  }
  for (const a of [
    "ECDSA_SHA_384",
    "ecdsa_sha_256",
    "RSASSA_PSS_SHA_256",
    "",
  ]) {
    assert.equal(
      okEnvelope(withPath(envelope(), ["signature", "algorithm"], a)),
      false,
      a,
    );
  }
  for (const e of ["der", "P1363", "RAW", ""]) {
    assert.equal(
      okEnvelope(withPath(envelope(), ["signature", "encoding"], e)),
      false,
      e,
    );
  }
  assert.equal(
    okEnvelope(
      withPath(envelope(), ["payload"], { ...guestPayload(), extra: 1 }),
    ),
    false,
  );
  assert.equal(okEnvelope(withPath(envelope(), ["payload"], null)), false);
});

test("envelope signature value: 1-80 decoded bytes, at most 128 chars, canonical", () => {
  const sig = (value) =>
    okEnvelope(withPath(envelope(), ["signature", "value"], value));
  assert.equal(sig("AA"), true); // 1 byte
  assert.equal(sig("A".repeat(107)), true); // 80 bytes, the maximum
  assert.equal(sig("A".repeat(106) + "w"), true); // 80 bytes, zero trailing bits
  assert.equal(sig("A".repeat(106) + "x"), false); // non-zero trailing bits
  assert.equal(sig(""), false);
  assert.equal(sig("A"), false);
  assert.equal(sig("AB"), false); // non-zero trailing bits: non-canonical
  assert.equal(sig("AA=="), false);
  assert.equal(sig("A".repeat(108)), false); // 81 bytes
  assert.equal(sig("A".repeat(129)), false);
  assert.equal(sig("MEUC+Q"), false);
  assert.equal(sig("MEUC/Q"), false);
  assert.equal(sig("MEUC IQ"), false);
  assert.equal(sig(7), false);
});

test("duplicate nested signature field is DUPLICATE_KEY", () => {
  const raw = JSON.stringify(envelope()).replace(
    '"encoding":"DER"',
    '"encoding":"DER","encoding":"DER"',
  );
  assert.equal(parseReceiptEnvelopeV1(raw).error, "DUPLICATE_KEY");
  const escaped = JSON.stringify(envelope()).replace(
    '"encoding":"DER"',
    '"encoding":"DER","\\u0065ncoding":"DER"',
  );
  assert.equal(parseReceiptEnvelopeV1(escaped).error, "DUPLICATE_KEY");
  const top = JSON.stringify(guestPayload()).replace(
    '"schema_version":"1.0"',
    '"schema_version":"1.0","schema_version":"1.0"',
  );
  assert.equal(parseReceiptPayloadV1(top).error, "DUPLICATE_KEY");
});

test("robustness: size, depth, key count, key length, malformed", () => {
  assert.equal(
    parseReceiptPayloadV1("[".repeat(10000) + "]".repeat(10000)).error,
    "INVALID_RECEIPT",
  );
  assert.equal(
    parseReceiptPayloadV1(" ".repeat(32 * 1024 + 1)).error,
    "RECEIPT_TOO_LARGE",
  );
  const many =
    "{" + Array.from({ length: 65 }, (_, i) => `"k${i}":0`).join(",") + "}";
  assert.equal(parseReceiptPayloadV1(many).error, "INVALID_RECEIPT");
  assert.equal(
    parseReceiptPayloadV1(`{"${"k".repeat(129)}":0}`).error,
    "INVALID_RECEIPT",
  );
  assert.equal(parseReceiptPayloadV1("{").error, "MALFORMED_JSON");
  assert.equal(parseReceiptPayloadV1("[]").error, "INVALID_RECEIPT");
  assert.equal(
    parseReceiptEnvelopeV1(JSON.stringify({ ...envelope(), payload: [] }))
      .error,
    "INVALID_RECEIPT",
  );
  // The full valid envelope uses 38 keys and depth 3: well inside the limits.
  assert.equal(parseReceiptEnvelopeV1(JSON.stringify(envelope())).ok, true);
});

test("errors are fixed categories, never echo input, and nothing is logged", () => {
  const marker = "synthetic-marker-77ab";
  const original = { ...console };
  let calls = 0;
  for (const m of ["log", "info", "warn", "error", "debug", "trace"])
    console[m] = () => (calls += 1);
  const results = [];
  try {
    results.push(
      validateReceiptPayloadV1({ ...guestPayload(), prompt: marker }),
    );
    results.push(parseReceiptPayloadV1(`{"${marker}":1,"${marker}":2}`));
    results.push(parseReceiptEnvelopeV1(`{"${marker}`));
    results.push(
      validateReceiptEnvelopeV1(
        withPath(envelope(), ["signature", "value"], marker + "="),
      ),
    );
  } finally {
    Object.assign(console, original);
  }
  assert.equal(calls, 0);
  const allowed = new Set(Object.values(RECEIPT_ERRORS));
  for (const r of results) {
    assert.equal(r.ok, false);
    assert.deepEqual(Object.keys(r).sort(), ["error", "ok"]);
    assert.ok(allowed.has(r.error));
    assert.equal(JSON.stringify(r).includes(marker), false);
  }
});

test("schema modules are pure: no I/O, logging, env, eval or framework imports", () => {
  for (const file of [
    "primitives.mjs",
    "strict-json.mjs",
    "inference-request.mjs",
    "receipt.mjs",
  ]) {
    const text = readFileSync(
      new URL(`../lib/schema/${file}`, import.meta.url),
      "utf8",
    );
    const code = text
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(
      /\bconsole\.|process\.|\beval\b|new Function|\bFunction\(|\brequire\(|fetch\(|BigInt/.test(
        code,
      ),
      false,
      file,
    );
    const imports = [...code.matchAll(/from\s+["']([^"']+)["']/g)].map(
      (m) => m[1],
    );
    for (const spec of imports) {
      // The one allowed cross-directory import is the shared, import-free
      // provider request ID validator (Task 7.M M4, receipt schema 2.0).
      if (
        file === "receipt.mjs" &&
        spec === "../inference/provider-request-id.mjs"
      )
        continue;
      assert.match(spec, /^\.\/[a-z-]+\.mjs$/, `${file}: ${spec}`);
    }
  }
  const shared = readFileSync(
    new URL("../lib/inference/provider-request-id.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    shared,
    /\bimport\b|\brequire\(|console\.|process\.|fetch\(/,
  );
});
