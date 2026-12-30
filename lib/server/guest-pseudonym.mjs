// Guest address pseudonym (Task 7.2). Server-only.
//
//   actor_key = HMAC-SHA-256(key, DOMAIN || canonical_ip_bytes)
//
// The key comes only from SOVEREIGNTY_GUEST_HMAC_KEY: an environment-specific
// secret, strict unpadded base64url, exactly 32 decoded bytes. There is no
// default and no fallback. The key is held as a Node KeyObject, never as a
// string, and is never logged or returned.

import { createHmac, createSecretKey } from "node:crypto";

import { decodeStrictBase64Url } from "../schema/primitives.mjs";

export const GUEST_HMAC_KEY_ENV = "SOVEREIGNTY_GUEST_HMAC_KEY";

/** Fixed domain separator: the ASCII label followed by one NUL byte. */
const DOMAIN = Uint8Array.from([
  ...Buffer.from("sovereignty-receipt:v1:guest-ip", "ascii"),
  0,
]);

/** A copy of the domain separator, for tests and review. */
export function guestPseudonymDomain() {
  return Uint8Array.from(DOMAIN);
}

const KEY_BYTES = 32;

/**
 * Validate and copy the configured key. Returns null when it is absent or
 * not exactly 32 bytes of strict unpadded base64url.
 *
 * @param {unknown} value
 * @returns {import("node:crypto").KeyObject | null}
 */
export function parseGuestHmacKey(value) {
  if (typeof value !== "string") {
    return null;
  }
  const bytes = decodeStrictBase64Url(value, {
    minBytes: KEY_BYTES,
    maxBytes: KEY_BYTES,
    maxEncodedLength: 43,
  });
  if (!bytes || bytes.length !== KEY_BYTES) {
    return null;
  }
  const key = createSecretKey(Buffer.from(bytes));
  bytes.fill(0);
  return key;
}

/**
 * The 32-byte guest pseudonym for canonical address bytes. The source port
 * is never an input.
 *
 * @param {import("node:crypto").KeyObject} key from parseGuestHmacKey
 * @param {Uint8Array} addressBytes canonical 4- or 16-byte address
 * @returns {Uint8Array} 32 bytes
 */
export function guestPseudonym(key, addressBytes) {
  if (
    !(addressBytes instanceof Uint8Array) ||
    (addressBytes.length !== 4 && addressBytes.length !== 16)
  ) {
    throw new TypeError("invalid address bytes");
  }
  const mac = createHmac("sha256", key);
  mac.update(DOMAIN);
  mac.update(addressBytes);
  return new Uint8Array(mac.digest());
}
