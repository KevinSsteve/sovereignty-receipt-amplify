# Preview usage-admission live test plan (Task 7.2)

> **TEMPORARY, DO NOT MERGE.** This document lives only on branch `test/preview-usage-admission` (draft PR). The live results will be recorded in a separate evidence pull request.

- **Status:** prepared, **not executed**. No variable was set, nothing was deployed, `private.admit_request` was never called and no counter row was written.
- **Task 7.2 remains incomplete** until the gates below pass.
- **Approvals:** every live window needs its own explicit Product Owner authorization. The timeout probe and the daily-cap phase each need a separate authorization. Production is never touched.
- **Background:** the permanent design is in `docs/evidence/inference/usage-admission-local-design.md`.

## Harness

**Route:** `POST /api/diagnostics/usage-admission`, on this branch only. It runs in the Node runtime only.

**Lifecycle:** the admission adapter and the timeout probe are module-level lazy singletons. They are created on the first accepted call of a server instance and then reused, which is the reference pattern for Task 7.3. Each admission opens and closes one `pg.Client`.

**Gate:** every refusal is the same no-store 404, and no database module is loaded before the gate passes.
1. **Pre-body checks**, in order: method `POST`; `SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_ENABLED` exactly `true`; `AMPLIFY_BACKEND_BRANCH_ARN` exactly preview's `source-upload` branch in `eu-west-1`; then `SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_EXPIRES_AT` in the future and at most 2 hours ahead, checked before the token; then `SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_TOKEN`, compared in constant time against the `x-sovereignty-diagnostic-token` header; then a JSON content type.
2. **Body:** at most 512 bytes, with the stream cancelled at byte 513. Strict JSON with exactly `{ "nonce": <16–64 base64url>, "phase": <allow-listed> }`.
3. **After the gate:** the lazy singleton loads, then the fixed phase runs. An unexpected failure here returns a fixed no-store 503 `{"error":"diagnostic_unavailable"}`. Nothing is logged.

| Phase | Server-side action | Expected from a clean actor-hour window |
| --- | --- | --- |
| `guest_burst` | 10 concurrent guest admissions (a fixed constant; at most 10 simultaneous guest relay connections), each with the request's own `CloudFront-Viewer-Address` | 10 calls: 5 `admitted`, 5 `rate_limited`, 0 `unavailable`, 0 `invalid_guest_source` |
| `guest_once` | 1 guest admission | immediately after a burst: 0 `admitted`, 1 `rate_limited` |
| `authenticated_once` | 1 authenticated admission (`NULL` key, no user) | 1 `admitted`; only `deployment_day` changes |
| `authenticated_batch` | at most 20 sequential authenticated admissions (a fixed constant); stops at the first non-`admitted` result | `admitted` up to the remaining daily budget |
| `guest_at_daily_limit` | 1 guest admission | at the daily cap: 1 `rate_limited`, and no guest-hour increment |
| `timeout_probe` | one fixed read-only `select pg_sleep(5)` with the permanent timeouts (statement 3 s, query 4 s) | `statement_timeout` (or `query_timeout`), `connection_closed: true` |

The response has only these fields: schema version, nonce, phase, status, the four counts, a latency summary (calls, min, p50, max, wall, in ms) and, for the probe, `connection_closed`. It never contains the address, port, pseudonym, key, SQL, a row, a timestamp, an identifier or an error.

## Variables (preview only; none is set yet)

| Variable | Kind | Lifetime |
| --- | --- | --- |
| `SOVEREIGNTY_GUEST_HMAC_KEY` | permanent design secret, `--secret --scope ALL` | Set once in window H. Kept across windows; it is **never rotated to create fresh pseudonyms**. It stays after Task 7.2 only with separate authorization |
| `SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_ENABLED` | plain, `true` | One window, then unset |
| `SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_EXPIRES_AT` | plain, about one hour ahead (code maximum 2 hours) | One window, then unset |
| `SOVEREIGNTY_PREVIEW_ADMISSION_DIAGNOSTIC_TOKEN` | `--secret`, fresh random value per window | One window, then unset and destroyed |

- **Separate values:** the token and the HMAC key are independent random values.
- **Input:** every secret is piped through standard input.
- **Production:** no variable is set in production.
- **Flag check:** confirm the flag spelling with local `aws amplifygen3 var set help` before the first set.

## Read-only inspection (private, not published raw)

The run uses the read-only `db query --psql` path from Task 4.3. No actor-key bytes are selected, and only counts and booleans are recorded as evidence:

```sql
select scope,
       count,
       octet_length(actor_key) = 32                         as key_is_32_bytes,
       actor_key = decode(repeat('00', 32), 'hex')          as is_sentinel,
       window_start = (date_trunc(case scope when 'guest_hour' then 'hour' else 'day' end,
                                  now() at time zone 'UTC') at time zone 'UTC') as is_current_window,
       expires_at - window_start                           as window_length,
       expires_at <= now()                                 as is_expired
from public.usage_counters
order by scope, window_start;

select count(*) as rows from public.usage_counters;
```

## Window H

1. Read-only baseline: `usage_counters` has 0 rows (as recorded in the README).
2. Set `SOVEREIGNTY_GUEST_HMAC_KEY` with `--secret --scope ALL --env preview`, then the three diagnostic variables.
3. Deploy the reviewed harness commit from a clean `git archive` export, and record the deployment ID.
4. Check the route: no token gives 404; `/api/infer` gives 404.
5. `guest_burst` once: **10 calls: 5 `admitted`, 5 `rate_limited`**, 0 `unavailable`, 0 `invalid_guest_source`.
6. `guest_once`: **0 `admitted`, 1 `rate_limited`**. Another request is refused.
7. `authenticated_once`: **`admitted`**.
8. Read-only inspection:
   - one `guest_hour` row with count **5**, a 32-byte key, not the sentinel, the current window and a 1-hour length;
   - one `deployment_day` row with count **6**, the sentinel, the current window and a 1-day length;
   - 2 rows in total;
   - the window boundaries follow the database UTC clock.
9. Only if separately authorized: `timeout_probe` once. The expected outcome is `statement_timeout` (an L14 pass), and `connection_closed: true`.
10. Unset the three diagnostic variables. Keep `SOVEREIGNTY_GUEST_HMAC_KEY` only if continuation is authorized; otherwise unset it.
11. Redeploy approved `main` from a clean export, and confirm the diagnostic route returns 404.

## Window H+1 (after the database UTC hour rolls over)

1. Set fresh diagnostic variables (a new token and expiry), with the **same** HMAC key.
2. Deploy the **same** reviewed harness commit, and record the deployment ID.
3. `guest_burst` once: **exactly 5 `admitted`, 5 `rate_limited`** (10 calls). This shows same-key concurrency.
4. Read-only inspection:
   - a new `guest_hour` row for H+1 with count 5;
   - P's hour-H row is **gone**, removed by the opportunistic cleanup (at most 50 rows per call);
   - `deployment_day` is **11** (6 + 5).

   This shows the hour rollover with no key change and no manual row deletion.
5. Unset the diagnostic variables, redeploy `main`, and confirm the route returns 404.

**Alternative** (a second independent approved network, pseudonym Q): run the H+1 burst from Q in window H instead. Everything else is unchanged.

## Daily-cap phase (same UTC day, separate authorization)

This phase uses up the preview deployment-day budget for the rest of that UTC day. Windows X and X+1 must fall in the same UTC day as H and H+1 for the running total to hold. Otherwise read the new day's baseline first.

1. **Window X** (a guest hour where P has not been used yet): set fresh variables and deploy the same harness commit.
2. `authenticated_batch` four times: about 11 → 91, each call 20 `admitted` and `completed`.
3. **Mixed concurrency:** start `guest_burst` and `authenticated_batch` at the same time, as two concurrent requests. `guest_burst` contributes at most 5 admitted requests and `authenticated_batch` up to 20. A demand of up to 25 is well above the 9 remaining, so the remaining capacity is fully tested.
4. Read-only inspection:
   - `deployment_day` = **exactly 100**, never more;
   - the admitted counts across both responses sum to **exactly the remaining deployment budget** (9, if the count was 91);
   - P's X row is at most 5.
5. Unset the variables and restore `main`.
6. **Window X+1** (a fresh guest hour): set the variables, deploy, run `guest_at_daily_limit`, and expect **`rate_limited`**.
7. Read-only inspection: **no `guest_hour` row for P in window X+1**, because the guest increment rolled back with the deployment-limit rejection. `deployment_day` is still 100.
8. Unset the variables, restore `main`, and confirm the route returns 404.

## Day rollover

Observe this only if an authorized window crosses 00:00 UTC. The evidence would be a new `deployment_day` row whose count starts at 1, with the old row expired.

The database clock is never changed, and counters are never edited or deleted by hand. If UTC midnight is not observed, day rollover is recorded as **untested**. That alone does not keep Task 7.2 open, provided the daily-cap concurrency (above) passes.

## Other live checks (from the local design, L13–L16)

- **Latency:** the relay latency comes from each response's latency summary, cold (the first call of an instance) and warm.
- **Connections:** connection close is shown by the timeout probe's `connection_closed`, and by the absence of errors in later calls.
- **Secret search:** after each window, search the **build and runtime logs**, the browser bundle and the repository for the exact HMAC key and token values. Expected: absent.
- **Rows:** counter rows contain only 32-byte pseudonyms and the sentinel (from the read-only inspection).

## Deployments and cleanup

Every temporary deployment:
- is recorded with its window, commit and ID;
- carries an expiry of at most 2 hours;
- is **permanently retired**: it is never promoted, never used as a rollback target and never redeployed;
- has its variables removed;
- is replaced by a redeployment of approved `main`, after which the route returns 404.

Every operation runs in the foreground with explicit cleanup. There is no background job and no reliance on later cleanup.

**If interrupted:**
1. Unset the diagnostic variables first.
2. Inspect the active deployment.
3. Redeploy `main` before doing anything else.

| Window | Harness commit | Deployment ID | Retired |
| --- | --- | --- | --- |
| H | (to be recorded) | | |
| H+1 | | | |
| X | | | |
| X+1 | | | |

## Completion gate for Task 7.2

These must pass for IPv4:
- window H (AT-5 and authenticated deployment-day-only);
- window H+1 (same-key concurrency and hour rollover);
- the daily-cap phase (100-cap concurrency and the rollback at the deployment limit);
- the secret search;
- the row inspection;
- the timeout probe, or an explicit Product Owner acceptance of the open timeout question.

Live IPv6 and day rollover may stay open as documented.

## Open live-test questions

1. **Relay connection capacity:** `guest_burst` is fixed at 10 (Product Owner decision; previously 20), so at most 10 simultaneous guest relay connections. In the mixed phase, one more connection from `authenticated_batch` may be open at the same time. If the relay or branch database still refuses connections, some calls return `unavailable`. That is a test failure to investigate, not a pass.
2. **Relay timeouts:** whether the relay enforces `statement_timeout`, how the query timeout behaves, and whether the connection closes afterwards. This is the `timeout_probe`, which still needs authorization.
3. **Per-instance singleton:** Amplify may serve requests from several server instances. Each creates its own adapter once. Responses cannot show which instance served them, and that does not affect the correctness of the counters.
