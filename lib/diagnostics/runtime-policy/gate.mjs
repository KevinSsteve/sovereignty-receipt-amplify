// TEMPORARY preview-only Task 6.3 runtime-policy diagnostic: request gate.
// This branch (test/preview-runtime-policy) must never be merged.
//
// Two phases, both refusing with the same generic 404:
//
// 1. Pre-body gate (headers and server state only; the body is never
//    touched): method, enablement, the exact preview backend-branch ARN,
//    the server clock against the absolute expiry, the token, the content
//    type.
// 2. Body gate (only after phase 1 passes): read at most MAX_BODY_BYTES raw
//    bytes from the request stream, cancel the stream as soon as one more
//    byte arrives, decode UTF-8 fatally, parse strictly, and require exactly
//    one bounded nonce.
//
// The environment boundary is the documented AMPLIFY_BACKEND_BRANCH_ARN,
// required to be exactly preview's `source-upload` branch of this app in
// eu-west-1. Its account segment is checked for shape only and never
// returned or logged.
//
// Pure apart from node:crypto (constant-time token comparison). No logging,
// no AWS.

import { createHash, timingSafeEqual } from "node:crypto";

import { parseStrictJson } from "../../schema/strict-json.mjs";

export const DIAGNOSTIC_ENV = Object.freeze({
  ENABLED: "SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_ENABLED",
  TOKEN: "SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_TOKEN",
  EXPIRES_AT: "SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_EXPIRES_AT",
  KMS_KEY_ARN: "SOVEREIGNTY_PREVIEW_KMS_KEY_ARN",
});

/** The documented platform variable that bounds the diagnostic to preview. */
export const PLATFORM_ENV = Object.freeze({
  BACKEND_BRANCH_ARN: "AMPLIFY_BACKEND_BRANCH_ARN",
});

/** The request header that carries the dedicated diagnostic token. */
export const TOKEN_HEADER = "x-sovereignty-diagnostic-token";

/** Code-enforced maximum distance between now and the configured expiry. */
export const MAX_EXPIRY_HORIZON_MS = 2 * 60 * 60 * 1000;
/** Maximum request body, in raw bytes. */
export const MAX_BODY_BYTES = 256;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
const EXPIRY =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;
export const PREVIEW_BRANCH_ARN =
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
 * @typedef {object} PreBodyInput
 * @property {string} method
 * @property {Readonly<Record<string, string | undefined>>} env
 * @property {(name: string) => string | null} header
 * @property {number} now epoch milliseconds (server clock)
 */

/**
 * Phase 1. Uses only the method, headers, server variables and clock.
 *
 * @param {PreBodyInput} input
 * @returns {{ ok: boolean }}
 */
export function evaluatePreBodyGate(input) {
  const { method, env, header, now } = input;
  // 1. Method.
  if (method !== "POST") return REFUSED;
  // 2. Enablement.
  if (env[DIAGNOSTIC_ENV.ENABLED] !== "true") return REFUSED;
  // 3. Environment boundary: exactly preview's source-upload branch.
  if (!PREVIEW_BRANCH_ARN.test(env[PLATFORM_ENV.BACKEND_BRANCH_ARN] ?? "")) {
    return REFUSED;
  }
  // 4. Server clock against the absolute expiry, before any token check.
  const expiry = parseExpiry(env[DIAGNOSTIC_ENV.EXPIRES_AT]);
  if (!Number.isFinite(now) || expiry === null) return REFUSED;
  if (now >= expiry || expiry - now > MAX_EXPIRY_HORIZON_MS) return REFUSED;
  // 5. Token syntax, then constant-time equality.
  const configured = env[DIAGNOSTIC_ENV.TOKEN] ?? "";
  const presented = header(TOKEN_HEADER) ?? "";
  if (!TOKEN.test(configured) || !TOKEN.test(presented)) return REFUSED;
  if (!sameToken(configured, presented)) return REFUSED;
  // 6. Content type.
  const type = (header("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json") return REFUSED;
  return Object.freeze({ ok: true });
}

/**
 * Read at most `maxBytes` raw bytes from a web ReadableStream. As soon as one
 * byte beyond the limit is observed, the stream is cancelled and nothing more
 * is read or kept. Any reader error refuses.
 *
 * @param {ReadableStream<Uint8Array> | null | undefined} stream
 * @param {number} [maxBytes]
 * @returns {Promise<Uint8Array | null>}
 */
export async function readBoundedBytes(stream, maxBytes = MAX_BODY_BYTES) {
  if (!stream || typeof stream.getReader !== "function") return null;
  /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
  let reader;
  try {
    reader = stream.getReader();
    const buffer = new Uint8Array(maxBytes);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        await reader.cancel().catch(() => {});
        return null;
      }
      if (length + value.byteLength > maxBytes) {
        // Byte maxBytes + 1 observed: stop and do not buffer the rest.
        await reader.cancel().catch(() => {});
        return null;
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    return buffer.slice(0, length);
  } catch {
    if (reader) await reader.cancel().catch(() => {});
    return null;
  } finally {
    try {
      reader?.releaseLock();
    } catch {
      // Already released or errored; nothing is kept.
    }
  }
}

/**
 * Phase 2. Strict JSON (fatal UTF-8, duplicate keys, trailing data and
 * invalid Unicode refused) with exactly one bounded nonce.
 *
 * @param {Uint8Array | null} bytes
 * @returns {{ ok: true, nonce: string } | { ok: false }}
 */
export function evaluateBody(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BODY_BYTES) {
    return REFUSED;
  }
  // parseStrictJson decodes Uint8Array input with a fatal UTF-8 decoder.
  const parsed = parseStrictJson(bytes, BODY_LIMITS);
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
