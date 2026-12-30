// Portable SHA-256 and UTF-8 helpers. Browser and Node.js 24 compatible:
// only globalThis.crypto.subtle and TextEncoder are used. No node:crypto,
// no logging, no I/O, no environment access.

import {
  encodeBase64Url,
  isUnicodeScalarString,
} from "../schema/primitives.mjs";

/**
 * Exact UTF-8 bytes of a Unicode-scalar string. Refuses lone surrogates
 * (TextEncoder would silently replace them with U+FFFD). No normalization,
 * trimming or line-ending change.
 *
 * @param {unknown} text
 * @returns {Uint8Array | null}
 */
export function encodeUtf8Exact(text) {
  if (!isUnicodeScalarString(text)) {
    return null;
  }
  return new TextEncoder().encode(/** @type {string} */ (text));
}

/**
 * SHA-256 of bytes, as a fresh 32-byte Uint8Array.
 *
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
export async function sha256Bytes(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("sha256Bytes requires a Uint8Array");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

/**
 * SHA-256 of bytes, as strict unpadded base64url (43 characters).
 *
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function sha256Base64Url(bytes) {
  return encodeBase64Url(await sha256Bytes(bytes));
}

/**
 * Concatenate byte arrays into a new Uint8Array.
 *
 * @param {Uint8Array[]} parts
 */
export function concatBytes(parts) {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Compare two byte arrays without an early exit on the first difference.
 * Lengths are public (both are 32-byte digests here).
 *
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 */
export function bytesEqualConstantTime(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
    return false;
  }
  if (a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a[index] ^ b[index];
  }
  return difference === 0;
}
