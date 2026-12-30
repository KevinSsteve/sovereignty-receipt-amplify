// Usage admission through private.admit_request (Task 7.2). Server-only.
//
// The only database operation is one fixed, parameterized statement:
//   select private.admit_request($1::text, $2::bytea) as result
// There is no generic query method, no other SQL, no direct counter-table
// access, no Data API client, no retry and no refund. The database clock
// owns the windows and limits; nothing here chooses a kind, limit or window
// from client input.
//
// Connection lifecycle: the db-js connector is created lazily on the first
// admission call (it caches the short-lived relay token). Each admission
// opens exactly one pg.Client and closes it in `finally`.
//
// Nothing here runs at import time, reads the environment, or logs.

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { ADMISSION_RESULTS } from "../inference/pipeline.mjs";
import { parseGuestViewerAddress } from "./guest-address.mjs";
import {
  GUEST_HMAC_KEY_ENV,
  guestPseudonym,
  parseGuestHmacKey,
} from "./guest-pseudonym.mjs";

export const ADMISSION_SQL =
  "select private.admit_request($1::text, $2::bytea) as result";

export const ADMISSION_DB_SETTINGS = Object.freeze({
  connectionTimeoutMillis: 5000,
  statementTimeoutMillis: 3000,
  queryTimeoutMillis: 4000,
  applicationName: "sovereignty-receipt-admission",
});

/** Fixed mapping of the function's results. Anything else is unavailable. */
const DATABASE_RESULTS = Object.freeze({
  admitted: ADMISSION_RESULTS.ADMITTED,
  guest_limit: ADMISSION_RESULTS.RATE_LIMITED,
  deployment_limit: ADMISSION_RESULTS.RATE_LIMITED,
});

/**
 * @typedef {{ pgConfig(): Promise<{ host: string, port: number, user: string, database: string, password: () => Promise<string>, ssl: unknown }> }} Connector
 * @typedef {new (config: Record<string, unknown>) => {
 *   connect(): Promise<void>,
 *   query(text: string, values: unknown[]): Promise<{ rows?: unknown[] }>,
 *   end(): Promise<void>,
 * }} PgClientClass
 */

/**
 * The typed database operation. Exposes exactly two fixed calls.
 *
 * @param {{ createConnector: () => Connector, PgClient: PgClientClass }} drivers
 */
export function createDatabaseAdmission({ createConnector, PgClient }) {
  /** @type {Connector | null} */
  let connector = null;

  /**
   * @param {"guest" | "authenticated"} kind fixed by the caller below
   * @param {Buffer | null} guestKey
   */
  async function admitRequest(kind, guestKey) {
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
        connectionTimeoutMillis: ADMISSION_DB_SETTINGS.connectionTimeoutMillis,
        statement_timeout: ADMISSION_DB_SETTINGS.statementTimeoutMillis,
        query_timeout: ADMISSION_DB_SETTINGS.queryTimeoutMillis,
        application_name: ADMISSION_DB_SETTINGS.applicationName,
      });
      await client.connect();
      const result = await client.query(ADMISSION_SQL, [kind, guestKey]);
      const rows = result?.rows;
      if (!Array.isArray(rows) || rows.length !== 1) {
        return ADMISSION_RESULTS.UNAVAILABLE;
      }
      const row = /** @type {{ result?: unknown } | null} */ (rows[0]);
      const value = row?.result;
      return typeof value === "string" && Object.hasOwn(DATABASE_RESULTS, value)
        ? DATABASE_RESULTS[/** @type {keyof typeof DATABASE_RESULTS} */ (value)]
        : ADMISSION_RESULTS.UNAVAILABLE;
    } catch {
      return ADMISSION_RESULTS.UNAVAILABLE;
    } finally {
      if (client) {
        try {
          await client.end();
        } catch {
          // The connection is already unusable; nothing else to release.
        }
      }
    }
  }

  return Object.freeze({
    admitAuthenticated: () => admitRequest("authenticated", null),
    /** @param {Uint8Array} pseudonym exactly 32 bytes */
    admitGuest: (pseudonym) =>
      pseudonym instanceof Uint8Array && pseudonym.length === 32
        ? admitRequest("guest", Buffer.from(pseudonym))
        : Promise.resolve(ADMISSION_RESULTS.UNAVAILABLE),
  });
}

/** @param {unknown} value @param {string[]} keys */
function hasExactKeys(value, keys) {
  if (
    typeof value !== "object" ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return false;
  }
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((key, i) => key === keys[i]);
}

/**
 * Admission over an injected database operation and address parser.
 * Exposes only `admit(request)`.
 *
 * Authenticated: `deployment_day` only, `NULL` guest key, no user ID.
 * Guest: parse, HMAC the canonical bytes, then the database call.
 * Missing or invalid HMAC key: guests are `unavailable`; authenticated
 * admission still works, because it uses no guest address or key.
 *
 * @param {{
 *   database: ReturnType<typeof createDatabaseAdmission>,
 *   hmacKey: import("node:crypto").KeyObject | null,
 *   parseAddress: typeof parseGuestViewerAddress,
 * }} parts
 */
export function createAdmissionAdapter({ database, hmacKey, parseAddress }) {
  return Object.freeze({
    /** @param {unknown} request */
    async admit(request) {
      try {
        if (hasExactKeys(request, ["actorType", "scope"])) {
          const { actorType, scope } = /** @type {Record<string, unknown>} */ (
            request
          );
          if (actorType === "authenticated" && scope === "deployment_day") {
            return await database.admitAuthenticated();
          }
          return ADMISSION_RESULTS.UNAVAILABLE;
        }
        if (!hasExactKeys(request, ["actorType", "cloudFrontViewerAddress"])) {
          return ADMISSION_RESULTS.UNAVAILABLE;
        }
        const { actorType, cloudFrontViewerAddress } =
          /** @type {Record<string, unknown>} */ (request);
        if (actorType !== "guest") {
          return ADMISSION_RESULTS.UNAVAILABLE;
        }
        if (!hmacKey) {
          return ADMISSION_RESULTS.UNAVAILABLE;
        }
        const parsed = parseAddress(cloudFrontViewerAddress);
        if (!parsed.ok) {
          return ADMISSION_RESULTS.INVALID_GUEST_SOURCE;
        }
        const pseudonym = guestPseudonym(hmacKey, parsed.bytes);
        parsed.bytes.fill(0);
        return await database.admitGuest(pseudonym);
      } catch {
        return ADMISSION_RESULTS.UNAVAILABLE;
      }
    },
  });
}

/**
 * Production composition: the real parser, db-js connector and pg.Client.
 * Reads only SOVEREIGNTY_GUEST_HMAC_KEY from the injected environment, once.
 * Opens no connection until `admit` is called.
 *
 * @param {{
 *   env: Record<string, string | undefined>,
 *   createConnector?: () => Connector,
 *   PgClient?: PgClientClass,
 * }} options
 */
export function createUsageAdmissionAdapter({
  env,
  createConnector = () =>
    /** @type {Connector} */ (
      /** @type {unknown} */ (createDatabaseConnector())
    ),
  PgClient = /** @type {PgClientClass} */ (/** @type {unknown} */ (pg.Client)),
}) {
  const hmacKey = parseGuestHmacKey(env[GUEST_HMAC_KEY_ENV]);
  const adapter = createAdmissionAdapter({
    database: createDatabaseAdmission({ createConnector, PgClient }),
    hmacKey,
    parseAddress: parseGuestViewerAddress,
  });
  return Object.freeze({ admit: adapter.admit });
}
