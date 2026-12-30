// Content binding (design.md 6.2): domain-separated, salted SHA-256 over the
// exact UTF-8 bytes of the prompt and the response.
//
//   input_hash  = SHA-256("sovereignty-receipt:v1:input"  || 0x00 || salt || UTF8(prompt))
//   output_hash = SHA-256("sovereignty-receipt:v1:output" || 0x00 || salt || UTF8(response))
//
// One fresh 32-byte salt per receipt binds both. Texts are never returned,
// stored or logged here. Browser and Node.js 24 compatible.

import {
  decodeStrictBase64Url,
  encodeBase64Url,
  readExactObject,
} from "../schema/primitives.mjs";
import {
  bytesEqualConstantTime,
  concatBytes,
  encodeUtf8Exact,
  sha256Bytes,
} from "./sha256.mjs";

export const SALT_BYTES = 32;

// Domain prefixes as explicit bytes: the ASCII label followed by one NUL.
// Private; domainPrefix() hands out copies so importers cannot mutate them.
const INPUT_DOMAIN = new TextEncoder().encode(
  "sovereignty-receipt:v1:input\u0000",
);
const OUTPUT_DOMAIN = new TextEncoder().encode(
  "sovereignty-receipt:v1:output\u0000",
);

/** @param {"input" | "output"} kind */
export function domainPrefix(kind) {
  return new Uint8Array(kind === "input" ? INPUT_DOMAIN : OUTPUT_DOMAIN);
}

export const CONTENT_BINDING_ERRORS = Object.freeze({
  INVALID_TEXT: "INVALID_TEXT",
  INVALID_SALT: "INVALID_SALT",
  RANDOM_SOURCE_FAILED: "RANDOM_SOURCE_FAILED",
  INVALID_CONTENT_BINDING: "INVALID_CONTENT_BINDING",
});

const BINDING_KEYS = Object.freeze([
  "algorithm",
  "text_encoding",
  "salt",
  "input_hash",
  "output_hash",
]);
const B32 = Object.freeze({ maxEncodedLength: 43, minBytes: 32, maxBytes: 32 });

/**
 * Default secure random source: Web Crypto getRandomValues (CSPRNG in both
 * Node.js and browsers).
 *
 * @param {number} length
 * @returns {Uint8Array}
 */
export function secureRandomBytes(length) {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/**
 * @param {Uint8Array} domain
 * @param {Uint8Array} salt 32 bytes
 * @param {unknown} text
 * @returns {Promise<Uint8Array | null>}
 */
async function bindingDigest(domain, salt, text) {
  const textBytes = encodeUtf8Exact(text);
  if (textBytes === null) {
    return null;
  }
  return sha256Bytes(concatBytes([domain, salt, textBytes]));
}

function fail(error) {
  return Object.freeze({ ok: false, error });
}

/**
 * Hash one text with an explicit salt. Exposed for deterministic vectors and
 * for verification; production receipts use createContentBinding.
 *
 * @param {"input" | "output"} kind
 * @param {Uint8Array} salt
 * @param {string} text
 */
export async function hashBoundText(kind, salt, text) {
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) {
    return fail(CONTENT_BINDING_ERRORS.INVALID_SALT);
  }
  const domain =
    kind === "input" ? INPUT_DOMAIN : kind === "output" ? OUTPUT_DOMAIN : null;
  if (domain === null) {
    return fail(CONTENT_BINDING_ERRORS.INVALID_TEXT);
  }
  const digest = await bindingDigest(domain, salt, text);
  if (digest === null) {
    return fail(CONTENT_BINDING_ERRORS.INVALID_TEXT);
  }
  return Object.freeze({ ok: true, value: encodeBase64Url(digest) });
}

/**
 * Create the content_binding object for one receipt.
 *
 * @param {{ prompt: string, response: string }} texts
 * @param {{ randomBytes?: (length: number) => Uint8Array }} [options]
 *   randomBytes is injectable for deterministic tests only.
 * @returns {Promise<Readonly<{ ok: true, value: Readonly<{ algorithm: "SHA-256", text_encoding: "UTF-8", salt: string, input_hash: string, output_hash: string }> } | { ok: false, error: string }>>}
 */
export async function createContentBinding(texts, options = {}) {
  const prompt = texts?.prompt;
  const response = texts?.response;
  const promptBytes = encodeUtf8Exact(prompt);
  const responseBytes = encodeUtf8Exact(response);
  if (promptBytes === null || responseBytes === null) {
    return fail(CONTENT_BINDING_ERRORS.INVALID_TEXT);
  }

  const source = options.randomBytes ?? secureRandomBytes;
  let salt;
  try {
    salt = source(SALT_BYTES);
  } catch {
    return fail(CONTENT_BINDING_ERRORS.RANDOM_SOURCE_FAILED);
  }
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) {
    return fail(CONTENT_BINDING_ERRORS.RANDOM_SOURCE_FAILED);
  }
  // Own copy, so a provider cannot change the salt after the fact.
  salt = new Uint8Array(salt);

  const [inputDigest, outputDigest] = await Promise.all([
    sha256Bytes(concatBytes([INPUT_DOMAIN, salt, promptBytes])),
    sha256Bytes(concatBytes([OUTPUT_DOMAIN, salt, responseBytes])),
  ]);

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      algorithm: "SHA-256",
      text_encoding: "UTF-8",
      salt: encodeBase64Url(salt),
      input_hash: encodeBase64Url(inputDigest),
      output_hash: encodeBase64Url(outputDigest),
    }),
  });
}

/**
 * Compare supplied texts against a content_binding object. Each verdict is
 * "match", "mismatch" or "not_supplied", independently. The result never
 * contains the supplied text. This verdict is separate from, and does not
 * affect, receipt signature validity.
 *
 * @param {unknown} binding
 * @param {{ prompt?: string, response?: string }} [supplied]
 */
export async function verifyContentBinding(binding, supplied = {}) {
  const record = readExactObject(binding, BINDING_KEYS);
  if (
    record === null ||
    record.algorithm !== "SHA-256" ||
    record.text_encoding !== "UTF-8"
  ) {
    return fail(CONTENT_BINDING_ERRORS.INVALID_CONTENT_BINDING);
  }
  const salt = decodeStrictBase64Url(record.salt, B32);
  const inputHash = decodeStrictBase64Url(record.input_hash, B32);
  const outputHash = decodeStrictBase64Url(record.output_hash, B32);
  if (salt === null || inputHash === null || outputHash === null) {
    return fail(CONTENT_BINDING_ERRORS.INVALID_CONTENT_BINDING);
  }

  const prompt = supplied?.prompt;
  const response = supplied?.response;
  if (
    (prompt !== undefined && encodeUtf8Exact(prompt) === null) ||
    (response !== undefined && encodeUtf8Exact(response) === null)
  ) {
    return fail(CONTENT_BINDING_ERRORS.INVALID_TEXT);
  }

  const verdict = async (text, domain, expected) => {
    if (text === undefined) {
      return "not_supplied";
    }
    const digest = await bindingDigest(domain, salt, text);
    return bytesEqualConstantTime(/** @type {Uint8Array} */ (digest), expected)
      ? "match"
      : "mismatch";
  };

  const [input, output] = await Promise.all([
    verdict(prompt, INPUT_DOMAIN, inputHash),
    verdict(response, OUTPUT_DOMAIN, outputHash),
  ]);
  return Object.freeze({ ok: true, value: Object.freeze({ input, output }) });
}
