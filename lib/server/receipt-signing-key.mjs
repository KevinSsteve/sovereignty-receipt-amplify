// Signing-key selection and post-signature verification (Task 8.2).
// Server-only and pure: no environment, no fetch, no logging.
//
// The manifest object is injected (the future route composition imports the
// local public/keys/v1.json); it is never fetched over HTTP. Exactly one key
// must be "active": its key_id configures the KMS signer. Retired keys stay in
// the validated manifest only so historical receipts keep verifying.
//
// The KMS key ARN is injected separately into the signer. The binding between
// that ARN and the manifest fingerprint is enforced after every signature:
// the envelope must fully verify against the validated manifest before any
// insert. A signature made by any other key fails closed.

import { validateKeyManifestV1 } from "../crypto/key-manifest.mjs";
import { verifyReceipt } from "../crypto/receipt-verifier.mjs";
import { validateReceiptEnvelopeV1 } from "../schema/receipt.mjs";

const MISCONFIGURED = Object.freeze({ ok: false, category: "misconfigured" });

/**
 * Validate the manifest and select its single active key.
 *
 * @param {unknown} manifest
 * @returns {Readonly<{ ok: true, value: Readonly<{ manifest: object, keyId: string }> } | { ok: false, category: "misconfigured" }>}
 */
export function selectActiveSigningKey(manifest) {
  try {
    const validated = validateKeyManifestV1(manifest);
    if (!validated.ok) {
      return MISCONFIGURED;
    }
    const active = validated.value.keys.filter(
      (key) => key.status === "active",
    );
    if (active.length !== 1) {
      return MISCONFIGURED;
    }
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        manifest: validated.value,
        keyId: active[0].key_id,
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
 * signed by the selected active key. Returns the verified copy, or null.
 * The caller must use only the returned copy afterwards.
 *
 * @param {unknown} envelope the signer's value; read only by the validator
 * @param {{ manifest: object, keyId: string }} signingKey
 */
export async function verifySignedEnvelope(envelope, signingKey) {
  try {
    const validated = validateReceiptEnvelopeV1(envelope);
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
