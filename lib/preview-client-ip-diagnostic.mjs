import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import ipaddr from "ipaddr.js";

export const DIAGNOSTIC_HEADER = "x-sovereignty-preview-diagnostic-token";
export const DIAGNOSTIC_ENV = Object.freeze({
  enabled: "SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_ENABLED",
  token: "SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_TOKEN",
  hmacKey: "SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_HMAC_KEY",
  expiresAt: "SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT",
});

// The expiry is an absolute, code-enforced limit so that a historical
// deployment promoted again later is inert. The server clock is read on every
// request; no client-supplied time is ever used.
export const DIAGNOSTIC_MAX_HORIZON_MS = 2 * 60 * 60 * 1000;
const RFC3339_UTC_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;

const MAX_HEADER_BYTES = 2_048;
const MAX_CHAIN_ELEMENTS = 16;
export const DIAGNOSTIC_MAX_BODY_BYTES = 512;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const HMAC_DOMAIN = "sovereignty-preview-ip-diagnostic:v1\0";
const FORWARDING_HEADERS = Object.freeze([
  "forwarded",
  "x-forwarded-for",
  "x-real-ip",
  "cloudfront-viewer-address",
  "true-client-ip",
]);

function jsonResponse(body, status) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

function notFound() {
  return jsonResponse({ error: "NOT_FOUND" }, 404);
}

function invalidRequest() {
  return jsonResponse({ error: "INVALID_REQUEST" }, 400);
}

export function diagnosticNotFoundResponse() {
  return notFound();
}

export function diagnosticInvalidRequestResponse() {
  return invalidRequest();
}

function decodeHmacKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43,512}$/.test(value)) {
    return null;
  }

  const key = Buffer.from(value, "base64url");
  return key.length >= 32 ? key : null;
}

function parseExpiry(value) {
  if (typeof value !== "string" || value.length > 32) {
    return null;
  }

  const match = RFC3339_UTC_PATTERN.exec(value);
  if (!match) {
    return null;
  }

  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  if (hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const milliseconds = Date.parse(value);
  if (Number.isNaN(milliseconds)) {
    return null;
  }

  // Reject calendar overflow such as February 30 (Date.parse would not).
  const check = new Date(milliseconds);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return milliseconds;
}

function expiryIsCurrent(value, nowMilliseconds) {
  const expiresAt = parseExpiry(value);
  if (
    expiresAt === null ||
    typeof nowMilliseconds !== "number" ||
    !Number.isFinite(nowMilliseconds)
  ) {
    return false;
  }

  return (
    expiresAt > nowMilliseconds &&
    expiresAt - nowMilliseconds <= DIAGNOSTIC_MAX_HORIZON_MS
  );
}

function readConfiguration(env, clock) {
  if (env[DIAGNOSTIC_ENV.enabled] !== "true") {
    return null;
  }

  if (!expiryIsCurrent(env[DIAGNOSTIC_ENV.expiresAt], clock())) {
    return null;
  }

  const token = env[DIAGNOSTIC_ENV.token];
  const hmacKey = decodeHmacKey(env[DIAGNOSTIC_ENV.hmacKey]);

  if (
    typeof token !== "string" ||
    token.length < 32 ||
    token.length > 512 ||
    !hmacKey
  ) {
    return null;
  }

  return { token, hmacKey };
}

export function secureTokenEqual(provided, expected) {
  if (typeof provided !== "string" || provided.length > 512) {
    return false;
  }

  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function isDiagnosticAuthorized(
  providedToken,
  env = process.env,
  clock = Date.now,
) {
  const configuration = readConfiguration(env, clock);
  return Boolean(
    configuration &&
    typeof providedToken === "string" &&
    secureTokenEqual(providedToken, configuration.token),
  );
}

function parsePort(value) {
  if (!/^\d{1,5}$/.test(value)) {
    return false;
  }

  const port = Number(value);
  return port >= 0 && port <= 65_535;
}

function extractAddress(value) {
  const trimmed = value.trim();
  if (!trimmed) {
    return { status: "empty" };
  }

  if (trimmed.startsWith("[")) {
    const bracketed = /^\[([^\]]+)](?::(\d{1,5}))?$/.exec(trimmed);
    if (
      !bracketed ||
      (bracketed[2] !== undefined && !parsePort(bracketed[2]))
    ) {
      return { status: "invalid" };
    }
    return {
      status: "candidate",
      address: bracketed[1],
      form: bracketed[2] === undefined ? "bracketed" : "bracketed-with-port",
    };
  }

  if (ipaddr.isValid(trimmed)) {
    return { status: "candidate", address: trimmed, form: "plain" };
  }

  const ipv4WithPort = /^([^:]+):(\d{1,5})$/.exec(trimmed);
  if (
    ipv4WithPort &&
    parsePort(ipv4WithPort[2]) &&
    ipaddr.IPv4.isValid(ipv4WithPort[1])
  ) {
    return {
      status: "candidate",
      address: ipv4WithPort[1],
      form: "ipv4-with-port",
    };
  }

  return { status: "invalid" };
}

export function normalizeIpCandidate(value) {
  if (typeof value !== "string") {
    return { status: "invalid" };
  }

  const extracted = extractAddress(value);
  if (extracted.status !== "candidate") {
    return extracted;
  }

  try {
    const parsed = ipaddr.process(extracted.address);
    return {
      status: "valid",
      canonical: parsed.toString(),
      family: parsed.kind() === "ipv4" ? "ipv4" : "ipv6",
      range: parsed.range(),
      form: extracted.form,
    };
  } catch {
    return { status: "invalid" };
  }
}

export function pseudonymizeCanonicalIp(canonical, hmacKey) {
  return createHmac("sha256", hmacKey)
    .update(HMAC_DOMAIN, "utf8")
    .update(canonical, "utf8")
    .digest("base64url");
}

function publicCandidate(candidate, hmacKey, index) {
  if (candidate.status !== "valid") {
    return { index, status: candidate.status };
  }

  return {
    index,
    status: "valid",
    family: candidate.family,
    range: candidate.range,
    form: candidate.form,
    digest: pseudonymizeCanonicalIp(candidate.canonical, hmacKey),
  };
}

function selectedCandidate(candidates, hmacKey, direction) {
  const indexes = candidates.map((_, index) => index);
  if (direction === "rightmost") {
    indexes.reverse();
  }

  for (const index of indexes) {
    const candidate = candidates[index];
    if (candidate.status === "valid") {
      return publicCandidate(candidate, hmacKey, index);
    }
  }

  return { status: "unavailable" };
}

export function analyzeForwardingChain(value, hmacKey) {
  if (value === null) {
    return {
      present: false,
      status: "absent",
      elementCount: 0,
      elements: [],
      strategies: {
        leftmostValid: { status: "unavailable" },
        rightmostValid: { status: "unavailable" },
      },
    };
  }

  if (value.length > MAX_HEADER_BYTES) {
    return {
      present: true,
      status: "too_long",
      elementCount: 0,
      elements: [],
      strategies: {
        leftmostValid: { status: "unavailable" },
        rightmostValid: { status: "unavailable" },
      },
    };
  }

  const rawElements = value.split(",");
  if (rawElements.length > MAX_CHAIN_ELEMENTS) {
    return {
      present: true,
      status: "too_many_elements",
      elementCount: rawElements.length,
      elements: [],
      strategies: {
        leftmostValid: { status: "unavailable" },
        rightmostValid: { status: "unavailable" },
      },
    };
  }

  const candidates = rawElements.map(normalizeIpCandidate);
  return {
    present: true,
    status: candidates.some((candidate) => candidate.status === "valid")
      ? "parsed"
      : "no_valid_element",
    elementCount: candidates.length,
    elements: candidates.map((candidate, index) =>
      publicCandidate(candidate, hmacKey, index),
    ),
    strategies: {
      leftmostValid: selectedCandidate(candidates, hmacKey, "leftmost"),
      rightmostValid: selectedCandidate(candidates, hmacKey, "rightmost"),
    },
  };
}

function analyzeSingleHeader(value, hmacKey) {
  if (value === null) {
    return { present: false, status: "absent" };
  }

  if (value.length > MAX_HEADER_BYTES || value.includes(",")) {
    return { present: true, status: "unexpected_multiple_values" };
  }

  return {
    present: true,
    ...publicCandidate(normalizeIpCandidate(value), hmacKey, 0),
  };
}

function analyzeHeaders(headers, hmacKey) {
  const xForwardedFor = analyzeForwardingChain(
    headers.get("x-forwarded-for"),
    hmacKey,
  );

  return {
    presence: Object.fromEntries(
      FORWARDING_HEADERS.map((name) => [name, headers.has(name)]),
    ),
    xForwardedFor,
    singleCandidates: {
      xRealIp: analyzeSingleHeader(headers.get("x-real-ip"), hmacKey),
      cloudFrontViewerAddress: analyzeSingleHeader(
        headers.get("cloudfront-viewer-address"),
        hmacKey,
      ),
      trueClientIp: analyzeSingleHeader(headers.get("true-client-ip"), hmacKey),
    },
  };
}

async function readBoundedBody(request) {
  if (!request.body) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      totalBytes += value.byteLength;
      if (totalBytes > DIAGNOSTIC_MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function readBody(request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return null;
  }

  const text = await readBoundedBody(request);
  if (text === null) {
    return null;
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }

  if (Object.keys(body).length !== 1 || !("nonce" in body)) {
    return null;
  }

  if (typeof body.nonce !== "string" || !NONCE_PATTERN.test(body.nonce)) {
    return null;
  }

  return body;
}

export async function handleDiagnosticRequest(
  request,
  env = process.env,
  clock = Date.now,
) {
  const configuration = readConfiguration(env, clock);
  if (!configuration) {
    return notFound();
  }

  const providedToken = request.headers.get(DIAGNOSTIC_HEADER);
  if (!providedToken || !secureTokenEqual(providedToken, configuration.token)) {
    return notFound();
  }

  const body = await readBody(request);
  if (!body) {
    return invalidRequest();
  }

  return jsonResponse(
    {
      schemaVersion: "1.0",
      accepted: true,
      nonce: body.nonce,
      forwarding: analyzeHeaders(request.headers, configuration.hmacKey),
    },
    200,
  );
}
