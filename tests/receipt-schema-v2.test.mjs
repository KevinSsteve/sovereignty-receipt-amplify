import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  canonicalizeReceiptPayload,
  canonicalizeReceiptPayloadV1,
  canonicalizeReceiptPayloadV2,
  computePayloadHash,
  computeReceiptPayloadHash,
  prepareUnsignedReceipt,
  prepareUnsignedReceiptV2,
} from "../lib/crypto/canonical-payload.mjs";
import { createContentBinding } from "../lib/crypto/content-binding.mjs";
import {
  verifyChainLink,
  verifyReceipt,
} from "../lib/crypto/receipt-verifier.mjs";
import {
  RECEIPT_V2,
  parseReceiptEnvelope,
  parseReceiptEnvelopeV1,
  parseReceiptEnvelopeV2,
  parseReceiptPayload,
  parseReceiptPayloadV1,
  parseReceiptPayloadV2,
  validateReceiptEnvelope,
  validateReceiptEnvelopeV1,
  validateReceiptEnvelopeV2,
  validateReceiptPayload,
  validateReceiptPayloadV1,
  validateReceiptPayloadV2,
} from "../lib/schema/receipt.mjs";

// Receipt schema 2.0 (Task 7.M M4) and its coexistence with 1.0.
// Synthetic, content-free values only.

const read = (path) =>
  readFileSync(new URL(`./${path}`, import.meta.url), "utf8");
const V2 = JSON.parse(read("vectors/p256/local-receipts-v2.json"));
const V1 = JSON.parse(read("vectors/p256/local-receipts-v1.json"));
const KMS = JSON.parse(read("vectors/kms/preview-kms-vector-v1.json"));
const PUBLIC_MANIFEST = JSON.parse(
  readFileSync(new URL("../public/keys/v1.json", import.meta.url), "utf8"),
);
const clone = (value) => JSON.parse(JSON.stringify(value));
const R = V2.receipts;
const HASH = "H".repeat(42) + "A";

const verified = async (envelope, manifest = V2.manifest) =>
  (await verifyReceipt(envelope, manifest)).verified;

test("RECEIPT_V2 pins the approved In-Region values", () => {
  assert.deepEqual(
    { ...RECEIPT_V2 },
    {
      schemaVersion: "2.0",
      provider: "amazon-bedrock",
      routingMode: "in-region",
      sourceRegion: "eu-west-1",
      modelId: "openai.gpt-oss-20b-1:0",
      requestedGeography: "EU",
      policyId: "eu-in-region-v1",
    },
  );
  assert.ok(Object.isFrozen(RECEIPT_V2));
});

test("a valid v2 payload validates into a strict deeply frozen copy", () => {
  const payload = R.first.envelope.payload;
  const result = validateReceiptPayloadV2(payload);
  assert.equal(result.ok, true);
  assert.notEqual(result.value, payload);
  assert.ok(Object.isFrozen(result.value));
  assert.ok(Object.isFrozen(result.value.inference));
  assert.deepEqual(Object.keys(result.value.inference), [
    "provider",
    "routing_mode",
    "source_region",
    "profile_id",
    "model_id",
    "requested_geography",
    "provider_request_id",
  ]);
  assert.equal(result.value.inference.profile_id, null);
  assert.deepEqual(result.value, payload);
  assert.equal(validateReceiptPayload(payload).ok, true, "dispatch accepts v2");
});

test("every v2 inference and policy field is exact", () => {
  const base = R.first.envelope.payload;
  const withInference = (changes) => {
    const p = clone(base);
    Object.assign(p.inference, changes);
    return p;
  };
  const bad = {
    "routing cross-region": withInference({ routing_mode: "cross-region" }),
    "routing missing": (() => {
      const p = clone(base);
      delete p.inference.routing_mode;
      return p;
    })(),
    "other source Region": withInference({ source_region: "eu-central-1" }),
    "profile string": withInference({
      profile_id: "eu.amazon.nova-2-lite-v1:0",
    }),
    "profile empty string": withInference({ profile_id: "" }),
    "profile undefined (missing)": (() => {
      const p = clone(base);
      delete p.inference.profile_id;
      return p;
    })(),
    "other model": withInference({ model_id: "openai.gpt-oss-120b-1:0" }),
    "Mantle model ID": withInference({ model_id: "openai.gpt-oss-20b" }),
    "model ARN": withInference({
      model_id:
        "arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0",
    }),
    "old model": withInference({ model_id: "amazon.nova-2-lite-v1:0" }),
    "geography GLOBAL": withInference({ requested_geography: "GLOBAL" }),
    "provider other": withInference({ provider: "other" }),
    "request ID with space": withInference({
      provider_request_id: "has a space x",
    }),
    "request ID too short": withInference({ provider_request_id: "short" }),
    "request ID leading dash": withInference({
      provider_request_id: "-abcdefgh",
    }),
    "extra inference key": withInference({ inference_region: "eu-west-1" }),
    "old policy id": (() => {
      const p = clone(base);
      p.policy.id = "eu-only-v1";
      return p;
    })(),
    "v1 inference shape under 2.0": (() => {
      const p = clone(base);
      p.inference = clone(V1.receipts.first.envelope.payload.inference);
      return p;
    })(),
  };
  for (const [label, payload] of Object.entries(bad)) {
    assert.equal(validateReceiptPayloadV2(payload).ok, false, label);
    assert.equal(validateReceiptPayload(payload).ok, false, label);
  }
});

test("v1 is unchanged: its validators accept v1 and refuse v2", () => {
  for (const name of ["guest", "first", "second"]) {
    const env = V1.receipts[name].envelope;
    assert.equal(validateReceiptEnvelopeV1(env).ok, true, name);
    assert.equal(validateReceiptEnvelope(env).ok, true, `dispatch ${name}`);
    assert.equal(validateReceiptEnvelopeV2(env).ok, false, `v2-only ${name}`);
  }
  for (const name of ["guest", "first", "second", "crossing_second"]) {
    const env = R[name].envelope;
    assert.equal(validateReceiptEnvelopeV1(env).ok, false, name);
    assert.equal(validateReceiptPayloadV1(env.payload).ok, false, name);
    assert.equal(validateReceiptEnvelopeV2(env).ok, true, name);
  }
  // The real KMS vector is schema 1.0 and stays valid under v1 and dispatch.
  assert.equal(validateReceiptEnvelopeV1(KMS.envelope).ok, true);
  assert.equal(validateReceiptEnvelope(KMS.envelope).ok, true);
  assert.equal(validateReceiptEnvelopeV2(KMS.envelope).ok, false);
});

test("only schema 1.0 and 2.0 exist", () => {
  for (const version of ["3.0", "2", "2.00", "1.1", "", null, 2]) {
    const p = clone(R.first.envelope.payload);
    p.schema_version = version;
    assert.equal(validateReceiptPayload(p).ok, false, String(version));
    const e = clone(R.first.envelope);
    e.payload.schema_version = version;
    assert.equal(validateReceiptEnvelope(e).ok, false, String(version));
  }
  const missing = clone(R.first.envelope.payload);
  delete missing.schema_version;
  assert.equal(validateReceiptPayload(missing).ok, false);
});

test("raw parsing: v2 JSON parses by version; V1 and V2 parsers stay exclusive", () => {
  const text2 = JSON.stringify(R.first.envelope);
  const text1 = JSON.stringify(V1.receipts.first.envelope);
  assert.equal(parseReceiptEnvelope(text2).ok, true);
  assert.equal(parseReceiptEnvelope(text1).ok, true);
  assert.equal(parseReceiptEnvelopeV2(text2).ok, true);
  assert.equal(parseReceiptEnvelopeV2(text1).ok, false);
  assert.equal(parseReceiptEnvelopeV1(text2).ok, false);
  assert.equal(
    parseReceiptEnvelope(text2.replace('"model_id"', '"model_id","model_id"'))
      .ok,
    false,
    "duplicate keys stay refused",
  );
});

test("canonicalization: V2 is exclusive, the dispatcher covers both, V1 is unchanged", async () => {
  const p2 = R.first.envelope.payload;
  const p1 = V1.receipts.first.envelope.payload;
  assert.equal(canonicalizeReceiptPayloadV2(p2).ok, true);
  assert.equal(canonicalizeReceiptPayloadV2(p1).ok, false);
  assert.equal(canonicalizeReceiptPayloadV1(p2).ok, false);
  assert.equal(canonicalizeReceiptPayloadV1(p1).ok, true);
  assert.equal(
    canonicalizeReceiptPayload(p1).value.text,
    V1.receipts.first.canonical_payload,
  );
  assert.equal(
    canonicalizeReceiptPayload(p2).value.text,
    R.first.canonical_payload,
  );
  assert.equal(
    canonicalizeReceiptPayload(KMS.envelope.payload).value.text,
    KMS.canonical_payload,
  );
  assert.equal(
    (await computeReceiptPayloadHash(p2)).value,
    R.first.envelope.receipt_hash,
  );
  assert.equal(
    (await computePayloadHash(p1)).value,
    V1.receipts.first.envelope.receipt_hash,
  );
  assert.equal((await computePayloadHash(p2)).ok, false, "v1 helper unchanged");
  // JCS output is byte-exact: the hash equals SHA-256 of the canonical text.
  assert.equal(
    createHash("sha256").update(R.first.canonical_payload).digest("base64url"),
    R.first.envelope.receipt_hash,
  );
});

test("the largest schema-valid v2 payload stays below the 4,096-byte RAW limit", () => {
  const p = clone(R.first.envelope.payload);
  p.sequence = Number.MAX_SAFE_INTEGER;
  p.previous_receipt_hash = HASH;
  p.usage = {
    input_tokens: Number.MAX_SAFE_INTEGER,
    output_tokens: Number.MAX_SAFE_INTEGER,
  };
  p.inference.provider_request_id = "r".repeat(128);
  const size = canonicalizeReceiptPayloadV2(p).value.bytes.length;
  assert.ok(size < 4096, `largest v2 payload is ${size} bytes`);
});

test("prepareUnsignedReceiptV2 binds the exact texts and refuses v1", async () => {
  const binding = (await createContentBinding({ prompt: "p", response: "r" }))
    .value;
  const p2 = clone(R.first.envelope.payload);
  p2.content_binding = { ...binding };
  const ok = await prepareUnsignedReceiptV2({
    payload: p2,
    prompt: "p",
    response: "r",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.payload.schema_version, "2.0");
  assert.deepEqual(
    await prepareUnsignedReceiptV2({ payload: p2, prompt: "p", response: "x" }),
    { ok: false, error: "CONTENT_BINDING_MISMATCH" },
  );
  const p1 = clone(V1.receipts.first.envelope.payload);
  p1.content_binding = { ...binding };
  assert.deepEqual(
    await prepareUnsignedReceiptV2({ payload: p1, prompt: "p", response: "r" }),
    { ok: false, error: "INVALID_PAYLOAD" },
  );
  // The v1 preparation boundary is unchanged and still accepts v1.
  assert.equal(
    (await prepareUnsignedReceipt({ payload: p1, prompt: "p", response: "r" }))
      .ok,
    true,
  );
  assert.equal(
    (await prepareUnsignedReceipt({ payload: p2, prompt: "p", response: "r" }))
      .ok,
    false,
  );
});

test("the verifier accepts v2 receipts and still verifies every v1 receipt", async () => {
  for (const name of ["guest", "first", "second", "crossing_second"]) {
    assert.deepEqual(
      { ...(await verifyReceipt(R[name].envelope, V2.manifest)) },
      {
        verified: true,
        schema: "valid",
        payload_hash: "match",
        key: "found",
        signature: "valid",
      },
      name,
    );
    assert.equal(
      await verified(JSON.stringify(R[name].envelope)),
      true,
      `${name} text`,
    );
  }
  assert.equal(await verified(R.legacy_first.envelope), true);
  for (const name of ["guest", "first", "second"]) {
    assert.equal(
      await verified(V1.receipts[name].envelope, V1.manifest),
      true,
      name,
    );
  }
  assert.equal(
    await verified(KMS.envelope, PUBLIC_MANIFEST),
    true,
    "real KMS v1 vector",
  );
});

test("v2 tampering fails: a semantic change, a version swap, a profile added", async () => {
  const semantic = clone(R.first.envelope);
  semantic.payload.usage.output_tokens = 2;
  semantic.receipt_hash = (
    await computeReceiptPayloadHash(semantic.payload)
  ).value;
  assert.equal(
    (await verifyReceipt(semantic, V2.manifest)).signature,
    "invalid",
  );

  const profile = clone(R.first.envelope);
  profile.payload.inference.profile_id = "eu.amazon.nova-2-lite-v1:0";
  assert.equal((await verifyReceipt(profile, V2.manifest)).schema, "invalid");

  const downgraded = clone(R.first.envelope);
  downgraded.payload.schema_version = "1.0";
  assert.equal(
    (await verifyReceipt(downgraded, V2.manifest)).schema,
    "invalid",
  );

  const wrongHash = clone(R.first.envelope);
  wrongHash.receipt_hash = HASH;
  assert.equal(
    (await verifyReceipt(wrongHash, V2.manifest)).payload_hash,
    "mismatch",
  );
});

test("chain links: v2 -> v2 and v1 -> v2 match; wrong predecessors do not", async () => {
  const link = (current, predecessor) =>
    verifyChainLink(current, V2.manifest, predecessor);
  assert.equal((await link(R.first.envelope)).chain, "first");
  assert.equal(
    (await link(R.second.envelope, R.first.envelope)).chain,
    "match",
  );
  assert.equal(
    (await link(R.crossing_second.envelope, R.legacy_first.envelope)).chain,
    "match",
    "a chain may cross from schema 1.0 to 2.0",
  );
  assert.equal(
    (await link(R.crossing_second.envelope, R.first.envelope)).chain,
    "mismatch",
  );
  assert.equal(
    (await link(R.second.envelope, R.second.envelope)).chain,
    "mismatch",
  );
  assert.equal((await link(R.guest.envelope)).chain, "not_applicable");
  assert.equal((await link(R.second.envelope)).chain, "not_supplied");
});

test("an unknown schema_version is refused even on a v1-shaped payload", async () => {
  const legacy = R.legacy_first.envelope;
  assert.equal(legacy.payload.schema_version, "1.0");
  assert.equal(validateReceiptPayload(legacy.payload).ok, true);
  for (const version of ["3.0", "1.1", "2", "1", "", null, 1, 2]) {
    const payload = { ...clone(legacy.payload), schema_version: version };
    const envelope = { ...clone(legacy), payload };
    const label = `schema_version ${JSON.stringify(version)}`;
    assert.equal(validateReceiptPayload(payload).ok, false, label);
    assert.equal(validateReceiptPayloadV1(payload).ok, false, label);
    assert.equal(validateReceiptEnvelope(envelope).ok, false, label);
    assert.equal(parseReceiptEnvelope(JSON.stringify(envelope)).ok, false);
    const report = await verifyReceipt(envelope, V2.manifest);
    assert.equal(report.verified, false, label);
    assert.equal(report.schema, "invalid", label);
  }
});

// ---------------- raw payload parsers (export foundations) ----------------

const rawOf = (value) => JSON.stringify(value);
const bytesOf = (value) => new TextEncoder().encode(JSON.stringify(value));
const V1_PAYLOAD = R.legacy_first.envelope.payload;
const V2_PAYLOAD = R.first.envelope.payload;

test("parseReceiptPayload: raw v1 and v2 payloads, as text or UTF-8 bytes", () => {
  for (const [payload, version] of [
    [V1_PAYLOAD, "1.0"],
    [V1.receipts.first.envelope.payload, "1.0"],
    [KMS.envelope.payload, "1.0"],
    [V2_PAYLOAD, "2.0"],
    [R.guest.envelope.payload, "2.0"],
  ]) {
    for (const raw of [rawOf(payload), bytesOf(payload)]) {
      const result = parseReceiptPayload(raw);
      assert.equal(result.ok, true, version);
      assert.equal(result.value.schema_version, version);
      assert.deepEqual(result.value, payload);
      assert.ok(Object.isFrozen(result.value));
    }
  }
  assert.deepEqual(parseReceiptPayloadV2(rawOf(V2_PAYLOAD)).value, V2_PAYLOAD);
  assert.deepEqual(parseReceiptPayloadV1(rawOf(V1_PAYLOAD)).value, V1_PAYLOAD);
});

test("the version-specific raw parsers refuse the other version", () => {
  assert.equal(
    parseReceiptPayloadV2(rawOf(V1_PAYLOAD)).error,
    "INVALID_RECEIPT",
  );
  assert.equal(
    parseReceiptPayloadV1(rawOf(V2_PAYLOAD)).error,
    "INVALID_RECEIPT",
  );
});

test("raw payload parsers refuse duplicate keys, even an equal duplicate", () => {
  for (const payload of [V1_PAYLOAD, V2_PAYLOAD]) {
    const version = payload.schema_version;
    const top = `{"schema_version":"${version}",` + rawOf(payload).slice(1);
    const nested = rawOf(payload).replace(
      '"provider":"amazon-bedrock"',
      '"provider":"amazon-bedrock","provider":"amazon-bedrock"',
    );
    assert.notEqual(nested, rawOf(payload));
    for (const raw of [top, nested]) {
      for (const parse of [
        parseReceiptPayload,
        version === "1.0" ? parseReceiptPayloadV1 : parseReceiptPayloadV2,
      ]) {
        assert.deepEqual(
          { ...parse(raw) },
          { ok: false, error: "DUPLICATE_KEY" },
        );
      }
    }
  }
});

test("raw payload parsers refuse malformed JSON, bad Unicode and oversize input", () => {
  const text = rawOf(V2_PAYLOAD);
  for (const raw of [
    "",
    text.slice(0, -1),
    text + ",",
    text.replace("{", "{,"),
    "{'schema_version':'2.0'}",
    text + "\n{}",
  ]) {
    assert.equal(
      parseReceiptPayload(raw).ok,
      false,
      JSON.stringify(raw.slice(-8)),
    );
    assert.equal(parseReceiptPayload(raw).error, "MALFORMED_JSON");
  }
  assert.equal(
    parseReceiptPayload(text.replace("synthetic-test-request", "\\ud800"))
      .error,
    "INVALID_UNICODE",
  );
  const invalidUtf8 = Uint8Array.from([
    ...bytesOf(V2_PAYLOAD).slice(0, -1),
    0xff,
  ]);
  assert.equal(parseReceiptPayload(invalidUtf8).error, "INVALID_UNICODE");
  const oversize =
    text.slice(0, -1) + "," + '"x":"' + "a".repeat(40 * 1024) + '"}';
  assert.equal(parseReceiptPayload(oversize).error, "RECEIPT_TOO_LARGE");
  let deep = '"x"';
  for (let i = 0; i < 12; i += 1) deep = `{"a":${deep}}`;
  assert.equal(
    parseReceiptPayload(text.slice(0, -1) + `,"x":${deep}}`).error,
    "INVALID_RECEIPT",
  );
});

test("raw payload parsers refuse unknown versions", () => {
  for (const version of ["3.0", "1.1", "2", "", null, 1, 2]) {
    for (const base of [V1_PAYLOAD, V2_PAYLOAD]) {
      const raw = rawOf({ ...clone(base), schema_version: version });
      assert.equal(
        parseReceiptPayload(raw).error,
        "INVALID_RECEIPT",
        String(version),
      );
      assert.equal(parseReceiptPayloadV2(raw).ok, false);
      assert.equal(parseReceiptPayloadV1(raw).ok, false);
    }
  }
});

test("the raw and in-memory paths stay separate", () => {
  // A raw parser takes text or bytes only; an object is not JSON text.
  for (const parse of [parseReceiptPayload, parseReceiptPayloadV2]) {
    assert.equal(parse(clone(V2_PAYLOAD)).ok, false);
  }
  // An in-memory validator takes an object only; text is not a payload.
  assert.equal(validateReceiptPayload(rawOf(V2_PAYLOAD)).ok, false);
  // The in-memory path refuses accessors and inherited members, which raw
  // JSON cannot express.
  let reads = 0;
  const accessor = clone(V2_PAYLOAD);
  Object.defineProperty(accessor, "receipt_id", {
    enumerable: true,
    get() {
      reads += 1;
      return V2_PAYLOAD.receipt_id;
    },
  });
  assert.equal(validateReceiptPayload(accessor).ok, false);
  assert.equal(reads, 0, "the accessor is never invoked");
  const inherited = Object.assign(Object.create(clone(V2_PAYLOAD)), {});
  assert.equal(validateReceiptPayload(inherited).ok, false);
});

test("vector provenance: ephemeral key pair, private key non-exportable, public key only in the manifest", () => {
  assert.match(V2.provenance, /ephemeral Web Crypto P-256 key pair/);
  assert.match(
    V2.provenance,
    /private key was non-exportable and was discarded/,
  );
  assert.match(V2.provenance, /only the public key was exported/);
  const text = JSON.stringify(V2);
  for (const banned of ['"d":', "PRIVATE", "pkcs8", '"jwk"']) {
    assert.equal(text.includes(banned), false, banned);
  }
  assert.deepEqual(Object.keys(V2.manifest.keys[0]).sort(), [
    "algorithm",
    "key_id",
    "key_spec",
    "key_usage",
    "spki_der",
    "status",
    "valid_from",
  ]);
});
