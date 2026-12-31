// Generates tests/vectors/p256/local-receipts-v2.json (receipt schema 2.0).
//
// TEST VECTORS ONLY. An ephemeral Web Crypto P-256 key pair signs synthetic
// content-free payloads over their exact RFC 8785 canonical bytes. The
// private key is generated non-exportable and is discarded at exit; only the
// public key is exported (SPKI), for the synthetic manifest. No private
// material is emitted. This key is
// NOT a KMS key and has no relation to any production or preview key.
//
// It also emits one schema 1.0 receipt signed by the same key, so a chain
// that crosses versions (v1 sequence 1 -> v2 sequence 2) can be verified.
//
// Usage: node tests/vectors/p256/generate-local-vectors-v2.mjs > tests/vectors/p256/local-receipts-v2.json

import { p256 } from "@noble/curves/nist.js";

import {
  canonicalizeReceiptPayload,
  computeReceiptPayloadHash,
} from "../../../lib/crypto/canonical-payload.mjs";
import { encodeBase64 } from "../../../lib/crypto/base64.mjs";
import { spkiFingerprint } from "../../../lib/crypto/key-manifest.mjs";
import { encodeBase64Url } from "../../../lib/schema/primitives.mjs";

const pair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  false,
  ["sign", "verify"],
);
const spki = new Uint8Array(
  await crypto.subtle.exportKey("spki", pair.publicKey),
);
const keyId = await spkiFingerprint(spki);

const binding = {
  algorithm: "SHA-256",
  text_encoding: "UTF-8",
  salt: "A".repeat(43),
  input_hash: "B".repeat(42) + "A",
  output_hash: "C".repeat(42) + "A",
};
const common = {
  receipt_id: "00000000-0000-4000-8000-000000000201",
  issued_at: "2030-01-01T00:00:00.000Z",
  chain_scope: "user",
  sequence: 1,
  previous_receipt_hash: null,
  application: {
    name: "Sovereignty Receipt",
    version: "0000000000000000000000000000000000000000",
    region: "eu-west-1",
  },
  usage: { input_tokens: 1, output_tokens: 1 },
  content_binding: binding,
  signing: { algorithm: "ECDSA_SHA_256", key_id: keyId },
};
const v2 = (overrides) => ({
  schema_version: "2.0",
  ...common,
  inference: {
    provider: "amazon-bedrock",
    routing_mode: "in-region",
    source_region: "eu-west-1",
    profile_id: null,
    model_id: "openai.gpt-oss-20b-1:0",
    requested_geography: "EU",
    provider_request_id: "synthetic-test-request",
  },
  policy: { id: "eu-in-region-v1", decision: "allow" },
  ...overrides,
});
const v1 = (overrides) => ({
  schema_version: "1.0",
  ...common,
  inference: {
    provider: "amazon-bedrock",
    profile_id: "eu.synthetic-test-profile",
    model_id: "synthetic-test-model",
    requested_geography: "EU",
    provider_request_id: "synthetic-test-request",
  },
  policy: { id: "eu-only-v1", decision: "allow" },
  ...overrides,
});

async function sign(p) {
  const canonical = canonicalizeReceiptPayload(p);
  if (!canonical.ok) throw new Error("invalid synthetic payload");
  const compact = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      canonical.value.bytes,
    ),
  );
  const signature = p256.Signature.fromBytes(compact, "compact");
  return {
    canonical_payload: canonical.value.text,
    envelope: {
      payload: canonical.value.payload,
      receipt_hash: (await computeReceiptPayloadHash(p)).value,
      signature: {
        algorithm: "ECDSA_SHA_256",
        encoding: "DER",
        value: encodeBase64Url(signature.toBytes("der")),
        key_id: keyId,
      },
    },
  };
}

const guest = await sign(
  v2({
    receipt_id: "00000000-0000-4000-8000-000000000200",
    chain_scope: "none",
    sequence: null,
  }),
);
const first = await sign(v2({}));
const second = await sign(
  v2({
    receipt_id: "00000000-0000-4000-8000-000000000202",
    issued_at: "2030-01-01T00:00:01.000Z",
    sequence: 2,
    previous_receipt_hash: first.envelope.receipt_hash,
  }),
);
const legacy_first = await sign(
  v1({ receipt_id: "00000000-0000-4000-8000-000000000101" }),
);
const crossing_second = await sign(
  v2({
    receipt_id: "00000000-0000-4000-8000-000000000203",
    issued_at: "2030-01-01T00:00:02.000Z",
    sequence: 2,
    previous_receipt_hash: legacy_first.envelope.receipt_hash,
  }),
);

process.stdout.write(
  JSON.stringify(
    {
      provenance:
        "TEST ONLY. Generated locally by generate-local-vectors-v2.mjs with an ephemeral Web Crypto P-256 key pair: the private key was non-exportable and was discarded; only the public key was exported, as SPKI, for the synthetic manifest below. Not a KMS key. Synthetic content-free payloads. Schema 2.0, plus one schema 1.0 receipt for a cross-version chain.",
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
      receipts: { guest, first, second, legacy_first, crossing_second },
    },
    null,
    2,
  ) + "\n",
);
