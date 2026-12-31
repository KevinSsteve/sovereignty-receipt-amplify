import assert from "node:assert/strict";
import test from "node:test";

import {
  INSERT_RESULTS,
  RECEIPT_DB_SETTINGS,
  RECEIPT_INSERT_SQL,
  RECEIPT_READ_LATEST_SQL,
  RECEIPT_ROW_COLUMNS,
  createReceiptStore,
  receiptRowParameters,
} from "../lib/server/receipt-store.mjs";
import { OWNER } from "./helpers/receipt-fixtures.mjs";

// Synthetic values only. No database is contacted.
const SECRET = "SECRET-CANARY detail owner payload";
const HASH = "H".repeat(42) + "A";
const KEY_ID = "K".repeat(42) + "A";
const RECEIPT_ID = "00000000-0000-4000-8000-000000000001";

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
  signature_der: "MEUCIQ",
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

test("the two statements are exactly the approved SQL", () => {
  assert.equal(
    RECEIPT_READ_LATEST_SQL,
    "select sequence::text as sequence, payload_hash\n from public.receipts\n where owner_id = $1::text\n order by sequence desc\n limit 1",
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
        "MEUCIQ",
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
