import assert from "node:assert/strict";
import test from "node:test";

import {
  DIAGNOSTIC_ENV,
  MAX_BODY_BYTES,
  MAX_EXPIRY_HORIZON_MS,
  PLATFORM_ENV,
  TOKEN_HEADER,
  evaluateBody,
  evaluatePreBodyGate,
  parseExpiry,
  readBoundedBytes,
} from "../lib/diagnostics/runtime-policy/gate.mjs";
import {
  UNAVAILABLE_BODY,
  handleDiagnosticRequest,
  notFoundResponse,
  unavailableResponse,
} from "../lib/diagnostics/runtime-policy/handler.mjs";
import { APPROVED_PROFILE_ID } from "../lib/diagnostics/runtime-policy/matrix.mjs";

// TEMPORARY Task 6.3 diagnostic (branch test/preview-runtime-policy).
// Two-phase gate, bounded body and handler ordering. No AWS call is made.

const NOW = Date.UTC(2030, 0, 1, 12, 0, 0);
const ACCOUNT = "1".repeat(12);
const TOKEN = "T".repeat(43);
const BRANCH = `arn:aws:amplifygen3:eu-west-1:${ACCOUNT}:app/sovereignty-receipt/environment/preview/branch/source-upload`;
const ENV = Object.freeze({
  [DIAGNOSTIC_ENV.ENABLED]: "true",
  [DIAGNOSTIC_ENV.TOKEN]: TOKEN,
  [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(NOW + 60 * 60 * 1000).toISOString(),
  [DIAGNOSTIC_ENV.KMS_KEY_ARN]: `arn:aws:kms:eu-west-1:${ACCOUNT}:key/11111111-1111-4111-8111-1111aaaaaaaa`,
  [PLATFORM_ENV.BACKEND_BRANCH_ARN]: BRANCH,
  BEDROCK_MODEL_ID: APPROVED_PROFILE_ID,
  BEDROCK_REGION: "eu-west-1",
});
const VALID_BODY = '{"nonce":"abcdefghijklmnop"}';
const enc = (s) => new TextEncoder().encode(s);

// ---------------------------------------------------------------------------
// Helpers: a stream that counts pulls and cancellation, and a request whose
// body getter counts (or refuses) access.
// ---------------------------------------------------------------------------

/** @param {(pull: number) => Uint8Array | null | Error} next */
function countingStream(next) {
  const stats = { pulls: 0, cancelled: false, enqueuedBytes: 0 };
  const stream = new ReadableStream(
    {
      pull(controller) {
        stats.pulls += 1;
        const chunk = next(stats.pulls);
        if (chunk instanceof Error) throw chunk;
        if (chunk === null) controller.close();
        else {
          stats.enqueuedBytes += chunk.byteLength;
          controller.enqueue(chunk);
        }
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, stats };
}
/** A stream of the given chunks, then end. */
const chunks = (...parts) =>
  countingStream((n) => (n <= parts.length ? parts[n - 1] : null));

function mockRequest({
  method = "POST",
  headers = {},
  body = chunks(enc(VALID_BODY)).stream,
  throwOnBody = false,
} = {}) {
  const access = { body: 0, headerNames: [] };
  const all = {
    [TOKEN_HEADER]: TOKEN,
    "content-type": "application/json",
    ...headers,
  };
  const request = {
    method,
    headers: {
      get(name) {
        access.headerNames.push(name.toLowerCase());
        return all[name.toLowerCase()] ?? null;
      },
    },
    get body() {
      access.body += 1;
      if (throwOnBody) throw new Error("the body must not be touched");
      return body;
    },
  };
  return { request, access };
}

function deps(overrides = {}) {
  const events = [];
  return {
    events,
    env: overrides.env ?? ENV,
    now: overrides.now ?? NOW,
    loadClients: async () => {
      events.push("loadClients");
      return {
        dbSelectOne: async () => ({ value: 1 }),
        kmsSign: async () =>
          Promise.reject(
            Object.assign(new Error("x"), { name: "AccessDeniedException" }),
          ),
        converse: async () =>
          Promise.reject(
            Object.assign(new Error("x"), { name: "AccessDeniedException" }),
          ),
        converseStream: async () =>
          Promise.reject(
            Object.assign(new Error("x"), { name: "AccessDeniedException" }),
          ),
        signedQuery: async () => ({ status: 403, errorCode: "AccessDenied" }),
      };
    },
    log: (line) => events.push(`log:${line.length > 0}`),
  };
}

async function assertGeneric404(response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), '{"error":"not_found"}');
}

// ---------------------------------------------------------------------------
// Pre-body gate.
// ---------------------------------------------------------------------------

const pre = (overrides = {}) => {
  const { request, access } = mockRequest(overrides);
  const result = evaluatePreBodyGate({
    method: request.method,
    env: overrides.env ?? ENV,
    header: (n) => request.headers.get(n),
    now: overrides.now ?? NOW,
  });
  return { result, access };
};

test("pre-body gate: passes only when every header-level check holds", () => {
  assert.equal(pre().result.ok, true);
  for (const method of [
    "GET",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS",
    "post",
  ])
    assert.equal(pre({ method }).result.ok, false, method);
  for (const v of [undefined, "", "false", "TRUE", "1"])
    assert.equal(
      pre({ env: { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: v } }).result.ok,
      false,
    );
  assert.equal(
    pre({ headers: { "content-type": "text/plain" } }).result.ok,
    false,
  );
  assert.equal(
    pre({ headers: { "content-type": undefined } }).result.ok,
    false,
  );
  assert.equal(
    pre({ headers: { "content-type": "application/json; charset=utf-8" } })
      .result.ok,
    true,
  );
});

test("pre-body gate: the environment boundary is exactly preview's source-upload branch ARN", () => {
  const bad = [
    undefined,
    "",
    BRANCH.replace(
      "/environment/preview/branch/source-upload",
      "/environment/production/branch/production",
    ),
    BRANCH.replace("/preview/", "/production/"),
    BRANCH.replace("source-upload", "production"),
    BRANCH.replace("source-upload", "feature"),
    BRANCH.replace("eu-west-1", "eu-central-1"),
    BRANCH.replace("sovereignty-receipt", "other-app"),
    BRANCH.replace(ACCOUNT, "1234"),
    `${BRANCH}/extra`,
    BRANCH.toUpperCase(),
  ];
  for (const arn of bad) {
    assert.equal(
      pre({ env: { ...ENV, [PLATFORM_ENV.BACKEND_BRANCH_ARN]: arn } }).result
        .ok,
      false,
      String(arn),
    );
  }
});

test("pre-body gate: expiry is strict, future and within two hours, checked before any header", () => {
  const at = (ms) => new Date(ms).toISOString();
  for (const expiry of [
    at(NOW),
    at(NOW - 1),
    at(NOW + MAX_EXPIRY_HORIZON_MS + 1),
    at(NOW + 86400e3),
    "2030-01-01T13:00:00",
    "2030-02-30T00:00:00Z",
    "soon",
    undefined,
  ]) {
    const { result, access } = pre({
      env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: expiry },
    });
    assert.equal(result.ok, false, String(expiry));
    assert.deepEqual(
      access.headerNames,
      [],
      "no header is read before the clock check",
    );
  }
  assert.equal(
    pre({
      env: {
        ...ENV,
        [DIAGNOSTIC_ENV.EXPIRES_AT]: at(NOW + MAX_EXPIRY_HORIZON_MS),
      },
    }).result.ok,
    true,
  );
  assert.equal(pre({ now: Number.NaN }).result.ok, false);
  assert.equal(
    parseExpiry("2030-01-01T13:00:00.123Z"),
    Date.UTC(2030, 0, 1, 13, 0, 0, 123),
  );
});

test("pre-body gate: token syntax and equality are checked before the content type", () => {
  for (const token of [
    undefined,
    "",
    "U".repeat(43),
    TOKEN + "x",
    TOKEN.slice(1),
    "short",
  ]) {
    const { result, access } = pre({ headers: { [TOKEN_HEADER]: token } });
    assert.equal(result.ok, false, String(token));
    assert.deepEqual(
      access.headerNames,
      [TOKEN_HEADER],
      "content type is not read after a token failure",
    );
  }
  assert.equal(
    pre({
      env: { ...ENV, [DIAGNOSTIC_ENV.TOKEN]: "short" },
      headers: { [TOKEN_HEADER]: "short" },
    }).result.ok,
    false,
  );
  assert.deepEqual(pre().access.headerNames, [TOKEN_HEADER, "content-type"]);
});

// ---------------------------------------------------------------------------
// Bounded body.
// ---------------------------------------------------------------------------

test("bounded body: exactly 256 bytes are accepted, byte 257 cancels and refuses", async () => {
  const exact =
    VALID_BODY + " ".repeat(MAX_BODY_BYTES - enc(VALID_BODY).length);
  assert.equal(enc(exact).length, 256);
  const ok = chunks(enc(exact));
  const bytes = await readBoundedBytes(ok.stream);
  assert.equal(bytes.length, 256);
  assert.deepEqual(
    { ...evaluateBody(bytes) },
    { ok: true, nonce: "abcdefghijklmnop" },
  );
  assert.equal(ok.stats.cancelled, false);

  const over = chunks(enc(exact), enc(" "));
  assert.equal(await readBoundedBytes(over.stream), null);
  assert.equal(over.stats.cancelled, true);

  // Byte-by-byte delivery: refused on the 257th byte exactly.
  const drip = countingStream((n) => (n <= 400 ? enc(" ") : null));
  assert.equal(await readBoundedBytes(drip.stream), null);
  assert.equal(drip.stats.cancelled, true);
  assert.equal(drip.stats.pulls, 257);
});

test("bounded body: a huge lazy stream is cancelled without buffering it", async () => {
  const chunk = new Uint8Array(64).fill(0x20);
  const lazy = countingStream(() => chunk); // never ends
  assert.equal(await readBoundedBytes(lazy.stream), null);
  assert.equal(lazy.stats.cancelled, true);
  assert.ok(lazy.stats.pulls <= 5, `pulls ${lazy.stats.pulls}`);
  assert.ok(lazy.stats.enqueuedBytes <= 320);
});

test("bounded body: the limit is in UTF-8 bytes, not UTF-16 code units", async () => {
  const fits = "é".repeat(128); // 128 code units, 256 bytes
  const over = "é".repeat(130); // 130 code units, 260 bytes
  assert.equal(enc(fits).length, 256);
  assert.ok(over.length <= MAX_BODY_BYTES && enc(over).length > MAX_BODY_BYTES);
  assert.equal((await readBoundedBytes(chunks(enc(fits)).stream)).length, 256);
  const s = chunks(enc(over));
  assert.equal(await readBoundedBytes(s.stream), null);
  assert.equal(s.stats.cancelled, true);
  // A JSON body under 256 code units but over 256 bytes is refused end to end.
  const body = `{"nonce":"abcdefghijklmnop"}${"\u00a0".repeat(120)}`;
  assert.ok(body.length <= MAX_BODY_BYTES && enc(body).length > MAX_BODY_BYTES);
  const { request } = mockRequest({ body: chunks(enc(body)).stream });
  const d = deps();
  await assertGeneric404(await handleDiagnosticRequest(request, d));
  assert.deepEqual(d.events, []);
});

test("body gate: invalid UTF-8, BOM, duplicate keys, trailing data and extra keys are refused", () => {
  const bad = [
    Uint8Array.of(...enc('{"nonce":"abcdefgh'), 0xff, ...enc('ijklmnop"}')),
    Uint8Array.of(0xef, 0xbb, 0xbf, ...enc(VALID_BODY)),
    enc('{"nonce":"abcdefghijklmnop","nonce":"abcdefghijklmnopq"}'),
    enc(`${VALID_BODY}x`),
    enc('{"nonce":"abcdefghijklmnop","action":"kms:Decrypt"}'),
    enc('{"nonce":"short"}'),
    enc(`{"nonce":"${"a".repeat(65)}"}`),
    enc('{"nonce":1234567890123456}'),
    enc("[]"),
    enc(""),
    new Uint8Array(257).fill(0x20),
  ];
  for (const bytes of bad) assert.equal(evaluateBody(bytes).ok, false);
  assert.equal(evaluateBody(null).ok, false);
  assert.equal(evaluateBody(enc(VALID_BODY)).ok, true);
});

test("bounded body: reader errors, missing bodies and non-byte chunks are refused", async () => {
  const failing = countingStream(() => new Error("socket reset"));
  assert.equal(await readBoundedBytes(failing.stream), null);
  assert.equal(await readBoundedBytes(null), null);
  assert.equal(await readBoundedBytes(undefined), null);
  assert.equal(await readBoundedBytes({}), null);
  const strings = new ReadableStream({ start: (c) => c.enqueue("not bytes") });
  assert.equal(await readBoundedBytes(strings), null);
});

// ---------------------------------------------------------------------------
// Handler: body access and client loading only after both phases.
// ---------------------------------------------------------------------------

test("handler: refused requests never touch request.body or load AWS clients", async () => {
  const at = (ms) => new Date(ms).toISOString();
  const cases = [
    ["disabled", { env: { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: "false" } }, {}],
    [
      "expired",
      { env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: at(NOW - 1) } },
      {},
    ],
    [
      "far-future",
      { env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: at(NOW + 3 * 3600e3) } },
      {},
    ],
    ["wrong token", {}, { headers: { [TOKEN_HEADER]: "U".repeat(43) } }],
    ["missing token", {}, { headers: { [TOKEN_HEADER]: undefined } }],
    ["wrong content type", {}, { headers: { "content-type": "text/plain" } }],
    [
      "production branch",
      {
        env: {
          ...ENV,
          [PLATFORM_ENV.BACKEND_BRANCH_ARN]: BRANCH.replace(
            "/preview/branch/source-upload",
            "/production/branch/production",
          ),
        },
      },
      {},
    ],
    ["GET", {}, { method: "GET" }],
  ];
  for (const [name, depOverrides, requestOverrides] of cases) {
    // A body getter that throws must remain untouched.
    const { request, access } = mockRequest({
      ...requestOverrides,
      throwOnBody: true,
    });
    const d = deps(depOverrides);
    await assertGeneric404(await handleDiagnosticRequest(request, d));
    assert.equal(access.body, 0, `${name}: request.body accessed`);
    assert.deepEqual(d.events, [], `${name}: clients loaded or logged`);
  }
});

test("handler: a valid request reads the body, then loads clients, then logs once", async () => {
  const s = chunks(enc(VALID_BODY));
  const { request, access } = mockRequest({ body: s.stream });
  const d = deps();
  const response = await handleDiagnosticRequest(request, d);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const json = JSON.parse(await response.text());
  assert.equal(json.nonce, "abcdefghijklmnop");
  assert.equal(access.body, 1);
  assert.deepEqual(d.events, ["loadClients", "log:true"]);
});

test("handler: body failures are a generic 404 and never load clients", async () => {
  const bodies = [
    countingStream(() => new Error("reader failure")).stream,
    chunks(enc(VALID_BODY + " ".repeat(300))).stream,
    countingStream(() => new Uint8Array(64)).stream,
    chunks(Uint8Array.of(0xff)).stream,
    chunks(enc('{"nonce":"abcdefghijklmnop","extra":1}')).stream,
    null,
  ];
  for (const body of bodies) {
    const { request, access } = mockRequest({ body });
    const d = deps();
    await assertGeneric404(await handleDiagnosticRequest(request, d));
    assert.equal(access.body, 1);
    assert.deepEqual(d.events, []);
  }
  // A body getter that throws after the pre-body gate is also a generic 404.
  const { request, access } = mockRequest({ throwOnBody: true });
  const d = deps();
  await assertGeneric404(await handleDiagnosticRequest(request, d));
  assert.equal(access.body, 1);
  assert.deepEqual(d.events, []);
});

test("notFoundResponse is the one generic refusal", async () => {
  await assertGeneric404(notFoundResponse());
  assert.equal(
    notFoundResponse().headers.get("x-content-type-options"),
    "nosniff",
  );
});

// ---------------------------------------------------------------------------
// Post-gate error boundary: one fixed 503, nothing about the failure.
// ---------------------------------------------------------------------------

const FAKE_ARN =
  "arn:aws:kms:eu-west-1:synthetic-account:key/fake-diagnostic-key";
const FAKE_SECRET = "synthetic-secret-text-do-not-leak";
const leakyError = () =>
  Object.assign(new Error(`${FAKE_SECRET} ${FAKE_ARN}`), {
    name: "SyntheticHarnessError",
    requestId: "synthetic-request-id",
    $metadata: { requestId: "synthetic-request-id" },
  });

/** Replace every console method with a recorder for the duration of fn. */
async function withCapturedConsole(fn) {
  const calls = [];
  const methods = ["log", "info", "warn", "error", "debug", "trace"];
  const saved = Object.fromEntries(methods.map((m) => [m, console[m]]));
  for (const m of methods) console[m] = (...args) => calls.push([m, args]);
  try {
    return { value: await fn(), calls };
  } finally {
    Object.assign(console, saved);
  }
}

async function assertFixed503(response) {
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const text = await response.text();
  assert.equal(text, '{"error":"diagnostic_unavailable"}');
  assert.equal(text, UNAVAILABLE_BODY);
  for (const leak of [
    FAKE_SECRET,
    FAKE_ARN,
    "synthetic-account",
    "synthetic-request-id",
    "SyntheticHarnessError",
    "at ",
    "Error",
    "abcdefghijklmnop",
    "kms",
    "bedrock",
    "db_relay",
  ]) {
    assert.ok(!text.includes(leak), `${leak} leaked`);
  }
}

/** Deps with counters for every post-gate stage. */
function boundaryDeps(overrides = {}) {
  const counts = { loadClients: 0, runMatrix: 0, log: 0, responseBody: 0 };
  const base = deps();
  const d = {
    counts,
    env: base.env,
    now: base.now,
    loadClients: async () => {
      counts.loadClients += 1;
      if (overrides.loadClientsThrows) throw overrides.loadClientsThrows;
      return base.loadClients();
    },
    runMatrix: async () => {
      counts.runMatrix += 1;
      if (overrides.runMatrixThrows) throw overrides.runMatrixThrows;
      return [{ test: "db_relay_select_one", result: "allowed", reason: "ok" }];
    },
    log: (line) => {
      counts.log += 1;
      if (overrides.logThrows) throw overrides.logThrows;
      assert.equal(typeof line, "string");
    },
    responseBody: (nonce, results) => {
      counts.responseBody += 1;
      if (overrides.responseBodyThrows) throw overrides.responseBodyThrows;
      return JSON.stringify({ schema_version: "1.0", nonce, results });
    },
  };
  return d;
}

test("post-gate boundary: client-load failure is the fixed 503, nothing logged, no retry", async () => {
  for (const thrown of [
    leakyError(),
    `${FAKE_SECRET} ${FAKE_ARN}`,
    { message: FAKE_SECRET, stack: "at x" },
    null,
    undefined,
  ]) {
    const d = boundaryDeps({ loadClientsThrows: thrown ?? leakyError() });
    if (thrown === null || thrown === undefined) {
      d.loadClients = async () => {
        d.counts.loadClients += 1;
        throw thrown;
      };
    }
    const { request } = mockRequest();
    const { value, calls } = await withCapturedConsole(() =>
      handleDiagnosticRequest(request, d),
    );
    await assertFixed503(value);
    assert.deepEqual(d.counts, {
      loadClients: 1,
      runMatrix: 0,
      log: 0,
      responseBody: 0,
    });
    assert.deepEqual(calls, [], "no console output");
  }
});

test("post-gate boundary: an unexpected matrix failure is the fixed 503 with no log and no partial result", async () => {
  const d = boundaryDeps({ runMatrixThrows: leakyError() });
  const { request } = mockRequest();
  const { value, calls } = await withCapturedConsole(() =>
    handleDiagnosticRequest(request, d),
  );
  await assertFixed503(value);
  assert.deepEqual(d.counts, {
    loadClients: 1,
    runMatrix: 1,
    log: 0,
    responseBody: 0,
  });
  assert.deepEqual(calls, []);
});

test("post-gate boundary: a logger failure is the fixed 503 and is not itself logged", async () => {
  const d = boundaryDeps({ logThrows: leakyError() });
  const { request } = mockRequest();
  const { value, calls } = await withCapturedConsole(() =>
    handleDiagnosticRequest(request, d),
  );
  await assertFixed503(value);
  assert.deepEqual(
    d.counts,
    { loadClients: 1, runMatrix: 1, log: 1, responseBody: 0 },
    "no results returned after the logger failed",
  );
  assert.deepEqual(calls, []);
});

test("post-gate boundary: a response-building failure is the fixed 503", async () => {
  const d = boundaryDeps({ responseBodyThrows: leakyError() });
  const { request } = mockRequest();
  const { value, calls } = await withCapturedConsole(() =>
    handleDiagnosticRequest(request, d),
  );
  await assertFixed503(value);
  assert.deepEqual(d.counts, {
    loadClients: 1,
    runMatrix: 1,
    log: 1,
    responseBody: 1,
  });
  assert.deepEqual(calls, []);
});

test("post-gate boundary: expected denials stay matrix rows, success is 200 with one log", async () => {
  // The real matrix with denying clients: AccessDenied is a row, not a 503.
  const d = deps();
  const { request } = mockRequest();
  const response = await handleDiagnosticRequest(request, d);
  assert.equal(response.status, 200);
  const json = JSON.parse(await response.text());
  assert.ok(
    json.results.some(
      (r) => r.result === "denied" && r.reason === "access_denied",
    ),
  );
  assert.deepEqual(d.events, ["loadClients", "log:true"]);
  // With seams that succeed: 200, each stage exactly once.
  const b = boundaryDeps();
  const ok = await handleDiagnosticRequest(mockRequest().request, b);
  assert.equal(ok.status, 200);
  assert.deepEqual(b.counts, {
    loadClients: 1,
    runMatrix: 1,
    log: 1,
    responseBody: 1,
  });
});

test("post-gate boundary: gate and body refusals are still the generic 404", async () => {
  const preFail = boundaryDeps({ loadClientsThrows: leakyError() });
  preFail.env = { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: "false" };
  await assertGeneric404(
    await handleDiagnosticRequest(mockRequest().request, preFail),
  );
  const bodyFail = boundaryDeps({ loadClientsThrows: leakyError() });
  await assertGeneric404(
    await handleDiagnosticRequest(
      mockRequest({ body: chunks(enc("{}")).stream }).request,
      bodyFail,
    ),
  );
  for (const d of [preFail, bodyFail])
    assert.deepEqual(d.counts, {
      loadClients: 0,
      runMatrix: 0,
      log: 0,
      responseBody: 0,
    });
  await assertFixed503(unavailableResponse());
});
