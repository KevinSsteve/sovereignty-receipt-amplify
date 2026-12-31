// Receipt envelope verification and single-link chain verification.
// Accepts receipt schema 1.0 (historical) and 2.0 (In-Region), selected by
// `schema_version`; any other version is schema-invalid. A chain link may
// cross versions, because it compares only sequence and payload hash.
// Browser and Node.js 24 compatible. Pure: no fetch, no logging, no I/O.
//
// The signed message is the exact RFC 8785 canonical payload bytes (KMS signs
// them with MessageType=RAW and ECDSA_SHA_256, applying SHA-256 itself).
// payload_hash is NOT the signed message; it is compared separately with the
// envelope's receipt_hash.

import {
  parseReceiptEnvelope,
  validateReceiptEnvelope,
} from "../schema/receipt.mjs";
import {
  canonicalizeReceiptPayload,
  payloadHashFromCanonicalBytes,
} from "./canonical-payload.mjs";
import { derSignatureToP1363 } from "./der-signature.mjs";
import { importManifestKey, validateKeyManifestV1 } from "./key-manifest.mjs";

/**
 * Verdict values. Each verdict is independent:
 *   schema:       valid | invalid
 *   payload_hash: match | mismatch | not_checked
 *   key:          found | unknown | fingerprint_mismatch | invalid_key |
 *                 invalid_manifest | not_checked
 *   signature:    valid | invalid | malformed | not_checked
 * verified is true only when every verdict is the positive one.
 */
export const VERDICTS = Object.freeze({
  VALID: "valid",
  INVALID: "invalid",
  MATCH: "match",
  MISMATCH: "mismatch",
  NOT_CHECKED: "not_checked",
  FOUND: "found",
  UNKNOWN: "unknown",
  FINGERPRINT_MISMATCH: "fingerprint_mismatch",
  INVALID_KEY: "invalid_key",
  INVALID_MANIFEST: "invalid_manifest",
  MALFORMED: "malformed",
});

const KEY_ERROR_TO_VERDICT = Object.freeze({
  UNKNOWN_KEY: VERDICTS.UNKNOWN,
  FINGERPRINT_MISMATCH: VERDICTS.FINGERPRINT_MISMATCH,
  INVALID_KEY: VERDICTS.INVALID_KEY,
});

function result(schema, payloadHash, key, signature) {
  return Object.freeze({
    verified:
      schema === VERDICTS.VALID &&
      payloadHash === VERDICTS.MATCH &&
      key === VERDICTS.FOUND &&
      signature === VERDICTS.VALID,
    schema,
    payload_hash: payloadHash,
    key,
    signature,
  });
}

/**
 * Internal: verify and also return the recomputed payload hash (for chain
 * checks). Never exposes receipt content.
 */
async function verifyInternal(envelopeInput, manifestInput) {
  const envelope =
    typeof envelopeInput === "string" || envelopeInput instanceof Uint8Array
      ? parseReceiptEnvelope(envelopeInput)
      : validateReceiptEnvelope(envelopeInput);
  if (!envelope.ok) {
    return {
      verdict: result(
        VERDICTS.INVALID,
        VERDICTS.NOT_CHECKED,
        VERDICTS.NOT_CHECKED,
        VERDICTS.NOT_CHECKED,
      ),
      envelope: null,
      payloadHash: null,
    };
  }
  const receipt = envelope.value;

  const canonical = canonicalizeReceiptPayload(receipt.payload);
  if (!canonical.ok) {
    return {
      verdict: result(
        VERDICTS.INVALID,
        VERDICTS.NOT_CHECKED,
        VERDICTS.NOT_CHECKED,
        VERDICTS.NOT_CHECKED,
      ),
      envelope: null,
      payloadHash: null,
    };
  }
  const message = canonical.value.bytes;

  // Payload-hash verdict: independent of the signature verdict.
  const payloadHash = await payloadHashFromCanonicalBytes(message);
  const hashVerdict =
    payloadHash === receipt.receipt_hash ? VERDICTS.MATCH : VERDICTS.MISMATCH;

  // Key verdict: exact lookup by signature.key_id in the validated manifest.
  const manifest = validateKeyManifestV1(manifestInput);
  if (!manifest.ok) {
    return {
      verdict: result(
        VERDICTS.VALID,
        hashVerdict,
        VERDICTS.INVALID_MANIFEST,
        VERDICTS.NOT_CHECKED,
      ),
      envelope: receipt,
      payloadHash,
    };
  }
  const imported = await importManifestKey(
    manifest.value,
    receipt.signature.key_id,
  );
  if (!imported.ok) {
    return {
      verdict: result(
        VERDICTS.VALID,
        hashVerdict,
        KEY_ERROR_TO_VERDICT[imported.error] ?? VERDICTS.INVALID_KEY,
        VERDICTS.NOT_CHECKED,
      ),
      envelope: receipt,
      payloadHash,
    };
  }

  // Signature verdict: DER -> P1363 (no normalization), then Web Crypto
  // ECDSA P-256 SHA-256 over the exact canonical payload bytes.
  const p1363 = derSignatureToP1363(receipt.signature.value);
  if (!p1363.ok) {
    return {
      verdict: result(
        VERDICTS.VALID,
        hashVerdict,
        VERDICTS.FOUND,
        VERDICTS.MALFORMED,
      ),
      envelope: receipt,
      payloadHash,
    };
  }
  let valid = false;
  try {
    valid = await globalThis.crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      imported.value,
      p1363.value,
      message,
    );
  } catch {
    valid = false;
  }
  return {
    verdict: result(
      VERDICTS.VALID,
      hashVerdict,
      VERDICTS.FOUND,
      valid ? VERDICTS.VALID : VERDICTS.INVALID,
    ),
    envelope: receipt,
    payloadHash,
  };
}

/**
 * Verify a receipt envelope (raw JSON string/bytes, or an in-memory object)
 * against an explicitly supplied public key manifest object.
 *
 * Decision: the signature is still checked when receipt_hash does not
 * match. The two verdicts are about different things (the stored hash
 * field versus the signature over the canonical bytes), and the overall
 * `verified` flag is false unless both pass, so a UI never shows a receipt
 * as verified with a wrong hash.
 *
 * @param {unknown} envelopeInput
 * @param {unknown} manifest
 */
export async function verifyReceipt(envelopeInput, manifest) {
  return (await verifyInternal(envelopeInput, manifest)).verdict;
}

/**
 * Chain verdicts, evaluated in this order:
 *   1. the current receipt is fully verified (schema, canonicalization,
 *      payload hash, exact key lookup, SPKI fingerprint, DER conversion,
 *      signature over the canonical bytes). Any failure: current_invalid
 *      (which sub-check failed is not exposed; use verifyReceipt for that).
 *   2. chain_scope "none":                  not_applicable
 *   3. user receipt with sequence 1:        first
 *   4. later receipt, no predecessor given: not_supplied
 *   5. the predecessor is fully verified, has chain_scope "user", its
 *      sequence + 1 equals the current sequence, and its recomputed payload
 *      hash equals the current previous_receipt_hash:  match
 *      otherwise:                                       mismatch
 *
 * This proves ONE supplied link only. It does not prove a complete history,
 * the absence of omitted receipts, common ownership (owner_id is not in the
 * signed payload) or any external transparency.
 *
 * @param {unknown} current
 * @param {unknown} manifest required for every call
 * @param {unknown} [predecessor] optional
 */
export async function verifyChainLink(current, manifest, predecessor) {
  const scope = Object.freeze({ claim: "single_supplied_link" });
  const now = await verifyInternal(current, manifest);
  if (!now.verdict.verified || now.envelope === null) {
    return Object.freeze({ chain: "current_invalid", ...scope });
  }
  const payload = now.envelope.payload;
  if (payload.chain_scope === "none") {
    return Object.freeze({ chain: "not_applicable", ...scope });
  }
  if (payload.sequence === 1) {
    return Object.freeze({ chain: "first", ...scope });
  }
  if (predecessor === undefined || predecessor === null) {
    return Object.freeze({ chain: "not_supplied", ...scope });
  }

  const prior = await verifyInternal(predecessor, manifest);
  const ok =
    prior.verdict.verified &&
    prior.envelope !== null &&
    prior.envelope.payload.chain_scope === "user" &&
    prior.envelope.payload.sequence + 1 === payload.sequence &&
    prior.payloadHash === payload.previous_receipt_hash;
  return Object.freeze({ chain: ok ? "match" : "mismatch", ...scope });
}
