// Generates tests/vectors/p256/local-receipts-v1.json.
//
// TEST VECTORS ONLY. An ephemeral P-256 key pair is generated with Web
// Crypto, used to sign synthetic content-free payloads over their exact
// RFC 8785 canonical bytes, and then discarded: the private key is never
// exported or written. Only public material is emitted (SPKI, key ID,
// canonical payloads, DER signatures). This key is NOT a KMS key and has no
// relation to any production or preview key.
//
// Usage: node tests/vectors/p256/generate-local-vectors.mjs > tests/vectors/p256/local-receipts-v1.json

import { p256 } from "@noble/curves/nist.js";

import {
  computePayloadHash,
  canonicalizeReceiptPayloadV1,
} from "../../../lib/crypto/canonical-payload.mjs";
import { encodeBase64 } from "../../../lib/crypto/base64.mjs";
import { spkiFingerprint } from "../../../lib/crypto/key-manifest.mjs";
import { encodeBase64Url } from "../../../lib/schema/primitives.mjs";

const pair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  false, // private key not extractable: it cannot be exported
  ["sign", "verify"],
);
const spki = new Uint8Array(
  await crypto.subtle.exportKey("spki", pair.publicKey),
);
const keyId = await spkiFingerprint(spki);

function payload(overrides) {
  return {
    schema_version: "1.0",
    receipt_id: "00000000-0000-4000-8000-000000000001",
    issued_at: "2030-01-01T00:00:00.000Z",
    chain_scope: "user",
    sequence: 1,
    previous_receipt_hash: null,
    application: {
      name: "Sovereignty Receipt",
      version: "0000000000000000000000000000000000000000",
      region: "eu-west-1",
    },
    inference: {
      provider: "amazon-bedrock",
      profile_id: "eu.synthetic-test-profile",
      model_id: "synthetic-test-model",
      requested_geography: "EU",
      provider_request_id: "synthetic-test-request",
    },
    policy: { id: "eu-only-v1", decision: "allow" },
    usage: { input_tokens: 1, output_tokens: 1 },
    content_binding: {
      algorithm: "SHA-256",
      text_encoding: "UTF-8",
      salt: "A".repeat(43),
      input_hash: "B".repeat(42) + "A",
      output_hash: "C".repeat(42) + "A",
    },
    signing: { algorithm: "ECDSA_SHA_256", key_id: keyId },
    ...overrides,
  };
}

async function sign(p) {
  const canonical = canonicalizeReceiptPayloadV1(p);
  if (!canonical.ok) throw new Error("invalid synthetic payload");
  const compact = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      canonical.value.bytes,
    ),
  );
  const signature = p256.Signature.fromBytes(compact, "compact");
  const hash = (await computePayloadHash(p)).value;
  return {
    canonical_payload: canonical.value.text,
    envelope: {
      payload: canonical.value.payload,
      receipt_hash: hash,
      signature: {
        algorithm: "ECDSA_SHA_256",
        encoding: "DER",
        value: encodeBase64Url(signature.toBytes("der")),
        key_id: keyId,
      },
    },
    // The mathematically equivalent counterpart (s' = n - s), built with the
    // library's scalar handling. Both are valid ECDSA signatures.
    counterpart_signature_value: encodeBase64Url(
      new p256.Signature(
        signature.r,
        p256.Point.Fn.ORDER - signature.s,
      ).toBytes("der"),
    ),
    signature_is_high_s: signature.hasHighS(),
  };
}

const guest = await sign(
  payload({
    receipt_id: "00000000-0000-4000-8000-000000000000",
    chain_scope: "none",
    sequence: null,
  }),
);
const first = await sign(payload({}));
const second = await sign(
  payload({
    receipt_id: "00000000-0000-4000-8000-000000000002",
    issued_at: "2030-01-01T00:00:01.000Z",
    sequence: 2,
    previous_receipt_hash: first.envelope.receipt_hash,
  }),
);

process.stdout.write(
  JSON.stringify(
    {
      provenance:
        "TEST ONLY. Generated locally by generate-local-vectors.mjs with an ephemeral, non-exportable Web Crypto P-256 key that was discarded. Not a KMS key. Synthetic content-free payloads.",
      manifest: {
        schema_version: "1.0",
        keys: [
          {
            key_id: keyId,
            key_spec: "ECC_NIST_P256",
            key_usage: "SIGN_VERIFY",
            algorithm: "ECDSA_SHA_256",
            spki_der: encodeBase64(spki),
            status: "active",
            valid_from: "2030-01-01T00:00:00.000Z",
          },
        ],
      },
      receipts: { guest, first, second },
    },
    null,
    2,
  ) + "\n",
);
