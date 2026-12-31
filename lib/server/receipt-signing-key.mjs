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
 * Verify a freshly signed envelope against the validated manifest, and
 * require that it was signed by the selected active key.
 *
 * @param {unknown} envelope
 * @param {{ manifest: object, keyId: string }} signingKey
 */
export async function verifySignedEnvelope(envelope, signingKey) {
  try {
    const verdict = await verifyReceipt(envelope, signingKey.manifest);
    if (!isFullyVerified(verdict)) {
      return false;
    }
    const e =
      /** @type {{ signature: { key_id: unknown }, payload: { signing: { key_id: unknown } } }} */ (
        envelope
      );
    return (
      e.signature.key_id === signingKey.keyId &&
      e.payload.signing.key_id === signingKey.keyId
    );
  } catch {
    return false;
  }
}
