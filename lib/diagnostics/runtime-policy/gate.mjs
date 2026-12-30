// TEMPORARY preview-only Task 6.3 runtime-policy diagnostic: request gate.
// This branch (test/preview-runtime-policy) must never be merged.
//
// The gate decides, before any AWS call, whether a request may run the fixed
// diagnostic matrix. Every refusal is the same generic 404, so a caller cannot
// tell "disabled", "expired", "wrong token" and "bad body" apart. The order is
// fixed: method, enablement, environment, server clock (expiry), token, body.
//
// Pure apart from node:crypto (constant-time token comparison). No I/O, no
// logging, no AWS.

import { createHash, timingSafeEqual } from "node:crypto";

import { parseStrictJson } from "../../schema/strict-json.mjs";

export const DIAGNOSTIC_ENV = Object.freeze({
  ENABLED: "SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_ENABLED",
  TOKEN: "SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_TOKEN",
  EXPIRES_AT: "SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_EXPIRES_AT",
  KMS_KEY_ARN: "SOVEREIGNTY_PREVIEW_KMS_KEY_ARN",
});

/** Platform variables the gate requires (set by Amplify for each deployment). */
export const PLATFORM_ENV = Object.freeze({
  ENVIRONMENT_NAME: "AMPLIFY_ENVIRONMENT_NAME",
  BACKEND_BRANCH_ARN: "AMPLIFY_BACKEND_BRANCH_ARN",
});

/** The request header that carries the dedicated diagnostic token. */
export const TOKEN_HEADER = "x-sovereignty-diagnostic-token";

/** Code-enforced maximum distance between now and the configured expiry. */
export const MAX_EXPIRY_HORIZON_MS = 2 * 60 * 60 * 1000;
export const MAX_BODY_BYTES = 256;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
const EXPIRY =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;
const PREVIEW_BRANCH_ARN =
  /^arn:aws:amplifygen3:eu-west-1:[0-9]{12}:app\/sovereignty-receipt\/environment\/preview\/branch\/source-upload$/;
const BODY_LIMITS = Object.freeze({
  maxBytes: MAX_BODY_BYTES,
  maxDepth: 1,
  maxKeys: 1,
  maxKeyScalars: 16,
  integersOnly: true,
});

const REFUSED = Object.freeze({ ok: false });

/**
 * Strict RFC 3339 UTC instant (seconds or milliseconds), round-trip checked.
 *
 * @param {unknown} value
 * @returns {number | null} epoch milliseconds
 */
export function parseExpiry(value) {
  if (typeof value !== "string" || !EXPIRY.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const canonical = new Date(ms).toISOString();
  const expected = value.includes(".") ? value : value.replace("Z", ".000Z");
  return canonical === expected ? ms : null;
}

/**
 * @param {string} a
 * @param {string} b
 */
function sameToken(a, b) {
  const x = createHash("sha256").update(a, "utf8").digest();
  const y = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(x, y);
}

/**
 * @typedef {object} GateInput
 * @property {string} method
 * @property {Readonly<Record<string, string | undefined>>} env
 * @property {(name: string) => string | null} header
 * @property {string} bodyText
 * @property {number} now epoch milliseconds (server clock)
 */

/**
 * @param {GateInput} input
 * @returns {{ ok: true, nonce: string } | { ok: false }}
 */
export function evaluateGate(input) {
  const { method, env, header, bodyText, now } = input;
  if (method !== "POST") return REFUSED;
  if (env[DIAGNOSTIC_ENV.ENABLED] !== "true") return REFUSED;
  if (env[PLATFORM_ENV.ENVIRONMENT_NAME] !== "preview") return REFUSED;
  if (!PREVIEW_BRANCH_ARN.test(env[PLATFORM_ENV.BACKEND_BRANCH_ARN] ?? "")) {
    return REFUSED;
  }

  // Server clock first: an expired or out-of-horizon window refuses before
  // the token or the body is looked at.
  const expiry = parseExpiry(env[DIAGNOSTIC_ENV.EXPIRES_AT]);
  if (!Number.isFinite(now) || expiry === null) return REFUSED;
  if (now >= expiry || expiry - now > MAX_EXPIRY_HORIZON_MS) return REFUSED;

  const configured = env[DIAGNOSTIC_ENV.TOKEN] ?? "";
  const presented = header(TOKEN_HEADER) ?? "";
  if (!TOKEN.test(configured) || !TOKEN.test(presented)) return REFUSED;
  if (!sameToken(configured, presented)) return REFUSED;

  const type = (header("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json") return REFUSED;
  if (typeof bodyText !== "string" || bodyText.length > MAX_BODY_BYTES) {
    return REFUSED;
  }
  const parsed = parseStrictJson(bodyText, BODY_LIMITS);
  if (!parsed.ok) return REFUSED;
  const body = parsed.value;
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !Object.hasOwn(body, "nonce")
  ) {
    return REFUSED;
  }
  const nonce = /** @type {Record<string, unknown>} */ (body).nonce;
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return REFUSED;
  return Object.freeze({ ok: true, nonce });
}
