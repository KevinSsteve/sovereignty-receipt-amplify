import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";

import ipaddr from "ipaddr.js";

import {
  ADMISSION_RESULTS,
  PIPELINE_FAILURES,
  runPreInvocationPipeline,
} from "../lib/inference/pipeline.mjs";
import { INFERENCE_POLICY } from "../lib/inference/policy.mjs";
import {
  isEligibleViewerAddress,
  parseGuestViewerAddress,
  parseViewerAddressFormat,
} from "../lib/server/guest-address.mjs";
import {
  GUEST_HMAC_KEY_ENV,
  guestPseudonym,
  guestPseudonymDomain,
  parseGuestHmacKey,
} from "../lib/server/guest-pseudonym.mjs";
import {
  ADMISSION_DB_SETTINGS,
  ADMISSION_SQL,
  createAdmissionAdapter,
  createDatabaseAdmission,
  createUsageAdmissionAdapter,
} from "../lib/server/usage-admission.mjs";

// Fixtures: RFC 5737 (IPv4) and RFC 3849 (IPv6) documentation ranges only.
const V4 = "198.51.100.10";
const V4_HEADER = `${V4}:46532`;
const V6_HEADER = "[2001:db8::1]:46532";
const ERROR_CANARY = "RAW-DB-ERROR-CANARY";

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const RAW_KEY = randomBytes(32);
const KEY_TEXT = b64url(RAW_KEY);
const OTHER_KEY_TEXT = b64url(randomBytes(32));

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("network disabled in tests");
};
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push(method);
}

/**
 * Run `fn` while ipaddr.js classifies every address as `range`. This is the
 * synthetic category stub: no real public address appears in any fixture.
 */
async function withRange(range, fn) {
  const original = ipaddr.fromByteArray;
  ipaddr.fromByteArray = () => ({ range: () => range });
  try {
    return await fn();
  } finally {
    ipaddr.fromByteArray = original;
  }
}

function expectedPseudonym(rawKey, addressBytes) {
  return new Uint8Array(
    createHmac("sha256", rawKey)
      .update(Buffer.from("sovereignty-receipt:v1:guest-ip\0", "ascii"))
      .update(Buffer.from(addressBytes))
      .digest(),
  );
}

/** Mock db-js connector and pg.Client with full call recording. */
function mockDrivers({ result = "admitted", fail = null, rows } = {}) {
  const log = { connectors: 0, pgConfig: 0, clients: [], queries: [], ends: 0 };
  const createConnector = () => {
    log.connectors += 1;
    if (fail === "connector") {
      throw new Error(ERROR_CANARY);
    }
    return {
      async pgConfig() {
        log.pgConfig += 1;
        if (fail === "token") {
          const error = new Error(ERROR_CANARY);
          error.errorType = "AccessDeniedException";
          throw error;
        }
        return {
          host: "db.example.invalid",
          port: 5432,
          user: "relay-user",
          database: "branch",
          password: async () => "token-value",
          ssl: { rejectUnauthorized: true },
          max: 5,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 15000,
        };
      },
    };
  };
  class PgClient {
    constructor(config) {
      this.config = config;
      this.ended = false;
      log.clients.push(this);
    }
    async connect() {
      if (fail === "connect") {
        throw new Error(ERROR_CANARY);
      }
    }
    async query(text, values, ...rest) {
      log.queries.push({ text, values, rest });
      if (fail === "query") {
        throw Object.assign(new Error(ERROR_CANARY), { code: "SRV01" });
      }
      if (fail === "timeout") {
        throw new Error("Query read timeout");
      }
      return { rows: rows ?? [{ result }] };
    }
    async end() {
      this.ended = true;
      log.ends += 1;
      if (fail === "end") {
        throw new Error(ERROR_CANARY);
      }
    }
  }
  return { createConnector, PgClient, log };
}

const GUEST = (value) =>
  Object.freeze({ actorType: "guest", cloudFrontViewerAddress: value });
const AUTHENTICATED = Object.freeze({
  actorType: "authenticated",
  scope: "deployment_day",
});

// --------------------------------------------------------- address format

test("IPv4 with a port parses to the four canonical bytes", () => {
  const parsed = parseViewerAddressFormat(V4_HEADER);
  assert.equal(parsed.ok, true);
  assert.deepEqual([...parsed.bytes], [198, 51, 100, 10]);
  assert.deepEqual(Object.keys(parsed).sort(), ["bytes", "ok"]);
  for (const port of ["1", "65535", "80", "443"]) {
    assert.equal(parseViewerAddressFormat(`${V4}:${port}`).ok, true, port);
  }
});

test("ports outside 1-65535 or not plain decimal are refused", () => {
  for (const port of [
    "0",
    "65536",
    "99999",
    "00",
    "080",
    "+1",
    "-1",
    "1.0",
    "1e3",
    "0x10",
    " 1",
    "1 ",
    "",
    "١",
  ]) {
    assert.equal(
      parseViewerAddressFormat(`${V4}:${port}`).ok,
      false,
      JSON.stringify(port),
    );
    assert.equal(
      parseViewerAddressFormat(`[2001:db8::1]:${port}`).ok,
      false,
      JSON.stringify(port),
    );
  }
  assert.equal(parseViewerAddressFormat(V4).ok, false, "missing port");
  assert.equal(parseViewerAddressFormat(`${V4}:`).ok, false);
  assert.equal(parseViewerAddressFormat("[2001:db8::1]").ok, false);
  assert.equal(parseViewerAddressFormat("[2001:db8::1]:").ok, false);
});

test("repeated, listed, padded or non-string values are refused", () => {
  for (const value of [
    `${V4_HEADER},${V4_HEADER}`,
    `${V4_HEADER}, ${V4_HEADER}`,
    ` ${V4_HEADER}`,
    `${V4_HEADER} `,
    `${V4_HEADER}\n`,
    `${V4}\t:1`,
    `${V4} :1`,
    "",
    "x".repeat(65),
    null,
    undefined,
    1,
    [V4_HEADER],
    { value: V4_HEADER },
  ]) {
    assert.equal(
      parseViewerAddressFormat(value).ok,
      false,
      JSON.stringify(value),
    );
  }
});

test("malformed IPv4 is refused", () => {
  for (const address of [
    "198.51.100",
    "198.51.100.10.5",
    "198.51.100.256",
    "0198.51.100.10",
    "198.51.100.010",
    "0xc6.51.100.10",
    "198..100.10",
    "a.b.c.d",
    "198.051.100.10",
  ]) {
    assert.equal(parseViewerAddressFormat(`${address}:1`).ok, false, address);
  }
});

test("bracketed IPv6 parses to 16 canonical bytes; spellings are equivalent", () => {
  const expected = [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  for (const value of [
    V6_HEADER,
    "[2001:DB8::1]:1",
    "[2001:0db8:0000:0000:0000:0000:0000:0001]:65535",
    "[2001:db8:0:0:0:0:0:1]:9",
  ]) {
    const parsed = parseViewerAddressFormat(value);
    assert.equal(parsed.ok, true, value);
    assert.deepEqual([...parsed.bytes], expected, value);
  }
});

test("unbracketed IPv6 and other unreviewed IPv6 forms are refused", () => {
  for (const value of [
    "2001:db8::1:46532",
    "2001:db8::1",
    "[2001:db8::1]46532",
    "[2001:db8::1:46532",
    "2001:db8::1]:46532",
    "[[2001:db8::1]]:1",
    "[]:1",
    "[2001:db8::1%eth0]:1",
    "[2001:db8::1%25eth0]:1",
    "[fe80::1%1]:1",
    "[2001:db8:::1]:1",
    "[2001:db8::g]:1",
    "[2001:db8::1]:1:2",
    "[::198.51.100.10]:1",
    "[0:0:0:0:0:ffff:198.51.100.10]:1",
    "[2001:db8::198.51.100.10]:1",
  ]) {
    assert.equal(parseViewerAddressFormat(value).ok, false, value);
  }
});

test("IPv4-mapped IPv6 becomes the same four IPv4 bytes", () => {
  for (const value of [
    "[::ffff:198.51.100.10]:1",
    "[::FFFF:198.51.100.10]:2",
    "[::ffff:c633:640a]:3",
    "[0:0:0:0:0:ffff:c633:640a]:4",
  ]) {
    const parsed = parseViewerAddressFormat(value);
    assert.equal(parsed.ok, true, value);
    assert.deepEqual([...parsed.bytes], [198, 51, 100, 10], value);
  }
});

// ---------------------------------------------------------- eligibility

test("documentation-range fixtures are format-valid but never eligible", () => {
  // RFC 5737 and RFC 3849 ranges are `reserved` in ipaddr.js, so they are
  // refused as guest sources. Format tests above use them; eligibility uses
  // the synthetic category stub below.
  for (const value of [
    V4_HEADER,
    "192.0.2.1:1",
    "203.0.113.5:1",
    V6_HEADER,
    "[::ffff:198.51.100.10]:1",
  ]) {
    assert.equal(parseViewerAddressFormat(value).ok, true, value);
    assert.equal(parseGuestViewerAddress(value).ok, false, value);
  }
  assert.equal(ipaddr.parse(V4).range(), "reserved");
  assert.equal(ipaddr.parse("2001:db8::1").range(), "reserved");
});

test("special-purpose categories are refused by real classification", () => {
  const categories = {
    private: ["10.0.0.1:1", "172.16.0.1:1", "192.168.0.1:1"],
    loopback: ["127.0.0.1:1", "[::1]:1", "[::ffff:127.0.0.1]:1"],
    linkLocal: ["169.254.1.1:1", "[fe80::1]:1"],
    unspecified: ["0.0.0.0:1", "[::]:1"],
    multicast: ["224.0.0.1:1", "[ff02::1]:1"],
    broadcast: ["255.255.255.255:1"],
    carrierGradeNat: ["100.64.0.1:1"],
    uniqueLocal: ["[fc00::1]:1", "[fd00::1]:1"],
    "6to4": ["[2002::1]:1"],
    teredo: ["[2001::1]:1"],
    rfc6052: ["[64:ff9b::1]:1"],
    discard: ["[100::1]:1"],
  };
  for (const [category, values] of Object.entries(categories)) {
    for (const value of values) {
      assert.equal(
        parseViewerAddressFormat(value).ok,
        true,
        `${category} ${value} format`,
      );
      assert.equal(
        parseGuestViewerAddress(value).ok,
        false,
        `${category} ${value}`,
      );
    }
  }
});

test("eligibility is exactly the ipaddr.js `unicast` category (synthetic stub)", async () => {
  const names = new Set([
    ...Object.keys(ipaddr.IPv4.prototype.SpecialRanges),
    ...Object.keys(ipaddr.IPv6.prototype.SpecialRanges),
    "reserved",
    "ipv4Mapped",
  ]);
  for (const name of names) {
    await withRange(name, () => {
      assert.equal(
        isEligibleViewerAddress(Uint8Array.of(198, 51, 100, 10)),
        false,
        name,
      );
      assert.equal(parseGuestViewerAddress(V4_HEADER).ok, false, name);
    });
  }
  await withRange("unicast", () => {
    assert.equal(
      isEligibleViewerAddress(Uint8Array.of(198, 51, 100, 10)),
      true,
    );
    const parsed = parseGuestViewerAddress(V4_HEADER);
    assert.equal(parsed.ok, true);
    assert.deepEqual([...parsed.bytes], [198, 51, 100, 10]);
    assert.equal(parseGuestViewerAddress(V6_HEADER).ok, true);
    assert.equal(
      parseGuestViewerAddress("198.51.100.10").ok,
      false,
      "format still enforced",
    );
  });
  for (const bad of [
    null,
    [198, 51, 100, 10],
    new Uint8Array(5),
    new Uint8Array(0),
  ]) {
    assert.equal(isEligibleViewerAddress(bad), false);
  }
});

test("failures carry no content", () => {
  for (const value of ["198.51.100.10", `${V4_HEADER},x`, "10.0.0.1:1"]) {
    const result = parseGuestViewerAddress(value);
    assert.deepEqual(result, { ok: false });
    assert.ok(Object.isFrozen(result));
  }
});

// ------------------------------------------------------------------- HMAC

test("a strict 32-byte base64url key is accepted and nothing else", () => {
  assert.equal(GUEST_HMAC_KEY_ENV, "SOVEREIGNTY_GUEST_HMAC_KEY");
  const key = parseGuestHmacKey(KEY_TEXT);
  assert.equal(key.type, "secret");
  assert.equal(key.symmetricKeySize, 32);
  for (const bad of [
    undefined,
    null,
    "",
    1,
    `${KEY_TEXT}=`,
    b64url(randomBytes(31)),
    b64url(randomBytes(33)),
    Buffer.from(RAW_KEY).toString("base64"),
    KEY_TEXT.replace(/[A-Za-z0-9]/, "+"),
    KEY_TEXT.replace(/[A-Za-z0-9]/, "/"),
    ` ${KEY_TEXT}`,
    `${KEY_TEXT}\n`,
    KEY_TEXT.slice(1),
    // 43 characters whose last one sets padding bits: non-canonical.
    `${"A".repeat(42)}B`,
  ]) {
    assert.equal(parseGuestHmacKey(bad), null, JSON.stringify(bad));
  }
  assert.notEqual(
    parseGuestHmacKey(`${"A".repeat(42)}E`),
    null,
    "canonical all-zero-ish key",
  );
});

test("the pseudonym is HMAC-SHA-256(key, domain || canonical bytes), 32 bytes", () => {
  const domain = guestPseudonymDomain();
  assert.deepEqual(
    Buffer.from(domain),
    Buffer.from("sovereignty-receipt:v1:guest-ip\0", "ascii"),
  );
  assert.equal(domain.at(-1), 0);
  domain.fill(1);
  assert.equal(guestPseudonymDomain().at(-1), 0, "domain cannot be altered");

  const key = parseGuestHmacKey(KEY_TEXT);
  const v4 = Uint8Array.of(198, 51, 100, 10);
  const pseudonym = guestPseudonym(key, v4);
  assert.equal(pseudonym.length, 32);
  assert.deepEqual(pseudonym, expectedPseudonym(RAW_KEY, v4));
  assert.deepEqual(guestPseudonym(key, v4), pseudonym, "deterministic");
  const unkeyed = createHmac("sha256", Buffer.alloc(0)).update(v4).digest();
  assert.notDeepEqual(Buffer.from(pseudonym), unkeyed);
});

test("key, address and family separation; the port never matters", () => {
  const key = parseGuestHmacKey(KEY_TEXT);
  const other = parseGuestHmacKey(OTHER_KEY_TEXT);
  const pseudo = (k, header) =>
    guestPseudonym(k, parseViewerAddressFormat(header).bytes);
  const base = pseudo(key, V4_HEADER);
  assert.notDeepEqual(pseudo(other, V4_HEADER), base, "different key");
  assert.notDeepEqual(
    pseudo(key, "198.51.100.11:46532"),
    base,
    "different address",
  );
  assert.notDeepEqual(pseudo(key, "[2001:db8::1]:1"), base);
  for (const port of ["1", "443", "65535"]) {
    assert.deepEqual(pseudo(key, `${V4}:${port}`), base, `port ${port}`);
  }
  for (const mapped of ["[::ffff:198.51.100.10]:1", "[::ffff:c633:640a]:99"]) {
    assert.deepEqual(pseudo(key, mapped), base, mapped);
  }
  assert.throws(() => guestPseudonym(key, new Uint8Array(6)), TypeError);
  assert.throws(() => guestPseudonym(key, "198.51.100.10"), TypeError);
});

// ------------------------------------------------------- database adapter

test("the only statement is the fixed parameterized admission call", async () => {
  assert.equal(
    ADMISSION_SQL,
    "select private.admit_request($1::text, $2::bytea) as result",
  );
  const drivers = mockDrivers();
  const database = createDatabaseAdmission(drivers);
  const pseudonym = expectedPseudonym(RAW_KEY, Uint8Array.of(198, 51, 100, 10));
  assert.equal(await database.admitGuest(pseudonym), "admitted");
  assert.equal(await database.admitAuthenticated(), "admitted");
  const [guest, authenticated] = drivers.log.queries;
  assert.equal(guest.text, ADMISSION_SQL);
  assert.equal(guest.values.length, 2);
  assert.equal(guest.values[0], "guest");
  assert.ok(Buffer.isBuffer(guest.values[1]));
  assert.deepEqual(new Uint8Array(guest.values[1]), pseudonym);
  assert.deepEqual(guest.rest, []);
  assert.deepEqual(authenticated, {
    text: ADMISSION_SQL,
    values: ["authenticated", null],
    rest: [],
  });
  assert.deepEqual(Object.keys(database).sort(), [
    "admitAuthenticated",
    "admitGuest",
  ]);
});

test("each call opens one client with fixed settings and closes it", async () => {
  const drivers = mockDrivers();
  const database = createDatabaseAdmission(drivers);
  assert.equal(drivers.log.connectors, 0, "no work before the first call");
  await database.admitAuthenticated();
  await database.admitAuthenticated();
  assert.equal(drivers.log.connectors, 1, "connector created once and reused");
  assert.equal(drivers.log.clients.length, 2);
  assert.ok(drivers.log.clients.every((client) => client.ended));
  const config = drivers.log.clients[0].config;
  assert.deepEqual(Object.keys(config).sort(), [
    "application_name",
    "connectionTimeoutMillis",
    "database",
    "host",
    "password",
    "port",
    "query_timeout",
    "ssl",
    "statement_timeout",
    "user",
  ]);
  assert.equal(
    config.connectionTimeoutMillis,
    ADMISSION_DB_SETTINGS.connectionTimeoutMillis,
  );
  assert.equal(config.statement_timeout, 3000);
  assert.equal(config.query_timeout, 4000);
  assert.equal(config.connectionTimeoutMillis, 5000);
  assert.equal(config.application_name, "sovereignty-receipt-admission");
  assert.equal(typeof config.password, "function");
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
});

test("database results map to fixed pipeline results", async () => {
  const cases = {
    admitted: "admitted",
    guest_limit: "rate_limited",
    deployment_limit: "rate_limited",
    ADMITTED: "unavailable",
    "admitted ": "unavailable",
    rate_limited: "unavailable",
    invalid_guest_source: "unavailable",
    "": "unavailable",
  };
  for (const [result, expected] of Object.entries(cases)) {
    const drivers = mockDrivers({ result });
    assert.equal(
      await createDatabaseAdmission(drivers).admitAuthenticated(),
      expected,
      result,
    );
  }
  for (const rows of [
    [],
    [{ result: "admitted" }, { result: "admitted" }],
    [{}],
    [null],
    [{ result: true }],
    [{ result: null }],
    undefined,
  ]) {
    const drivers = mockDrivers({ rows: rows === undefined ? null : rows });
    if (rows === undefined) {
      drivers.PgClient.prototype.query = async () => ({});
    }
    assert.equal(
      await createDatabaseAdmission(drivers).admitAuthenticated(),
      "unavailable",
      JSON.stringify(rows),
    );
  }
});

test("connector, token, connect, query and timeout failures are unavailable and close the client", async () => {
  for (const fail of [
    "connector",
    "token",
    "connect",
    "query",
    "timeout",
    "end",
  ]) {
    const drivers = mockDrivers({ fail });
    const result = await createDatabaseAdmission(drivers).admitAuthenticated();
    assert.equal(result, fail === "end" ? "admitted" : "unavailable", fail);
    assert.ok(
      drivers.log.clients.every((client) => client.ended),
      `${fail}: closed`,
    );
    assert.ok(drivers.log.queries.length <= 1, `${fail}: no retry`);
    assert.ok(drivers.log.connectors <= 1, `${fail}: no retry`);
    assert.equal(typeof result, "string");
    assert.equal(result.includes(ERROR_CANARY), false);
  }
  // A failed connector creation is retried on the next call, not cached.
  const drivers = mockDrivers({ fail: "connector" });
  const database = createDatabaseAdmission(drivers);
  await database.admitAuthenticated();
  await database.admitAuthenticated();
  assert.equal(drivers.log.connectors, 2);
  assert.equal(drivers.log.clients.length, 0);
});

test("the adapter has no generic query input and rejects bad guest keys", async () => {
  const drivers = mockDrivers();
  const database = createDatabaseAdmission(drivers);
  for (const bad of [
    null,
    new Uint8Array(31),
    new Uint8Array(33),
    "x".repeat(32),
    [1, 2],
  ]) {
    assert.equal(await database.admitGuest(bad), "unavailable");
  }
  assert.equal(drivers.log.queries.length, 0);
  assert.equal(database.admitAuthenticated.length, 0, "no arguments");
  assert.equal(
    await database.admitAuthenticated("guest", "select 1"),
    "admitted",
  );
  assert.deepEqual(drivers.log.queries[0].values, ["authenticated", null]);
});

// --------------------------------------------------------- admission core

function core({
  hmac = KEY_TEXT,
  drivers = mockDrivers(),
  parseAddress = parseViewerAddressFormat,
} = {}) {
  const adapter = createAdmissionAdapter({
    database: createDatabaseAdmission(drivers),
    hmacKey: parseGuestHmacKey(hmac),
    parseAddress,
  });
  return { adapter, drivers };
}

test("guest: parser, HMAC, then the function with exactly 32 bytes", async () => {
  const { adapter, drivers } = core();
  assert.deepEqual(Object.keys(adapter), ["admit"]);
  assert.equal(await adapter.admit(GUEST(V4_HEADER)), "admitted");
  const [query] = drivers.log.queries;
  assert.equal(query.values[0], "guest");
  assert.deepEqual(
    new Uint8Array(query.values[1]),
    expectedPseudonym(RAW_KEY, Uint8Array.of(198, 51, 100, 10)),
  );
  assert.equal(
    JSON.stringify(drivers.log.queries).includes(V4),
    false,
    "no raw address to the database",
  );
  assert.equal(
    JSON.stringify(drivers.log.queries).includes("46532"),
    false,
    "no port to the database",
  );
});

test("guest: invalid source returns invalid_guest_source with no database work", async () => {
  for (const value of [
    "198.51.100.10",
    `${V4_HEADER},x`,
    "2001:db8::1:1",
    "",
    "[fe80::1%1]:1",
  ]) {
    const { adapter, drivers } = core();
    assert.equal(
      await adapter.admit(GUEST(value)),
      "invalid_guest_source",
      value,
    );
    assert.equal(drivers.log.connectors + drivers.log.queries.length, 0);
  }
});

test("authenticated: deployment-day only, NULL key, no user ID", async () => {
  const { adapter, drivers } = core();
  assert.equal(await adapter.admit(AUTHENTICATED), "admitted");
  assert.deepEqual(drivers.log.queries[0].values, ["authenticated", null]);
});

test("missing or invalid secret: guests unavailable, authenticated still admitted", async () => {
  for (const hmac of [null, "", "short", `${KEY_TEXT}=`]) {
    const { adapter, drivers } = core({ hmac });
    assert.equal(
      await adapter.admit(GUEST(V4_HEADER)),
      "unavailable",
      String(hmac),
    );
    assert.equal(drivers.log.queries.length, 0);
    assert.equal(await adapter.admit(AUTHENTICATED), "admitted");
    assert.deepEqual(
      drivers.log.queries.map((q) => q.values),
      [["authenticated", null]],
    );
  }
});

test("malformed admission requests never reach the database", async () => {
  const bad = [
    null,
    undefined,
    "guest",
    {},
    { actorType: "guest" },
    { actorType: "guest", cloudFrontViewerAddress: V4_HEADER, prompt: "x" },
    {
      actorType: "guest",
      cloudFrontViewerAddress: V4_HEADER,
      xForwardedFor: V4_HEADER,
    },
    { actorType: "authenticated", scope: "deployment_day", userId: "u-1" },
    { actorType: "authenticated", scope: "deployment_day", ownerId: "u-1" },
    { actorType: "authenticated", scope: "guest_hour" },
    { actorType: "authenticated" },
    { actorType: "admin", scope: "deployment_day" },
    { actorType: "guest", cloudFrontViewerAddress: 1 },
    { actorType: "authenticated", cloudFrontViewerAddress: V4_HEADER },
    Object.create({ actorType: "authenticated", scope: "deployment_day" }),
  ];
  for (const request of bad) {
    const { adapter, drivers } = core();
    const result = await adapter.admit(request);
    assert.ok(
      result === "unavailable" || result === "invalid_guest_source",
      JSON.stringify(request),
    );
    assert.equal(drivers.log.queries.length, 0, JSON.stringify(request));
  }
});

test("adapter results are only the four fixed values", async () => {
  const allowed = new Set(Object.values(ADMISSION_RESULTS));
  for (const fail of [
    null,
    "connector",
    "token",
    "connect",
    "query",
    "timeout",
  ]) {
    for (const result of [
      "admitted",
      "guest_limit",
      "deployment_limit",
      "weird",
    ]) {
      const { adapter } = core({ drivers: mockDrivers({ fail, result }) });
      for (const request of [GUEST(V4_HEADER), AUTHENTICATED, GUEST("bad")]) {
        assert.ok(allowed.has(await adapter.admit(request)));
      }
    }
  }
});

test("the production factory wires the real parser, reads only the key, and does no early work", async () => {
  const drivers = mockDrivers();
  const reads = [];
  const envReads = new Proxy(
    { [GUEST_HMAC_KEY_ENV]: KEY_TEXT },
    {
      get(target, name) {
        reads.push(name);
        return target[name];
      },
    },
  );
  const adapter = createUsageAdmissionAdapter({ env: envReads, ...drivers });
  assert.deepEqual(reads, [GUEST_HMAC_KEY_ENV]);
  assert.deepEqual(Object.keys(adapter), ["admit"]);
  assert.equal(drivers.log.connectors, 0, "no connection before admit");
  // Real eligibility: documentation addresses are refused with no DB work.
  assert.equal(await adapter.admit(GUEST(V4_HEADER)), "invalid_guest_source");
  assert.equal(drivers.log.connectors, 0);
  await withRange("unicast", async () => {
    assert.equal(await adapter.admit(GUEST(V4_HEADER)), "admitted");
  });
  assert.equal(drivers.log.queries[0].values[0], "guest");
  assert.equal(await adapter.admit(AUTHENTICATED), "admitted");
});

test("the production factory without a key keeps authenticated admission only", async () => {
  const drivers = mockDrivers();
  const adapter = createUsageAdmissionAdapter({ env: {}, ...drivers });
  await withRange("unicast", async () => {
    assert.equal(await adapter.admit(GUEST(V4_HEADER)), "unavailable");
  });
  assert.equal(await adapter.admit(AUTHENTICATED), "admitted");
  assert.deepEqual(
    drivers.log.queries.map((q) => q.values),
    [["authenticated", null]],
  );
});

// --------------------------------------------------- pipeline integration

function pipelineRequest({
  guestSource = V4_HEADER,
  body = '{"prompt":"PROMPT-CANARY"}',
} = {}) {
  return Object.freeze({
    method: "POST",
    contentType: "application/json",
    body: new Blob([body]).stream(),
    readGuestSource: () => guestSource,
  });
}

function pipelineDeps({ session = "none", admission, invocations }) {
  return {
    auth: {
      hasSessionCookie: async () => session !== "none",
      lookupVerifiedUser: async () =>
        session === "verified" ? { userId: "user-1" } : null,
    },
    policy: INFERENCE_POLICY,
    readIntegrationConfig: () => ({
      modelId: "eu.amazon.nova-2-lite-v1:0",
      region: "eu-west-1",
    }),
    admission,
    inference: {
      async invoke(input) {
        invocations.push(input);
        return { ok: true, value: { kind: "mock" } };
      },
    },
  };
}

async function runIntegration({
  result = "admitted",
  fail = null,
  hmac = KEY_TEXT,
  session = "none",
  guestSource,
  range = "unicast",
} = {}) {
  const drivers = mockDrivers({ result, fail });
  const admission = createUsageAdmissionAdapter({
    env: hmac === null ? {} : { [GUEST_HMAC_KEY_ENV]: hmac },
    ...drivers,
  });
  const invocations = [];
  const outcome = await withRange(range, () =>
    runPreInvocationPipeline(
      pipelineRequest({ guestSource }),
      pipelineDeps({ session, admission, invocations }),
    ),
  );
  return { outcome, drivers, invocations };
}

test("pipeline: valid guest source reaches parser, HMAC and the function; inference once", async () => {
  const { outcome, drivers, invocations } = await runIntegration();
  assert.equal(outcome.ok, true);
  assert.equal(drivers.log.queries.length, 1);
  assert.equal(drivers.log.queries[0].values[0], "guest");
  assert.equal(invocations.length, 1);
  assert.equal(
    JSON.stringify(drivers.log.queries).includes("PROMPT-CANARY"),
    false,
    "no prompt to the database",
  );
  assert.equal(
    JSON.stringify(invocations).includes(V4),
    false,
    "no address to inference",
  );
});

test("pipeline: invalid or ineligible guest source means no query and no inference", async () => {
  for (const [guestSource, range] of [
    ["198.51.100.10", "unicast"],
    ["[2001:db8::1]:1", "reserved"],
    ["2001:db8::1:1", "unicast"],
  ]) {
    const { outcome, drivers, invocations } = await runIntegration({
      guestSource,
      range,
    });
    assert.equal(outcome.ok, false);
    assert.equal(
      outcome.error,
      PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE.error,
    );
    assert.equal(drivers.log.queries.length, 0);
    assert.equal(invocations.length, 0);
  }
});

test("pipeline: guest or deployment limit means 429 and no inference", async () => {
  for (const result of ["guest_limit", "deployment_limit"]) {
    for (const session of ["none", "verified"]) {
      const { outcome, invocations } = await runIntegration({
        result,
        session,
      });
      assert.equal(outcome.status, 429);
      assert.equal(outcome.error, "RATE_LIMITED");
      assert.equal(invocations.length, 0);
    }
  }
});

test("pipeline: authenticated request calls the function with a NULL key", async () => {
  const { outcome, drivers, invocations } = await runIntegration({
    session: "verified",
    guestSource: null,
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(drivers.log.queries[0].values, ["authenticated", null]);
  assert.equal(
    JSON.stringify(drivers.log.queries).includes("user-1"),
    false,
    "no user ID to the counter",
  );
  assert.equal(invocations.length, 1);
});

test("pipeline: missing secret fails guests closed and keeps authenticated", async () => {
  const guest = await runIntegration({ hmac: null });
  assert.equal(guest.outcome.error, "ADMISSION_UNAVAILABLE");
  assert.equal(guest.drivers.log.queries.length, 0);
  assert.equal(guest.invocations.length, 0);
  const authenticated = await runIntegration({
    hmac: null,
    session: "verified",
  });
  assert.equal(authenticated.outcome.ok, true);
  assert.equal(authenticated.invocations.length, 1);
});

test("pipeline: database unavailable means 503 and no inference", async () => {
  for (const fail of ["connector", "token", "connect", "query", "timeout"]) {
    const { outcome, drivers, invocations } = await runIntegration({ fail });
    assert.equal(outcome.error, "ADMISSION_UNAVAILABLE", fail);
    assert.equal(invocations.length, 0, fail);
    assert.ok(
      drivers.log.clients.every((client) => client.ended),
      fail,
    );
  }
});

test("no console output and no network call happened", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(fetchCalls, 0);
});
