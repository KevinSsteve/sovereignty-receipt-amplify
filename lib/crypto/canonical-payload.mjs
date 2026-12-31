// RFC 8785 (JCS) canonicalization of receipt payload v1, the payload hash,
// and the unsigned-receipt preparation boundary for later KMS signing.
//
// Signing boundary: KMS (Task 8.1) signs the exact canonical payload bytes
// with MessageType=RAW and ECDSA_SHA_256, and applies SHA-256 itself. Never
// pass payload_hash as the RAW message, and never pre-hash the canonical
// bytes for a RAW call. payload_hash is recorded separately as the envelope
// receipt_hash and the next receipt's previous_receipt_hash.
//
// Not implemented here: DER/SPKI conversion and browser verification
// (Task 5.3), KMS signing and signed-envelope construction (Task 8.1).

import canonicalize from "canonicalize";

import {
  validateReceiptPayload,
  validateReceiptPayloadV1,
  validateReceiptPayloadV2,
} from "../schema/receipt.mjs";
import { sha256Base64Url } from "./sha256.mjs";
import { verifyContentBinding } from "./content-binding.mjs";

/** KMS Sign with MessageType RAW accepts at most 4,096 bytes. */
export const MAX_CANONICAL_PAYLOAD_BYTES = 4096;

export const CANONICAL_ERRORS = Object.freeze({
  INVALID_PAYLOAD: "INVALID_PAYLOAD",
  CANONICAL_PAYLOAD_TOO_LARGE: "CANONICAL_PAYLOAD_TOO_LARGE",
  CONTENT_BINDING_MISMATCH: "CONTENT_BINDING_MISMATCH",
  INVALID_TEXT: "INVALID_TEXT",
});

function fail(error) {
  return Object.freeze({ ok: false, error });
}

/**
 * JCS-canonicalize an already-validated JSON value and enforce a byte limit.
 * Generic building block; callers in this module only pass validated v1
 * payloads. Returns no partial output on failure.
 *
 * @param {unknown} value
 * @param {number} [maxBytes]
 */
export function canonicalizeWithinLimit(
  value,
  maxBytes = MAX_CANONICAL_PAYLOAD_BYTES,
) {
  let text;
  try {
    text = canonicalize(value);
  } catch {
    return fail(CANONICAL_ERRORS.INVALID_PAYLOAD);
  }
  if (typeof text !== "string") {
    return fail(CANONICAL_ERRORS.INVALID_PAYLOAD);
  }
  // UTF-16 length is a lower bound on UTF-8 length: cheap early refusal.
  if (text.length > maxBytes) {
    return fail(CANONICAL_ERRORS.CANONICAL_PAYLOAD_TOO_LARGE);
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > maxBytes) {
    return fail(CANONICAL_ERRORS.CANONICAL_PAYLOAD_TOO_LARGE);
  }
  return Object.freeze({ ok: true, value: Object.freeze({ text, bytes }) });
}

/**
 * Canonical UTF-8 bytes of a receipt payload v1. The input is re-validated
 * against the Task 5.1 contract; anything else is refused. The returned
 * `bytes` is a fresh Uint8Array owned by the caller.
 *
 * @param {unknown} payload
 * @returns {Readonly<{ ok: true, value: Readonly<{ payload: object, text: string, bytes: Uint8Array }> } | { ok: false, error: string }>}
 */
export function canonicalizeReceiptPayloadV1(payload) {
  return canonicalizeWith(validateReceiptPayloadV1, payload);
}

/**
 * Canonical bytes of a receipt payload of schema 2.0 only (new receipts).
 *
 * @param {unknown} payload
 */
export function canonicalizeReceiptPayloadV2(payload) {
  return canonicalizeWith(validateReceiptPayloadV2, payload);
}

/**
 * Canonical bytes of a receipt payload of schema 1.0 or 2.0 (verification of
 * historical and new receipts).
 *
 * @param {unknown} payload
 */
export function canonicalizeReceiptPayload(payload) {
  return canonicalizeWith(validateReceiptPayload, payload);
}

/**
 * @param {(value: unknown) => { ok: boolean, value?: any }} validator
 * @param {unknown} payload
 */
function canonicalizeWith(validator, payload) {
  const validated = validator(payload);
  if (!validated.ok) {
    return fail(CANONICAL_ERRORS.INVALID_PAYLOAD);
  }
  const canonical = canonicalizeWithinLimit(validated.value);
  if (!canonical.ok) {
    return canonical;
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      payload: validated.value,
      text: canonical.value.text,
      bytes: canonical.value.bytes,
    }),
  });
}

/**
 * payload_hash = SHA-256(canonical payload bytes), strict base64url.
 * Takes the canonical bytes only: never the envelope, never an object.
 *
 * @param {Uint8Array} canonicalBytes
 */
export async function payloadHashFromCanonicalBytes(canonicalBytes) {
  if (!(canonicalBytes instanceof Uint8Array)) {
    throw new TypeError("payload hash requires canonical payload bytes");
  }
  return sha256Base64Url(canonicalBytes);
}

/**
 * payload_hash of a receipt payload v1 (validated and canonicalized here).
 *
 * @param {unknown} payload
 */
export async function computePayloadHash(payload) {
  const canonical = canonicalizeReceiptPayloadV1(payload);
  if (!canonical.ok) {
    return canonical;
  }
  return Object.freeze({
    ok: true,
    value: await payloadHashFromCanonicalBytes(canonical.value.bytes),
  });
}

/**
 * payload_hash of a receipt payload of schema 1.0 or 2.0 (validated and
 * canonicalized here).
 *
 * @param {unknown} payload
 */
export async function computeReceiptPayloadHash(payload) {
  const canonical = canonicalizeReceiptPayload(payload);
  if (!canonical.ok) {
    return canonical;
  }
  return Object.freeze({
    ok: true,
    value: await payloadHashFromCanonicalBytes(canonical.value.bytes),
  });
}

/**
 * Unsigned-receipt preparation boundary. Input: a payload v1 whose
 * content_binding was created for these exact texts, plus the texts. The
 * binding is re-verified (both must match), then the payload is
 * canonicalized and hashed.
 *
 * Returns only the validated payload, canonical text and bytes, and the
 * payload hash. Never returns the prompt, the response, a signature or an
 * envelope.
 *
 * canonical_payload_bytes is what a later RAW KMS signing call receives;
 * payload_hash is for the envelope receipt_hash and chaining, not signing.
 *
 * @param {{ payload: unknown, prompt: string, response: string }} input
 */
export async function prepareUnsignedReceipt(input) {
  return prepareWith(canonicalizeReceiptPayloadV1, input);
}

/**
 * The same preparation boundary for new receipts: schema 2.0 only. A 1.0
 * payload is refused, so the server can never sign a new v1 receipt.
 *
 * @param {{ payload: unknown, prompt: string, response: string }} input
 */
export async function prepareUnsignedReceiptV2(input) {
  return prepareWith(canonicalizeReceiptPayloadV2, input);
}

/**
 * @param {(payload: unknown) => any} canonicalizer
 * @param {{ payload: unknown, prompt: string, response: string }} input
 */
async function prepareWith(canonicalizer, input) {
  const canonical = canonicalizer(input?.payload);
  if (!canonical.ok) {
    return canonical;
  }
  const binding = await verifyContentBinding(
    canonical.value.payload.content_binding,
    { prompt: input?.prompt, response: input?.response },
  );
  if (!binding.ok) {
    return fail(
      binding.error === "INVALID_TEXT"
        ? CANONICAL_ERRORS.INVALID_TEXT
        : CANONICAL_ERRORS.INVALID_PAYLOAD,
    );
  }
  if (binding.value.input !== "match" || binding.value.output !== "match") {
    return fail(CANONICAL_ERRORS.CONTENT_BINDING_MISMATCH);
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      payload: canonical.value.payload,
      canonical_payload: canonical.value.text,
      canonical_payload_bytes: canonical.value.bytes,
      payload_hash: await payloadHashFromCanonicalBytes(canonical.value.bytes),
    }),
  });
}
