// Strict canonical standard Base64 (RFC 4648 section 4, with "=" padding).
// Used only for SPKI DER in the public key manifest. Receipts use the
// separate strict base64url codec in lib/schema/primitives.mjs.
// Pure: no I/O, no logging, no environment access.

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUES = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < ALPHABET.length; index += 1) {
    table[ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

/**
 * Encode bytes as padded standard Base64.
 *
 * @param {Uint8Array} bytes
 */
export function encodeBase64(bytes) {
  let out = "";
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const n = (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2];
    out +=
      ALPHABET[(n >> 18) & 63] +
      ALPHABET[(n >> 12) & 63] +
      ALPHABET[(n >> 6) & 63] +
      ALPHABET[n & 63];
  }
  const rest = bytes.length - index;
  if (rest === 1) {
    const n = bytes[index] << 16;
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + "==";
  } else if (rest === 2) {
    const n = (bytes[index] << 16) | (bytes[index + 1] << 8);
    out +=
      ALPHABET[(n >> 18) & 63] +
      ALPHABET[(n >> 12) & 63] +
      ALPHABET[(n >> 6) & 63] +
      "=";
  }
  return out;
}

/**
 * Strict canonical standard Base64 decoding.
 *
 * Returns the bytes, or null when the value is not a non-empty string, is
 * longer than maxEncodedLength (checked before decoding), is not a multiple
 * of 4 characters, uses any character outside A-Z a-z 0-9 + / (so no
 * whitespace, "-", "_" or PEM text), has "=" anywhere but as 1-2 trailing
 * padding characters, is not canonical (re-encoding differs), or decodes
 * outside [minBytes, maxBytes].
 *
 * @param {unknown} value
 * @param {{ maxEncodedLength: number, minBytes: number, maxBytes: number }} bounds
 * @returns {Uint8Array | null}
 */
export function decodeStrictBase64(value, bounds) {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }
  if (value.length > bounds.maxEncodedLength || value.length % 4 !== 0) {
    return null;
  }
  let padding = 0;
  if (value.endsWith("==")) padding = 2;
  else if (value.endsWith("=")) padding = 1;
  const body = value.length - padding;
  const bytes = new Uint8Array((value.length / 4) * 3 - padding);
  let accumulator = 0;
  let bits = 0;
  let position = 0;
  for (let index = 0; index < body; index += 1) {
    const code = value.charCodeAt(index);
    const digit = code < 128 ? VALUES[code] : -1;
    if (digit < 0) {
      return null;
    }
    accumulator = ((accumulator << 6) | digit) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (position >= bytes.length) {
        return null;
      }
      bytes[position] = (accumulator >> bits) & 0xff;
      position += 1;
    }
  }
  if (position !== bytes.length) {
    return null;
  }
  if (bytes.length < bounds.minBytes || bytes.length > bounds.maxBytes) {
    return null;
  }
  if (encodeBase64(bytes) !== value) {
    return null;
  }
  return bytes;
}
