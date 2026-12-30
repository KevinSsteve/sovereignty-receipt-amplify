// TEMPORARY tests for the preview-only Task 7.2 usage-admission diagnostic.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.
// Mocks only: no AWS, no database, no network.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import ipaddr from "ipaddr.js";

import { createAdmission } from "../lib/diagnostics/usage-admission/admission-loader.mjs";
import {
  DIAGNOSTIC_ENV,
  MAX_BODY_BYTES,
  PHASES,
  TOKEN_HEADER,
} from "../lib/diagnostics/usage-admission/gate.mjs";
import {
  UNAVAILABLE_BODY,
  createLazySingleton,
  handleAdmissionDiagnostic,
} from "../lib/diagnostics/usage-admission/handler.mjs";
import {
  AUTHENTICATED_BATCH_SIZE,
  GUEST_BURST_SIZE,
  SCHEMA_VERSION,
} from "../lib/diagnostics/usage-admission/phases.mjs";
import {
  TIMEOUT_PROBE_SQL,
  createTimeoutProbe,
} from "../lib/diagnostics/usage-admission/timeout-probe.mjs";
import { ADMISSION_DB_SETTINGS } from "../lib/server/usage-admission.mjs";

// Synthetic values only: the AWS documentation example account (built at
// runtime so no account-shaped literal is committed) and RFC 5737 addresses.
const EXAMPLE_ACCOUNT = ["1111", "2222", "3333"].join("");
const NOW = Date.parse("2026-12-30T14:00:00.000Z");
const TOKEN = randomBytes(32).toString("base64url");
const HMAC_KEY = randomBytes(32).toString("base64url");
const PREVIEW_ARN = `arn:aws:amplifygen3:eu-west-1:${EXAMPLE_ACCOUNT}:app/sovereignty-receipt/environment/preview/branch/source-upload`;
const VIEWER = "198.51.100.10:46532";
const NONCE = "nonce-abcdefghijklmnop";
const ENV = Object.freeze({
  [DIAGNOSTIC_ENV.ENABLED]: "true",
  [DIAGNOSTIC_ENV.TOKEN]: TOKEN,
  [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(NOW + 60 * 60 * 1000).toISOString(),
  AMPLIFY_BACKEND_BRANCH_ARN: PREVIEW_ARN,
  SOVEREIGNTY_GUEST_HMAC_KEY: HMAC_KEY,
});

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("network disabled");
};
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = () => consoleCalls.push(method);
}

const encoder = new TextEncoder();

function trackedStream(text) {
  const bytes = encoder.encode(text);
  const state = { pulled: 0, cancelled: false };
  let offset = 0;
  const stream = new ReadableStream(
    {
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const chunk = bytes.slice(offset, offset + 64);
        offset += chunk.length;
        state.pulled += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

function request({
  method = "POST",
  token = TOKEN,
  contentType = "application/json",
  body = JSON.stringify({ nonce: NONCE, phase: "guest_once" }),
  viewer = VIEWER,
  extraHeaders = {},
} = {}) {
  const headers = new Headers(extraHeaders);
  if (token !== null) headers.set(TOKEN_HEADER, token);
  if (contentType !== null) headers.set("content-type", contentType);
  if (viewer !== null) headers.set("cloudfront-viewer-address", viewer);
  const { stream, state } = trackedStream(body);
  return { req: { method, headers, body: stream }, state };
}

/** Stateful mock admission adapter mirroring the database limits. */
function mockAdmission({ dayCount = 0, fail = null } = {}) {
  const state = { guest: new Map(), day: dayCount, calls: [] };
  return {
    state,
    adapter: Object.freeze({
      async admit(req) {
        state.calls.push(req);
        await new Promise((resolve) => setImmediate(resolve));
        if (fail === "throw") throw new Error("RAW-ADMIT-ERROR");
        if (fail === "unavailable") return "unavailable";
        if (req.actorType === "guest") {
          if (!req.cloudFrontViewerAddress) return "invalid_guest_source";
          const used = state.guest.get(req.cloudFrontViewerAddress) ?? 0;
          if (used >= 5) return "rate_limited";
          if (state.day >= 100) return "rate_limited";
          state.guest.set(req.cloudFrontViewerAddress, used + 1);
          state.day += 1;
          return "admitted";
        }
        if (state.day >= 100) return "rate_limited";
        state.day += 1;
        return "admitted";
      },
    }),
  };
}

function deps({ admission, probe, env = ENV, now = NOW } = {}) {
  const loads = { admission: 0, probe: 0 };
  const admissionSingleton = createLazySingleton(() => {
    loads.admission += 1;
    return (admission ?? mockAdmission()).adapter ?? admission;
  });
  const probeSingleton = createLazySingleton(() => {
    loads.probe += 1;
    return (
      probe ?? {
        run: async () => {
          throw new Error("probe not expected");
        },
      }
    );
  });
  let tick = 0;
  return {
    loads,
    value: {
      env,
      now,
      clock: () => (tick += 1),
      admission: admissionSingleton,
      timeoutProbe: probeSingleton,
    },
  };
}

const call = (req, d) => handleAdmissionDiagnostic(req, d.value);
const body = (phase, nonce = NONCE) => JSON.stringify({ nonce, phase });

async function expect404(response) {
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '{"error":"not_found"}');
  assert.equal(response.headers.get("cache-control"), "no-store");
}

// ------------------------------------------------------------------ gate

test("every pre-body gate failure is the same 404, body untouched, nothing loaded", async () => {
  const cases = {
    GET: { req: { method: "GET" } },
    "lowercase post": { req: { method: "post" } },
    disabled: { env: { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: undefined } },
    "enabled TRUE": { env: { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: "TRUE" } },
    "enabled 1": { env: { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: "1" } },
    "no branch ARN": { env: { ...ENV, AMPLIFY_BACKEND_BRANCH_ARN: undefined } },
    "production branch": {
      env: {
        ...ENV,
        AMPLIFY_BACKEND_BRANCH_ARN: PREVIEW_ARN.replace(
          "/preview/",
          "/production/",
        ),
      },
    },
    "other branch": {
      env: {
        ...ENV,
        AMPLIFY_BACKEND_BRANCH_ARN: PREVIEW_ARN.replace(
          "source-upload",
          "main",
        ),
      },
    },
    "other Region": {
      env: {
        ...ENV,
        AMPLIFY_BACKEND_BRANCH_ARN: PREVIEW_ARN.replace(
          "eu-west-1",
          "us-east-1",
        ),
      },
    },
    "other app": {
      env: {
        ...ENV,
        AMPLIFY_BACKEND_BRANCH_ARN: PREVIEW_ARN.replace(
          "sovereignty-receipt",
          "other-app",
        ),
      },
    },
    "bad account": {
      env: {
        ...ENV,
        AMPLIFY_BACKEND_BRANCH_ARN: PREVIEW_ARN.replace(
          EXAMPLE_ACCOUNT,
          "1111",
        ),
      },
    },
    "no expiry": { env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: undefined } },
    expired: {
      env: {
        ...ENV,
        [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(NOW - 1).toISOString(),
      },
    },
    "expires now": {
      env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(NOW).toISOString() },
    },
    "beyond two hours": {
      env: {
        ...ENV,
        [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(
          NOW + 2 * 3600 * 1000 + 1,
        ).toISOString(),
      },
    },
    "malformed expiry": {
      env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: "2026-12-30 15:00:00" },
    },
    "non-canonical expiry": {
      env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: "2026-12-30T15:00:60Z" },
    },
    "no configured token": {
      env: { ...ENV, [DIAGNOSTIC_ENV.TOKEN]: undefined },
    },
    "short configured token": {
      env: { ...ENV, [DIAGNOSTIC_ENV.TOKEN]: "abc" },
    },
    "no presented token": { req: { token: null } },
    "wrong token": { req: { token: randomBytes(32).toString("base64url") } },
    "one character different": {
      req: { token: TOKEN.slice(0, -1) + (TOKEN.endsWith("A") ? "B" : "A") },
    },
    "no content type": { req: { contentType: null } },
    "text/plain": { req: { contentType: "text/plain" } },
    "other charset": {
      req: { contentType: "application/json; charset=latin1" },
    },
    "bad clock": { now: Number.NaN },
  };
  for (const [label, options] of Object.entries(cases)) {
    const { req, state } = request(options.req ?? {});
    const d = deps({ env: options.env, now: options.now });
    await expect404(await call(req, d));
    assert.equal(state.pulled, 0, `${label}: body untouched`);
    assert.deepEqual(d.loads, { admission: 0, probe: 0 }, label);
  }
  const twoHours = deps({
    env: {
      ...ENV,
      [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(
        NOW + 2 * 3600 * 1000,
      ).toISOString(),
    },
  });
  assert.equal(
    (await call(request().req, twoHours)).status,
    200,
    "exactly two hours is accepted",
  );
});

test("the body is bounded at 512 bytes and the stream is cancelled beyond it", async () => {
  assert.equal(MAX_BODY_BYTES, 512);
  const base = body("guest_once");
  const exact = base + " ".repeat(512 - base.length);
  assert.equal((await call(request({ body: exact }).req, deps())).status, 200);
  const { req, state } = request({ body: exact + " " });
  const d = deps();
  await expect404(await call(req, d));
  assert.equal(state.cancelled, true);
  assert.ok(state.pulled <= 512 + 64);
  assert.equal(d.loads.admission, 0);
});

test("only { nonce, phase } with an allow-listed phase is accepted", async () => {
  assert.deepEqual(
    [...PHASES],
    [
      "guest_burst",
      "guest_once",
      "authenticated_once",
      "authenticated_batch",
      "guest_at_daily_limit",
      "timeout_probe",
    ],
  );
  const bad = [
    "",
    "{",
    "[]",
    "null",
    '"x"',
    JSON.stringify({ nonce: NONCE }),
    JSON.stringify({ phase: "guest_once" }),
    JSON.stringify({ nonce: NONCE, phase: "guest_once", count: 100 }),
    JSON.stringify({ nonce: NONCE, phase: "guest_once", sql: "select 1" }),
    JSON.stringify({ nonce: NONCE, phase: "guest_once", address: VIEWER }),
    JSON.stringify({ nonce: NONCE, phase: "guest_once", actor_key: "x" }),
    JSON.stringify({ nonce: NONCE, phase: "delete_counters" }),
    JSON.stringify({ nonce: NONCE, phase: "GUEST_ONCE" }),
    JSON.stringify({ nonce: NONCE, phase: " guest_once" }),
    JSON.stringify({ nonce: NONCE, phase: 1 }),
    JSON.stringify({ nonce: "short", phase: "guest_once" }),
    JSON.stringify({ nonce: "x".repeat(65), phase: "guest_once" }),
    JSON.stringify({ nonce: "bad nonce with spaces!", phase: "guest_once" }),
    JSON.stringify({ nonce: 1234567890123456, phase: "guest_once" }),
    JSON.stringify({ nonce: NONCE, phase: { name: "guest_once" } }),
    `{"nonce":"${NONCE}","phase":"guest_once","phase":"guest_burst"}`,
    `{"nonce":"${NONCE}","phase":"guest_once"} x`,
  ];
  for (const text of bad) {
    const d = deps();
    await expect404(await call(request({ body: text }).req, d));
    assert.deepEqual(d.loads, { admission: 0, probe: 0 }, text);
  }
});

// ------------------------------------------------------------- singleton

test("the adapter singleton is created once across requests and reused", async () => {
  const d = deps();
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await call(request().req, d)).status, 200);
  }
  await Promise.all(
    Array.from({ length: 5 }, () =>
      call(request({ body: body("authenticated_once") }).req, d),
    ),
  );
  assert.equal(d.loads.admission, 1);
  assert.equal(d.loads.probe, 0);
});

test("a failed singleton load is a fixed 503 and is retried, not cached", async () => {
  let attempts = 0;
  const singleton = createLazySingleton(() => {
    attempts += 1;
    if (attempts === 1) throw new Error("RAW-LOAD-ERROR");
    return mockAdmission().adapter;
  });
  const d = deps();
  d.value.admission = singleton;
  const first = await call(request().req, d);
  assert.equal(first.status, 503);
  assert.equal(await first.text(), UNAVAILABLE_BODY);
  assert.equal((await call(request().req, d)).status, 200);
  assert.equal(attempts, 2);
});

test("the real adapter is built once and opens and closes one pg.Client per admission", async () => {
  const log = { connectors: 0, clients: [] };
  const counters = new Map();
  let day = 0;
  class PgClient {
    constructor(config) {
      this.config = config;
      this.ended = false;
      log.clients.push(this);
    }
    async connect() {}
    async query(text, values) {
      await new Promise((resolve) => setImmediate(resolve));
      const [kind, key] = values;
      if (kind === "guest") {
        const hex = key.toString("hex");
        const used = counters.get(hex) ?? 0;
        if (used >= 5) return { rows: [{ result: "guest_limit" }] };
        counters.set(hex, used + 1);
      }
      day += 1;
      return { rows: [{ result: "admitted" }] };
    }
    async end() {
      this.ended = true;
    }
  }
  const drivers = {
    createConnector: () => {
      log.connectors += 1;
      return {
        pgConfig: async () => ({
          host: "db.example.invalid",
          port: 5432,
          user: "u",
          database: "d",
          password: async () => "p",
          ssl: { rejectUnauthorized: true },
        }),
      };
    },
    PgClient,
  };
  let builds = 0;
  const d = deps();
  d.value.admission = createLazySingleton(() => {
    builds += 1;
    return createAdmission(ENV, drivers);
  });
  const original = ipaddr.fromByteArray;
  ipaddr.fromByteArray = () => ({ range: () => "unicast" });
  try {
    const burst = await (
      await call(request({ body: body("guest_burst") }).req, d)
    ).json();
    assert.deepEqual(burst.counts, {
      admitted: 5,
      rate_limited: 5,
      unavailable: 0,
      invalid_guest_source: 0,
    });
    const once = await (
      await call(request({ body: body("guest_once") }).req, d)
    ).json();
    assert.deepEqual(once.counts, {
      admitted: 0,
      rate_limited: 1,
      unavailable: 0,
      invalid_guest_source: 0,
    });
    const auth = await (
      await call(request({ body: body("authenticated_once") }).req, d)
    ).json();
    assert.equal(auth.counts.admitted, 1);
  } finally {
    ipaddr.fromByteArray = original;
  }
  assert.equal(builds, 1);
  assert.equal(log.connectors, 1);
  assert.equal(log.clients.length, 12, "10 burst + 1 guest + 1 authenticated");
  assert.ok(log.clients.every((client) => client.ended));
  assert.equal(day, 6);
  assert.equal(counters.size, 1, "one pseudonym for the one viewer");
});

// ---------------------------------------------------------------- phases

test("guest_burst runs exactly 10 concurrent admissions with the same request", async () => {
  assert.equal(GUEST_BURST_SIZE, 10);
  // Above 5 so the sixth request is always shown refused.
  assert.ok(GUEST_BURST_SIZE >= 6);
  const admission = mockAdmission();
  const d = deps({ admission });
  const response = await call(request({ body: body("guest_burst") }).req, d);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.counts, {
    admitted: 5,
    rate_limited: 5,
    unavailable: 0,
    invalid_guest_source: 0,
  });
  assert.equal(result.status, "completed");
  assert.equal(result.latency.calls, 10);
  assert.equal(admission.state.calls.length, 10);
  assert.ok(
    admission.state.calls.every((req) => req === admission.state.calls[0]),
  );
  assert.deepEqual(admission.state.calls[0], {
    actorType: "guest",
    cloudFrontViewerAddress: VIEWER,
  });
});

test("no client value can change the burst count", async () => {
  // Extra fields are refused by the gate; the count is the server constant.
  for (const extra of [
    { count: 100 },
    { burst: 1 },
    { size: "20" },
    { n: 6 },
  ]) {
    const admission = mockAdmission();
    const d = deps({ admission });
    await expect404(
      await call(
        request({
          body: JSON.stringify({
            nonce: NONCE,
            phase: "guest_burst",
            ...extra,
          }),
        }).req,
        d,
      ),
    );
    assert.equal(admission.state.calls.length, 0);
  }
  for (const headers of [{ "x-burst-count": "100" }, { "x-count": "1" }]) {
    const admission = mockAdmission();
    const response = await call(
      request({ body: body("guest_burst"), extraHeaders: headers }).req,
      deps({ admission }),
    );
    assert.equal((await response.json()).latency.calls, 10);
    assert.equal(admission.state.calls.length, 10);
  }
});

test("guest_once after a burst is rate limited; guest_at_daily_limit is refused at the cap", async () => {
  const admission = mockAdmission();
  const d = deps({ admission });
  await call(request({ body: body("guest_burst") }).req, d);
  const once = await (
    await call(request({ body: body("guest_once") }).req, d)
  ).json();
  assert.deepEqual(once.counts, {
    admitted: 0,
    rate_limited: 1,
    unavailable: 0,
    invalid_guest_source: 0,
  });

  const capped = mockAdmission({ dayCount: 100 });
  const at = await (
    await call(
      request({ body: body("guest_at_daily_limit") }).req,
      deps({ admission: capped }),
    )
  ).json();
  assert.deepEqual(at.counts, {
    admitted: 0,
    rate_limited: 1,
    unavailable: 0,
    invalid_guest_source: 0,
  });
  assert.equal(capped.state.guest.size, 0, "guest counter not incremented");
});

test("guest phases without the header report invalid_guest_source and read no other header", async () => {
  const admission = mockAdmission();
  const { req } = request({
    viewer: null,
    body: body("guest_once"),
    extraHeaders: {
      "x-forwarded-for": VIEWER,
      forwarded: `for=${VIEWER}`,
      "x-real-ip": "198.51.100.10",
    },
  });
  const result = await (await call(req, deps({ admission }))).json();
  assert.deepEqual(result.counts, {
    admitted: 0,
    rate_limited: 0,
    unavailable: 0,
    invalid_guest_source: 1,
  });
  assert.deepEqual(admission.state.calls, [
    { actorType: "guest", cloudFrontViewerAddress: "" },
  ]);
});

test("authenticated_once sends the fixed authenticated request only", async () => {
  const admission = mockAdmission();
  const result = await (
    await call(
      request({ body: body("authenticated_once") }).req,
      deps({ admission }),
    )
  ).json();
  assert.equal(result.counts.admitted, 1);
  assert.deepEqual(admission.state.calls, [
    { actorType: "authenticated", scope: "deployment_day" },
  ]);
});

test("authenticated_batch is a fixed 20 and stops on any non-admitted result", async () => {
  assert.equal(AUTHENTICATED_BATCH_SIZE, 20);
  const full = mockAdmission();
  const r1 = await (
    await call(
      request({ body: body("authenticated_batch") }).req,
      deps({ admission: full }),
    )
  ).json();
  assert.equal(r1.counts.admitted, 20);
  assert.equal(r1.status, "completed");
  assert.equal(full.state.calls.length, 20);

  const near = mockAdmission({ dayCount: 93 });
  const r2 = await (
    await call(
      request({ body: body("authenticated_batch") }).req,
      deps({ admission: near }),
    )
  ).json();
  assert.deepEqual(r2.counts, {
    admitted: 7,
    rate_limited: 1,
    unavailable: 0,
    invalid_guest_source: 0,
  });
  assert.equal(r2.status, "stopped");
  assert.equal(near.state.day, 100);

  const down = mockAdmission({ fail: "unavailable" });
  const r3 = await (
    await call(
      request({ body: body("authenticated_batch") }).req,
      deps({ admission: down }),
    )
  ).json();
  assert.deepEqual(r3.counts, {
    admitted: 0,
    rate_limited: 0,
    unavailable: 1,
    invalid_guest_source: 0,
  });
  assert.equal(down.state.calls.length, 1);
});

test("a throwing adapter counts as unavailable; a throwing phase is the fixed 503", async () => {
  const thrower = mockAdmission({ fail: "throw" });
  const r = await (
    await call(
      request({ body: body("guest_once") }).req,
      deps({ admission: thrower }),
    )
  ).json();
  assert.equal(r.counts.unavailable, 1);

  const d = deps({
    probe: {
      run: async () => {
        throw new Error("RAW-PROBE-ERROR");
      },
    },
  });
  const response = await call(request({ body: body("timeout_probe") }).req, d);
  assert.equal(response.status, 503);
  const text = await response.text();
  assert.equal(text, UNAVAILABLE_BODY);
  assert.equal(text.includes("RAW"), false);
});

// ---------------------------------------------------------- timeout probe

function probeDrivers({
  query = async () => ({ rows: [] }),
  connect = async () => {},
  end = async () => {},
  connectorThrows = false,
} = {}) {
  const log = { connectors: 0, clients: [], queries: [] };
  return {
    log,
    createConnector: () => {
      log.connectors += 1;
      if (connectorThrows) throw new Error("RAW");
      return {
        pgConfig: async () => ({
          host: "db.example.invalid",
          port: 5432,
          user: "u",
          database: "d",
          password: async () => "p",
          ssl: { rejectUnauthorized: true },
        }),
      };
    },
    PgClient: class {
      constructor(config) {
        this.config = config;
        this.ended = false;
        log.clients.push(this);
      }
      connect() {
        return connect();
      }
      query(text, ...rest) {
        log.queries.push([text, ...rest]);
        return query();
      }
      async end() {
        this.ended = true;
        return end();
      }
    },
  };
}

test("timeout_probe runs one fixed read-only statement with the permanent settings", async () => {
  assert.equal(TIMEOUT_PROBE_SQL, "select pg_sleep(5)");
  const statementTimeout = Object.assign(
    new Error("canceling statement due to statement timeout"),
    { code: "57014" },
  );
  const cases = [
    [
      {
        query: async () => {
          throw statementTimeout;
        },
      },
      "statement_timeout",
      true,
    ],
    [
      {
        query: async () => {
          throw new Error("Query read timeout");
        },
      },
      "query_timeout",
      true,
    ],
    [{}, "completed_without_timeout", true],
    [
      {
        connect: async () => {
          throw new Error("RAW");
        },
      },
      "unavailable",
      true,
    ],
    [
      {
        query: async () => {
          throw statementTimeout;
        },
        end: async () => {
          throw new Error("RAW");
        },
      },
      "statement_timeout",
      false,
    ],
    [{ connectorThrows: true }, "unavailable", false],
  ];
  for (const [options, status, closed] of cases) {
    const drivers = probeDrivers(options);
    let t = 0;
    const probe = createTimeoutProbe({ ...drivers, clock: () => (t += 1000) });
    const result = await probe.run();
    assert.equal(result.status, status);
    assert.equal(result.connection_closed, closed);
    assert.deepEqual(result.counts, {
      admitted: 0,
      rate_limited: 0,
      unavailable: 0,
      invalid_guest_source: 0,
    });
    for (const query of drivers.log.queries) {
      assert.deepEqual(query, [TIMEOUT_PROBE_SQL], "fixed SQL, no parameters");
    }
    assert.ok(drivers.log.clients.length <= 1);
    if (drivers.log.clients.length === 1) {
      const config = drivers.log.clients[0].config;
      assert.equal(
        config.statement_timeout,
        ADMISSION_DB_SETTINGS.statementTimeoutMillis,
      );
      assert.equal(
        config.query_timeout,
        ADMISSION_DB_SETTINGS.queryTimeoutMillis,
      );
      assert.equal(
        config.connectionTimeoutMillis,
        ADMISSION_DB_SETTINGS.connectionTimeoutMillis,
      );
      assert.ok(drivers.log.clients[0].ended);
    }
  }
});

test("timeout_probe through the handler loads only the probe and returns no SQL", async () => {
  const drivers = probeDrivers({
    query: async () => {
      throw Object.assign(new Error("x"), { code: "57014" });
    },
  });
  let t = 0;
  const d = deps({
    probe: createTimeoutProbe({ ...drivers, clock: () => (t += 3000) }),
  });
  const response = await call(request({ body: body("timeout_probe") }).req, d);
  const text = await response.text();
  const result = JSON.parse(text);
  assert.equal(result.status, "statement_timeout");
  assert.equal(result.connection_closed, true);
  assert.deepEqual(d.loads, { admission: 0, probe: 1 });
  assert.equal(text.includes("pg_sleep"), false);
});

// -------------------------------------------------------------- response

test("responses carry only fixed fields and no address, port, key or SQL", async () => {
  for (const phase of PHASES) {
    const probe = createTimeoutProbe({ ...probeDrivers(), clock: () => 0 });
    const response = await call(
      request({ body: body(phase) }).req,
      deps({ probe }),
    );
    assert.equal(response.status, 200, phase);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const text = await response.text();
    const result = JSON.parse(text);
    const keys = [
      "counts",
      "latency",
      "nonce",
      "phase",
      "schema_version",
      "status",
    ];
    if (phase === "timeout_probe") keys.splice(0, 0, "connection_closed");
    assert.deepEqual(Object.keys(result).sort(), keys.sort());
    assert.equal(result.schema_version, SCHEMA_VERSION);
    assert.equal(result.nonce, NONCE);
    assert.equal(result.phase, phase);
    assert.deepEqual(Object.keys(result.counts), [
      "admitted",
      "rate_limited",
      "unavailable",
      "invalid_guest_source",
    ]);
    assert.deepEqual(Object.keys(result.latency), [
      "calls",
      "min_ms",
      "p50_ms",
      "max_ms",
      "wall_ms",
    ]);
    for (const secret of [
      VIEWER,
      "198.51.100.10",
      "46532",
      TOKEN,
      HMAC_KEY,
      "select",
      EXAMPLE_ACCOUNT,
      "arn:",
      "actor",
    ]) {
      assert.equal(text.includes(secret), false, `${phase}: ${secret}`);
    }
  }
});

test("no console output and no network call happened", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(fetchCalls, 0);
});
