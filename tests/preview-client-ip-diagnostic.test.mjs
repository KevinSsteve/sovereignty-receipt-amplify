import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import {
  DIAGNOSTIC_ENV,
  DIAGNOSTIC_HEADER,
  DIAGNOSTIC_MAX_HORIZON_MS,
  analyzeForwardingChain,
  diagnosticNotFoundResponse,
  handleDiagnosticRequest,
  isDiagnosticAuthorized,
  normalizeIpCandidate,
  pseudonymizeCanonicalIp,
  secureTokenEqual,
} from "../lib/preview-client-ip-diagnostic.mjs";

function testEnvironment() {
  return {
    [DIAGNOSTIC_ENV.enabled]: "true",
    [DIAGNOSTIC_ENV.token]: randomBytes(32).toString("base64url"),
    [DIAGNOSTIC_ENV.hmacKey]: randomBytes(32).toString("base64url"),
    [DIAGNOSTIC_ENV.expiresAt]: new Date(
      Date.now() + 60 * 60 * 1000,
    ).toISOString(),
  };
}

function diagnosticRequest({
  env,
  body = { nonce: "test_nonce" },
  headers = {},
}) {
  return new Request("https://diagnostic.invalid/api/diagnostics/client-ip", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [DIAGNOSTIC_HEADER]: env[DIAGNOSTIC_ENV.token],
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function responseJson(response) {
  return JSON.parse(await response.text());
}

test("diagnostic is disabled unless every preview-only variable is valid", async () => {
  const env = testEnvironment();
  for (const key of Object.values(DIAGNOSTIC_ENV)) {
    const incomplete = { ...env };
    delete incomplete[key];
    const response = await handleDiagnosticRequest(
      diagnosticRequest({ env }),
      incomplete,
    );
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await responseJson(response), { error: "NOT_FOUND" });
  }
});

test("non-POST methods use the concealed no-store 404 response", async () => {
  const response = diagnosticNotFoundResponse();
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await responseJson(response), { error: "NOT_FOUND" });
});

test("missing and incorrect authorization tokens return the same generic 404", async () => {
  const env = testEnvironment();
  const missing = new Request(
    "https://diagnostic.invalid/api/diagnostics/client-ip",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce: "missing_token" }),
    },
  );
  const incorrect = diagnosticRequest({ env });
  incorrect.headers.set(
    DIAGNOSTIC_HEADER,
    randomBytes(32).toString("base64url"),
  );

  for (const request of [missing, incorrect]) {
    const response = await handleDiagnosticRequest(request, env);
    assert.equal(response.status, 404);
    assert.deepEqual(await responseJson(response), { error: "NOT_FOUND" });
  }
});

test("authorization comparison accepts only the matching token", () => {
  const expected = randomBytes(32).toString("base64url");
  assert.equal(secureTokenEqual(expected, expected), true);
  assert.equal(
    secureTokenEqual(randomBytes(32).toString("base64url"), expected),
    false,
  );
});

test("accepted request returns sanitized structure and no-store", async () => {
  const env = testEnvironment();
  const rawChain = "192.0.2.10, 198.51.100.20";
  const response = await handleDiagnosticRequest(
    diagnosticRequest({
      env,
      headers: {
        "x-forwarded-for": rawChain,
        "x-real-ip": "203.0.113.30",
        "cloudfront-viewer-address": "[2001:db8::30]:443",
      },
    }),
    env,
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const text = await response.text();
  assert.equal(text.includes(rawChain), false);
  assert.equal(text.includes("192.0.2.10"), false);
  assert.equal(text.includes("198.51.100.20"), false);
  assert.equal(text.includes("203.0.113.30"), false);
  assert.equal(text.includes("2001:db8::30"), false);
  assert.equal(text.includes(env[DIAGNOSTIC_ENV.token]), false);
  assert.equal(text.includes(env[DIAGNOSTIC_ENV.hmacKey]), false);

  const body = JSON.parse(text);
  assert.equal(body.schemaVersion, "1.0");
  assert.equal(body.accepted, true);
  assert.equal(body.nonce, "test_nonce");
  assert.equal(body.forwarding.xForwardedFor.elementCount, 2);
  assert.equal(body.forwarding.xForwardedFor.status, "parsed");
  assert.match(
    body.forwarding.xForwardedFor.strategies.rightmostValid.digest,
    /^[A-Za-z0-9_-]{43}$/,
  );
});

test("strict body validation rejects unexpected or unsafe shapes", async () => {
  const env = testEnvironment();
  const cases = [
    {},
    { nonce: "ok", extra: true },
    { nonce: "contains space" },
    { nonce: "a".repeat(65) },
    { nonce: 42 },
    [],
  ];

  for (const body of cases) {
    const response = await handleDiagnosticRequest(
      diagnosticRequest({ env, body }),
      env,
    );
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await responseJson(response), {
      error: "INVALID_REQUEST",
    });
  }
});

test("oversized streamed bodies are cancelled before full buffering", async () => {
  const env = testEnvironment();
  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new Uint8Array(300).fill(0x61));
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = new Request(
    "https://diagnostic.invalid/api/diagnostics/client-ip",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [DIAGNOSTIC_HEADER]: env[DIAGNOSTIC_ENV.token],
      },
      body: stream,
      duplex: "half",
    },
  );

  const response = await handleDiagnosticRequest(request, env);
  assert.equal(response.status, 400);
  assert.equal(cancelled, true);
  assert.ok(pulls <= 3);
  assert.deepEqual(await responseJson(response), { error: "INVALID_REQUEST" });
});

test("malformed and empty forwarding-chain elements are categorized", () => {
  const key = randomBytes(32);
  const result = analyzeForwardingChain(
    "192.0.2.1, , not-an-address, 2001:db8::1",
    key,
  );

  assert.equal(result.elementCount, 4);
  assert.deepEqual(
    result.elements.map((element) => element.status),
    ["valid", "empty", "invalid", "valid"],
  );

  const tooMany = analyzeForwardingChain(
    Array.from({ length: 17 }, () => "192.0.2.1").join(","),
    key,
  );
  assert.equal(tooMany.status, "too_many_elements");
  assert.deepEqual(tooMany.elements, []);
});

test("IPv4, IPv6, mapped, bracketed, case, whitespace, and port forms normalize", () => {
  const equivalentGroups = [
    ["192.0.2.1", " 192.0.2.1 ", "192.0.2.1:443", "::ffff:192.0.2.1"],
    [
      "2001:db8::1",
      "2001:0DB8:0000:0000:0000:0000:0000:0001",
      "[2001:db8::1]",
      "[2001:DB8::1]:8443",
    ],
  ];

  for (const group of equivalentGroups) {
    const normalized = group.map((value) => normalizeIpCandidate(value));
    assert.ok(normalized.every((value) => value.status === "valid"));
    assert.equal(new Set(normalized.map((value) => value.canonical)).size, 1);
  }
});

test("address ranges are categorized without assigning trust", () => {
  const fixtures = new Map([
    ["10.0.0.1", "private"],
    ["127.0.0.1", "loopback"],
    ["169.254.1.1", "linkLocal"],
    ["0.0.0.0", "unspecified"],
  ]);

  for (const [address, expectedRange] of fixtures) {
    assert.equal(normalizeIpCandidate(address).range, expectedRange);
  }
});

test("HMAC pseudonyms are deterministic and key-separated", () => {
  const canonical = "192.0.2.50";
  const firstKey = randomBytes(32);
  const secondKey = randomBytes(32);
  const first = pseudonymizeCanonicalIp(canonical, firstKey);

  assert.equal(pseudonymizeCanonicalIp(canonical, firstKey), first);
  assert.notEqual(pseudonymizeCanonicalIp(canonical, secondKey), first);
});

test("spoofed prefixes do not change rightmost-strategy digest", () => {
  const key = randomBytes(32);
  const baseline = analyzeForwardingChain("198.51.100.90", key);
  const spoofed = analyzeForwardingChain(
    "192.0.2.123, 203.0.113.45, 198.51.100.90",
    key,
  );

  assert.equal(
    baseline.strategies.rightmostValid.digest,
    spoofed.strategies.rightmostValid.digest,
  );
  assert.notEqual(
    baseline.strategies.rightmostValid.digest,
    spoofed.strategies.leftmostValid.digest,
  );
});

test("single-candidate headers reject comma-separated multiple values", async () => {
  const env = testEnvironment();
  const response = await handleDiagnosticRequest(
    diagnosticRequest({
      env,
      headers: { "x-real-ip": "192.0.2.1, 198.51.100.1" },
    }),
    env,
  );
  const body = await responseJson(response);
  assert.equal(
    body.forwarding.singleCandidates.xRealIp.status,
    "unexpected_multiple_values",
  );
});

// ---- Absolute expiry -------------------------------------------------------

const FIXED_NOW = Date.parse("2030-01-01T00:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;

function expiryEnvironment(expiresAt) {
  return { ...testEnvironment(), [DIAGNOSTIC_ENV.expiresAt]: expiresAt };
}

async function assertGeneric404(response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), JSON.stringify({ error: "NOT_FOUND" }));
}

test("expiry variable is part of the preview-only variable set", () => {
  assert.equal(
    DIAGNOSTIC_ENV.expiresAt,
    "SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT",
  );
  assert.equal(DIAGNOSTIC_MAX_HORIZON_MS, 2 * HOUR_MS);
});

test("missing expiry returns the generic 404", async () => {
  const env = expiryEnvironment(undefined);
  delete env[DIAGNOSTIC_ENV.expiresAt];
  await assertGeneric404(
    await handleDiagnosticRequest(
      diagnosticRequest({ env }),
      env,
      () => FIXED_NOW,
    ),
  );
});

test("malformed expiry values return the generic 404", async () => {
  const malformed = [
    "",
    "not-a-date",
    "2030-01-01",
    "2030-01-01T00:30:00",
    "2030-01-01T00:30:00+00:00",
    "2030-01-01T01:30:00+01:00",
    "2030-01-01 00:30:00Z",
    "2030-01-01T00:30:00z",
    "2030-02-30T00:30:00Z",
    "2030-01-01T24:00:00Z",
    "2030-01-01T00:60:00Z",
    "2030-01-01T00:30:60Z",
    "1893457800000",
    "2030-01-01T00:30:00.1234567Z",
  ];
  for (const value of malformed) {
    const env = expiryEnvironment(value);
    await assertGeneric404(
      await handleDiagnosticRequest(
        diagnosticRequest({ env }),
        env,
        () => FIXED_NOW,
      ),
    );
  }
});

test("expiry in the past, exactly now, or one millisecond ago is rejected", async () => {
  for (const offset of [-HOUR_MS, -1, 0]) {
    const env = expiryEnvironment(new Date(FIXED_NOW + offset).toISOString());
    await assertGeneric404(
      await handleDiagnosticRequest(
        diagnosticRequest({ env }),
        env,
        () => FIXED_NOW,
      ),
    );
  }
});

test("valid unexpired configuration is accepted", async () => {
  const env = expiryEnvironment(new Date(FIXED_NOW + HOUR_MS).toISOString());
  const response = await handleDiagnosticRequest(
    diagnosticRequest({ env }),
    env,
    () => FIXED_NOW,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("expiry at the two-hour boundary is accepted and beyond it is rejected", async () => {
  const atLimit = expiryEnvironment(
    new Date(FIXED_NOW + DIAGNOSTIC_MAX_HORIZON_MS).toISOString(),
  );
  const accepted = await handleDiagnosticRequest(
    diagnosticRequest({ env: atLimit }),
    atLimit,
    () => FIXED_NOW,
  );
  assert.equal(accepted.status, 200);

  const beyond = expiryEnvironment(
    new Date(FIXED_NOW + DIAGNOSTIC_MAX_HORIZON_MS + 1).toISOString(),
  );
  await assertGeneric404(
    await handleDiagnosticRequest(
      diagnosticRequest({ env: beyond }),
      beyond,
      () => FIXED_NOW,
    ),
  );

  const farFuture = expiryEnvironment("2999-12-31T23:59:59Z");
  await assertGeneric404(
    await handleDiagnosticRequest(
      diagnosticRequest({ env: farFuture }),
      farFuture,
      () => FIXED_NOW,
    ),
  );
});

test("whole-second and fractional RFC 3339 UTC forms are accepted", async () => {
  for (const suffix of ["Z", ".5Z", ".123Z"]) {
    const base = new Date(FIXED_NOW + HOUR_MS).toISOString().slice(0, 19);
    const env = expiryEnvironment(`${base}${suffix}`);
    const response = await handleDiagnosticRequest(
      diagnosticRequest({ env }),
      env,
      () => FIXED_NOW,
    );
    assert.equal(response.status, 200);
  }
});

test("the old correct token and HMAC key cannot bypass expiry", async () => {
  const env = expiryEnvironment(new Date(FIXED_NOW + HOUR_MS).toISOString());
  const request = () => diagnosticRequest({ env });

  assert.equal(
    (await handleDiagnosticRequest(request(), env, () => FIXED_NOW)).status,
    200,
  );
  assert.equal(
    isDiagnosticAuthorized(env[DIAGNOSTIC_ENV.token], env, () => FIXED_NOW),
    true,
  );

  const later = () => FIXED_NOW + HOUR_MS + 1;
  await assertGeneric404(await handleDiagnosticRequest(request(), env, later));
  assert.equal(
    isDiagnosticAuthorized(env[DIAGNOSTIC_ENV.token], env, later),
    false,
  );
});

test("the clock is evaluated on every request", async () => {
  const env = expiryEnvironment(new Date(FIXED_NOW + HOUR_MS).toISOString());
  let now = FIXED_NOW;
  const clock = () => now;
  assert.equal(
    (await handleDiagnosticRequest(diagnosticRequest({ env }), env, clock))
      .status,
    200,
  );
  now = FIXED_NOW + HOUR_MS;
  await assertGeneric404(
    await handleDiagnosticRequest(diagnosticRequest({ env }), env, clock),
  );
});

test("expired and accepted responses never expose the expiry or clock details", async () => {
  const expiresAt = new Date(FIXED_NOW + HOUR_MS).toISOString();
  const env = expiryEnvironment(expiresAt);

  const accepted = await handleDiagnosticRequest(
    diagnosticRequest({
      env,
      headers: { "x-forwarded-for": "203.0.113.10, 198.51.100.7" },
    }),
    env,
    () => FIXED_NOW,
  );
  const acceptedText = await accepted.text();
  assert.equal(acceptedText.includes(expiresAt), false);
  assert.equal(acceptedText.includes(expiresAt.slice(0, 19)), false);
  assert.equal(accepted.headers.get("expires"), null);

  const expired = await handleDiagnosticRequest(
    diagnosticRequest({
      env,
      headers: { "x-forwarded-for": "203.0.113.10, 198.51.100.7" },
    }),
    env,
    () => FIXED_NOW + 2 * HOUR_MS,
  );
  const expiredText = await expired.text();
  assert.equal(expiredText, JSON.stringify({ error: "NOT_FOUND" }));
  for (const forbidden of [
    "203.0.113.10",
    "198.51.100.7",
    "forwarding",
    "expire",
    "2030",
    env[DIAGNOSTIC_ENV.token],
  ]) {
    assert.equal(expiredText.includes(forbidden), false);
  }
  assert.deepEqual(
    [...expired.headers.keys()].sort(),
    [...diagnosticNotFoundResponse().headers.keys()].sort(),
  );
});

test("expired responses are identical to disabled-mode responses", async () => {
  const env = expiryEnvironment(new Date(FIXED_NOW - 1).toISOString());
  const expired = await handleDiagnosticRequest(
    diagnosticRequest({ env }),
    env,
    () => FIXED_NOW,
  );
  const disabled = await handleDiagnosticRequest(
    diagnosticRequest({ env }),
    {},
    () => FIXED_NOW,
  );
  assert.equal(expired.status, disabled.status);
  assert.equal(await expired.text(), await disabled.text());
  assert.deepEqual(
    [...expired.headers.entries()],
    [...disabled.headers.entries()],
  );
});

test("no request header or body is read after expiry", async () => {
  const env = expiryEnvironment(new Date(FIXED_NOW - 1).toISOString());
  let touched = false;
  const guarded = {
    get headers() {
      touched = true;
      throw new Error("headers must not be read");
    },
    get body() {
      touched = true;
      throw new Error("body must not be read");
    },
    text() {
      touched = true;
      throw new Error("body must not be read");
    },
  };
  await assertGeneric404(
    await handleDiagnosticRequest(guarded, env, () => FIXED_NOW),
  );
  assert.equal(touched, false);
});
