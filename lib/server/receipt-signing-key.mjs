// Signing-key selection and post-signature verification (Tasks 8.2, 8.4).
// Server-only and pure: no environment, no fetch, no logging.
//
// The manifest object is injected (the route composition imports the local
// public/keys/v1.json); it is never fetched over HTTP. The manifest may list
// several "active" keys, one per environment (design section 6.5). Each
// environment names its own key by key_id (SOVEREIGNTY_SIGNING_KEY_ID, read
// only by the receipt runtime). Exactly one manifest key must have that
// key_id, and its status must be "active". There is no fallback to any other
// key. Retired keys stay in the validated manifest only so historical
// receipts keep verifying; they are never selected for signing.
//
// The KMS key ARN is injected separately into the signer. The binding between
// that ARN and the manifest fingerprint is enforced after every signature:
// the envelope must fully verify against the validated manifest and carry the
// selected key_id before it is used. A signature made by any other key fails
// closed.

import { validateKeyManifestV1 } from "../crypto/key-manifest.mjs";
import { verifyReceipt } from "../crypto/receipt-verifier.mjs";
import { isBase64Url32 } from "../schema/primitives.mjs";
import { validateReceiptEnvelopeV2 } from "../schema/receipt.mjs";

const MISCONFIGURED = Object.freeze({ ok: false, category: "misconfigured" });

/**
 * Validate the manifest and select the signing key named by `keyId`: a
 * strict 32-byte base64url key ID, held by exactly one manifest key, whose
 * status is "active". Anything else is misconfigured. Never throws.
 *
 * @param {unknown} manifest
 * @param {unknown} keyId
 * @returns {Readonly<{ ok: true, value: Readonly<{ manifest: object, keyId: string }> } | { ok: false, category: "misconfigured" }>}
 */
export function selectSigningKey(manifest, keyId) {
  try {
    if (!isBase64Url32(keyId)) {
      return MISCONFIGURED;
    }
    const validated = validateKeyManifestV1(manifest);
    if (!validated.ok) {
      return MISCONFIGURED;
    }
    const matching = validated.value.keys.filter((key) => key.key_id === keyId);
    if (matching.length !== 1 || matching[0].status !== "active") {
      return MISCONFIGURED;
    }
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        manifest: validated.value,
        keyId: matching[0].key_id,
      }),
    });
  } catch {
    return MISCONFIGURED;
  }
}

/**
 * True only when every verifier verdict is the positive one, compared
 * exactly. Never throws.
 *
 * @param {unknown} verdict
 */
export function isFullyVerified(verdict) {
  try {
    const v = /** @type {Record<string, unknown>} */ (verdict);
    return (
      typeof verdict === "object" &&
      verdict !== null &&
      v.verified === true &&
      v.schema === "valid" &&
      v.payload_hash === "match" &&
      v.key === "found" &&
      v.signature === "valid"
    );
  } catch {
    return false;
  }
}

/**
 * Validate a freshly signed envelope into one strict, deeply frozen copy,
 * verify that copy against the validated manifest, and require that it was
 * signed by the selected signing key. Returns the verified copy, or null.
 * The caller must use only the returned copy afterwards.
 *
 * @param {unknown} envelope the signer's value; read only by the validator
 * @param {{ manifest: object, keyId: string }} signingKey
 */
export async function verifySignedEnvelope(envelope, signingKey) {
  try {
    const validated = validateReceiptEnvelopeV2(envelope);
    if (!validated.ok) {
      return null;
    }
    const copy = validated.value;
    const verdict = await verifyReceipt(copy, signingKey.manifest);
    if (!isFullyVerified(verdict)) {
      return null;
    }
    if (
      copy.signature.key_id !== signingKey.keyId ||
      copy.payload.signing.key_id !== signingKey.keyId
    ) {
      return null;
    }
    return copy;
  } catch {
    return null;
  }
}
