// Task 11.1: GET /api/health and the twice-daily monitor. Fakes only; no
// network, database or AWS call.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import test from "node:test";

import {
  HEALTH_BODIES,
  HEALTH_CACHE,
  HEALTH_DB_SETTINGS,
  HEALTH_SQL,
  createDatabaseProbe,
  createHealthCheck,
} from "../lib/server/health-probe.mjs";
import { ADMISSION_DB_SETTINGS } from "../lib/server/usage-admission.mjs";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
const MODULE = "lib/server/health-probe.mjs";
const ROUTE = "app/api/health/route.ts";
const WORKFLOW = ".github/workflows/health-monitor.yml";
const SIX_HOURS = 6 * 60 * 60 * 1000;

function fakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  };
}

function countingProbe(results) {
  const calls = { count: 0 };
  const queue = [...results];
  const probe = async () => {
    calls.count += 1;
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) {
      throw next;
    }
    return next;
  };
  return { probe, calls };
}

async function bodyOf(response) {
  return {
    status: response.status,
    text: await response.text(),
    headers: Object.fromEntries(response.headers.entries()),
  };
}

const EXPECTED_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json",
  "x-content-type-options": "nosniff",
};

test('200 with exactly {"status":"ok"} and the three headers when the probe passes', async () => {
  const { probe } = countingProbe([true]);
  const check = createHealthCheck({ probe });
  const got = await bodyOf(await check.respond());
  assert.deepEqual(got, {
    status: 200,
    text: '{"status":"ok"}',
    headers: EXPECTED_HEADERS,
  });
  assert.equal(HEALTH_BODIES.ok, '{"status":"ok"}');
});

test('503 with exactly {"status":"unavailable"} on a failed, throwing, non-true or timed-out probe', async () => {
  for (const result of [false, new Error("db down: host=secret"), 1, "true"]) {
    const { probe } = countingProbe([result]);
    const got = await bodyOf(await createHealthCheck({ probe }).respond());
    assert.deepEqual(got, {
      status: 503,
      text: '{"status":"unavailable"}',
      headers: EXPECTED_HEADERS,
    });
  }
  const hanging = createHealthCheck({
    probe: () => new Promise(() => {}),
    timeoutMillis: 20,
  });
  const got = await bodyOf(await hanging.respond());
  assert.equal(got.status, 503);
  assert.equal(got.text, '{"status":"unavailable"}');
  assert.equal(HEALTH_CACHE.probeTimeoutMillis, 10_000);
});

test("a passing result is reused for 6 hours: no second database call inside the window", async () => {
  const clock = fakeClock();
  const { probe, calls } = countingProbe([true]);
  const check = createHealthCheck({ probe, clock: clock.now });
  assert.equal((await check.respond()).status, 200);
  for (const step of [1, 60_000, SIX_HOURS - 60_002]) {
    clock.advance(step);
    assert.equal((await check.respond()).status, 200);
  }
  assert.equal(calls.count, 1);
  clock.advance(1);
  assert.equal((await check.respond()).status, 200);
  assert.equal(calls.count, 2);
  assert.equal(HEALTH_CACHE.successMillis, SIX_HOURS);
});

test("a failed result is reused for 60 seconds, then retried", async () => {
  const clock = fakeClock();
  const { probe, calls } = countingProbe([false, true]);
  const check = createHealthCheck({ probe, clock: clock.now });
  assert.equal((await check.respond()).status, 503);
  clock.advance(59_999);
  assert.equal((await check.respond()).status, 503);
  assert.equal(calls.count, 1);
  clock.advance(1);
  assert.equal((await check.respond()).status, 200);
  assert.equal(calls.count, 2);
  assert.equal(HEALTH_CACHE.failureMillis, 60_000);
});

test("concurrent calls share one in-flight probe", async () => {
  let release;
  let count = 0;
  const probe = () => {
    count += 1;
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const check = createHealthCheck({ probe });
  const pending = Array.from({ length: 25 }, () => check.respond());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(count, 1);
  release(true);
  const statuses = (await Promise.all(pending)).map((r) => r.status);
  assert.deepEqual(new Set(statuses), new Set([200]));
  assert.equal(count, 1);
});

test("logging: nothing on success; one allowlisted line per failed probe", async () => {
  const lines = [];
  const logger = { log: (fields) => (lines.push(fields), true) };
  const clock = fakeClock();
  const ok = createHealthCheck({
    probe: countingProbe([true]).probe,
    clock: clock.now,
    logger,
  });
  await ok.respond();
  await ok.respond();
  assert.deepEqual(lines, []);
  const bad = createHealthCheck({
    probe: countingProbe([new Error("password=hunter2")]).probe,
    clock: clock.now,
    logger,
  });
  await Promise.all([bad.respond(), bad.respond(), bad.respond()]);
  assert.deepEqual(lines, [
    {
      event: "health.check",
      route: "/api/health",
      result: "SERVICE_UNAVAILABLE",
      dependency: "database",
    },
  ]);
  const throwingLogger = {
    log: () => {
      throw new Error("sink");
    },
  };
  const still = createHealthCheck({
    probe: countingProbe([false]).probe,
    logger: throwingLogger,
  });
  assert.equal((await still.respond()).status, 503);
});

test("the real logger accepts the failure line and writes it once", async () => {
  const { createLogger } = await import("../lib/server/structured-log.mjs");
  const out = [];
  const logger = createLogger({
    sink: (line) => out.push(line),
    clock: () => new Date(0),
  });
  const check = createHealthCheck({ probe: async () => false, logger });
  await check.respond();
  assert.deepEqual(
    out.map((line) => JSON.parse(line)),
    [
      {
        timestamp: "1970-01-01T00:00:00.000Z",
        event: "health.check",
        route: "/api/health",
        result: "SERVICE_UNAVAILABLE",
        dependency: "database",
      },
    ],
  );
});

test("the database probe runs only `select 1` with the admission settings and always closes", async () => {
  const events = [];
  let configSeen;
  class FakeClient {
    constructor(config) {
      configSeen = config;
    }
    async connect() {
      events.push("connect");
    }
    async query(text, ...rest) {
      events.push(["query", text, rest.length]);
      return { rows: [{ ready: 1 }] };
    }
    async end() {
      events.push("end");
    }
  }
  let connectors = 0;
  const createConnector = () => {
    connectors += 1;
    return {
      pgConfig: async () => ({
        host: "h",
        port: 5432,
        user: "u",
        database: "d",
        password: async () => "p",
        ssl: true,
      }),
    };
  };
  const probe = createDatabaseProbe({ createConnector, PgClient: FakeClient });
  assert.equal(connectors, 0, "nothing is created before the first call");
  assert.equal(await probe(), true);
  assert.equal(await probe(), true);
  assert.equal(connectors, 1, "the connector is created once and reused");
  assert.deepEqual(events.slice(0, 3), [
    "connect",
    ["query", "select 1 as ready", 0],
    "end",
  ]);
  assert.equal(HEALTH_SQL, "select 1 as ready");
  assert.equal(configSeen.connectionTimeoutMillis, 5000);
  assert.equal(configSeen.statement_timeout, 3000);
  assert.equal(configSeen.query_timeout, 4000);
  assert.deepEqual(
    {
      c: HEALTH_DB_SETTINGS.connectionTimeoutMillis,
      s: HEALTH_DB_SETTINGS.statementTimeoutMillis,
      q: HEALTH_DB_SETTINGS.queryTimeoutMillis,
    },
    {
      c: ADMISSION_DB_SETTINGS.connectionTimeoutMillis,
      s: ADMISSION_DB_SETTINGS.statementTimeoutMillis,
      q: ADMISSION_DB_SETTINGS.queryTimeoutMillis,
    },
  );

  for (const bad of [
    { rows: [] },
    { rows: [{ ready: 1 }, { ready: 1 }] },
    { rows: [{ ready: "1" }] },
    {},
  ]) {
    const closed = [];
    class C extends FakeClient {
      async query() {
        return bad;
      }
      async end() {
        closed.push(true);
      }
    }
    assert.equal(
      await createDatabaseProbe({ createConnector, PgClient: C })(),
      false,
    );
    assert.deepEqual(closed, [true]);
  }
  const closed = [];
  class Throws extends FakeClient {
    async query() {
      throw new Error("timeout");
    }
    async end() {
      closed.push(true);
      throw new Error("already closed");
    }
  }
  assert.equal(
    await createDatabaseProbe({ createConnector, PgClient: Throws })(),
    false,
  );
  assert.deepEqual(closed, [true]);
  const noConfig = createDatabaseProbe({
    createConnector: () => ({
      pgConfig: async () => {
        throw new Error("token");
      },
    }),
    PgClient: FakeClient,
  });
  assert.equal(await noConfig(), false);
});

test("the module does no work at import time and touches no table", () => {
  const src = code(MODULE);
  const topLevel = src
    .split("\n")
    .filter((line) => /^\S/.test(line) && !/^[})\]]/.test(line));
  for (const line of topLevel) {
    assert.match(
      line,
      /^(import|export (const|function|async function)|const|let|\/\*\*| \*|function|async function)\b|^\s*$|^\*\//,
      line,
    );
  }
  assert.doesNotMatch(src, /^(await |serverHealthCheck\(\))/m);
  assert.doesNotMatch(src, /\bfrom\s+\w|\binsert\b|\bupdate\b|\bdelete\b/i);
  assert.doesNotMatch(src, /process\.env/);
  assert.equal(src.match(/\.query\(/g).length, 1);
});

// Transitive import graph of the route, local modules only.
function localImports(path) {
  return [...code(path).matchAll(/\bfrom\s+["']([^"']+)["']/g)].map(
    (m) => m[1],
  );
}
function reachable(start) {
  const seen = new Set();
  const packages = new Set();
  const stack = [start];
  while (stack.length) {
    const path = stack.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    for (const spec of localImports(path)) {
      if (!spec.startsWith(".")) {
        packages.add(spec);
        continue;
      }
      let target = normalize(join(dirname(path), spec));
      if (!existsSync(join(root, target))) {
        for (const ext of [".ts", ".mjs", ".tsx"]) {
          if (existsSync(join(root, target + ext))) {
            target += ext;
            break;
          }
        }
      }
      stack.push(target);
    }
  }
  return { files: [...seen].sort(), packages: [...packages].sort() };
}

test("the route imports only the health module; no Bedrock, KMS, Auth, admission or receipt module is reachable", () => {
  const route = code(ROUTE);
  assert.deepEqual(localImports(ROUTE), [
    "../../../lib/server/health-probe.mjs",
  ]);
  assert.match(route, /^export const dynamic = "force-dynamic";$/m);
  assert.match(route, /^export const runtime = "nodejs";$/m);
  assert.match(route, /^export function GET\(\) \{$/m);
  assert.doesNotMatch(
    route,
    /export (const|function|async function) (POST|PUT|PATCH|DELETE)/,
  );
  const { files, packages } = reachable(ROUTE);
  assert.deepEqual(
    files,
    [
      ROUTE,
      "lib/http/bounded-body.mjs",
      "lib/inference/pipeline.mjs",
      "lib/inference/policy.mjs",
      "lib/schema/inference-request.mjs",
      "lib/schema/primitives.mjs",
      "lib/schema/strict-json.mjs",
      MODULE,
      "lib/server/structured-log.mjs",
    ].sort(),
  );
  for (const file of files) {
    assert.doesNotMatch(
      file,
      /bedrock|kms|auth|receipt|admission|guest|pre-invocation/i,
      file,
    );
  }
  assert.deepEqual(packages, ["@aws-amplifygen3/db-js", "pg"]);
});

test("the monitor workflow: both triggers, permissions {}, no action, no secret, only the preview target", () => {
  // Comments are dropped so that the checks see only the workflow itself.
  const yml = read(WORKFLOW).replace(/^\s*#.*\n/gm, "");
  assert.match(
    yml,
    /^on:\n {2}schedule:\n {4}- cron: "17 6,18 \* \* \*"\n {2}workflow_dispatch:\n/m,
  );
  assert.match(yml, /^permissions: \{\}$/m);
  assert.match(yml, /^concurrency:\n {2}group: health-monitor$/m);
  assert.match(yml, /^ {4}runs-on: ubuntu-24\.04$/m);
  assert.match(yml, /^ {4}timeout-minutes: 10$/m);
  assert.doesNotMatch(yml, /^\s*-?\s*uses:/m);
  assert.doesNotMatch(yml, /secrets\.|GITHUB_TOKEN|github\.token/);
  assert.doesNotMatch(yml, /checkout/);
  assert.deepEqual(
    [...yml.matchAll(/https?:\/\/[^\s"']+/g)].map((m) => m[0]),
    ["https://preview-ubad--sovereignty-receipt.amplify.app/api/health"],
  );
  // Review R1: no curl --retry (it appends the retried body to the first
  // one); three attempts, each with its own output file, 65 s apart.
  assert.doesNotMatch(yml, /--retry/);
  assert.match(yml, /--max-time 30 --output "\$out"/);
  assert.match(yml, /while \[ "\$attempt" -lt 3 \]; do/);
  assert.equal(yml.match(/out="\$\(mktemp\)"/g).length, 1);
  assert.match(yml, /rm -f "\$out"/);
  assert.equal(yml.match(/sleep 65/g).length, 1);
  assert.doesNotMatch(yml, /sleep (?!65\b)\d+/);
  assert.match(yml, /\[ "\$content" = '\{"status":"ok"\}' \]/);
  assert.match(yml, /\[ "\$status" = "200" \]/);
  const echoes = [...yml.matchAll(/echo "([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(echoes, ["$target $result (attempt $attempt of 3)"]);
});

// Review R1, behavioral: the workflow script itself, run with bash against
// local servers, with `sleep` replaced by a no-op and the URL replaced.
function monitorScript(url) {
  const yml = read(WORKFLOW);
  const start = yml.indexOf("        run: |\n") + "        run: |\n".length;
  const body = yml
    .slice(start)
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");
  return `sleep() { :; }\n${body.replace(
    "https://preview-ubad--sovereignty-receipt.amplify.app/api/health",
    url,
  )}`;
}

async function withServer(responses, fn) {
  const { createServer } = await import("node:http");
  let count = 0;
  const server = createServer((req, res) => {
    const [status, body] = responses[Math.min(count, responses.length - 1)];
    count += 1;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    return await fn(`http://127.0.0.1:${port}/api/health`, () => count);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runMonitor(url) {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve) => {
    const child = spawn("bash", ["-c", monitorScript(url)]);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out: out.trim() }));
  });
}

test("the monitor script: 503 then 200 passes on attempt 2; always 503, a wrong body or nothing listening fail after 3", async () => {
  const OK = '{"status":"ok"}';
  const DOWN = '{"status":"unavailable"}';
  await withServer(
    [
      [503, DOWN],
      [200, OK],
    ],
    async (url, count) => {
      assert.deepEqual(await runMonitor(url), {
        code: 0,
        out: `${url} pass (attempt 2 of 3)`,
      });
      assert.equal(count(), 2);
    },
  );
  await withServer([[503, DOWN]], async (url, count) => {
    assert.deepEqual(await runMonitor(url), {
      code: 1,
      out: `${url} fail (attempt 3 of 3)`,
    });
    assert.equal(count(), 3);
  });
  await withServer([[200, '{"status":"ok","x":1}']], async (url, count) => {
    assert.deepEqual(await runMonitor(url), {
      code: 1,
      out: `${url} fail (attempt 3 of 3)`,
    });
    assert.equal(count(), 3);
  });
  // Nothing listening: a port taken and released again.
  const closedUrl = await withServer([[200, OK]], async (url) => url);
  assert.deepEqual(await runMonitor(closedUrl), {
    code: 1,
    out: `${closedUrl} fail (attempt 3 of 3)`,
  });
});
