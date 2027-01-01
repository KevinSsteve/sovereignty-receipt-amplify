import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { p256 } from "@noble/curves/nist.js";

import { decodeStrictBase64 } from "../lib/crypto/base64.mjs";
import {
  canonicalizeReceiptPayloadV1,
  computePayloadHash,
} from "../lib/crypto/canonical-payload.mjs";
import { derSignatureToP1363 } from "../lib/crypto/der-signature.mjs";
import {
  importManifestKey,
  parseKeyManifestV1,
  spkiFingerprint,
} from "../lib/crypto/key-manifest.mjs";
import { verifyReceipt } from "../lib/crypto/receipt-verifier.mjs";
import { validateReceiptEnvelopeV1 } from "../lib/schema/receipt.mjs";
import { selectSigningKey } from "../lib/server/receipt-signing-key.mjs";

// Real preview KMS vector (Tasks 5.3 and 6.2). Public material only.

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const MANIFEST_TEXT = read("public/keys/v1.json");
const VECTOR_TEXT = read("tests/vectors/kms/preview-kms-vector-v1.json");
const VECTOR = JSON.parse(VECTOR_TEXT);
const MANIFEST = parseKeyManifestV1(MANIFEST_TEXT).value;
const SPKI_BOUNDS = { maxEncodedLength: 344, minBytes: 1, maxBytes: 256 };
const FINGERPRINT = "EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4";
const PRODUCTION_FINGERPRINT = "DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM";

test("public manifest: the preview entry is an active P-256 key whose fingerprint matches its SPKI", async () => {
  const parsed = parseKeyManifestV1(MANIFEST_TEXT);
  assert.equal(parsed.ok, true);
  assert.equal(MANIFEST.keys.length, 2);
  const entry = MANIFEST.keys.find((key) => key.key_id === FINGERPRINT);
  assert.deepEqual(
    { ...entry, spki_der: "<spki>" },
    {
      key_id: FINGERPRINT,
      key_spec: "ECC_NIST_P256",
      key_usage: "SIGN_VERIFY",
      algorithm: "ECDSA_SHA_256",
      spki_der: "<spki>",
      status: "active",
      valid_from: "2026-12-30T10:26:35.493Z",
    },
  );
  const spki = decodeStrictBase64(entry.spki_der, SPKI_BOUNDS);
  assert.equal(spki.length, 91);
  assert.equal(await spkiFingerprint(spki), FINGERPRINT);
  const imported = await importManifestKey(MANIFEST, FINGERPRINT);
  assert.equal(imported.ok, true);
  assert.equal(imported.value.extractable, false);
  assert.deepEqual(imported.value.usages, ["verify"]);
});

test("the real KMS receipt verifies (object, text and bytes) with the unchanged DER", async () => {
  const expect = {
    verified: true,
    schema: "valid",
    payload_hash: "match",
    key: "found",
    signature: "valid",
  };
  assert.deepEqual(
    { ...(await verifyReceipt(VECTOR.envelope, MANIFEST)) },
    expect,
  );
  const text = JSON.stringify(VECTOR.envelope);
  assert.equal((await verifyReceipt(text, MANIFEST)).verified, true);
  assert.equal(
    (await verifyReceipt(new TextEncoder().encode(text), MANIFEST)).verified,
    true,
  );
  assert.equal(validateReceiptEnvelopeV1(VECTOR.envelope).ok, true);
  assert.equal(
    VECTOR.envelope.signature.key_id,
    VECTOR.envelope.payload.signing.key_id,
  );
  assert.equal(VECTOR.key_id, FINGERPRINT);
});

test("canonical bytes and receipt hash are reproducible and within the RAW limit", async () => {
  const canonical = canonicalizeReceiptPayloadV1(VECTOR.envelope.payload);
  assert.equal(canonical.ok, true);
  assert.equal(canonical.value.text, VECTOR.canonical_payload);
  assert.equal(canonical.value.bytes.length, VECTOR.canonical_payload_bytes);
  assert.ok(canonical.value.bytes.length <= 4096);
  assert.equal(
    (await computePayloadHash(VECTOR.envelope.payload)).value,
    VECTOR.envelope.receipt_hash,
  );
});

test("the signed message is the canonical bytes, independently of verifyReceipt", async () => {
  const p1363 = derSignatureToP1363(VECTOR.envelope.signature.value);
  assert.equal(p1363.ok, true);
  const key = (await importManifestKey(MANIFEST, FINGERPRINT)).value;
  const bytes = canonicalizeReceiptPayloadV1(VECTOR.envelope.payload).value
    .bytes;
  const verify = (message) =>
    crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      p1363.value,
      message,
    );
  assert.equal(await verify(bytes), true);
  // Not the receipt hash text, not SHA-256(canonical bytes), not JSON.stringify.
  assert.equal(
    await verify(new TextEncoder().encode(VECTOR.envelope.receipt_hash)),
    false,
  );
  assert.equal(
    await verify(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))),
    false,
  );
  assert.equal(
    await verify(
      new TextEncoder().encode(JSON.stringify(VECTOR.envelope.payload)),
    ),
    false,
  );
});

test("the KMS DER is strict, preserved as returned, and high-S is accepted", () => {
  const der = Buffer.from(VECTOR.envelope.signature.value, "base64url");
  const sig = p256.Signature.fromBytes(der, "der");
  assert.deepEqual(Buffer.from(sig.toBytes("der")), der);
  assert.equal(der.length, VECTOR.kms_response_checks.der_bytes);
  assert.equal(sig.hasHighS(), VECTOR.kms_response_checks.signature_is_high_s);
  assert.equal(VECTOR.kms_response_checks.signature_is_high_s, true);
  assert.equal(VECTOR.kms_response_checks.signing_algorithm, "ECDSA_SHA_256");
  assert.equal(VECTOR.kms_response_checks.message_type, "RAW");
});

test("negative variants fail exactly as expected", async () => {
  for (const [name, item] of Object.entries(VECTOR.negative)) {
    const got = await verifyReceipt(
      item.envelope ?? VECTOR.envelope,
      item.manifest ?? MANIFEST,
    );
    assert.equal(got.verified, false, name);
    for (const [k, v] of Object.entries(item.expect))
      assert.equal(got[k], v, `${name}.${k}`);
  }
  assert.deepEqual(Object.keys(VECTOR.negative).sort(), [
    "changed_signature",
    "malformed_der",
    "semantic_payload_change",
    "wrong_public_key",
    "wrong_receipt_hash",
  ]);
  // Each negative differs from the valid vector only where intended.
  const n = VECTOR.negative;
  assert.notEqual(
    n.semantic_payload_change.envelope.payload.usage.output_tokens,
    VECTOR.envelope.payload.usage.output_tokens,
  );
  assert.equal(
    n.wrong_receipt_hash.envelope.signature.value,
    VECTOR.envelope.signature.value,
  );
  assert.notEqual(
    n.wrong_public_key.manifest.keys[0].spki_der,
    MANIFEST.keys[0].spki_der,
  );
  assert.equal(n.wrong_public_key.manifest.keys[0].key_id, FINGERPRINT);
  assert.equal(
    derSignatureToP1363(n.malformed_der.envelope.signature.value).ok,
    false,
  );
  assert.equal(
    derSignatureToP1363(n.changed_signature.envelope.signature.value).ok,
    true,
  );
});

test("the high-S/low-S counterpart is equivalent but stored as distinct DER", async () => {
  const eq = VECTOR.equivalent.high_low_s_counterpart;
  const got = await verifyReceipt(eq.envelope, MANIFEST);
  assert.equal(got.verified, true);
  assert.equal(got.signature, "valid");
  assert.notEqual(eq.envelope.signature.value, VECTOR.envelope.signature.value);
  assert.equal(eq.der_differs_from_kms, true);
  const a = p256.Signature.fromBytes(
    Buffer.from(VECTOR.envelope.signature.value, "base64url"),
    "der",
  );
  const b = p256.Signature.fromBytes(
    Buffer.from(eq.envelope.signature.value, "base64url"),
    "der",
  );
  assert.equal(a.r, b.r);
  assert.equal(a.s + b.s, p256.Point.Fn.ORDER);
});

test("the vector payload is the reviewed template with only signing.key_id set", () => {
  const template = JSON.parse(
    read("tests/vectors/kms/preview-kms-vector-payload.template.json"),
  );
  template.signing.key_id = FINGERPRINT;
  assert.deepEqual(VECTOR.envelope.payload, template);
});

test("public KMS files contain no private identifier", () => {
  for (const raw of [MANIFEST_TEXT, VECTOR_TEXT]) {
    // The synthetic application.version is forty zeros; nothing else may
    // contain a 12-digit run (an account ID shape).
    const text = raw.replaceAll("0".repeat(40), "<synthetic-version>");
    assert.ok(!/[0-9]{12}/.test(text), "12-digit number");
    assert.ok(!/arn:aws/.test(text), "ARN");
    assert.ok(!/alias\//.test(text), "alias");
    assert.ok(
      !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(
        text.replaceAll("00000000-0000-4000-8000-00000000c001", ""),
      ),
      "UUID other than the synthetic receipt_id",
    );
    assert.ok(!/https?:\/\//.test(text), "URL");
    assert.ok(!/@/.test(text), "email");
  }
});

test("public manifest: the production entry equals the Task 14.2 evidence and its fingerprint matches its SPKI", async () => {
  const evidence = read("docs/evidence/security/production-prerequisites.md");
  const block = evidence.slice(
    evidence.indexOf("```json") + 7,
    evidence.indexOf("```", evidence.indexOf("```json") + 7),
  );
  const prepared = JSON.parse(block);
  const entry = MANIFEST.keys.find(
    (key) => key.key_id === PRODUCTION_FINGERPRINT,
  );
  assert.ok(entry);
  assert.deepEqual({ ...entry }, prepared);
  assert.deepEqual(Object.keys(entry), Object.keys(MANIFEST.keys[0]));
  assert.equal(entry.status, "active");
  assert.equal(entry.valid_from, "2027-01-01T19:05:55.293Z");
  const spki = decodeStrictBase64(entry.spki_der, SPKI_BOUNDS);
  assert.equal(spki.length, 91);
  assert.equal(await spkiFingerprint(spki), PRODUCTION_FINGERPRINT);
  // Canonical P-256: the SPKI re-exports byte for byte.
  const probe = await crypto.subtle.importKey(
    "spki",
    spki,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  const again = new Uint8Array(await crypto.subtle.exportKey("spki", probe));
  assert.deepEqual(Array.from(again), Array.from(spki));
  const imported = await importManifestKey(MANIFEST, PRODUCTION_FINGERPRINT);
  assert.equal(imported.ok, true);
  assert.equal(imported.value.extractable, false);
  assert.notEqual(PRODUCTION_FINGERPRINT, FINGERPRINT);
  assert.equal(
    new Set(MANIFEST.keys.map((key) => key.spki_der)).size,
    MANIFEST.keys.length,
  );
});

test("the committed manifest selects each key by its own ID, and only by it", () => {
  for (const id of [FINGERPRINT, PRODUCTION_FINGERPRINT]) {
    const selected = selectSigningKey(MANIFEST, id);
    assert.equal(selected.ok, true);
    assert.equal(selected.value.keyId, id);
  }
  assert.equal(selectSigningKey(MANIFEST, "A".repeat(43)).ok, false);
  assert.equal(selectSigningKey(MANIFEST, undefined).ok, false);
});

test("every committed vector still verifies against the two-key manifest", async () => {
  assert.equal((await verifyReceipt(VECTOR.envelope, MANIFEST)).verified, true);
});
