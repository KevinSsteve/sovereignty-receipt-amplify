# Task 11.1: health endpoint and daily monitor (local)

**Status:** local only (2027-01-01). Task 11.1 stays open until the live check in preview. No deployment and no AWS write were made.

## Design

- **`GET /api/health`** (`app/api/health/route.ts`):
  - `200` with exactly `{"status":"ok"}` when the database readiness probe passes, otherwise `503` with exactly `{"status":"unavailable"}`;
  - headers `Content-Type: application/json`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. No other field and no detail;
  - the route imports only `lib/server/health-probe.mjs`. It exports `GET` only, with `dynamic = "force-dynamic"` and the Node.js runtime.
- **Probe** (`lib/server/health-probe.mjs`):
  - the only statement is the constant `select 1 as ready`, through the db-js connector and one `pg.Client`. It uses the admission path's settings (connection 5 s, statement 3 s, query 4 s), with application name `sovereignty-receipt-health`. The connection closes in `finally`. No table is touched;
  - only one row `{ready: 1}` counts as ready. Anything else, or any error, is not ready;
  - the whole probe is also bounded at 10 s, so a probe that hangs counts as a failure;
  - nothing runs at import time: the connector and the check are created on the first call;
  - no Bedrock, KMS, Auth, admission or receipt module is reachable. The import graph is the health module, the structured logger and the logger's pure inference and schema constants, plus `@aws-amplifygen3/db-js` and `pg`.
- **Database use per server instance:**
  - concurrent requests share one in-flight probe;
  - a passing result is reused for 6 hours, and a failing one for 60 seconds;
  - so while the database is healthy, no caller can cause more than one probe per instance in 6 hours.
- **Logging:**
  - a passing check logs nothing;
  - a failed probe logs one allowlisted line through `lib/server/structured-log.mjs`: `event: "health.check"`, `route: "/api/health"`, `result: "SERVICE_UNAVAILABLE"`, `dependency: "database"`;
  - the logger's route and event allowlists gained exactly `/api/health` and `health.check`. Its field list is unchanged.
- **Monitor** (`.github/workflows/health-monitor.yml`):
  - it runs on `schedule` (`17 6,18 * * *`) and `workflow_dispatch`;
  - `permissions: {}`, concurrency group `health-monitor`, `timeout-minutes: 10`, `runs-on: ubuntu-24.04`;
  - it has one `run` step. There is no `uses:` line, no checkout and no secret;
  - it makes up to three attempts per target, 65 seconds apart, each with `curl --max-time 30` into its own temporary file (no `--retry`; see R1). It fails unless one attempt gets status `200` and exactly `{"status":"ok"}`, and it prints only `<target> pass|fail (attempt N of 3)`;
  - the only target is `https://preview-ubad--sovereignty-receipt.amplify.app/api/health`. The production URL exists only after Task 14.4; the Task 14.5 evidence PR adds the production health target. (see the Phase B reads);
  - a behavioral test runs the script with bash against local servers (see R1).

## Tests (`tests/health-probe.test.mjs`, 12 tests)

- `200` with the exact body and the three headers. `503` with the exact body for a failed, throwing or non-`true` probe, and for a probe that hangs past the timeout.
- A second call inside 6 hours makes no database call, and the probe runs again after 6 hours.
- A failure is reused for 60 seconds and retried after that.
- 25 concurrent calls share one probe.
- Logging: nothing on success. Three concurrent failures log one line, and a throwing logger does not change the response. The real logger writes exactly the allowlisted line.
- The probe issues only `select 1 as ready`, with no parameters and the admission timeouts. The connector is created once. The connection closes on success, on a bad result, on a query error and on an `end()` error. A connector failure gives not ready.
- No top-level work, no table and one `.query(` call.
- The route imports only the health module. The full transitive import graph is pinned, and no file in it is a Bedrock, KMS, Auth, admission, guest or receipt module.
- The workflow: both triggers, `permissions: {}`, no `uses:`, no `secrets.` or token, no checkout, only the preview URL, the curl bound, no `--retry`, three attempts with one output file each and `sleep 65`, the exact body check, and the one output line. The behavioral script test is described under R1.

**Existing guards changed narrowly.** Each previously refused any `lib/server` import or any SQL outside the admission and receipt modules. Each now accepts exactly the health route importing exactly `lib/server/health-probe.mjs`, and exactly its one `select 1` and its one `.query(HEALTH_SQL)`:
- `tests/authenticated-receipt-guards.test.mjs` (the route imports, and the SQL-only-in-store check);
- `tests/bedrock-inference-guards.test.mjs` (receipt-or-nothing inference);
- `tests/kms-receipt-signer-guards.test.mjs` (no app code reaches the signer);
- `tests/usage-admission-guards.test.mjs` (server-only imports, the SQL list, the query-call list, and no rebuild of the dependencies).

No guard pinned the old liveness-only body.

## Mutations (6 of 6 killed; each file restored and checked by SHA-256)

| Mutation | Killed by |
| --- | --- |
| No success cache | the 6-hour reuse test |
| No single flight | the concurrency test and the one-line logging test |
| Return details on failure (`"dependency":"database"` in the 503 body) | the exact 503 body test |
| Import a Bedrock module from the health module | the import-graph test and the no-top-level-work test |
| Import the KMS SDK from the health module | the import-graph test, the no-top-level-work test and the existing KMS-SDK guard |
| Add a `uses:` line to the workflow | the workflow test |

## Phase B reads (2027-01-01, read-only, about 19:30 UTC)

- **`env get --env production`:** `Url` is `-`. Production has no deployment, so there is no public URL or default domain yet. Preview's URL is `https://preview-ubad--sovereignty-receipt.amplify.app`.
- **`logs-config get`** (the CLI help was read first; the subcommands are `get` and `edit`):

| Environment | Access logs | Firewall logs | Database logs |
| --- | --- | --- | --- |
| preview | not configured (`null`) | not configured | CloudWatch Logs `ENABLED` |
| production | CloudWatch Logs `ENABLED`, sampling 5 %; S3 `DISABLED` (sampling 0) | not configured | CloudWatch Logs `ENABLED` |

  No S3 delivery is configured in either environment.
- **CloudWatch log groups** (prefix `/aws/amplifygen3/sovereignty-receipt`, `describe-log-groups` only; no event was read):

| Log group | Retention | Stored bytes |
| --- | --- | --- |
| `/aws/amplifygen3/sovereignty-receipt/build` | never expires | 90,449 |
| `/aws/amplifygen3/sovereignty-receipt/preview/database-logs` | 7 days | 7,986 |
| `/aws/amplifygen3/sovereignty-receipt/preview/runtime-logs.local` | never expires | 33,238 |
| `/aws/amplifygen3/sovereignty-receipt/production/access-logs` | 7 days | 0 |
| `/aws/amplifygen3/sovereignty-receipt/production/database-logs` | 7 days | 0 |

  All groups use the `STANDARD` class. Two groups never expire, `build` and `preview/runtime-logs.local`. Task 11.2 bounds them.
- **`app get`:** 0.3417 BCU-hours this month, last used 2027-01-01T17:15Z.

## Review corrections (2027-01-01)

- **R1, monitor retry.** With `--output -` and `--retry`, curl kept the first (503) body on stdout and appended the retried body, so a retry that passed still read `{"status":"unavailable"}{"status":"ok"}` and failed. Also, a 20-second retry delay falls inside the 60-second failure cache, so a retry could never see a new probe result. The script now makes up to three separate attempts. Each writes to its own temporary file, and the attempts are 65 seconds apart, longer than the failure cache and enough for a sleeping database to wake. It prints one line, `<target> pass|fail (attempt N of 3)`, and `timeout-minutes` is 10. A behavioral test runs the workflow's own script with bash against local servers, with `sleep` a no-op: 503 then 200 passes on attempt 2; always 503 (exactly 3 requests), a wrong body, and nothing listening each fail after 3 attempts with exit 1.
- **R2, anonymous page views.** `app/page.tsx` called `getAuthenticatedIdentity()` on every render, and with an empty cookie jar that makes one `GET /auth/get-session`. So every cookie-less view of `/` called the backend, which on Basic may keep it awake (F4). The page now counts the documented session cookies first and looks up the session only when one is present, as `/api/infer` already does (pipeline stage 5). `/signin` is unchanged.
  - New guard: `getAuthenticatedIdentity()` is called exactly once in `app/page.tsx`, and only when `sessionCookieCount > 0`.
  - Local check on the production build, with the backend URL pointed at a local counting server that answers `/auth/get-session` with 200 and `null`. `GET /` with no cookie made 0 backend requests and showed the guest text. `GET /` with a synthetic `__Host-amplifygen3.session_token` cookie made exactly 1 `get-session` request and showed "Your session has ended".
  - Mutation (the unconditional lookup restored): the guard failed, and the local check showed 1 `get-session` request for the cookie-less view. The file was restored and checked by SHA-256.
- **R3.** The production URL exists only after Task 14.4; the Task 14.5 evidence PR adds the production health target.

## Still open for the live check (Task 11.1)

- Deploy to preview, then check that a health call returns `200` and updates the backend's Last used.
- Measure whether a cookie-less `GET /` changes Last used.
- Run the workflow once through `workflow_dispatch` after the merge (scheduled workflows run only from the default branch).
