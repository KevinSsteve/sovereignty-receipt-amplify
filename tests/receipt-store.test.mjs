import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { p256 } from "@noble/curves/nist.js";

import {
  INSERT_RESULTS,
  RECEIPT_DB_SETTINGS,
  RECEIPT_INSERT_SQL,
  RECEIPT_READ_LATEST_SQL,
  RECEIPT_ROW_COLUMNS,
  createReceiptStore,
  isStrictDerSignatureValue,
  receiptRowParameters,
} from "../lib/server/receipt-store.mjs";
import { encodeBase64Url } from "../lib/schema/primitives.mjs";
import { OWNER } from "./helpers/receipt-fixtures.mjs";

// Synthetic values only. No database is contacted.
const SECRET = "SECRET-CANARY detail owner payload";
const HASH = "H".repeat(42) + "A";
const KEY_ID = "K".repeat(42) + "A";
const RECEIPT_ID = "00000000-0000-4000-8000-000000000001";
const N = p256.Point.Fn.ORDER;
const SECRET_KEY = p256.utils.randomSecretKey();
const derOf = (r, s) => new p256.Signature(r, s).toBytes("der");
const lowS = p256.Signature.fromBytes(
  p256.sign(new Uint8Array([1, 2, 3]), SECRET_KEY, { lowS: true }),
  "compact",
);
/** A strict DER signature value (low-S), as the store receives it. */
const DER = encodeBase64Url(derOf(lowS.r, lowS.s));
const HIGH_S_DER = encodeBase64Url(derOf(lowS.r, N - lowS.s));
/** The real Task 6.2 KMS signature value (high-S DER). */
const KMS_DER = JSON.parse(
  readFileSync(
    new URL("./vectors/kms/preview-kms-vector-v1.json", import.meta.url),
    "utf8",
  ),
).envelope.signature.value;

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("network disabled");
};
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}

const row = (overrides = {}) => ({
  receipt_id: RECEIPT_ID,
  owner_id: OWNER,
  sequence: 1,
  previous_receipt_hash: null,
  canonical_payload: '{"schema_version":"1.0"}',
  payload_hash: HASH,
  signature_der: DER,
  key_id: KEY_ID,
  ...overrides,
});

/** Mock pg.Client class recording config, queries and end() calls. */
function mockPg(behavior, { endThrows = false, connectThrows = false } = {}) {
  const log = { configs: [], queries: [], ends: 0, connects: 0, connectors: 0 };
  class PgClient {
    constructor(config) {
      log.configs.push(config);
    }
    async connect() {
      log.connects += 1;
      if (connectThrows) throw new Error(SECRET);
    }
    async query(text, values) {
      log.queries.push({ text, values });
      return behavior(text, values);
    }
    async end() {
      log.ends += 1;
      if (endThrows) throw new Error(SECRET);
    }
  }
  const password = async () => "synthetic-token";
  const createConnector = () => {
    log.connectors += 1;
    return {
      async pgConfig() {
        return {
          host: "db.invalid",
          port: 5432,
          user: "synthetic",
          database: "synthetic",
          password,
          ssl: { rejectUnauthorized: true },
        };
      },
    };
  };
  return {
    log,
    password,
    store: createReceiptStore({ createConnector, PgClient }),
  };
}

// Every ORDER BY, GROUP BY or DISTINCT ON term in every store statement must
// be a table-qualified column of a table declared with an alias in FROM:
// never an output alias (PostgreSQL resolves a bare name to the output
// column first) and never an ordinal. Task 8.2 defect:
// docs/evidence/receipts/receipt-chain-order-defect.md.
test("store SQL orders and groups only by table-qualified columns", async () => {
  const store = await import("../lib/server/receipt-store.mjs");
  const statements = Object.entries(store).filter(
    ([name, value]) => name.endsWith("_SQL") && typeof value === "string",
  );
  assert.deepEqual(statements.map(([name]) => name).sort(), [
    "RECEIPT_INSERT_SQL",
    "RECEIPT_READ_LATEST_SQL",
  ]);
  let checkedTerms = 0;
  for (const [name, sql] of statements) {
    const text = sql.replace(/\s+/g, " ").trim();
    const aliases = new Set(
      [...text.matchAll(/\b(?:from|join) [\w.]+ as (\w+)\b/gi)].map(
        (m) => m[1],
      ),
    );
    const outputAliases = new Set(
      [...text.matchAll(/\bas (\w+)\b/gi)]
        .map((m) => m[1])
        .filter((a) => !aliases.has(a)),
    );
    const clauses = [
      ...text.matchAll(
        /\b(order by|group by|distinct on) (.+?)(?= limit\b| offset\b| having\b| order by\b| for\b|\)|$)/gi,
      ),
    ];
    for (const [, , list] of clauses) {
      for (const raw of list.split(",")) {
        const term = raw
          .trim()
          .replace(/\s+(asc|desc)\b/i, "")
          .replace(/\s+nulls\s+(first|last)\b/i, "")
          .trim();
        checkedTerms += 1;
        assert.doesNotMatch(term, /^\d+$/, `${name}: ordinal ${term}`);
        const match = /^(\w+)\.(\w+)$/.exec(term);
        assert.ok(
          match,
          `${name}: "${term}" is not a plain table-qualified column`,
        );
        assert.ok(
          aliases.has(match[1]),
          `${name}: "${match[1]}" is not a FROM alias`,
        );
        assert.ok(
          !outputAliases.has(term),
          `${name}: ${term} is an output alias`,
        );
      }
    }
  }
  assert.equal(
    checkedTerms,
    1,
    "the read statement has exactly one ORDER BY term",
  );
  // The read statement keeps exactly one row, the numerically newest.
  assert.match(
    store.RECEIPT_READ_LATEST_SQL,
    /\border by r\.sequence desc\s+limit 1$/,
  );
});

test("the two statements are exactly the approved SQL", () => {
  assert.equal(
    RECEIPT_READ_LATEST_SQL,
    "select r.sequence::text as sequence, r.payload_hash\n from public.receipts as r\n where r.owner_id = $1::text\n order by r.sequence desc\n limit 1",
  );
  assert.equal(
    RECEIPT_INSERT_SQL,
    "insert into public.receipts\n (receipt_id, owner_id, sequence, previous_receipt_hash,\n  canonical_payload, payload_hash, signature_der, key_id)\n values\n ($1::uuid, $2::text, $3::bigint, $4::text,\n  $5::text, $6::text, $7::text, $8::text)\n on conflict (owner_id, sequence) do nothing\n returning receipt_id::text as receipt_id",
  );
  assert.deepEqual(
    [...RECEIPT_ROW_COLUMNS],
    [
      "receipt_id",
      "owner_id",
      "sequence",
      "previous_receipt_hash",
      "canonical_payload",
      "payload_hash",
      "signature_der",
      "key_id",
    ],
  );
});

test("the store exposes only readLatest and insertComplete", () => {
  const { store } = mockPg(() => ({ rows: [] }));
  assert.ok(Object.isFrozen(store));
  assert.deepEqual(Object.keys(store).sort(), ["insertComplete", "readLatest"]);
});

test("connection settings, lazy connector, one client per operation, always ended", async () => {
  const { store, log, password } = mockPg(() => ({ rows: [] }));
  assert.equal(log.connectors, 0, "no connector at construction");
  await store.readLatest(OWNER);
  await store.readLatest(OWNER);
  await store.insertComplete(row());
  assert.equal(log.connectors, 1, "connector created once and reused");
  assert.equal(log.configs.length, 3, "one pg.Client per operation");
  assert.equal(log.ends, 3);
  assert.deepEqual(log.configs[0], {
    host: "db.invalid",
    port: 5432,
    user: "synthetic",
    database: "synthetic",
    password,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 5000,
    statement_timeout: 3000,
    query_timeout: 4000,
    application_name: "sovereignty-receipt-persistence",
  });
  assert.deepEqual(
    { ...RECEIPT_DB_SETTINGS },
    {
      connectionTimeoutMillis: 5000,
      statementTimeoutMillis: 3000,
      queryTimeoutMillis: 4000,
      applicationName: "sovereignty-receipt-persistence",
    },
  );
});

test("readLatest: one fixed parameterized statement; empty chain is null", async () => {
  const { store, log } = mockPg(() => ({ rows: [] }));
  assert.deepEqual(await store.readLatest(OWNER), { ok: true, value: null });
  assert.deepEqual(log.queries, [
    { text: RECEIPT_READ_LATEST_SQL, values: [OWNER] },
  ]);
});

test("readLatest: one valid row gives the numeric sequence and hash", async () => {
  const { store } = mockPg(() => ({
    rows: [{ sequence: "41", payload_hash: HASH }],
  }));
  const result = await store.readLatest(OWNER);
  assert.deepEqual(result, {
    ok: true,
    value: { sequence: 41, payloadHash: HASH },
  });
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.value));
  const max = mockPg(() => ({
    rows: [{ sequence: String(Number.MAX_SAFE_INTEGER), payload_hash: HASH }],
  }));
  assert.equal(
    (await max.store.readLatest(OWNER)).value.sequence,
    Number.MAX_SAFE_INTEGER,
  );
});

test("readLatest: every hostile or unexpected shape is unavailable", async () => {
  const unavailable = { ok: false, category: "unavailable" };
  const getterRuns = { count: 0 };
  const shapes = [
    null,
    undefined,
    {},
    { rows: null },
    { rows: "x" },
    {
      rows: [
        { sequence: "1", payload_hash: HASH },
        { sequence: "2", payload_hash: HASH },
      ],
    },
    { rows: [null] },
    { rows: [[1, HASH]] },
    { rows: [{ sequence: 1, payload_hash: HASH }] },
    { rows: [{ sequence: "01", payload_hash: HASH }] },
    { rows: [{ sequence: "0", payload_hash: HASH }] },
    { rows: [{ sequence: "-1", payload_hash: HASH }] },
    { rows: [{ sequence: "1.0", payload_hash: HASH }] },
    { rows: [{ sequence: " 1", payload_hash: HASH }] },
    { rows: [{ sequence: "9007199254740992", payload_hash: HASH }] },
    { rows: [{ sequence: "99999999999999999", payload_hash: HASH }] },
    { rows: [{ sequence: "1", payload_hash: HASH + "=" }] },
    { rows: [{ sequence: "1", payload_hash: null }] },
    { rows: [{ sequence: "1", payload_hash: HASH, owner_id: OWNER }] },
    { rows: [{ sequence: "1" }] },
    {
      rows: [
        Object.assign(Object.create({ sequence: "1" }), { payload_hash: HASH }),
      ],
    },
    {
      rows: [
        Object.defineProperty({ payload_hash: HASH }, "sequence", {
          enumerable: true,
          get() {
            getterRuns.count += 1;
            return "1";
          },
        }),
      ],
    },
    Object.defineProperty({}, "rows", {
      get() {
        getterRuns.count += 1;
        return [];
      },
    }),
    new Proxy(
      { rows: [] },
      {
        getOwnPropertyDescriptor() {
          throw new Error(SECRET);
        },
      },
    ),
  ];
  for (const [index, shape] of shapes.entries()) {
    const { store, log } = mockPg(() => shape);
    assert.deepEqual(
      await store.readLatest(OWNER),
      unavailable,
      `shape ${index}`,
    );
    assert.equal(log.ends, 1);
  }
  assert.equal(getterRuns.count, 0, "no getter ran");
});

test("readLatest: a query, connect or connector failure is unavailable and still ends", async () => {
  const unavailable = { ok: false, category: "unavailable" };
  const thrown = mockPg(() => {
    throw Object.assign(new Error(SECRET), { code: "57014", detail: SECRET });
  });
  assert.deepEqual(await thrown.store.readLatest(OWNER), unavailable);
  assert.equal(thrown.log.ends, 1);
  const connect = mockPg(() => ({ rows: [] }), { connectThrows: true });
  assert.deepEqual(await connect.store.readLatest(OWNER), unavailable);
  assert.equal(connect.log.ends, 1);
  const broken = createReceiptStore({
    createConnector: () => {
      throw new Error(SECRET);
    },
    PgClient: class {},
  });
  assert.deepEqual(await broken.readLatest(OWNER), unavailable);
});

test("readLatest: an invalid owner ID never reaches the database", async () => {
  const { store, log } = mockPg(() => ({ rows: [] }));
  for (const owner of [
    "",
    null,
    1,
    "\ud800",
    "é".repeat(257),
    { toString: () => OWNER },
  ]) {
    assert.deepEqual(await store.readLatest(owner), {
      ok: false,
      category: "unavailable",
    });
  }
  assert.equal(log.connectors, 0);
});

test("insertComplete: exact parameters, inserted only for the expected receipt ID", async () => {
  const { store, log } = mockPg(() => ({ rows: [{ receipt_id: RECEIPT_ID }] }));
  assert.equal(await store.insertComplete(row()), INSERT_RESULTS.INSERTED);
  assert.deepEqual(log.queries, [
    {
      text: RECEIPT_INSERT_SQL,
      values: [
        RECEIPT_ID,
        OWNER,
        "1",
        null,
        '{"schema_version":"1.0"}',
        HASH,
        DER,
        KEY_ID,
      ],
    },
  ]);
  const later = mockPg(() => ({ rows: [{ receipt_id: RECEIPT_ID }] }));
  await later.store.insertComplete(
    row({ sequence: 7, previous_receipt_hash: HASH }),
  );
  assert.equal(later.log.queries[0].values[2], "7");
  assert.equal(later.log.queries[0].values[3], HASH);
});

test("insertComplete: zero rows is conflict; every other shape or error is unavailable", async () => {
  assert.equal(
    await mockPg(() => ({ rows: [] })).store.insertComplete(row()),
    INSERT_RESULTS.CONFLICT,
  );
  for (const shape of [
    null,
    {},
    { rows: null },
    { rows: [{ receipt_id: "00000000-0000-4000-8000-000000000002" }] },
    { rows: [{ receipt_id: RECEIPT_ID }, { receipt_id: RECEIPT_ID }] },
    { rows: [{ receipt_id: RECEIPT_ID, owner_id: OWNER }] },
    { rows: [{}] },
    { rows: [null] },
  ]) {
    assert.equal(
      await mockPg(() => shape).store.insertComplete(row()),
      INSERT_RESULTS.UNAVAILABLE,
      JSON.stringify(shape),
    );
  }
  // A unique-violation exception is NOT a conflict: only zero rows is.
  const uniqueViolation = mockPg(() => {
    throw Object.assign(
      new Error("duplicate key value violates unique constraint"),
      {
        code: "23505",
        constraint: "receipts_owner_sequence_key",
      },
    );
  });
  assert.equal(
    await uniqueViolation.store.insertComplete(row()),
    INSERT_RESULTS.UNAVAILABLE,
  );
  assert.equal(uniqueViolation.log.ends, 1);
});

test("insertComplete: a failing end() never replaces a confirmed insert", async () => {
  const { store, log } = mockPg(
    () => ({ rows: [{ receipt_id: RECEIPT_ID }] }),
    {
      endThrows: true,
    },
  );
  assert.equal(await store.insertComplete(row()), INSERT_RESULTS.INSERTED);
  assert.equal(log.ends, 1);
  const conflict = mockPg(() => ({ rows: [] }), { endThrows: true });
  assert.equal(
    await conflict.store.insertComplete(row()),
    INSERT_RESULTS.CONFLICT,
  );
});

test("insertComplete: an invalid row never reaches the database", async () => {
  const getterRuns = { count: 0 };
  const cases = [
    null,
    { ...row(), extra: 1 },
    (() => {
      const r = row();
      delete r.key_id;
      return r;
    })(),
    { ...row(), prompt: "x" },
    row({ receipt_id: "00000000-0000-4000-8000-00000000000A" }),
    row({ owner_id: "" }),
    row({ sequence: 0 }),
    row({ sequence: "1" }),
    row({ sequence: 2, previous_receipt_hash: null }),
    row({ previous_receipt_hash: HASH }),
    row({ canonical_payload: "" }),
    row({ canonical_payload: "a".repeat(4097) }),
    row({ payload_hash: HASH + "=" }),
    row({ signature_der: "MEU=" }),
    row({ signature_der: "A".repeat(200) }),
    row({ key_id: "short" }),
    Object.defineProperty(row(), "owner_id", {
      enumerable: true,
      get() {
        getterRuns.count += 1;
        return OWNER;
      },
    }),
    new Proxy(row(), {
      ownKeys() {
        throw new Error(SECRET);
      },
    }),
  ];
  for (const candidate of cases) {
    const { store, log } = mockPg(() => ({
      rows: [{ receipt_id: RECEIPT_ID }],
    }));
    assert.equal(
      await store.insertComplete(candidate),
      INSERT_RESULTS.UNAVAILABLE,
    );
    assert.equal(log.connectors, 0);
  }
  assert.equal(receiptRowParameters(row()).length, 8);
  assert.equal(getterRuns.count, 0);
});

test("signature_der: strict DER only; valid KMS and high-S DER pass and are stored unchanged", async () => {
  for (const value of [DER, HIGH_S_DER, KMS_DER]) {
    assert.equal(isStrictDerSignatureValue(value), true);
    const { store, log } = mockPg(() => ({
      rows: [{ receipt_id: RECEIPT_ID }],
    }));
    assert.equal(
      await store.insertComplete(row({ signature_der: value })),
      INSERT_RESULTS.INSERTED,
    );
    // Parsing is validation only: the exact base64url text is the parameter.
    assert.equal(log.queries[0].values[6], value);
  }
  const kmsDer = Buffer.from(KMS_DER, "base64url");
  assert.ok(
    p256.Signature.fromBytes(kmsDer, "der").s > N / 2n,
    "KMS DER is high-S",
  );
});

test("signature_der: base64url that is not strict DER never reaches a connection", async () => {
  const der = Buffer.from(DER, "base64url");
  const body = der.subarray(2);
  const nonMinimalR = (() => {
    const sig = p256.Signature.fromBytes(der, "der");
    const hex = (n) =>
      n
        .toString(16)
        .padStart(64, "0")
        .match(/../g)
        .map((x) => parseInt(x, 16));
    const rb = [0, 0, ...hex(sig.r)];
    const sb = [0, ...hex(sig.s)];
    const inner = [0x02, rb.length, ...rb, 0x02, sb.length, ...sb];
    return Uint8Array.from([0x30, inner.length, ...inner]);
  })();
  const cases = {
    "short base64url (not DER)": "MEUCIQ",
    "random 64 bytes": encodeBase64Url(new Uint8Array(64).fill(7)),
    "raw P1363": encodeBase64Url(p256.sign(new Uint8Array([1]), SECRET_KEY)),
    truncated: encodeBase64Url(der.subarray(0, der.length - 1)),
    "trailing byte": encodeBase64Url(Uint8Array.from([...der, 0])),
    "wrong outer tag": encodeBase64Url(
      Uint8Array.from([0x31, ...der.subarray(1)]),
    ),
    "non-minimal length": encodeBase64Url(
      Uint8Array.from([0x30, 0x81, body.length, ...body]),
    ),
    "non-minimal integer": encodeBase64Url(nonMinimalR),
    "zero r": encodeBase64Url(
      Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01]),
    ),
    "r out of range": encodeBase64Url(
      (() => {
        const n = N.toString(16)
          .match(/../g)
          .map((x) => parseInt(x, 16));
        const r = [0, ...n];
        const inner = [0x02, r.length, ...r, 0x02, 0x01, 0x01];
        return Uint8Array.from([0x30, inner.length, ...inner]);
      })(),
    ),
    "padded base64": DER + "=",
    "standard base64 alphabet":
      Buffer.from(der)
        .toString("base64")
        .replace(/=+$/, "")
        .replace(/-/g, "+") + "+",
    empty: "",
  };
  for (const [name, value] of Object.entries(cases)) {
    assert.equal(isStrictDerSignatureValue(value), false, name);
    const { store, log } = mockPg(() => ({
      rows: [{ receipt_id: RECEIPT_ID }],
    }));
    assert.equal(
      await store.insertComplete(row({ signature_der: value })),
      INSERT_RESULTS.UNAVAILABLE,
      name,
    );
    assert.equal(log.connectors, 0, name);
    assert.equal(log.queries.length, 0, name);
  }
});

test("results never carry owner, payload, SQL or error detail", async () => {
  const outputs = [];
  for (const behavior of [
    () => {
      throw Object.assign(new Error(SECRET), { detail: SECRET });
    },
    () => ({ rows: [{ sequence: "x", payload_hash: SECRET }] }),
  ]) {
    const { store } = mockPg(behavior);
    outputs.push(
      await store.readLatest(OWNER),
      await store.insertComplete(row()),
    );
  }
  const text = JSON.stringify(outputs);
  for (const banned of [SECRET, OWNER, "select", "insert", HASH]) {
    assert.equal(text.includes(banned), false, banned);
  }
});

test("nothing was logged and no network call happened", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(fetchCalls, 0);
});
