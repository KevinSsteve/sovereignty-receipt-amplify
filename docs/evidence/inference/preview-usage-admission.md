# Preview usage admission: live evidence (Task 7.2)

- **Date:** 2026-12-30 (UTC), in four authorized windows.
- **Status: Task 7.2 is complete. AT-5 passed in preview.**
- **What was tested:** the permanent admission adapter (`lib/server/usage-admission.mjs`) against the real preview database. It was exercised through the temporary harness on branch `test/preview-usage-admission` (commit `2f4dd1f`, draft PR #23, **closed unmerged**).
- **Production:** never touched.
- **Excluded by design:** no HMAC key, token, raw IP, `CloudFront-Viewer-Address` value, actor-key bytes, account or role or key ARN, database endpoint, backend URL or private identifier is recorded here.

Local design and contracts: [`usage-admission-local-design.md`](usage-admission-local-design.md). Execution plan: on the harness branch only.

## Windows and deployments

Every harness deployment came from a clean `git archive` export of `2f4dd1f`. Every restoration came from a clean export of approved `main` `d1696f7`. Each window used a fresh diagnostic token with an absolute expiry of 60 minutes.

| Window | Database UTC hour | Harness deployment (retired) | Phases run, once each | Restored `main` deployment |
| --- | --- | --- | --- | --- |
| H | 15:00 | `rqd94f4k79` | `guest_burst`, `guest_once`, `authenticated_once`, `timeout_probe` | `e6vsqkl4xq` |
| H+1 | 16:00 | `rtkolhn9qy` | `guest_burst` | `46i6jhztam` |
| X | 17:00 | `k74z6dxcn4` | `authenticated_batch` ×4 (sequential), then `guest_burst` and `authenticated_batch` together | `j44ml341d9` |
| X+1 | 18:00 | `dmmxxhfbic` | `guest_at_daily_limit` | `vn4doi1xxl` (**active**) |

- **Retired deployments:** all four harness deployments are **permanently retired**. They must never be promoted, used as a rollback target or redeployed. No promote, rollback or disable operation was used.
- **Cleanup:** after each window, the three diagnostic variables were unset, the token was destroyed, approved `main` was redeployed, and the diagnostic route returned 404.
- **Baseline checks:** before each window, read-only checks confirmed the custom preview role, `FULL` mode, the unchanged Bedrock integration, the KMS key (Enabled, unchanged policy, 0 grants, 0 aliases), the unchanged role policy, and an unchanged production environment.

## Results

All counts come from the harness's fixed response. The rows come from read-only database transactions, which select only scope, count, key length, sentinel equality and window booleans.

### Window H: AT-5, authenticated admission, timeout

| Phase | Calls | Admitted | Rate-limited | Unavailable | Invalid source | Latency |
| --- | --- | --- | --- | --- | --- | --- |
| `guest_burst` (10 concurrent) | 10 | 5 | 5 | 0 | 0 | min 342, p50 428, max 1,160, wall 1,170 ms |
| `guest_once` | 1 | 0 | 1 | 0 | 0 | 142 ms |
| `authenticated_once` | 1 | 1 | 0 | 0 | 0 | 144 ms |
| `timeout_probe` (`select pg_sleep(5)`) | 1 | `statement_timeout` | | | | 3,209 ms, `connection_closed: true` |

**Rows after Window H:**
- `guest_hour` count **5**: a 32-byte non-sentinel key and an exact 1-hour UTC window;
- `deployment_day` count **6**: the sentinel key and an exact 1-day UTC window;
- 2 rows in total.

**AT-5 passed:** the sixth guest request in the hour was refused, and the burst showed 5 admissions under concurrency. The authenticated admission changed only `deployment_day`.

**Timeout:** the relay enforces the 3 s `statement_timeout` (SQLSTATE 57014), and the client closed afterwards.

### Window H+1: same-key concurrency and hour rollover

- **Before the burst:** the hour-H guest row was expired, there was no current guest row, and `deployment_day` was 6.
- **`guest_burst` (10 concurrent, same viewer, same HMAC key):** 5 admitted, 5 rate-limited, 0 unavailable, 0 invalid. Latency was min 415, p50 892, max 1,167, wall 1,181 ms.
- **Rows after:**
  - a new current-hour `guest_hour` row at count **5**;
  - the expired hour-H row **removed** by the opportunistic cleanup;
  - `deployment_day` at **11**;
  - 2 rows in total.

No key rotation and no manual row change were used. The fresh guest window came only from the database clock.

### Window X: daily cap under mixed concurrency

**Four sequential `authenticated_batch` calls:** each was `completed` with 20 of 20 admitted. `deployment_day` went **11 → 31 → 51 → 71 → 91**, read after each batch.

| Batch | p50 | Max | Wall |
| --- | --- | --- | --- |
| 1 | 92 ms | 445 ms | 2.6 s |
| 2 | 89 ms | 149 ms | 2.0 s |
| 3 | 85 ms | 155 ms | 1.8 s |
| 4 | 71 ms | 145 ms | 1.7 s |

Batch 1 also removed the expired H+1 guest row. At 91 there was one row in total.

**Mixed concurrency:** `guest_burst` and `authenticated_batch` were started together.

| Response | Status | Calls | Admitted | Rate-limited | Unavailable | Invalid source |
| --- | --- | --- | --- | --- | --- | --- |
| `guest_burst` | completed | 10 | 5 | 5 | 0 | 0 |
| `authenticated_batch` | stopped (at the cap) | 5 | 4 | 1 | 0 | 0 |

- **Total admitted: exactly 9**, the remaining budget. The 5/4 split between guest and authenticated was nondeterministic; only the total was fixed.
- **Rows after:** `deployment_day` at **exactly 100**, never above; one Window X `guest_hour` row at 5; 2 rows in total.

### Window X+1: atomic rollback at the deployment limit

- **Before:** `deployment_day` was 100, the Window X guest row was expired, and there was no current guest row.
- **`guest_at_daily_limit`:** 1 call, 0 admitted, 1 rate-limited, 0 unavailable, 0 invalid (250 ms).
- **Rows after:**
  - `deployment_day` still **100**;
  - **no `guest_hour` row for X+1**, so the tentative guest increment rolled back with the deployment-limit rejection;
  - the expired Window X row removed by the cleanup;
  - **1 row in total.**

### Invariants across all windows

- **Limits:** no counter ever exceeded its limit (5 per guest hour, 100 per deployment day).
- **Errors:** no `unavailable` or `invalid_guest_source` result occurred in any phase.
- **Fixtures:** receipts stayed at 2 and Auth users at 0 throughout.
- **No manual changes:** no counter row was inserted, updated or deleted by hand, and the database clock was never changed.
- **Lifecycle:** each server instance built the admission adapter once, through the lazy singleton, and each admission opened and closed one `pg.Client`. Window X showed two server instances, and the totals were still exact.

## Secret and privacy checks

**Exact-value search:** after each window, I searched for the exact HMAC key and the window's token. Neither appeared anywhere:
- the repository and local build;
- the served browser bundles (8 JavaScript files per window);
- every harness deployment log, and every restored `main` deployment log (those builds also receive the `ALL`-scope key);
- the runtime logs;
- every harness response.

**Runtime logs:** they contain no `CloudFront-Viewer-Address`, no SQL and no database credential. The only address-like lines are the Next.js start-up banners showing the container bind address. They contain no client IP.

**Responses:** they carry only the schema version, nonce, phase, status, counts, latency and (for the probe) `connection_closed`.

**Not queried:** AWS-managed access logs, which may contain a platform `client_ip` field.

## HMAC key final state

`SOVEREIGNTY_GUEST_HMAC_KEY` exists in **preview only**, as a `SENSITIVE` variable with scope `ALL`. It was set exactly once (Window H, 15:00 UTC, value from standard input), and it was never rotated or replaced. It is kept for Task 7.3. Production has no admission variable.

## Final preview state

- **Deployment:** `vn4doi1xxl` from approved `main` `d1696f7` is active. The diagnostic route and `/api/infer` return 404.
- **Public pages and health:** they work, and `/api/health` returns exactly `{"status":"ok"}`.
- **Backend:** Auth is configured and the backend is READY. One migration is applied with no drift, and the checksum is unchanged.
- **Test counters:** the rows left by the test are not cleared by hand. They expire with their windows and are cleaned up by later admissions.
- **Daily budget:** it was used up for 2026-12-30 UTC.

## Limitations

- **Live IPv6:** untested. Only IPv4 viewer addresses were observed, and IPv6 guests fail closed unless they arrive in the reviewed bracketed form (see the local design).
- **Day rollover:** untested. No authorized window crossed 00:00 UTC. Hour rollover and the day window boundary were verified.
- **Single network:** one client network and one viewer pseudonym were used for all guest steps.
- **Key replacement:** the variable listing has no version or timestamp, so the claim that the key was never replaced rests on the operator write log.

## Status

| Item | Status |
| --- | --- |
| AT-5 | **Passed** (preview) |
| Task 7.2 | **Complete** |
| Relay timeout question | **Resolved**: `statement_timeout` is enforced |
| Task 7.3, Task 7.4 | Not started *(historical: state at the date of this test, 2026-12-30)*. Current state: Task 7.3 complete, see `docs/evidence/inference/bedrock-adapter-local.md`; Task 7.4 open, see `docs/evidence/inference/task-7-4-live-validation-plan.md` |
| Production | Unchanged |
