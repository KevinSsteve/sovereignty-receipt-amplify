// DER (ASN.1 SEQUENCE { INTEGER r, INTEGER s }) to IEEE P1363 (r || s)
// conversion for Web Crypto ECDSA P-256 verification.
//
// Parsing and scalar-range checks are done by the audited @noble/curves
// library (p256.Signature.fromBytes(..., "der")): exact tags, minimal
// short/long-form lengths, no trailing bytes, no negative integers, no
// unnecessary leading zero, bounded integer size, and 1 <= r, s <= n - 1.
// As a second strictness guard, the parsed signature must re-encode to the
// identical DER bytes.
//
// The conversion exists only for verification. The stored receipt keeps the
// original DER unchanged. No low-S normalization: a valid high-S signature is
// converted as-is. No custom elliptic-curve arithmetic. No logging or I/O.

import { p256 } from "@noble/curves/nist.js";

import { decodeStrictBase64Url } from "../schema/primitives.mjs";

export const DER_ERRORS = Object.freeze({
  INVALID_SIGNATURE_ENCODING: "INVALID_SIGNATURE_ENCODING",
});

// Same bounds as the receipt envelope schema (Task 5.1).
const SIGNATURE_VALUE_BOUNDS = Object.freeze({
  maxEncodedLength: 128,
  minBytes: 1,
  maxBytes: 80,
});

/**
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 */
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * Convert DER bytes to a fresh 64-byte P1363 signature.
 *
 * @param {Uint8Array} der
 * @returns {Readonly<{ ok: true, value: Uint8Array } | { ok: false, error: string }>}
 */
export function derBytesToP1363(der) {
  if (!(der instanceof Uint8Array)) {
    return Object.freeze({
      ok: false,
      error: DER_ERRORS.INVALID_SIGNATURE_ENCODING,
    });
  }
  try {
    const signature = p256.Signature.fromBytes(new Uint8Array(der), "der");
    if (!sameBytes(signature.toBytes("der"), der)) {
      throw new Error("non-canonical DER");
    }
    const compact = signature.toBytes("compact");
    if (!(compact instanceof Uint8Array) || compact.length !== 64) {
      throw new Error("unexpected width");
    }
    return Object.freeze({ ok: true, value: new Uint8Array(compact) });
  } catch {
    return Object.freeze({
      ok: false,
      error: DER_ERRORS.INVALID_SIGNATURE_ENCODING,
    });
  }
}

/**
 * Convert the envelope's strict base64url DER signature value to P1363.
 *
 * @param {unknown} derBase64Url
 */
export function derSignatureToP1363(derBase64Url) {
  const der = decodeStrictBase64Url(derBase64Url, SIGNATURE_VALUE_BOUNDS);
  if (der === null) {
    return Object.freeze({
      ok: false,
      error: DER_ERRORS.INVALID_SIGNATURE_ENCODING,
    });
  }
  return derBytesToP1363(der);
}
