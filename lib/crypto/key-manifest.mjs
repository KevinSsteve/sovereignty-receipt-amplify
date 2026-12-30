// Public key manifest v1 (/keys/v1.json): strict schema, SPKI fingerprint
// and Web Crypto import. Browser and Node.js 24 compatible. Pure: the
// verifier never fetches the manifest; callers pass it in explicitly.

import {
  isBase64Url32,
  isRfc3339UtcMillis,
  readExactObject,
} from "../schema/primitives.mjs";
import { STRICT_JSON_ERRORS, parseStrictJson } from "../schema/strict-json.mjs";
import { decodeStrictBase64 } from "./base64.mjs";
import { sha256Base64Url } from "./sha256.mjs";

export const MANIFEST_ERRORS = Object.freeze({
  MALFORMED_JSON: "MALFORMED_JSON",
  DUPLICATE_KEY: "DUPLICATE_KEY",
  INVALID_UNICODE: "INVALID_UNICODE",
  MANIFEST_TOO_LARGE: "MANIFEST_TOO_LARGE",
  INVALID_MANIFEST: "INVALID_MANIFEST",
});

export const KEY_ERRORS = Object.freeze({
  UNKNOWN_KEY: "UNKNOWN_KEY",
  FINGERPRINT_MISMATCH: "FINGERPRINT_MISMATCH",
  INVALID_KEY: "INVALID_KEY",
});

export const MAX_MANIFEST_KEYS = 32;

export const MANIFEST_LIMITS = Object.freeze({
  maxBytes: 64 * 1024,
  maxDepth: 8,
  // 2 top-level keys + 7 per key x 32 keys = 226.
  maxKeys: 256,
  maxKeyScalars: 128,
  integersOnly: true,
});

// A P-256 SPKI is 91 bytes (uncompressed point) or 59 (compressed). The
// schema bound is deliberately loose; the import step requires P-256.
const SPKI_BOUNDS = Object.freeze({
  maxEncodedLength: 344,
  minBytes: 1,
  maxBytes: 256,
});

const TOP_KEYS = Object.freeze(["schema_version", "keys"]);
const KEY_FIELDS = Object.freeze([
  "key_id",
  "key_spec",
  "key_usage",
  "algorithm",
  "spki_der",
  "status",
  "valid_from",
]);

const PARSER_TO_MANIFEST = Object.freeze({
  [STRICT_JSON_ERRORS.MALFORMED]: MANIFEST_ERRORS.MALFORMED_JSON,
  [STRICT_JSON_ERRORS.DUPLICATE_KEY]: MANIFEST_ERRORS.DUPLICATE_KEY,
  [STRICT_JSON_ERRORS.INVALID_UNICODE]: MANIFEST_ERRORS.INVALID_UNICODE,
  [STRICT_JSON_ERRORS.TOO_LARGE]: MANIFEST_ERRORS.MANIFEST_TOO_LARGE,
  [STRICT_JSON_ERRORS.LIMIT_EXCEEDED]: MANIFEST_ERRORS.INVALID_MANIFEST,
  [STRICT_JSON_ERRORS.NUMBER_NOT_ALLOWED]: MANIFEST_ERRORS.INVALID_MANIFEST,
});

/**
 * True for a plain, dense array whose own properties are exactly the
 * canonical indexes "0".."length-1" (all data properties) plus the standard
 * non-enumerable "length". Rejects extra string or symbol properties,
 * accessors (never invoked), holes, non-canonical index names and arrays
 * whose prototype is not Array.prototype (subclasses).
 *
 * @param {unknown} value
 */
function isExactArray(value) {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    return false;
  }
  const ownKeys = Reflect.ownKeys(value);
  const length = value.length;
  if (ownKeys.length !== length + 1) {
    return false;
  }
  for (const key of ownKeys) {
    if (typeof key !== "string") {
      return false;
    }
    if (key === "length") {
      continue;
    }
    if (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length) {
      return false;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) {
      return false;
    }
  }
  return true;
}

function fail(error) {
  return Object.freeze({ ok: false, error });
}

/**
 * Validate an in-memory manifest. Returns a new deeply frozen copy. Key IDs
 * must be unique; status is "active" or "retired" (a retired key still
 * verifies historical receipts; selecting a signing key is out of scope).
 * The SPKI fingerprint is checked at import time (importManifestKey).
 *
 * @param {unknown} value
 */
export function validateKeyManifestV1(value) {
  const top = readExactObject(value, TOP_KEYS);
  if (top === null || top.schema_version !== "1.0") {
    return fail(MANIFEST_ERRORS.INVALID_MANIFEST);
  }
  const list = top.keys;
  if (
    !isExactArray(list) ||
    list.length < 1 ||
    list.length > MAX_MANIFEST_KEYS
  ) {
    return fail(MANIFEST_ERRORS.INVALID_MANIFEST);
  }
  const seen = new Set();
  const keys = [];
  for (let index = 0; index < list.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(list, index);
    if (!descriptor || !("value" in descriptor)) {
      return fail(MANIFEST_ERRORS.INVALID_MANIFEST);
    }
    const key = readExactObject(descriptor.value, KEY_FIELDS);
    if (
      key === null ||
      !isBase64Url32(key.key_id) ||
      key.key_spec !== "ECC_NIST_P256" ||
      key.key_usage !== "SIGN_VERIFY" ||
      key.algorithm !== "ECDSA_SHA_256" ||
      decodeStrictBase64(key.spki_der, SPKI_BOUNDS) === null ||
      (key.status !== "active" && key.status !== "retired") ||
      !isRfc3339UtcMillis(key.valid_from)
    ) {
      return fail(MANIFEST_ERRORS.INVALID_MANIFEST);
    }
    if (seen.has(key.key_id)) {
      return fail(MANIFEST_ERRORS.INVALID_MANIFEST);
    }
    seen.add(key.key_id);
    keys.push(
      Object.freeze({
        key_id: /** @type {string} */ (key.key_id),
        key_spec: "ECC_NIST_P256",
        key_usage: "SIGN_VERIFY",
        algorithm: "ECDSA_SHA_256",
        spki_der: /** @type {string} */ (key.spki_der),
        status: /** @type {"active" | "retired"} */ (key.status),
        valid_from: /** @type {string} */ (key.valid_from),
      }),
    );
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({ schema_version: "1.0", keys: Object.freeze(keys) }),
  });
}

/**
 * Parse raw manifest JSON (string or UTF-8 bytes) with the Task 5.1 strict
 * scanner, then validate.
 *
 * @param {unknown} raw
 */
export function parseKeyManifestV1(raw) {
  const parsed = parseStrictJson(raw, MANIFEST_LIMITS);
  if (!parsed.ok) {
    return fail(
      PARSER_TO_MANIFEST[parsed.error] ?? MANIFEST_ERRORS.MALFORMED_JSON,
    );
  }
  return validateKeyManifestV1(parsed.value);
}

/**
 * key_id = base64url(SHA-256(SPKI DER bytes)).
 *
 * @param {Uint8Array} spkiBytes
 */
export async function spkiFingerprint(spkiBytes) {
  return sha256Base64Url(spkiBytes);
}

/**
 * Import SPKI DER as a non-extractable P-256 ECDSA verification key.
 * Refuses anything Web Crypto will not import as P-256 (RSA, Ed25519,
 * P-384, malformed SPKI) and any encoding that is not byte-identical to
 * Web Crypto's own canonical SPKI export (trailing data, compressed points).
 *
 * @param {Uint8Array} spkiBytes
 * @returns {Promise<CryptoKey | null>}
 */
export async function importP256Spki(spkiBytes) {
  if (!(spkiBytes instanceof Uint8Array)) {
    return null;
  }
  const subtle = globalThis.crypto.subtle;
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  try {
    // Canonical-encoding check with Web Crypto's own encoder: some engines
    // accept trailing data after the SPKI. Re-export (public material only)
    // and require byte equality; this probe key is discarded.
    const probe = await subtle.importKey(
      "spki",
      new Uint8Array(spkiBytes),
      algorithm,
      true,
      ["verify"],
    );
    const exported = new Uint8Array(await subtle.exportKey("spki", probe));
    if (
      exported.length !== spkiBytes.length ||
      exported.some((byte, i) => byte !== spkiBytes[i])
    ) {
      return null;
    }
    const key = await subtle.importKey(
      "spki",
      new Uint8Array(spkiBytes),
      algorithm,
      false,
      ["verify"],
    );
    const imported = /** @type {EcKeyAlgorithm} */ (key.algorithm);
    if (
      key.type !== "public" ||
      key.extractable !== false ||
      imported?.name !== "ECDSA" ||
      imported?.namedCurve !== "P-256" ||
      key.usages.length !== 1 ||
      key.usages[0] !== "verify"
    ) {
      return null;
    }
    return key;
  } catch {
    return null;
  }
}

/**
 * Exact key-ID lookup, fingerprint check, then import. No fallback to any
 * other key. The manifest must already be validated.
 *
 * @param {{ keys: ReadonlyArray<{ key_id: string, spki_der: string }> }} manifest
 * @param {string} keyId
 * @returns {Promise<Readonly<{ ok: true, value: CryptoKey } | { ok: false, error: string }>>}
 */
export async function importManifestKey(manifest, keyId) {
  const entry = manifest.keys.find((candidate) => candidate.key_id === keyId);
  if (!entry) {
    return fail(KEY_ERRORS.UNKNOWN_KEY);
  }
  const spki = decodeStrictBase64(entry.spki_der, SPKI_BOUNDS);
  if (spki === null) {
    return fail(KEY_ERRORS.INVALID_KEY);
  }
  if ((await spkiFingerprint(spki)) !== entry.key_id) {
    return fail(KEY_ERRORS.FINGERPRINT_MISMATCH);
  }
  const key = await importP256Spki(spki);
  if (key === null) {
    return fail(KEY_ERRORS.INVALID_KEY);
  }
  return Object.freeze({ ok: true, value: key });
}
