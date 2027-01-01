// Database readiness for GET /api/health (Task 11.1). Server-only.
//
// The only database operation is the constant statement `select 1`, through
// the db-js connector and one pg.Client with the admission path's settings.
// The connection closes in `finally`. No table is touched, and no Bedrock,
// KMS, Auth, admission or receipt module is imported.
//
// Database use is bounded per server instance:
// - concurrent callers share one in-flight probe (single flight);
// - a passing result is reused for 6 hours, a failing one for 60 seconds.
// So while the database is healthy no caller can cause more than one probe
// per instance in 6 hours.
//
// Nothing runs at import time: the connector and the checker are created on
// the first call. A passing check logs nothing; a failing probe logs at most
// one allowlisted line.

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { createLogger } from "./structured-log.mjs";

export const HEALTH_SQL = "select 1 as ready";

export const HEALTH_DB_SETTINGS = Object.freeze({
  connectionTimeoutMillis: 5000,
  statementTimeoutMillis: 3000,
  queryTimeoutMillis: 4000,
  applicationName: "sovereignty-receipt-health",
});

export const HEALTH_CACHE = Object.freeze({
  successMillis: 6 * 60 * 60 * 1000,
  failureMillis: 60 * 1000,
  // The whole probe (token, connect, query) is bounded too: a probe that
  // hangs past this counts as a failure.
  probeTimeoutMillis: 10 * 1000,
});

const HEADERS = Object.freeze({
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
});

export const HEALTH_BODIES = Object.freeze({
  ok: '{"status":"ok"}',
  unavailable: '{"status":"unavailable"}',
});

/**
 * @typedef {{ pgConfig(): Promise<{ host: string, port: number, user: string, database: string, password: () => Promise<string>, ssl: unknown }> }} Connector
 * @typedef {new (config: Record<string, unknown>) => {
 *   connect(): Promise<void>,
 *   query(text: string): Promise<{ rows?: unknown[] }>,
 *   end(): Promise<void>,
 * }} PgClientClass
 */

/**
 * One `select 1` probe. Resolves true only for exactly one row `{ready: 1}`.
 * Never throws.
 *
 * @param {{ createConnector: () => Connector, PgClient: PgClientClass }} drivers
 */
export function createDatabaseProbe({ createConnector, PgClient }) {
  /** @type {Connector | null} */
  let connector = null;
  return async function probe() {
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
        connectionTimeoutMillis: HEALTH_DB_SETTINGS.connectionTimeoutMillis,
        statement_timeout: HEALTH_DB_SETTINGS.statementTimeoutMillis,
        query_timeout: HEALTH_DB_SETTINGS.queryTimeoutMillis,
        application_name: HEALTH_DB_SETTINGS.applicationName,
      });
      await client.connect();
      const result = await client.query(HEALTH_SQL);
      const rows = result?.rows;
      if (!Array.isArray(rows) || rows.length !== 1) {
        return false;
      }
      const row = /** @type {{ ready?: unknown } | null} */ (rows[0]);
      return row?.ready === 1;
    } catch {
      return false;
    } finally {
      if (client) {
        try {
          await client.end();
        } catch {
          // The connection is already unusable; nothing else to release.
        }
      }
    }
  };
}

/**
 * Single-flight, time-bounded readiness over an injected probe.
 *
 * @param {{
 *   probe: () => Promise<boolean>,
 *   clock?: () => number,
 *   logger?: { log(fields: unknown): boolean },
 *   timeoutMillis?: number,
 * }} options
 */
export function createHealthCheck({
  probe,
  clock = () => Date.now(),
  logger = { log: () => false },
  timeoutMillis = HEALTH_CACHE.probeTimeoutMillis,
}) {
  /** @type {{ ok: boolean, until: number } | null} */
  let cached = null;
  /** @type {Promise<boolean> | null} */
  let inFlight = null;

  async function runProbe() {
    let ok = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    try {
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMillis);
      });
      ok = (await Promise.race([probe(), deadline])) === true;
    } catch {
      ok = false;
    } finally {
      clearTimeout(timer);
    }
    const now = clock();
    cached = {
      ok,
      until:
        now + (ok ? HEALTH_CACHE.successMillis : HEALTH_CACHE.failureMillis),
    };
    if (!ok) {
      try {
        logger.log({
          event: "health.check",
          route: "/api/health",
          result: "SERVICE_UNAVAILABLE",
          dependency: "database",
        });
      } catch {
        // Logging never affects the response.
      }
    }
    return ok;
  }

  /** @returns {Promise<boolean>} */
  function ready() {
    if (cached !== null && clock() < cached.until) {
      return Promise.resolve(cached.ok);
    }
    if (inFlight === null) {
      inFlight = runProbe().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  return Object.freeze({
    ready,
    /** @returns {Promise<Response>} */
    async respond() {
      let ok = false;
      try {
        ok = (await ready()) === true;
      } catch {
        ok = false;
      }
      return new Response(ok ? HEALTH_BODIES.ok : HEALTH_BODIES.unavailable, {
        status: ok ? 200 : 503,
        headers: HEADERS,
      });
    },
  });
}

/** @type {ReturnType<typeof createHealthCheck> | null} */
let serverCheck = null;

/**
 * The per-instance production check, created on first use: the real db-js
 * connector, pg.Client and structured logger.
 */
export function serverHealthCheck() {
  serverCheck ??= createHealthCheck({
    probe: createDatabaseProbe({
      createConnector: () =>
        /** @type {Connector} */ (
          /** @type {unknown} */ (createDatabaseConnector())
        ),
      PgClient: /** @type {PgClientClass} */ (
        /** @type {unknown} */ (pg.Client)
      ),
    }),
    logger: createLogger(),
  });
  return serverCheck;
}
