// Browser check for the real preview KMS vector (Tasks 5.3 and 6.2). Loads
// the committed public manifest and vector and the real verifier modules;
// results go to window.__results.
import { p256 } from "@noble/curves/nist.js";

import { decodeStrictBase64 } from "../../lib/crypto/base64.mjs";
import { canonicalizeReceiptPayloadV1 } from "../../lib/crypto/canonical-payload.mjs";
import { derSignatureToP1363 } from "../../lib/crypto/der-signature.mjs";
import {
  importManifestKey,
  parseKeyManifestV1,
  spkiFingerprint,
} from "../../lib/crypto/key-manifest.mjs";
import { verifyReceipt } from "../../lib/crypto/receipt-verifier.mjs";
import { decodeStrictBase64Url } from "../../lib/schema/primitives.mjs";

const checks = [];
const check = (name, condition) =>
  checks.push({ name, pass: Boolean(condition) });

const matches = (got, expect) =>
  Object.entries(expect).every(([k, v]) => got[k] === v);

async function run() {
  const manifestText = await (await fetch("../../public/keys/v1.json")).text();
  const vector = await (
    await fetch("../vectors/kms/preview-kms-vector-v1.json")
  ).json();
  const parsed = parseKeyManifestV1(manifestText);
  check("manifest:parse", parsed.ok);
  const manifest = parsed.value;
  const entry = manifest.keys[0];
  const spki = decodeStrictBase64(entry.spki_der, {
    maxEncodedLength: 344,
    minBytes: 1,
    maxBytes: 256,
  });
  check("manifest:fingerprint", (await spkiFingerprint(spki)) === entry.key_id);
  check("manifest:vector-key-id", vector.key_id === entry.key_id);
  const imported = await importManifestKey(manifest, entry.key_id);
  check(
    "manifest:import-non-extractable-p256",
    imported.ok &&
      imported.value.extractable === false &&
      imported.value.algorithm.namedCurve === "P-256",
  );

  const canonical = canonicalizeReceiptPayloadV1(vector.envelope.payload);
  check(
    "payload:canonical-text",
    canonical.ok && canonical.value.text === vector.canonical_payload,
  );
  check(
    "payload:canonical-bytes",
    canonical.ok &&
      canonical.value.bytes.length === vector.canonical_payload_bytes &&
      canonical.value.bytes.length <= 4096,
  );

  const der = decodeStrictBase64Url(vector.envelope.signature.value, {
    maxEncodedLength: 128,
    minBytes: 1,
    maxBytes: 80,
  });
  check(
    "kms:der-strict",
    derSignatureToP1363(vector.envelope.signature.value).ok,
  );
  const sig = p256.Signature.fromBytes(der, "der");
  check(
    "kms:high-s-flag",
    sig.hasHighS() === vector.kms_response_checks.signature_is_high_s,
  );

  const valid = await verifyReceipt(vector.envelope, manifest);
  check(
    "kms:valid-verified",
    matches(valid, {
      verified: true,
      schema: "valid",
      payload_hash: "match",
      key: "found",
      signature: "valid",
    }),
  );
  check(
    "kms:valid-from-raw-text",
    (await verifyReceipt(JSON.stringify(vector.envelope), manifest)).verified,
  );

  for (const [name, item] of Object.entries(vector.negative)) {
    const env = item.envelope ?? vector.envelope;
    const man = item.manifest ?? manifest;
    const got = await verifyReceipt(env, man);
    check(
      `negative:${name}`,
      got.verified === false && matches(got, item.expect),
    );
  }
  const eq = vector.equivalent.high_low_s_counterpart;
  const counterpart = await verifyReceipt(eq.envelope, manifest);
  check("equivalent:counterpart-verifies", matches(counterpart, eq.expect));
  check(
    "equivalent:counterpart-der-distinct",
    eq.envelope.signature.value !== vector.envelope.signature.value,
  );
}

run()
  .then(() => {
    window.__results = { done: true, checks };
  })
  .catch((error) => {
    checks.push({ name: `error:${String(error)}`, pass: false });
    window.__results = { done: true, checks };
  });
