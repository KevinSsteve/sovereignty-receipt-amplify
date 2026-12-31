// TEMPORARY preview-only Task 7.M M5-E runtime-acceptance diagnostic: gate.
// DO NOT MERGE. Branch test/gpt-oss-m5e-runtime-acceptance must never be
// merged.
//
// Two phases, both refusing with the same generic 404:
//
// 1. Pre-body gate (method, server variables, clock and two headers only;
//    the body is never touched), in this order:
//    exact POST -> enablement exactly "true" -> exact preview `source-upload`
//    backend-branch ARN for this app and Region -> strict absolute UTC expiry
//    (in the future, at most two hours ahead), checked before the token ->
//    configured and presented token syntax -> constant-time comparison ->
//    strict JSON content type.
// 2. Body gate: at most MAX_BODY_BYTES raw bytes (stream cancelled at one
//    more byte), fatal UTF-8, strict JSON (no duplicate keys, no trailing
//    content), exactly { "nonce": "<bounded value>" }.
// 3. Post-body expiry recheck: the handler reads the clock again after the
//    body is complete and calls `isExpiryCurrentlyValid` once more, so a
//    request that started before expiry and finished after it is refused.
//
// The expiry rule is the same everywhere: the configured value is a strict
// UTC instant, `now` is strictly before it, and it is at most two hours
// ahead of `now`. After that configured instant every request is refused,
// permanently. The code cannot know when the value was configured; M5-E3
// generates and checks it (see the branch-local review plan).
//
// The token is read from the dedicated header only, never from the path,
// query, body, a cookie or another header. Pure apart from node:crypto. No
// logging, no AWS, no database.

import { createHash, timingSafeEqual } from "node:crypto";

import {
  isJsonContentType,
  readBoundedBody,
} from "../../http/bounded-body.mjs";
import { parseStrictJson } from "../../schema/strict-json.mjs";

/** The three temporary preview-only variables. */
export const DIAGNOSTIC_ENV = Object.freeze({
  ENABLED: "SOVEREIGNTY_M5E_DIAGNOSTIC_ENABLED",
  TOKEN: "SOVEREIGNTY_M5E_DIAGNOSTIC_TOKEN",
  EXPIRES_AT: "SOVEREIGNTY_M5E_DIAGNOSTIC_EXPIRES_AT",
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
const TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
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
 * The one expiry rule, shared by the pre-body gate and the post-body
 * recheck: a valid strict UTC instant, `now` strictly before it, and at most
 * MAX_EXPIRY_HORIZON_MS ahead of `now`.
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
 * Constant-time comparison of two token strings: both are hashed to the same
 * fixed length first, so timingSafeEqual never sees different lengths.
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
 * @returns {Promise<Readonly<{ ok: true } | { ok: false }>>}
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
  // The nonce only proves a fresh, well-formed request. It is never echoed,
  // stored or returned.
  return Object.freeze({ ok: true });
}
