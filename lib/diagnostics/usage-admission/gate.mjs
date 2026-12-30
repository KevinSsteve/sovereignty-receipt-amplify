// TEMPORARY preview-only Task 7.2 usage-admission diagnostic: request gate.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.
//
// Two phases, both refusing with the same generic 404:
//
// 1. Pre-body gate (method, headers, server variables and clock only; the
//    body is never touched): method, enablement, the exact preview
//    `source-upload` backend-branch ARN, the absolute expiry (before the
//    token), the token, the JSON content type.
// 2. Body gate: at most MAX_BODY_BYTES raw bytes (stream cancelled at one
//    more byte), fatal UTF-8, strict JSON, exactly { nonce, phase } with a
//    bounded nonce and an allow-listed phase.
//
// Pure apart from node:crypto (constant-time token comparison). No logging,
// no AWS, no database.

import { createHash, timingSafeEqual } from "node:crypto";

import {
  isJsonContentType,
  readBoundedBody,
} from "../../http/bounded-body.mjs";
import { parseStrictJson } from "../../schema/strict-json.mjs";

export const DIAGNOSTIC_ENV = Object.freeze({
  ENABLED: "SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_ENABLED",
  TOKEN: "SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_TOKEN",
  EXPIRES_AT: "SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_EXPIRES_AT",
});

/** Documented platform variable that bounds the diagnostic to preview. */
export const PLATFORM_ENV = Object.freeze({
  BACKEND_BRANCH_ARN: "AMPLIFY_BACKEND_BRANCH_ARN",
});

export const TOKEN_HEADER = "x-sovereignty-diagnostic-token";
export const MAX_EXPIRY_HORIZON_MS = 2 * 60 * 60 * 1000;
export const MAX_BODY_BYTES = 512;

/** The only accepted phases. */
export const PHASES = Object.freeze([
  "guest_burst",
  "guest_once",
  "authenticated_once",
  "authenticated_batch",
  "guest_at_daily_limit",
  "timeout_probe",
]);

export const PREVIEW_BRANCH_ARN =
  /^arn:aws:amplifygen3:eu-west-1:[0-9]{12}:app\/sovereignty-receipt\/environment\/preview\/branch\/source-upload$/;

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
const EXPIRY =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;
const BODY_LIMITS = Object.freeze({
  maxBytes: MAX_BODY_BYTES,
  maxDepth: 1,
  maxKeys: 2,
  maxKeyScalars: 16,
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

/** @param {string} a @param {string} b */
function sameToken(a, b) {
  const x = createHash("sha256").update(a, "utf8").digest();
  const y = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(x, y);
}

/**
 * Phase 1: method, server variables, clock and headers only.
 *
 * @param {{ method: string, env: Readonly<Record<string, string | undefined>>, header: (name: string) => string | null, now: number }} input
 */
export function evaluatePreBodyGate({ method, env, header, now }) {
  if (method !== "POST") return REFUSED;
  if (env[DIAGNOSTIC_ENV.ENABLED] !== "true") return REFUSED;
  if (!PREVIEW_BRANCH_ARN.test(env[PLATFORM_ENV.BACKEND_BRANCH_ARN] ?? "")) {
    return REFUSED;
  }
  const expiry = parseExpiry(env[DIAGNOSTIC_ENV.EXPIRES_AT]);
  if (!Number.isFinite(now) || expiry === null) return REFUSED;
  if (now >= expiry || expiry - now > MAX_EXPIRY_HORIZON_MS) return REFUSED;
  const configured = env[DIAGNOSTIC_ENV.TOKEN] ?? "";
  const presented = header(TOKEN_HEADER) ?? "";
  if (!TOKEN.test(configured) || !TOKEN.test(presented)) return REFUSED;
  if (!sameToken(configured, presented)) return REFUSED;
  if (!isJsonContentType(header("content-type"))) return REFUSED;
  return Object.freeze({ ok: true });
}

/**
 * Phase 2: bounded read and strict { nonce, phase }.
 *
 * @param {ReadableStream<Uint8Array> | null} stream
 * @returns {Promise<Readonly<{ ok: true, nonce: string, phase: string } | { ok: false }>>}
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
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys[0] !== "nonce" || keys[1] !== "phase") {
    return REFUSED;
  }
  const { nonce, phase } = /** @type {Record<string, unknown>} */ (body);
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return REFUSED;
  if (typeof phase !== "string" || !PHASES.includes(phase)) return REFUSED;
  return Object.freeze({ ok: true, nonce, phase });
}
