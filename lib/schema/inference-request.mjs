// Strict inference request: exactly {"prompt": <string>}.
// Pure: no I/O, no logging, no environment access. The accepted prompt is the
// exact decoded string: no trimming, normalization or line-ending changes.

import {
  isUnicodeScalarString,
  plainObjectKeys,
  utf8ByteLength,
} from "./primitives.mjs";
import { STRICT_JSON_ERRORS, parseStrictJson } from "./strict-json.mjs";

export const REQUEST_ERRORS = Object.freeze({
  MALFORMED_JSON: "MALFORMED_JSON",
  DUPLICATE_KEY: "DUPLICATE_KEY",
  INVALID_REQUEST: "INVALID_REQUEST",
  INVALID_UNICODE: "INVALID_UNICODE",
  PROMPT_TOO_LARGE: "PROMPT_TOO_LARGE",
  POLICY_DENIED: "POLICY_DENIED",
});

export const REQUEST_LIMITS = Object.freeze({
  maxBytes: 32 * 1024,
  maxDepth: 8,
  maxKeys: 64,
  maxKeyScalars: 128,
  // Requests have no numeric field; any number makes the request invalid at
  // the schema step, so non-integers are tolerated by the scanner here and
  // an override key with a fractional value is still POLICY_DENIED.
  integersOnly: false,
});

export const MAX_PROMPT_BYTES = 4000;

const RESERVED_OVERRIDE_NAMES = Object.freeze(
  new Set([
    "owner",
    "ownerid",
    "user",
    "userid",
    "role",
    "model",
    "modelid",
    "profile",
    "profileid",
    "inferenceprofile",
    "inferenceprofileid",
    "region",
    "sourceregion",
    "project",
    "projectid",
    "projectidentifier",
    "routing",
    "routingmode",
    "policy",
    "policyid",
    "provider",
    "application",
    "applicationid",
    "keyid",
  ]),
);

const PARSER_TO_REQUEST = Object.freeze({
  [STRICT_JSON_ERRORS.MALFORMED]: REQUEST_ERRORS.MALFORMED_JSON,
  [STRICT_JSON_ERRORS.DUPLICATE_KEY]: REQUEST_ERRORS.DUPLICATE_KEY,
  [STRICT_JSON_ERRORS.INVALID_UNICODE]: REQUEST_ERRORS.INVALID_UNICODE,
  // Only a prompt can legitimately make a request large; 32 KiB holds a
  // 4,000-byte prompt even when fully \u-escaped.
  [STRICT_JSON_ERRORS.TOO_LARGE]: REQUEST_ERRORS.PROMPT_TOO_LARGE,
  [STRICT_JSON_ERRORS.LIMIT_EXCEEDED]: REQUEST_ERRORS.INVALID_REQUEST,
  [STRICT_JSON_ERRORS.NUMBER_NOT_ALLOWED]: REQUEST_ERRORS.INVALID_REQUEST,
});

/**
 * True when a top-level key is a reserved policy-override name: an all-ASCII
 * key that, lowercased with "_" and "-" removed, is in the explicit set.
 * Exact set membership only: no substring or fuzzy matching.
 *
 * @param {string} key
 */
export function isPolicyOverrideKey(key) {
  if (!/^[\x00-\x7f]+$/.test(key)) {
    return false;
  }
  return RESERVED_OVERRIDE_NAMES.has(key.toLowerCase().replace(/[_-]/g, ""));
}

/** @param {string} error */
function fail(error) {
  return Object.freeze({ ok: false, error });
}

/**
 * Parse and classify a raw request body.
 *
 * Order: parser errors (duplicate keys and syntax first), then non-object,
 * then policy-override keys, then unknown keys, then the prompt itself.
 *
 * @param {unknown} raw string or Uint8Array
 * @returns {Readonly<{ ok: true, value: Readonly<{ prompt: string }> } | { ok: false, error: string }>}
 */
export function parseInferenceRequest(raw) {
  const parsed = parseStrictJson(raw, REQUEST_LIMITS);
  if (!parsed.ok) {
    return fail(
      PARSER_TO_REQUEST[parsed.error] ?? REQUEST_ERRORS.MALFORMED_JSON,
    );
  }
  const keys = plainObjectKeys(parsed.value);
  if (keys === null) {
    return fail(REQUEST_ERRORS.INVALID_REQUEST);
  }
  if (keys.some(isPolicyOverrideKey)) {
    return fail(REQUEST_ERRORS.POLICY_DENIED);
  }
  if (keys.length !== 1 || keys[0] !== "prompt") {
    return fail(REQUEST_ERRORS.INVALID_REQUEST);
  }
  const prompt = /** @type {Record<string, unknown>} */ (parsed.value).prompt;
  if (typeof prompt !== "string" || prompt.length === 0) {
    return fail(REQUEST_ERRORS.INVALID_REQUEST);
  }
  if (!isUnicodeScalarString(prompt)) {
    return fail(REQUEST_ERRORS.INVALID_UNICODE);
  }
  if (utf8ByteLength(prompt) > MAX_PROMPT_BYTES) {
    return fail(REQUEST_ERRORS.PROMPT_TOO_LARGE);
  }
  return Object.freeze({ ok: true, value: Object.freeze({ prompt }) });
}
