// Receipt store over public.receipts (Task 8.2). Server-only.
//
// Exactly two fixed, parameterized statements exist: RECEIPT_READ_LATEST_SQL
// and RECEIPT_INSERT_SQL. There is no generic query method, no other SQL, no
// UPDATE, DELETE, TRUNCATE or DDL, no advisory lock, no Data API client and
// no open transaction. A unique (owner_id, sequence) conflict is detected
// only from "insert ... on conflict do nothing returning": zero rows. No
// error text or SQL detail is ever read. Database errors are never retried
// here.
//
// Connection lifecycle: the db-js connector is created lazily on the first
// operation and reused. Each operation opens exactly one pg.Client and
// closes it in `finally`; a failing end() never replaces a result that the
// database already confirmed. Nothing connects at import or build time.
//
// Nothing here reads the environment or logs. Results carry no owner ID,
// payload, signature or request data.
//
// Why the read orders by "r.sequence": the statement returns the sequence as
// text ("r.sequence::text as sequence") so the result interpreter can check it
// as a canonical decimal. When a simple ORDER BY name matches both an output
// column and an input column, PostgreSQL uses the output column
// (https://www.postgresql.org/docs/current/sql-select.html, ORDER BY clause).
// An unqualified "order by sequence" therefore sorted the text cast, so "9"
// came after "10" and every chain stopped at 10 receipts (Task 8.2 defect,
// docs/evidence/receipts/receipt-chain-order-defect.md). The qualified
// "r.sequence" names the bigint table column and cannot be an output alias.

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { derBytesToP1363 } from "../crypto/der-signature.mjs";
import { isOwnerId } from "./authenticated-receipt-payload.mjs";
import {
  decodeStrictBase64Url,
  isBase64Url32,
  isBoundedUtf8String,
  isPositiveSafeInteger,
  isUuidV4,
} from "../schema/primitives.mjs";

export const RECEIPT_READ_LATEST_SQL = `select r.sequence::text as sequence, r.payload_hash
 from public.receipts as r
 where r.owner_id = $1::text
 order by r.sequence desc
 limit 1`;

export const RECEIPT_INSERT_SQL = `insert into public.receipts
 (receipt_id, owner_id, sequence, previous_receipt_hash,
  canonical_payload, payload_hash, signature_der, key_id)
 values
 ($1::uuid, $2::text, $3::bigint, $4::text,
  $5::text, $6::text, $7::text, $8::text)
 on conflict (owner_id, sequence) do nothing
 returning receipt_id::text as receipt_id`;

export const RECEIPT_DB_SETTINGS = Object.freeze({
  connectionTimeoutMillis: 5000,
  statementTimeoutMillis: 3000,
  queryTimeoutMillis: 4000,
  applicationName: "sovereignty-receipt-persistence",
});

export const INSERT_RESULTS = Object.freeze({
  INSERTED: "inserted",
  CONFLICT: "conflict",
  UNAVAILABLE: "unavailable",
});

/** The eight approved columns, in insert order. */
export const RECEIPT_ROW_COLUMNS = Object.freeze([
  "receipt_id",
  "owner_id",
  "sequence",
  "previous_receipt_hash",
  "canonical_payload",
  "payload_hash",
  "signature_der",
  "key_id",
]);

const SORTED_ROW_COLUMNS = Object.freeze([...RECEIPT_ROW_COLUMNS].sort());
const LATEST_KEYS = Object.freeze(["payload_hash", "sequence"]);
const INSERTED_KEYS = Object.freeze(["receipt_id"]);
const CANONICAL_DECIMAL = /^[1-9][0-9]{0,15}$/;
const MAX_CANONICAL_PAYLOAD_BYTES = 4096;
const SIGNATURE_VALUE_BOUNDS = Object.freeze({
  maxEncodedLength: 128,
  minBytes: 1,
  maxBytes: 80,
});

const READ_UNAVAILABLE = Object.freeze({ ok: false, category: "unavailable" });
const NO_PREDECESSOR = Object.freeze({ ok: true, value: null });

/**
 * @typedef {{ pgConfig(): Promise<{ host: string, port: number, user: string, database: string, password: () => Promise<string>, ssl: unknown }> }} Connector
 * @typedef {new (config: Record<string, unknown>) => {
 *   connect(): Promise<void>,
 *   query(text: string, values: unknown[]): Promise<{ rows?: unknown }>,
 *   end(): Promise<void>,
 * }} PgClientClass
 */

/**
 * Own enumerable data values of a plain object for exactly `keys` (sorted),
 * or null. Getters are never run; any reflection failure returns null.
 *
 * @param {unknown} target
 * @param {readonly string[]} keys
 * @returns {Record<string, unknown> | null}
 */
function exactRow(target, keys) {
  try {
    if (
      typeof target !== "object" ||
      target === null ||
      Array.isArray(target) ||
      Object.getPrototypeOf(target) !== Object.prototype
    ) {
      return null;
    }
    const own = Reflect.ownKeys(target);
    if (
      own.length !== keys.length ||
      own.some((key) => typeof key !== "string") ||
      ![.../** @type {string[]} */ (own)]
        .sort()
        .every((key, index) => key === keys[index])
    ) {
      return null;
    }
    /** @type {Record<string, unknown>} */
    const values = {};
    for (const key of keys) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        return null;
      }
      values[key] = descriptor.value;
    }
    return values;
  } catch {
    return null;
  }
}

/**
 * The rows of a pg result as a plain dense array, or null. Never runs an
 * accessor on the result.
 *
 * @param {unknown} result
 * @returns {unknown[] | null}
 */
function resultRows(result) {
  try {
    if (typeof result !== "object" || result === null) {
      return null;
    }
    const descriptor = Reflect.getOwnPropertyDescriptor(result, "rows");
    const rows = descriptor && "value" in descriptor ? descriptor.value : null;
    if (!Array.isArray(rows) || rows.length > 1) {
      return null;
    }
    if (rows.length === 0) {
      return [];
    }
    const first = Reflect.getOwnPropertyDescriptor(rows, "0");
    return first && "value" in first ? [first.value] : null;
  } catch {
    return null;
  }
}

/**
 * True only for strict unpadded base64url of a strict DER P-256 ECDSA
 * signature: the existing parser checks tags, minimal lengths and integers,
 * no trailing bytes, 1 <= r, s <= n - 1, and byte-identical re-encoding.
 * Validation only: the P1363 output is discarded, the original base64url text
 * is what gets stored, and high-S is accepted (never normalized).
 *
 * @param {unknown} value
 */
export function isStrictDerSignatureValue(value) {
  const der = decodeStrictBase64Url(value, SIGNATURE_VALUE_BOUNDS);
  return der !== null && derBytesToP1363(der).ok;
}

/**
 * Strict validation of a complete row before it can reach the database.
 *
 * @param {unknown} row
 * @returns {unknown[] | null} the eight parameter values, or null
 */
export function receiptRowParameters(row) {
  const values = exactRow(row, SORTED_ROW_COLUMNS);
  if (values === null) {
    return null;
  }
  const sequence = values.sequence;
  const previous = values.previous_receipt_hash;
  if (
    !isUuidV4(values.receipt_id) ||
    !isOwnerId(values.owner_id) ||
    !isPositiveSafeInteger(sequence) ||
    (sequence === 1 ? previous !== null : !isBase64Url32(previous)) ||
    !isBoundedUtf8String(
      values.canonical_payload,
      1,
      MAX_CANONICAL_PAYLOAD_BYTES,
    ) ||
    !isBase64Url32(values.payload_hash) ||
    !isStrictDerSignatureValue(values.signature_der) ||
    !isBase64Url32(values.key_id)
  ) {
    return null;
  }
  return [
    values.receipt_id,
    values.owner_id,
    String(sequence),
    previous,
    values.canonical_payload,
    values.payload_hash,
    values.signature_der,
    values.key_id,
  ];
}

/**
 * The store. Exposes exactly `readLatest` and `insertComplete`.
 *
 * @param {{ createConnector?: () => Connector, PgClient?: PgClientClass }} [drivers]
 */
export function createReceiptStore({
  createConnector = () =>
    /** @type {Connector} */ (
      /** @type {unknown} */ (createDatabaseConnector())
    ),
  PgClient = /** @type {PgClientClass} */ (/** @type {unknown} */ (pg.Client)),
} = {}) {
  /** @type {Connector | null} */
  let connector = null;

  /**
   * Run one fixed statement on its own connection.
   *
   * @param {string} sql one of the two module constants
   * @param {unknown[]} parameters
   * @param {(result: unknown) => T} interpret
   * @param {T} unavailable
   * @template T
   * @returns {Promise<T>}
   */
  async function runFixed(sql, parameters, interpret, unavailable) {
    /** @type {InstanceType<PgClientClass> | undefined} */
    let client;
    try {
      connector ??= createConnector();
      const config = await connector.pgConfig();
      client = new PgClient({
        host: config.host,
        port: config.port,
        user: config.user,
        database: config.database,
        password: config.password,
        ssl: config.ssl,
        connectionTimeoutMillis: RECEIPT_DB_SETTINGS.connectionTimeoutMillis,
        statement_timeout: RECEIPT_DB_SETTINGS.statementTimeoutMillis,
        query_timeout: RECEIPT_DB_SETTINGS.queryTimeoutMillis,
        application_name: RECEIPT_DB_SETTINGS.applicationName,
      });
      await client.connect();
      return interpret(await client.query(sql, parameters));
    } catch {
      return unavailable;
    } finally {
      if (client) {
        try {
          await client.end();
        } catch {
          // The connection is unusable; a confirmed result still stands.
        }
      }
    }
  }

  /** @param {unknown} result */
  function interpretLatest(result) {
    const rows = resultRows(result);
    if (rows === null) {
      return READ_UNAVAILABLE;
    }
    if (rows.length === 0) {
      return NO_PREDECESSOR;
    }
    const row = exactRow(rows[0], LATEST_KEYS);
    if (
      row === null ||
      typeof row.sequence !== "string" ||
      !CANONICAL_DECIMAL.test(row.sequence) ||
      !isBase64Url32(row.payload_hash)
    ) {
      return READ_UNAVAILABLE;
    }
    const sequence = Number(row.sequence);
    if (!isPositiveSafeInteger(sequence)) {
      return READ_UNAVAILABLE;
    }
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        sequence,
        payloadHash: /** @type {string} */ (row.payload_hash),
      }),
    });
  }

  return Object.freeze({
    /**
     * The owner's latest sequence and payload hash, or null for an empty
     * chain.
     *
     * @param {unknown} ownerId
     */
    async readLatest(ownerId) {
      if (!isOwnerId(ownerId)) {
        return READ_UNAVAILABLE;
      }
      return runFixed(
        RECEIPT_READ_LATEST_SQL,
        [ownerId],
        interpretLatest,
        READ_UNAVAILABLE,
      );
    },

    /**
     * Insert one complete row. "inserted" only when exactly one row with the
     * expected receipt ID comes back; "conflict" only for zero rows.
     *
     * @param {unknown} row
     */
    async insertComplete(row) {
      const parameters = receiptRowParameters(row);
      if (parameters === null) {
        return INSERT_RESULTS.UNAVAILABLE;
      }
      const expected = parameters[0];
      return runFixed(
        RECEIPT_INSERT_SQL,
        parameters,
        (result) => {
          const rows = resultRows(result);
          if (rows === null) {
            return INSERT_RESULTS.UNAVAILABLE;
          }
          if (rows.length === 0) {
            return INSERT_RESULTS.CONFLICT;
          }
          const inserted = exactRow(rows[0], INSERTED_KEYS);
          return inserted !== null && inserted.receipt_id === expected
            ? INSERT_RESULTS.INSERTED
            : INSERT_RESULTS.UNAVAILABLE;
        },
        INSERT_RESULTS.UNAVAILABLE,
      );
    },
  });
}
