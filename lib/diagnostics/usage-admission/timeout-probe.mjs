// TEMPORARY preview-only Task 7.2 usage-admission diagnostic: timeout probe.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.
//
// One fixed, read-only statement that sleeps longer than the permanent
// adapter's statement timeout, run with exactly the permanent connection
// settings. It checks whether the relay enforces `statement_timeout`, how
// `query_timeout` behaves, and that the client closes afterwards. No
// transaction, no row write, no client input, no SQL in any output. Runs
// only when the `timeout_probe` phase is selected, and the live run needs
// explicit Product Owner authorization.

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { ADMISSION_DB_SETTINGS } from "../../server/usage-admission.mjs";

/** Read-only; sleeps 5 s, longer than the 3 s statement timeout. */
export const TIMEOUT_PROBE_SQL = "select pg_sleep(5)";
const STATEMENT_TIMEOUT_SQLSTATE = "57014";
const PG_QUERY_TIMEOUT_MESSAGE = "Query read timeout";

const ZERO_COUNTS = Object.freeze({
  admitted: 0,
  rate_limited: 0,
  unavailable: 0,
  invalid_guest_source: 0,
});

/**
 * @param {{
 *   createConnector?: () => { pgConfig(): Promise<any> },
 *   PgClient?: new (config: Record<string, unknown>) => { connect(): Promise<void>, query(text: string): Promise<unknown>, end(): Promise<void> },
 *   clock: () => number,
 * }} options
 */
export function createTimeoutProbe({
  createConnector = () => createDatabaseConnector(),
  PgClient = /** @type {any} */ (pg.Client),
  clock,
}) {
  /** @type {{ pgConfig(): Promise<any> } | null} */
  let connector = null;
  return Object.freeze({
    async run() {
      /** @type {InstanceType<typeof PgClient> | undefined} */
      let client;
      let status = "unavailable";
      let closed = false;
      const start = clock();
      let elapsed = 0;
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
          connectionTimeoutMillis:
            ADMISSION_DB_SETTINGS.connectionTimeoutMillis,
          statement_timeout: ADMISSION_DB_SETTINGS.statementTimeoutMillis,
          query_timeout: ADMISSION_DB_SETTINGS.queryTimeoutMillis,
          application_name: "sovereignty-preview-timeout-probe",
        });
        await client.connect();
        await client.query(TIMEOUT_PROBE_SQL);
        status = "completed_without_timeout";
      } catch (error) {
        // The error is reduced to a fixed category and never kept.
        const code = /** @type {{ code?: unknown }} */ (error ?? {}).code;
        const message = /** @type {{ message?: unknown }} */ (error ?? {})
          .message;
        status =
          code === STATEMENT_TIMEOUT_SQLSTATE
            ? "statement_timeout"
            : message === PG_QUERY_TIMEOUT_MESSAGE
              ? "query_timeout"
              : "unavailable";
      } finally {
        elapsed = clock() - start;
        if (client) {
          try {
            await client.end();
            closed = true;
          } catch {
            closed = false;
          }
        }
      }
      return Object.freeze({
        status,
        counts: ZERO_COUNTS,
        latency: Object.freeze({
          calls: 1,
          min_ms: Math.round(elapsed),
          p50_ms: Math.round(elapsed),
          max_ms: Math.round(elapsed),
          wall_ms: Math.round(elapsed),
        }),
        connection_closed: closed,
      });
    },
  });
}
