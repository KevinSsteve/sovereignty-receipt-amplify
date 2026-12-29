import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import {
  DIAGNOSTIC_ENV,
  DIAGNOSTIC_HEADER,
  analyzeForwardingChain,
  diagnosticNotFoundResponse,
  handleDiagnosticRequest,
  normalizeIpCandidate,
  pseudonymizeCanonicalIp,
  secureTokenEqual,
} from "../lib/preview-client-ip-diagnostic.mjs";

function testEnvironment() {
  return {
    [DIAGNOSTIC_ENV.enabled]: "true",
    [DIAGNOSTIC_ENV.token]: randomBytes(32).toString("base64url"),
    [DIAGNOSTIC_ENV.hmacKey]: randomBytes(32).toString("base64url"),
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
