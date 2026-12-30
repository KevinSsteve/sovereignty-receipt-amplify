import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import canonicalize from "canonicalize";

import {
  CANONICAL_ERRORS,
  MAX_CANONICAL_PAYLOAD_BYTES,
  canonicalizeReceiptPayloadV1,
  canonicalizeWithinLimit,
  computePayloadHash,
  payloadHashFromCanonicalBytes,
  prepareUnsignedReceipt,
} from "../lib/crypto/canonical-payload.mjs";
import {
  createContentBinding,
  domainPrefix,
  hashBoundText,
  secureRandomBytes,
  verifyContentBinding,
} from "../lib/crypto/content-binding.mjs";
import {
  bytesEqualConstantTime,
  encodeUtf8Exact,
  sha256Base64Url,
} from "../lib/crypto/sha256.mjs";
import { parseReceiptPayloadV1 } from "../lib/schema/receipt.mjs";
import { parseStrictJson } from "../lib/schema/strict-json.mjs";

// ---- Independent vectors (Python hashlib / json.dumps(sort_keys), synthetic data) ----
const SALT = Uint8Array.from({ length: 32 }, (_, i) => i);
const SALT_B64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const PROMPT = "Synthetic prompt: line one\nline two\r\n  indented 👋 é";
const RESPONSE = "Synthetic response.\n";
const IN_HASH = "SNDJs6NWzomvQmAfW6LsOQpk3aL5Y5FH1YAhpXCm7AM";
const OUT_HASH = "d4Og6RqOp45oLzEtwqv3STpFcbKD1_VauWy6Wv9Us9c";
const SAME_TEXT_IN = "QH85HzlY5-pmmLXCfWwEvJJI0h5_0oPJngRlvKkfxqQ";
const SAME_TEXT_OUT = "u805tTuRgHMQJUaUHoNYgPfA8FS-qIx7xGylIwhzysQ";
const PAYLOAD_HASH = "6uWeaiIkcb1UvINI3fZqBSyzJbJW2l1xfobkyDRs3UA";
const fixedRandom = () => new Uint8Array(SALT);

function payload(overrides = {}) {
  return {
    schema_version: "1.0",
    receipt_id: "3f2c1b7e-9d4a-4c1e-8b2f-6a5d4c3b2a10",
    issued_at: "2030-01-31T23:59:59.999Z",
    chain_scope: "user",
    sequence: 2,
    previous_receipt_hash: "p".repeat(42) + "A",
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
    usage: { input_tokens: 12, output_tokens: 34 },
    content_binding: {
      algorithm: "SHA-256",
      text_encoding: "UTF-8",
      salt: SALT_B64,
      input_hash: IN_HASH,
      output_hash: OUT_HASH,
    },
    signing: { algorithm: "ECDSA_SHA_256", key_id: "S".repeat(42) + "A" },
    ...overrides,
  };
}
const EXPECTED_CANONICAL =
  '{"application":{"name":"Sovereignty Receipt","region":"eu-west-1","version":"0123456789abcdef0123456789abcdef01234567"},"chain_scope":"user","content_binding":{"algorithm":"SHA-256","input_hash":"SNDJs6NWzomvQmAfW6LsOQpk3aL5Y5FH1YAhpXCm7AM","output_hash":"d4Og6RqOp45oLzEtwqv3STpFcbKD1_VauWy6Wv9Us9c","salt":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8","text_encoding":"UTF-8"},"inference":{"model_id":"synthetic.model-v1:0","profile_id":"eu.synthetic-profile-v1","provider":"amazon-bedrock","provider_request_id":"00000000-synthetic-request","requested_geography":"EU"},"issued_at":"2030-01-31T23:59:59.999Z","policy":{"decision":"allow","id":"eu-only-v1"},"previous_receipt_hash":"ppppppppppppppppppppppppppppppppppppppppppA","receipt_id":"3f2c1b7e-9d4a-4c1e-8b2f-6a5d4c3b2a10","schema_version":"1.0","sequence":2,"signing":{"algorithm":"ECDSA_SHA_256","key_id":"SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSA"},"usage":{"input_tokens":12,"output_tokens":34}}';

const PERMISSIVE = {
  maxBytes: 32768,
  maxDepth: 8,
  maxKeys: 64,
  maxKeyScalars: 128,
  integersOnly: false,
};

// ---- RFC 8785 official vectors ----
test("RFC 8785 reference vectors: exact canonical bytes", () => {
  const dir = new URL("./vectors/jcs/", import.meta.url);
  const names = readdirSync(new URL("input/", dir)).filter((n) =>
    n.endsWith(".json"),
  );
  assert.deepEqual(names.sort(), [
    "arrays.json",
    "french.json",
    "structures.json",
    "unicode.json",
    "values.json",
    "weird.json",
  ]);
  for (const name of names) {
    const input = readFileSync(new URL(`input/${name}`, dir), "utf8");
    const hex = readFileSync(
      new URL(`outhex/${name.replace(".json", ".txt")}`, dir),
      "utf8",
    );
    const expected = Uint8Array.from(
      hex
        .trim()
        .split(/\s+/)
        .map((h) => parseInt(h, 16)),
    );
    // Through the package directly, and through our strict scanner first.
    const viaNative = new TextEncoder().encode(canonicalize(JSON.parse(input)));
    assert.deepEqual(viaNative, expected, name);
    const strict = parseStrictJson(input, PERMISSIVE);
    assert.equal(strict.ok, true, name);
    assert.deepEqual(
      new TextEncoder().encode(canonicalize(strict.value)),
      expected,
      name,
    );
  }
});

test("RFC 8785 number serialization vectors (ECMAScript Number-to-String)", () => {
  // hex IEEE-754 -> expected, from the reference repository's es6 number test data.
  const vectors = [
    ["0000000000000000", "0"],
    ["8000000000000000", "0"],
    ["0000000000000001", "5e-324"],
    ["8000000000000001", "-5e-324"],
    ["7fefffffffffffff", "1.7976931348623157e+308"],
    ["ffefffffffffffff", "-1.7976931348623157e+308"],
    ["4340000000000000", "9007199254740992"],
    ["c340000000000000", "-9007199254740992"],
    ["4430000000000000", "295147905179352830000"],
    ["44b52d02c7e14af5", "9.999999999999997e+22"],
    ["44b52d02c7e14af6", "1e+23"],
    ["44b52d02c7e14af7", "1.0000000000000001e+23"],
    ["444b1ae4d6e2ef4e", "999999999999999700000"],
    ["444b1ae4d6e2ef4f", "999999999999999900000"],
    ["444b1ae4d6e2ef50", "1e+21"],
    ["3eb0c6f7a0b5ed8c", "9.999999999999997e-7"],
    ["3eb0c6f7a0b5ed8d", "0.000001"],
    ["41b3de4355555553", "333333333.3333332"],
    ["41b3de4355555554", "333333333.33333325"],
    ["41b3de4355555555", "333333333.3333333"],
    ["41b3de4355555556", "333333333.3333334"],
    ["41b3de4355555557", "333333333.33333343"],
    ["becbf647612f3696", "-0.0000033333333333333333"],
    ["43143ff3c1cb0959", "1424953923781206.2"],
  ];
  for (const [hex, expected] of vectors) {
    const view = new DataView(new ArrayBuffer(8));
    view.setBigUint64(0, BigInt("0x" + hex));
    assert.equal(canonicalize(view.getFloat64(0)), expected, hex);
  }
  // Non-finite numbers and lone surrogates are refused by the package itself.
  assert.throws(() => canonicalize(NaN));
  assert.throws(() => canonicalize(Infinity));
  assert.throws(() => canonicalize("\ud800"));
});

// ---- Canonicalization behavior ----
test("object keys are ordered, nested too; arrays keep their order", () => {
  assert.equal(
    canonicalize({ b: 1, a: { d: [3, 1, 2], c: null } }),
    '{"a":{"c":null,"d":[3,1,2]},"b":1}',
  );
  // UTF-16 code-unit order, not code-point or locale order.
  assert.equal(
    canonicalize({ "\u{1f600}": 1, "\uffff": 2, a: 3 }),
    '{"a":3,"\u{1f600}":1,"\uffff":2}',
  );
});

test("whitespace and insertion order never change the canonical payload", () => {
  const a = canonicalizeReceiptPayloadV1(payload());
  const shuffled = Object.fromEntries(Object.entries(payload()).reverse());
  shuffled.inference = Object.fromEntries(
    Object.entries(shuffled.inference).reverse(),
  );
  const b = canonicalizeReceiptPayloadV1(shuffled);
  const spaced = parseReceiptPayloadV1(
    JSON.stringify(payload(), null, 4).replace(/\n/g, "\r\n\t"),
  );
  assert.equal(spaced.ok, true);
  const c = canonicalizeReceiptPayloadV1(spaced.value);
  assert.equal(a.value.text, EXPECTED_CANONICAL);
  assert.equal(b.value.text, EXPECTED_CANONICAL);
  assert.equal(c.value.text, EXPECTED_CANONICAL);
  assert.deepEqual(a.value.bytes, new TextEncoder().encode(EXPECTED_CANONICAL));
});

test("Unicode is not normalized; escaped and literal scalars are identical", () => {
  const nfc = parseStrictJson('{"k":"\u00e9"}', PERMISSIVE).value;
  const nfd = parseStrictJson('{"k":"e\u0301"}', PERMISSIVE).value;
  assert.notEqual(canonicalize(nfc), canonicalize(nfd));
  const literal = parseStrictJson('{"k":"é😀"}', PERMISSIVE).value;
  const escaped = parseStrictJson(
    '{"k":"\\u00e9\\ud83d\\ude00"}',
    PERMISSIVE,
  ).value;
  assert.equal(canonicalize(literal), canonicalize(escaped));
  assert.equal(canonicalize(literal), '{"k":"é😀"}');
});

test("approved integer boundaries canonicalize exactly", () => {
  const max = canonicalizeReceiptPayloadV1(
    payload({
      sequence: Number.MAX_SAFE_INTEGER,
      usage: { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 0 },
    }),
  );
  assert.equal(max.ok, true);
  assert.ok(max.value.text.includes('"sequence":9007199254740991'));
  assert.ok(
    max.value.text.includes(
      '"input_tokens":9007199254740991,"output_tokens":0',
    ),
  );
});

test("values outside the v1 contract are refused before canonicalization", () => {
  for (const bad of [
    payload({ sequence: 1.5 }),
    payload({ sequence: 2 ** 53 }),
    payload({ usage: { input_tokens: -0, output_tokens: 0 } }),
    payload({ usage: { input_tokens: 1n, output_tokens: 0 } }),
    payload({ extra: "x" }),
    { ...payload(), toJSON: () => ({}) },
    null,
    "x",
  ]) {
    assert.deepEqual(canonicalizeReceiptPayloadV1(bad), {
      ok: false,
      error: CANONICAL_ERRORS.INVALID_PAYLOAD,
    });
  }
  // A toJSON on the input cannot change the canonical result (the validated copy is canonicalized).
  const sneaky = payload();
  Object.defineProperty(sneaky, "toJSON", {
    value: () => ({}),
    enumerable: false,
  });
  assert.equal(canonicalizeReceiptPayloadV1(sneaky).ok, false);
});

test("canonical byte limit: exactly 4,096 accepted, 4,097 rejected", () => {
  assert.equal(MAX_CANONICAL_PAYLOAD_BYTES, 4096);
  const overhead = canonicalize({ k: "" }).length; // {"k":""} = 8 bytes
  const at = canonicalizeWithinLimit({ k: "a".repeat(4096 - overhead) });
  assert.equal(at.ok, true);
  assert.equal(at.value.bytes.length, 4096);
  const over = canonicalizeWithinLimit({ k: "a".repeat(4097 - overhead) });
  assert.deepEqual(over, { ok: false, error: "CANONICAL_PAYLOAD_TOO_LARGE" });
  // Bytes, not characters: 2-byte scalars.
  const multi = canonicalizeWithinLimit({
    k: "é".repeat((4096 - overhead) / 2),
  });
  assert.equal(multi.value.bytes.length, 4096);
  assert.equal(
    canonicalizeWithinLimit({ k: "é".repeat((4096 - overhead) / 2) + "a" }).ok,
    false,
  );
  // The largest valid v1 payload stays far below the KMS limit.
  const largest = canonicalizeReceiptPayloadV1(
    payload({
      sequence: Number.MAX_SAFE_INTEGER,
      inference: {
        provider: "amazon-bedrock",
        profile_id: "eu." + "x".repeat(253),
        model_id: "x".repeat(256),
        requested_geography: "EU",
        provider_request_id: "x".repeat(512),
      },
      usage: {
        input_tokens: Number.MAX_SAFE_INTEGER,
        output_tokens: Number.MAX_SAFE_INTEGER,
      },
    }),
  );
  assert.equal(largest.ok, true);
  assert.ok(largest.value.bytes.length < MAX_CANONICAL_PAYLOAD_BYTES);
});

test("canonicalization never mutates the input", () => {
  const input = payload();
  const before = JSON.stringify(input);
  canonicalizeReceiptPayloadV1(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(Object.isFrozen(input), false);
});

// ---- SHA-256 ----
test("SHA-256 helper: known vectors, strict base64url output", async () => {
  assert.equal(
    await sha256Base64Url(new Uint8Array()),
    "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
  );
  assert.equal(
    await sha256Base64Url(new TextEncoder().encode("abc")),
    "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
  );
  await assert.rejects(() => sha256Base64Url("abc"), TypeError);
  assert.equal(encodeUtf8Exact("\ud800"), null);
  assert.equal(encodeUtf8Exact(42), null);
  assert.deepEqual(
    encodeUtf8Exact("a\r\n"),
    Uint8Array.from([0x61, 0x0d, 0x0a]),
  );
});

test("domain prefixes are the exact ASCII labels followed by one NUL", () => {
  const copy = domainPrefix("input");
  copy[0] = 0;
  assert.equal(domainPrefix("input")[0], "s".charCodeAt(0));
  assert.deepEqual(
    [...domainPrefix("input")],
    [...new TextEncoder().encode("sovereignty-receipt:v1:input"), 0],
  );
  assert.deepEqual(
    [...domainPrefix("output")],
    [...new TextEncoder().encode("sovereignty-receipt:v1:output"), 0],
  );
});

// ---- Content binding ----
test("content binding: deterministic known vector", async () => {
  const result = await createContentBinding(
    { prompt: PROMPT, response: RESPONSE },
    { randomBytes: fixedRandom },
  );
  assert.deepEqual(result, {
    ok: true,
    value: {
      algorithm: "SHA-256",
      text_encoding: "UTF-8",
      salt: SALT_B64,
      input_hash: IN_HASH,
      output_hash: OUT_HASH,
    },
  });
  assert.deepEqual(Object.keys(result.value), [
    "algorithm",
    "text_encoding",
    "salt",
    "input_hash",
    "output_hash",
  ]);
  const text = JSON.stringify(result);
  assert.equal(text.includes("Synthetic prompt"), false);
  assert.equal(text.includes("Synthetic response"), false);
});

test("same salt and exact text reproduce; any change is a different hash", async () => {
  const h = async (kind, text) => (await hashBoundText(kind, SALT, text)).value;
  assert.equal(await h("input", PROMPT), IN_HASH);
  assert.equal(await h("input", PROMPT), IN_HASH);
  assert.equal(await h("output", RESPONSE), OUT_HASH);
  const variants = [
    PROMPT.replace("one", "uno"),
    PROMPT + " ",
    " " + PROMPT,
    PROMPT.replace("\r\n", "\n"),
    PROMPT.replace("\n", "\r\n"),
    PROMPT.replace("é", "e\u0301"),
    PROMPT.normalize("NFD"),
  ];
  for (const variant of variants) {
    assert.notEqual(variant, PROMPT);
    assert.notEqual(
      await h("input", variant),
      IN_HASH,
      JSON.stringify(variant),
    );
  }
  // NFC and NFD of the same text differ.
  assert.notEqual(await h("input", "\u00e9"), await h("input", "e\u0301"));
});

test("input and output domains differ for identical text", async () => {
  const input = (await hashBoundText("input", SALT, "identical text")).value;
  const output = (await hashBoundText("output", SALT, "identical text")).value;
  assert.equal(input, SAME_TEXT_IN);
  assert.equal(output, SAME_TEXT_OUT);
  assert.notEqual(input, output);
});

test("salt and text validation", async () => {
  for (const salt of [
    new Uint8Array(31),
    new Uint8Array(33),
    new Uint8Array(0),
    [...SALT],
    "x",
    null,
  ]) {
    assert.deepEqual(await hashBoundText("input", salt, "x"), {
      ok: false,
      error: "INVALID_SALT",
    });
  }
  assert.deepEqual(await hashBoundText("input", SALT, "\ud800"), {
    ok: false,
    error: "INVALID_TEXT",
  });
  assert.deepEqual(await hashBoundText("other", SALT, "x"), {
    ok: false,
    error: "INVALID_TEXT",
  });
  for (const texts of [
    { prompt: "\ud800", response: "" },
    { prompt: "x", response: "\udc00" },
    { prompt: 1, response: "x" },
    {},
    null,
  ]) {
    assert.deepEqual(
      await createContentBinding(texts, { randomBytes: fixedRandom }),
      { ok: false, error: "INVALID_TEXT" },
    );
  }
  for (const bad of [
    () => new Uint8Array(31),
    () => new Uint8Array(33),
    () => [...SALT],
    () => "x".repeat(32),
    () => null,
    () => {
      throw new Error("boom");
    },
  ]) {
    assert.deepEqual(
      await createContentBinding(
        { prompt: "x", response: "y" },
        { randomBytes: bad },
      ),
      { ok: false, error: "RANDOM_SOURCE_FAILED" },
    );
  }
  // Empty response text is allowed (a model may return nothing).
  assert.equal(
    (
      await createContentBinding(
        { prompt: "x", response: "" },
        { randomBytes: fixedRandom },
      )
    ).ok,
    true,
  );
});

test("the salt is copied: a provider cannot change it afterwards", async () => {
  const shared = new Uint8Array(SALT);
  const result = await createContentBinding(
    { prompt: PROMPT, response: RESPONSE },
    { randomBytes: () => shared },
  );
  shared.fill(0xff);
  assert.equal(result.value.salt, SALT_B64);
});

test("production random source: 32 fresh bytes per receipt", async () => {
  assert.equal(secureRandomBytes(32).length, 32);
  const salts = new Set();
  for (let i = 0; i < 64; i += 1) {
    const result = await createContentBinding({
      prompt: "same",
      response: "same",
    });
    assert.equal(result.ok, true);
    salts.add(result.value.salt);
  }
  assert.equal(salts.size, 64);
});

// ---- Payload hash ----
test("payload hash: known vector over exact canonical bytes", async () => {
  const result = await computePayloadHash(payload());
  assert.deepEqual(result, { ok: true, value: PAYLOAD_HASH });
  assert.equal(
    await payloadHashFromCanonicalBytes(
      new TextEncoder().encode(EXPECTED_CANONICAL),
    ),
    PAYLOAD_HASH,
  );
  await assert.rejects(
    () => payloadHashFromCanonicalBytes(EXPECTED_CANONICAL),
    TypeError,
  );
  await assert.rejects(
    () => payloadHashFromCanonicalBytes(payload()),
    TypeError,
  );
});

test("payload hash: key order is irrelevant, any semantic change matters", async () => {
  const reordered = Object.fromEntries(Object.entries(payload()).reverse());
  assert.equal((await computePayloadHash(reordered)).value, PAYLOAD_HASH);
  const changes = [
    payload({ sequence: 3 }),
    payload({ issued_at: "2030-01-31T23:59:59.998Z" }),
    payload({ usage: { input_tokens: 12, output_tokens: 35 } }),
    payload({ previous_receipt_hash: "q".repeat(42) + "A" }),
  ];
  for (const changed of changes) {
    assert.notEqual((await computePayloadHash(changed)).value, PAYLOAD_HASH);
  }
  // JSON.stringify of the object is NOT the canonical form.
  assert.notEqual(
    await sha256Base64Url(new TextEncoder().encode(JSON.stringify(payload()))),
    PAYLOAD_HASH,
  );
});

test("hash chain: predecessor field carries the prior payload hash", async () => {
  const first = payload({ sequence: 1, previous_receipt_hash: null });
  const firstHash = (await computePayloadHash(first)).value;
  const second = payload({ sequence: 2, previous_receipt_hash: firstHash });
  const secondHash = await computePayloadHash(second);
  assert.equal(secondHash.ok, true);
  const parsed = parseReceiptPayloadV1(
    canonicalizeReceiptPayloadV1(second).value.text,
  );
  assert.equal(parsed.value.previous_receipt_hash, firstHash);
  assert.notEqual(secondHash.value, firstHash);
});

test("envelope fields cannot affect the payload hash", async () => {
  const envelope = {
    payload: payload(),
    receipt_hash: "r".repeat(42) + "A",
    signature: {
      algorithm: "ECDSA_SHA_256",
      encoding: "DER",
      value: "AA",
      key_id: "S".repeat(42) + "A",
    },
  };
  assert.equal((await computePayloadHash(envelope)).ok, false);
  const other = {
    ...envelope,
    receipt_hash: "z".repeat(42) + "A",
    signature: { ...envelope.signature, value: "AQ" },
  };
  assert.equal((await computePayloadHash(other.payload)).value, PAYLOAD_HASH);
  assert.equal(
    (await computePayloadHash(envelope.payload)).value,
    PAYLOAD_HASH,
  );
});

// ---- Verification helper ----
const BINDING = Object.freeze({
  algorithm: "SHA-256",
  text_encoding: "UTF-8",
  salt: SALT_B64,
  input_hash: IN_HASH,
  output_hash: OUT_HASH,
});

test("verification helper: independent input and output verdicts", async () => {
  const v = async (supplied) =>
    (await verifyContentBinding(BINDING, supplied)).value;
  assert.deepEqual(await v({ prompt: PROMPT }), {
    input: "match",
    output: "not_supplied",
  });
  assert.deepEqual(await v({ response: RESPONSE }), {
    input: "not_supplied",
    output: "match",
  });
  assert.deepEqual(await v({ prompt: PROMPT, response: RESPONSE }), {
    input: "match",
    output: "match",
  });
  assert.deepEqual(await v({ prompt: PROMPT + " ", response: RESPONSE }), {
    input: "mismatch",
    output: "match",
  });
  assert.deepEqual(await v({ prompt: PROMPT, response: RESPONSE.trimEnd() }), {
    input: "match",
    output: "mismatch",
  });
  assert.deepEqual(await v({}), {
    input: "not_supplied",
    output: "not_supplied",
  });
  assert.deepEqual(await v(), {
    input: "not_supplied",
    output: "not_supplied",
  });
  // Swapping texts across domains does not match.
  assert.deepEqual(await v({ prompt: RESPONSE, response: PROMPT }), {
    input: "mismatch",
    output: "mismatch",
  });
});

test("verification helper: malformed bindings and invalid text are fixed errors", async () => {
  const bad = [
    null,
    [],
    { ...BINDING, extra: 1 },
    { ...BINDING, algorithm: "SHA-512" },
    { ...BINDING, text_encoding: "UTF-16" },
    { ...BINDING, salt: SALT_B64 + "=" },
    { ...BINDING, input_hash: "short" },
    { ...BINDING, output_hash: OUT_HASH.slice(0, 42) + "B" },
  ];
  for (const binding of bad) {
    assert.deepEqual(await verifyContentBinding(binding, { prompt: PROMPT }), {
      ok: false,
      error: "INVALID_CONTENT_BINDING",
    });
  }
  assert.deepEqual(await verifyContentBinding(BINDING, { prompt: "\ud800" }), {
    ok: false,
    error: "INVALID_TEXT",
  });
});

test("verification results never contain supplied text; no network; no console", async () => {
  const marker = "synthetic-marker-91be";
  const original = { ...console };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  for (const m of ["log", "info", "warn", "error", "debug", "trace"])
    console[m] = () => (calls += 1);
  globalThis.fetch = () => {
    calls += 1;
    throw new Error("network not allowed");
  };
  try {
    const results = [
      await verifyContentBinding(BINDING, { prompt: marker, response: marker }),
      await verifyContentBinding(
        { ...BINDING, salt: marker },
        { prompt: marker },
      ),
      await createContentBinding(
        { prompt: marker, response: marker },
        { randomBytes: fixedRandom },
      ),
      await prepareUnsignedReceipt({
        payload: payload(),
        prompt: marker,
        response: marker,
      }),
    ];
    for (const result of results)
      assert.equal(JSON.stringify(result).includes(marker), false);
  } finally {
    Object.assign(console, original);
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});

test("constant-time comparison helper", () => {
  assert.equal(
    bytesEqualConstantTime(Uint8Array.of(1, 2), Uint8Array.of(1, 2)),
    true,
  );
  assert.equal(
    bytesEqualConstantTime(Uint8Array.of(1, 2), Uint8Array.of(1, 3)),
    false,
  );
  assert.equal(
    bytesEqualConstantTime(Uint8Array.of(1), Uint8Array.of(1, 2)),
    false,
  );
  assert.equal(bytesEqualConstantTime([1], Uint8Array.of(1)), false);
});

// ---- Unsigned-receipt preparation boundary ----
test("prepareUnsignedReceipt: binding must match both texts; returns no text or signature", async () => {
  const result = await prepareUnsignedReceipt({
    payload: payload(),
    prompt: PROMPT,
    response: RESPONSE,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.value).sort(), [
    "canonical_payload",
    "canonical_payload_bytes",
    "payload",
    "payload_hash",
  ]);
  assert.equal(result.value.canonical_payload, EXPECTED_CANONICAL);
  assert.equal(result.value.payload_hash, PAYLOAD_HASH);
  const text = JSON.stringify({
    ...result.value,
    canonical_payload_bytes: [...result.value.canonical_payload_bytes],
  });
  assert.equal(text.includes("Synthetic prompt"), false);
  assert.equal(text.includes("Synthetic response"), false);
  assert.equal(
    /"signature"|"value"|"receipt_hash"|"envelope"/.test(text),
    false,
  );

  assert.deepEqual(
    await prepareUnsignedReceipt({
      payload: payload(),
      prompt: PROMPT + "x",
      response: RESPONSE,
    }),
    { ok: false, error: "CONTENT_BINDING_MISMATCH" },
  );
  assert.deepEqual(
    await prepareUnsignedReceipt({
      payload: payload(),
      prompt: PROMPT,
      response: "other",
    }),
    { ok: false, error: "CONTENT_BINDING_MISMATCH" },
  );
  assert.deepEqual(
    await prepareUnsignedReceipt({ payload: payload(), prompt: PROMPT }),
    { ok: false, error: "CONTENT_BINDING_MISMATCH" },
  );
  assert.deepEqual(
    await prepareUnsignedReceipt({
      payload: payload({ extra: 1 }),
      prompt: PROMPT,
      response: RESPONSE,
    }),
    { ok: false, error: "INVALID_PAYLOAD" },
  );
  assert.deepEqual(
    await prepareUnsignedReceipt({
      payload: payload(),
      prompt: "\ud800",
      response: RESPONSE,
    }),
    { ok: false, error: "INVALID_TEXT" },
  );
  assert.deepEqual(await prepareUnsignedReceipt(undefined), {
    ok: false,
    error: "INVALID_PAYLOAD",
  });
});

test("crypto modules are portable: no node: imports, I/O, logging or env", () => {
  for (const file of [
    "sha256.mjs",
    "content-binding.mjs",
    "canonical-payload.mjs",
  ]) {
    const text = readFileSync(
      new URL(`../lib/crypto/${file}`, import.meta.url),
      "utf8",
    );
    const code = text
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(
      /\bconsole\.|process\.|\beval\b|new Function|\brequire\(|fetch\(|\.normalize\(|node:/.test(
        code,
      ),
      false,
      file,
    );
    const imports = [...code.matchAll(/from\s+["']([^"']+)["']/g)].map(
      (m) => m[1],
    );
    for (const spec of imports)
      assert.match(
        spec,
        /^(canonicalize|\.\/[a-z0-9-]+\.mjs|\.\.\/schema\/[a-z-]+\.mjs)$/,
        `${file}: ${spec}`,
      );
  }
});
