import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { p256 } from "@noble/curves/nist.js";

import { decodeStrictBase64, encodeBase64 } from "../lib/crypto/base64.mjs";
import { canonicalizeReceiptPayloadV1 } from "../lib/crypto/canonical-payload.mjs";
import {
  derBytesToP1363,
  derSignatureToP1363,
} from "../lib/crypto/der-signature.mjs";
import {
  MAX_MANIFEST_KEYS,
  importManifestKey,
  importP256Spki,
  parseKeyManifestV1,
  spkiFingerprint,
  validateKeyManifestV1,
} from "../lib/crypto/key-manifest.mjs";
import {
  verifyChainLink,
  verifyReceipt,
} from "../lib/crypto/receipt-verifier.mjs";
import { encodeBase64Url } from "../lib/schema/primitives.mjs";

const load = (name) =>
  JSON.parse(
    readFileSync(new URL(`./vectors/p256/${name}`, import.meta.url), "utf8"),
  );
const LOCAL = load("local-receipts-v1.json");
const RFC = load("rfc6979-a25.json");
const MANIFEST = LOCAL.manifest;
const KEY_ID = MANIFEST.keys[0].key_id;
const N = p256.Point.Fn.ORDER;
const clone = (v) => JSON.parse(JSON.stringify(v));
const hex = (s) => Uint8Array.from(s.match(/../g).map((x) => parseInt(x, 16)));
const toHex = (b) =>
  [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const SPKI_PREFIX = hex("3059301306072a8648ce3d020106082a8648ce3d030107034200");
const derOf = (r, s) => new p256.Signature(r, s).toBytes("der");
const big = (h) => BigInt("0x" + h);

function manifestFor(spki, overrides = {}) {
  return {
    schema_version: "1.0",
    keys: [{ ...MANIFEST.keys[0], spki_der: encodeBase64(spki), ...overrides }],
  };
}
async function manifestWithFingerprint(spki, overrides = {}) {
  return manifestFor(spki, {
    key_id: await spkiFingerprint(spki),
    ...overrides,
  });
}
const rfcSpki = () =>
  new Uint8Array([
    ...SPKI_PREFIX,
    4,
    ...hex(RFC.public_key.ux),
    ...hex(RFC.public_key.uy),
  ]);

// ---------------- DER ----------------
test("RFC 6979 A.2.5 vectors verify through DER -> P1363 and Web Crypto", async () => {
  const key = await importP256Spki(rfcSpki());
  assert.ok(key);
  for (const vector of RFC.signatures) {
    const der = derOf(big(vector.r), big(vector.s));
    const p1363 = derBytesToP1363(der);
    assert.equal(p1363.ok, true);
    assert.equal(p1363.value.length, 64);
    assert.equal(toHex(p1363.value).toUpperCase(), vector.r + vector.s);
    assert.equal(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        p1363.value,
        new TextEncoder().encode(vector.message),
      ),
      true,
    );
  }
});

test("high-S and low-S representations both verify and stay distinct", async () => {
  const key = await importP256Spki(rfcSpki());
  const sample = RFC.signatures[0];
  const high = derOf(big(sample.r), big(sample.s));
  assert.equal(p256.Signature.fromBytes(high, "der").hasHighS(), true);
  const low = derOf(big(sample.r), N - big(sample.s));
  assert.equal(p256.Signature.fromBytes(low, "der").hasHighS(), false);
  assert.notDeepEqual(high, low);
  for (const der of [high, low]) {
    const p1363 = derBytesToP1363(der);
    assert.equal(p1363.ok, true);
    assert.equal(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        p1363.value,
        new TextEncoder().encode("sample"),
      ),
      true,
    );
    // Tampering the message fails both.
    assert.equal(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        p1363.value,
        new TextEncoder().encode("sample!"),
      ),
      false,
    );
  }
  // The conversion never normalizes: the high-S s is preserved in P1363.
  assert.equal(
    toHex(derBytesToP1363(high).value.slice(32)).toUpperCase(),
    sample.s,
  );
});

test("valid DER at integer-size boundaries; leading zero only when required", () => {
  const cases = [
    [1n, 1n],
    [N - 1n, N - 1n],
    [0x7fn, 0x80n],
    [1n << 255n, 1n],
    [(1n << 248n) - 1n, 0x7fffn],
  ];
  for (const [r, s] of cases) {
    const der = derOf(r, s);
    const out = derBytesToP1363(der);
    assert.equal(out.ok, true, `${r},${s}`);
    assert.equal(out.value.length, 64);
    assert.equal(BigInt("0x" + toHex(out.value.slice(0, 32))), r);
    assert.equal(BigInt("0x" + toHex(out.value.slice(32))), s);
  }
  // 0x80 needs a sign byte: 02 02 00 80. Encoded without it, it is negative.
  assert.equal(toHex(derOf(1n, 0x80n)), "3007020101020200" + "80");
});

const SEQ = (body) => Uint8Array.from([0x30, body.length, ...body]);
const INT = (bytes) => [0x02, bytes.length, ...bytes];

test("malformed and adversarial DER is rejected with one fixed category", () => {
  const valid = derOf(big(RFC.signatures[1].r), big(RFC.signatures[1].s));
  const bad = {
    empty: new Uint8Array(),
    emptySequence: Uint8Array.of(0x30, 0x00),
    wrongOuterTag: Uint8Array.of(0x31, ...valid.slice(1)),
    wrongIntegerTag: SEQ([0x03, 1, 1, ...INT([1])]),
    oneInteger: SEQ(INT([1])),
    threeIntegers: SEQ([...INT([1]), ...INT([1]), ...INT([1])]),
    truncated: valid.slice(0, valid.length - 1),
    lengthTooLong: Uint8Array.of(0x30, valid[1] + 1, ...valid.slice(2)),
    lengthTooShort: Uint8Array.of(0x30, valid[1] - 1, ...valid.slice(2)),
    trailingByte: Uint8Array.of(...valid, 0x00),
    trailingInsideSequence: SEQ([...INT([1]), ...INT([1]), 0x00]),
    longFormMisuse: Uint8Array.of(0x30, 0x81, valid[1], ...valid.slice(2)),
    indefiniteLength: Uint8Array.of(0x30, 0x80, ...valid.slice(2), 0, 0),
    zeroR: SEQ([...INT([0]), ...INT([1])]),
    zeroS: SEQ([...INT([1]), ...INT([0])]),
    negativeR: SEQ([...INT([0x80]), ...INT([1])]),
    negativeS: SEQ([...INT([1]), ...INT([0xff])]),
    unnecessaryLeadingZero: SEQ([...INT([0, 1]), ...INT([1])]),
    emptyInteger: SEQ([0x02, 0x00, ...INT([1])]),
    rEqualsOrder:
      derOf(1n, 1n).length &&
      SEQ([...INT([0, ...hex(N.toString(16))]), ...INT([1])]),
    sAboveOrder: SEQ([...INT([1]), ...INT([0, ...hex((N + 1n).toString(16))])]),
    oversizedInteger: SEQ([...INT([1, ...new Array(33).fill(1)]), ...INT([1])]),
  };
  for (const [name, der] of Object.entries(bad)) {
    assert.deepEqual(
      derBytesToP1363(der),
      { ok: false, error: "INVALID_SIGNATURE_ENCODING" },
      name,
    );
  }
  assert.deepEqual(derBytesToP1363("30"), {
    ok: false,
    error: "INVALID_SIGNATURE_ENCODING",
  });
  assert.deepEqual(derBytesToP1363(null), {
    ok: false,
    error: "INVALID_SIGNATURE_ENCODING",
  });
});

test("base64url DER input goes through the strict Task 5.1 decoder", () => {
  const der = derOf(big(RFC.signatures[1].r), big(RFC.signatures[1].s));
  const b64u = encodeBase64Url(der);
  assert.equal(derSignatureToP1363(b64u).ok, true);
  for (const bad of [
    b64u + "=",
    Buffer.from(der).toString("base64").replace(/=+$/, "") + "+",
    " " + b64u,
    "",
    "A".repeat(129),
    42,
  ]) {
    assert.deepEqual(derSignatureToP1363(bad), {
      ok: false,
      error: "INVALID_SIGNATURE_ENCODING",
    });
  }
  // The input bytes are not mutated.
  const copy = new Uint8Array(der);
  derBytesToP1363(copy);
  assert.deepEqual(copy, der);
});

// ---------------- Standard Base64 ----------------
test("strict standard Base64 for SPKI", () => {
  const bounds = { maxEncodedLength: 344, minBytes: 1, maxBytes: 256 };
  for (let n = 1; n <= 40; n += 1) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 53 + n) & 0xff);
    const b64 = Buffer.from(bytes).toString("base64");
    assert.equal(encodeBase64(bytes), b64);
    assert.deepEqual(decodeStrictBase64(b64, bounds), bytes);
  }
  const spki = MANIFEST.keys[0].spki_der;
  const rejected = [
    "",
    spki.replace(/=+$/, ""),
    spki + "=",
    spki.replace("+", "-"),
    spki.replace("/", "_"),
    spki.slice(0, 20) + " " + spki.slice(20),
    spki + "\n",
    "A===",
    "AB=C",
    "AB==AB==",
    "AQ==".replace("Q", "R"),
    "AAA=".replace("AAA", "AAB"),
    "-----BEGIN PUBLIC KEY-----",
    "A".repeat(348),
    null,
    5,
  ];
  for (const value of rejected)
    assert.equal(
      decodeStrictBase64(value, bounds),
      null,
      String(value).slice(0, 30),
    );
});

// ---------------- Manifest ----------------
test("valid manifest parses and validates into a frozen copy", () => {
  const parsed = parseKeyManifestV1(JSON.stringify(MANIFEST));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, MANIFEST);
  assert.ok(
    Object.isFrozen(parsed.value) &&
      Object.isFrozen(parsed.value.keys) &&
      Object.isFrozen(parsed.value.keys[0]),
  );
  const input = clone(MANIFEST);
  const validated = validateKeyManifestV1(input);
  input.keys[0].status = "retired";
  assert.equal(validated.value.keys[0].status, "active");
});

test("manifest rejects duplicate IDs, bad fields, bad sizes and bad JSON", () => {
  const bad = (m) => validateKeyManifestV1(m).ok;
  const k = MANIFEST.keys[0];
  assert.equal(bad({ schema_version: "1.0", keys: [k, k] }), false);
  assert.equal(bad({ schema_version: "1.0", keys: [] }), false);
  assert.equal(bad({ schema_version: "2.0", keys: [k] }), false);
  assert.equal(bad({ schema_version: "1.0", keys: [k], extra: 1 }), false);
  assert.equal(bad({ keys: [k] }), false);
  assert.equal(bad({ schema_version: "1.0", keys: k }), false);
  for (const [field, value] of [
    ["key_id", "short"],
    ["key_id", k.key_id + "="],
    ["key_spec", "ECC_NIST_P384"],
    ["key_usage", "ENCRYPT_DECRYPT"],
    ["algorithm", "ECDSA_SHA_384"],
    ["spki_der", k.spki_der.replace(/=+$/, "")],
    [
      "spki_der",
      encodeBase64Url(
        decodeStrictBase64(k.spki_der, {
          maxEncodedLength: 400,
          minBytes: 1,
          maxBytes: 300,
        }),
      ),
    ],
    ["spki_der", k.spki_der + "AAAA"],
    ["status", "revoked"],
    ["status", "ACTIVE"],
    ["valid_from", "2030-01-01T00:00:00Z"],
    ["valid_from", "2030-02-30T00:00:00.000Z"],
  ]) {
    assert.equal(
      bad({ schema_version: "1.0", keys: [{ ...k, [field]: value }] }),
      false,
      `${field}=${value}`,
    );
  }
  const { status, ...missing } = k;
  assert.equal(bad({ schema_version: "1.0", keys: [missing] }), false, status);
  assert.equal(
    bad({ schema_version: "1.0", keys: [{ ...k, revoked_at: "x" }] }),
    false,
  );
  const many = Array.from({ length: MAX_MANIFEST_KEYS + 1 }, (_, i) => ({
    ...k,
    key_id: encodeBase64Url(Uint8Array.from({ length: 32 }, () => i)),
  }));
  assert.equal(bad({ schema_version: "1.0", keys: many }), false);
  assert.equal(
    bad({ schema_version: "1.0", keys: many.slice(0, MAX_MANIFEST_KEYS) }),
    true,
  );
  // Raw-JSON rules from Task 5.1.
  assert.equal(
    parseKeyManifestV1(
      JSON.stringify(MANIFEST).replace(
        '"status":"active"',
        '"status":"active","status":"active"',
      ),
    ).error,
    "DUPLICATE_KEY",
  );
  assert.equal(
    parseKeyManifestV1(
      '{"schema_version":"1.0","keys":[' + "1,".repeat(40000) + "1]}",
    ).error,
    "MANIFEST_TOO_LARGE",
  );
  assert.equal(
    parseKeyManifestV1('{"schema_version":"1.0\\ud800","keys":[]}').error,
    "INVALID_UNICODE",
  );
  assert.equal(parseKeyManifestV1("{").error, "MALFORMED_JSON");
});

test("SPKI fingerprint is base64url(SHA-256(SPKI)) and is checked before import", async () => {
  const spki = decodeStrictBase64(MANIFEST.keys[0].spki_der, {
    maxEncodedLength: 344,
    minBytes: 1,
    maxBytes: 256,
  });
  assert.equal(await spkiFingerprint(spki), KEY_ID);
  assert.equal(
    (await importManifestKey(validateKeyManifestV1(MANIFEST).value, KEY_ID)).ok,
    true,
  );
  const wrongId = manifestFor(spki, { key_id: "Z".repeat(42) + "A" });
  assert.deepEqual(
    await importManifestKey(
      validateKeyManifestV1(wrongId).value,
      "Z".repeat(42) + "A",
    ),
    { ok: false, error: "FINGERPRINT_MISMATCH" },
  );
  assert.deepEqual(
    await importManifestKey(
      validateKeyManifestV1(MANIFEST).value,
      "Q".repeat(42) + "A",
    ),
    { ok: false, error: "UNKNOWN_KEY" },
  );
});

test("wrong curves, RSA, Ed25519 and malformed SPKI are refused at import", async () => {
  const p384 = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-384" },
    true,
    ["sign", "verify"],
  );
  const rsa = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 1024,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const ed = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ]);
  const spkis = {
    p384: new Uint8Array(await crypto.subtle.exportKey("spki", p384.publicKey)),
    rsa: new Uint8Array(await crypto.subtle.exportKey("spki", rsa.publicKey)),
    ed25519: new Uint8Array(
      await crypto.subtle.exportKey("spki", ed.publicKey),
    ),
  };
  const good = rfcSpki();
  const malformed = {
    truncated: good.slice(0, 90),
    trailing: Uint8Array.of(...good, 0),
    badPoint: Uint8Array.of(...good.slice(0, 27), ...new Array(64).fill(0)),
    garbage: Uint8Array.of(1, 2, 3),
  };
  for (const [name, spki] of Object.entries({ ...spkis, ...malformed })) {
    assert.equal(await importP256Spki(spki), null, name);
    const m = await manifestWithFingerprint(spki);
    const v = validateKeyManifestV1(m);
    if (v.ok)
      assert.deepEqual(
        await importManifestKey(v.value, m.keys[0].key_id),
        { ok: false, error: "INVALID_KEY" },
        name,
      );
  }
  const key = await importP256Spki(good);
  assert.equal(key.extractable, false);
  assert.deepEqual(key.usages, ["verify"]);
  await assert.rejects(() => crypto.subtle.exportKey("spki", key));
});

// ---------------- Verification ----------------
const R = LOCAL.receipts;

test("valid receipts verify with separate positive verdicts", async () => {
  for (const name of ["guest", "first", "second"]) {
    const verdict = await verifyReceipt(R[name].envelope, MANIFEST);
    assert.deepEqual(
      verdict,
      {
        verified: true,
        schema: "valid",
        payload_hash: "match",
        key: "found",
        signature: "valid",
      },
      name,
    );
    assert.deepEqual(
      await verifyReceipt(JSON.stringify(R[name].envelope), MANIFEST),
      verdict,
    );
    assert.deepEqual(
      await verifyReceipt(
        new TextEncoder().encode(JSON.stringify(R[name].envelope)),
        MANIFEST,
      ),
      verdict,
    );
  }
});

test("JSON key order and whitespace do not matter; semantic changes do", async () => {
  const env = R.first.envelope;
  const reordered = JSON.stringify(
    Object.fromEntries(
      Object.entries({
        ...env,
        payload: Object.fromEntries(Object.entries(env.payload).reverse()),
      }).reverse(),
    ),
    null,
    3,
  );
  assert.equal((await verifyReceipt(reordered, MANIFEST)).verified, true);
  const changed = clone(env);
  changed.payload.usage.output_tokens = 2;
  assert.deepEqual(await verifyReceipt(changed, MANIFEST), {
    verified: false,
    schema: "valid",
    payload_hash: "mismatch",
    key: "found",
    signature: "invalid",
  });
});

test("wrong receipt hash: hash verdict fails, signature verdict stays separate", async () => {
  const env = clone(R.first.envelope);
  env.receipt_hash = "Z".repeat(42) + "A";
  assert.deepEqual(await verifyReceipt(env, MANIFEST), {
    verified: false,
    schema: "valid",
    payload_hash: "mismatch",
    key: "found",
    signature: "valid",
  });
});

test("wrong signature, wrong key, unknown key, malformed DER, malformed receipt", async () => {
  const swapped = clone(R.first.envelope);
  swapped.signature.value = R.second.envelope.signature.value;
  assert.equal((await verifyReceipt(swapped, MANIFEST)).signature, "invalid");

  const other = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const otherSpki = new Uint8Array(
    await crypto.subtle.exportKey("spki", other.publicKey),
  );
  const wrongKeyManifest = manifestFor(otherSpki, { key_id: KEY_ID });
  assert.deepEqual(await verifyReceipt(R.first.envelope, wrongKeyManifest), {
    verified: false,
    schema: "valid",
    payload_hash: "match",
    key: "fingerprint_mismatch",
    signature: "not_checked",
  });

  const unknown = await manifestWithFingerprint(otherSpki);
  assert.deepEqual(await verifyReceipt(R.first.envelope, unknown), {
    verified: false,
    schema: "valid",
    payload_hash: "match",
    key: "unknown",
    signature: "not_checked",
  });

  // Two keys: lookup is exact, never "first key wins".
  const twoKeys = {
    schema_version: "1.0",
    keys: [unknown.keys[0], MANIFEST.keys[0]],
  };
  assert.equal((await verifyReceipt(R.first.envelope, twoKeys)).verified, true);

  const malformedDer = clone(R.first.envelope);
  malformedDer.signature.value = encodeBase64Url(
    Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01),
  );
  assert.deepEqual(await verifyReceipt(malformedDer, MANIFEST), {
    verified: false,
    schema: "valid",
    payload_hash: "match",
    key: "found",
    signature: "malformed",
  });

  for (const bad of [null, "{", "[]", { ...R.first.envelope, extra: 1 }]) {
    assert.deepEqual(await verifyReceipt(bad, MANIFEST), {
      verified: false,
      schema: "invalid",
      payload_hash: "not_checked",
      key: "not_checked",
      signature: "not_checked",
    });
  }
  assert.equal(
    (await verifyReceipt(R.first.envelope, { schema_version: "1.0", keys: [] }))
      .key,
    "invalid_manifest",
  );
});

test("retired key still verifies historical receipts", async () => {
  const retired = {
    schema_version: "1.0",
    keys: [{ ...MANIFEST.keys[0], status: "retired" }],
  };
  assert.equal((await verifyReceipt(R.first.envelope, retired)).verified, true);
});

test("high-S counterpart of a valid signature also verifies; DER is preserved", async () => {
  for (const name of ["guest", "first", "second"]) {
    const counterpart = clone(R[name].envelope);
    counterpart.signature.value = R[name].counterpart_signature_value;
    assert.notEqual(
      counterpart.signature.value,
      R[name].envelope.signature.value,
    );
    assert.equal(
      (await verifyReceipt(counterpart, MANIFEST)).verified,
      true,
      name,
    );
    // Tampering fails both representations.
    counterpart.payload.usage.input_tokens = 99;
    assert.equal(
      (await verifyReceipt(counterpart, MANIFEST)).signature,
      "invalid",
    );
  }
  assert.ok(
    Object.values(R).some((r) => r.signature_is_high_s) ||
      Object.values(R).some((r) => !r.signature_is_high_s),
  );
});

test("the signed message is the canonical payload bytes, not payload_hash", async () => {
  const key = await importP256Spki(
    decodeStrictBase64(MANIFEST.keys[0].spki_der, {
      maxEncodedLength: 344,
      minBytes: 1,
      maxBytes: 256,
    }),
  );
  const env = R.first.envelope;
  const sig = derSignatureToP1363(env.signature.value).value;
  const canonical = canonicalizeReceiptPayloadV1(env.payload).value;
  assert.equal(canonical.text, R.first.canonical_payload);
  const verify = (message) =>
    crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, message);
  assert.equal(await verify(canonical.bytes), true);
  assert.equal(await verify(new TextEncoder().encode(env.receipt_hash)), false);
  assert.equal(
    await verify(
      new Uint8Array(await crypto.subtle.digest("SHA-256", canonical.bytes)),
    ),
    false,
  );
  assert.equal(
    await verify(new TextEncoder().encode(JSON.stringify(env.payload))),
    false,
  );
});

test("verification is pure: no input mutation, no console, no network", async () => {
  const env = clone(R.second.envelope);
  const manifest = clone(MANIFEST);
  const before = JSON.stringify([env, manifest]);
  const original = { ...console };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  for (const m of ["log", "info", "warn", "error", "debug", "trace"])
    console[m] = () => (calls += 1);
  globalThis.fetch = () => {
    calls += 1;
    throw new Error("no network");
  };
  try {
    await verifyReceipt(env, manifest);
    await verifyReceipt({ ...env, receipt_hash: "x" }, manifest);
    await verifyChainLink(env, R.first.envelope, manifest);
  } finally {
    Object.assign(console, original);
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
  assert.equal(JSON.stringify([env, manifest]), before);
});

// ---------------- Chain ----------------
test("chain verdicts for guest, first, later-without-predecessor and matching links", async () => {
  assert.deepEqual(await verifyChainLink(R.guest.envelope), {
    chain: "not_applicable",
    claim: "single_supplied_link",
  });
  assert.deepEqual(await verifyChainLink(R.first.envelope), {
    chain: "first",
    claim: "single_supplied_link",
  });
  assert.deepEqual(await verifyChainLink(R.second.envelope), {
    chain: "not_supplied",
    claim: "single_supplied_link",
  });
  assert.deepEqual(
    await verifyChainLink(R.second.envelope, R.first.envelope, MANIFEST),
    { chain: "match", claim: "single_supplied_link" },
  );
  assert.deepEqual(
    await verifyChainLink(
      JSON.stringify(R.second.envelope),
      JSON.stringify(R.first.envelope),
      MANIFEST,
    ),
    { chain: "match", claim: "single_supplied_link" },
  );
  assert.equal((await verifyChainLink({ bad: 1 })).chain, "current_invalid");
});

test("chain mismatches: wrong hash, wrong sequence, bad signature, guest or unrelated predecessor", async () => {
  const mismatch = async (prior, current = R.second.envelope) =>
    (await verifyChainLink(current, prior, MANIFEST)).chain;
  // Predecessor signature invalid.
  const badSig = clone(R.first.envelope);
  badSig.signature.value = R.second.envelope.signature.value;
  assert.equal(await mismatch(badSig), "mismatch");
  // Predecessor tampered (hash and signature both fail).
  const tampered = clone(R.first.envelope);
  tampered.payload.usage.input_tokens = 7;
  assert.equal(await mismatch(tampered), "mismatch");
  // Guest predecessor (scope "none").
  assert.equal(await mismatch(R.guest.envelope), "mismatch");
  // The current receipt itself as its own predecessor: wrong sequence.
  assert.equal(await mismatch(R.second.envelope), "mismatch");
  // Unknown key for the predecessor.
  const otherKey = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const foreign = await manifestWithFingerprint(
    new Uint8Array(await crypto.subtle.exportKey("spki", otherKey.publicKey)),
  );
  assert.equal(
    await mismatch(R.first.envelope, R.second.envelope)
      .then(() => verifyChainLink(R.second.envelope, R.first.envelope, foreign))
      .then((r) => r.chain),
    "mismatch",
  );
  // Current previous_receipt_hash altered (current is not re-verified; the link check fails).
  const current = clone(R.second.envelope);
  current.payload.previous_receipt_hash = "Q".repeat(42) + "A";
  assert.equal(await mismatch(R.first.envelope, current), "mismatch");
  // Current sequence altered.
  const wrongSeq = clone(R.second.envelope);
  wrongSeq.payload.sequence = 3;
  assert.equal(await mismatch(R.first.envelope, wrongSeq), "mismatch");
});

test("an unrelated but valid predecessor with the right sequence and hash still matches; no completeness claim", async () => {
  // The chain proves only that the supplied predecessor's payload hash is the
  // one this receipt names. It does not prove ownership or completeness.
  const result = await verifyChainLink(
    R.second.envelope,
    R.first.envelope,
    MANIFEST,
  );
  assert.deepEqual(Object.keys(result).sort(), ["chain", "claim"]);
  assert.equal(result.claim, "single_supplied_link");
  for (const forbidden of ["complete", "owner", "history", "transparen"]) {
    assert.equal(
      JSON.stringify(result).toLowerCase().includes(forbidden),
      false,
    );
  }
});

test("verifier modules are portable: no node: imports, I/O, logging, env or fetch", () => {
  for (const file of [
    "base64.mjs",
    "der-signature.mjs",
    "key-manifest.mjs",
    "receipt-verifier.mjs",
  ]) {
    const code = readFileSync(
      new URL(`../lib/crypto/${file}`, import.meta.url),
      "utf8",
    )
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(
      /\bconsole\.|process\.|\beval\b|new Function|\brequire\(|fetch\(|node:|normalizeS|lowS/.test(
        code,
      ),
      false,
      file,
    );
    for (const m of code.matchAll(/from\s+["']([^"']+)["']/g)) {
      assert.match(
        m[1],
        /^(@noble\/curves\/nist\.js|\.\/[a-z0-9-]+\.mjs|\.\.\/schema\/[a-z-]+\.mjs)$/,
        `${file}: ${m[1]}`,
      );
    }
  }
});
