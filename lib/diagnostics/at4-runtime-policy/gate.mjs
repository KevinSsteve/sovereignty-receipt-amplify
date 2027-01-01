// TEMPORARY preview-only AT-4 runtime-policy diagnostic (gpt-oss): gate.
// DO NOT MERGE. Branch test/at4-gpt-oss-runtime-policy must never be merged.
//
// Adapted from the Task 6.3 harness (test/preview-runtime-policy, dc5cb17)
// and the M5-E controls (test/gpt-oss-m5e-runtime-acceptance, 0078287).
//
// Every refusal is the same generic 404. Order:
// 1. Pre-body gate (method, server variables, clock and two headers only;
//    the body is never touched): exact POST -> enablement exactly "true" ->
//    exact preview `source-upload` backend-branch ARN for this app and
//    Region -> strict absolute UTC expiry, in the future and at most two
//    hours ahead, checked before the token -> configured and presented token
//    syntax -> constant-time comparison -> strict JSON content type.
// 2. Body gate: at most MAX_BODY_BYTES raw bytes, fatal UTF-8, strict JSON,
//    exactly { "nonce": "<bounded value>" }. The nonce is never echoed.
// 3. Post-body expiry recheck with a fresh clock reading (in the handler).
//
// The expiry cap: the code cannot see when the variable was set, so the rule
// is "now < expiry <= now + 2 h" at every check. The gate plan sets the
// expiry to at most two hours after the moment it sets the variable, and the
// cap guarantees that no request is accepted more than two hours before the
// configured instant.
//
// Pure apart from node:crypto. No logging, no AWS, no database.

import { createHash, timingSafeEqual } from "node:crypto";

import {
  isJsonContentType,
  readBoundedBody,
} from "../../http/bounded-body.mjs";
import { parseStrictJson } from "../../schema/strict-json.mjs";

/** The temporary preview-only variables (the token and ARN are sensitive). */
export const DIAGNOSTIC_ENV = Object.freeze({
  ENABLED: "SOVEREIGNTY_AT4_DIAGNOSTIC_ENABLED",
  TOKEN: "SOVEREIGNTY_AT4_DIAGNOSTIC_TOKEN",
  EXPIRES_AT: "SOVEREIGNTY_AT4_DIAGNOSTIC_EXPIRES_AT",
  PRODUCTION_KMS_KEY_ARN: "SOVEREIGNTY_AT4_PRODUCTION_KMS_KEY_ARN",
});

/** Documented platform variable that bounds the diagnostic to preview. */
export const PLATFORM_ENV = Object.freeze({
  BACKEND_BRANCH_ARN: "AMPLIFY_BACKEND_BRANCH_ARN",
});

export const TOKEN_HEADER = "x-sovereignty-diagnostic-token";
export const MAX_EXPIRY_HORIZON_MS = 2 * 60 * 60 * 1000;
export const MAX_BODY_BYTES = 256;

export const PREVIEW_BRANCH_ARN =
  /^arn:aws:amplifygen3:eu-west-1:[0-9]{12}:app\/sovereignty-receipt\/environment\/preview\/branch\/source-upload$/;

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
// 32 random bytes are 43 unpadded base64url characters.
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const EXPIRY =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;
const BODY_LIMITS = Object.freeze({
  maxBytes: MAX_BODY_BYTES,
  maxDepth: 1,
  maxKeys: 1,
  maxKeyScalars: 8,
  integersOnly: true,
});

const REFUSED = Object.freeze({ ok: false });

/**
 * Strict RFC 3339 UTC instant, round-trip checked.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseExpiry(value) {
  if (typeof value !== "string" || !EXPIRY.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const expected = value.includes(".") ? value : value.replace("Z", ".000Z");
  return new Date(ms).toISOString() === expected ? ms : null;
}

/**
 * The one expiry rule, used before the token and again after the body.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {number} now
 */
export function isExpiryCurrentlyValid(env, now) {
  const expiry = parseExpiry(env[DIAGNOSTIC_ENV.EXPIRES_AT]);
  if (!Number.isFinite(now) || expiry === null) return false;
  return now < expiry && expiry - now <= MAX_EXPIRY_HORIZON_MS;
}

/**
 * Constant-time comparison over fixed-length digests.
 *
 * @param {string} a
 * @param {string} b
 */
export function sameToken(a, b) {
  const x = createHash("sha256").update(a, "utf8").digest();
  const y = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(x, y);
}

/**
 * Phase 1: method, server variables, clock and headers only.
 *
 * @param {{
 *   method: string,
 *   env: Readonly<Record<string, string | undefined>>,
 *   header: (name: string) => string | null,
 *   now: number,
 *   compare?: (a: string, b: string) => boolean,
 * }} input `compare` is a test seam; it defaults to the constant-time one
 */
export function evaluatePreBodyGate({
  method,
  env,
  header,
  now,
  compare = sameToken,
}) {
  if (method !== "POST") return REFUSED;
  if (env[DIAGNOSTIC_ENV.ENABLED] !== "true") return REFUSED;
  if (!PREVIEW_BRANCH_ARN.test(env[PLATFORM_ENV.BACKEND_BRANCH_ARN] ?? "")) {
    return REFUSED;
  }
  if (!isExpiryCurrentlyValid(env, now)) return REFUSED;
  const configured = env[DIAGNOSTIC_ENV.TOKEN] ?? "";
  const presented = header(TOKEN_HEADER) ?? "";
  if (!TOKEN.test(configured) || !TOKEN.test(presented)) return REFUSED;
  if (!compare(configured, presented)) return REFUSED;
  if (!isJsonContentType(header("content-type"))) return REFUSED;
  return Object.freeze({ ok: true });
}

/**
 * Phase 2: bounded read and strict { nonce }.
 *
 * @param {ReadableStream<Uint8Array> | null} stream
 * @returns {Promise<Readonly<{ ok: boolean }>>}
 */
export async function evaluateBody(stream) {
  const read = await readBoundedBody(stream, MAX_BODY_BYTES);
  if (!read.ok) return REFUSED;
  const parsed = parseStrictJson(read.bytes, BODY_LIMITS);
  if (!parsed.ok) return REFUSED;
  const body = parsed.value;
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.getPrototypeOf(body) !== Object.prototype
  ) {
    return REFUSED;
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "nonce") return REFUSED;
  const { nonce } = /** @type {Record<string, unknown>} */ (body);
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return REFUSED;
  return Object.freeze({ ok: true });
}
