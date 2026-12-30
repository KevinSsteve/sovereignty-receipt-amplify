# Usage admission: local server code and live test plan (Task 7.2)

- **Date:** 2026-12-30.
- **Status update (2026-12-30):** the live preview gate passed, and **Task 7.2 is complete**. See [`preview-usage-admission.md`](preview-usage-admission.md). The text below is the local design as it was written before the live run.
- **Original status (local design):** the permanent server code was implemented and tested with mocked drivers only, before any live execution.
- **AWS activity:** none. No deployment, variable, database query, Bedrock, KMS, IAM, integration or permission-mode operation was run.

## Files

| File | Role |
| --- | --- |
| `lib/server/guest-address.mjs` | `CloudFront-Viewer-Address` format parser and eligibility check (`ipaddr.js`) |
| `lib/server/guest-pseudonym.mjs` | Key parsing and the HMAC-SHA-256 guest pseudonym (`node:crypto`) |
| `lib/server/usage-admission.mjs` | The typed `private.admit_request` call (`db-js` + `pg`), the admission adapter and its production factory |
| `lib/server/pre-invocation.ts` | Server composition of the Task 7.1 pipeline dependencies with the real admission adapter. No route calls it yet |

## Dependencies

All three are exact pins, installed with `--ignore-scripts`, with no install script. Details are in `docs/security/dependency-risk-acceptance.md`.

| Package | Version | Licence | Audit |
| --- | --- | --- | --- |
| `@aws-amplifygen3/db-js` | 1.0.0 | Apache-2.0 | third path to GHSA-q747-mqgr-4gh7 via the single `auth-js` 1.0.0 |
| `pg` | 8.23.1 | MIT | none (12 MIT/ISC transitive packages) |
| `ipaddr.js` | 2.5.0 | MIT | none, no dependencies |

`npm audit` reports **3 high entries for 1 advisory** (previously 2). There is no new distinct advisory and no critical finding.

## Address parser contract

`parseGuestViewerAddress(value)` returns `{ ok: true, bytes }` with 4 or 16 canonical address bytes, or the fixed `{ ok: false }`.

**Accepted forms only:**
- `a.b.c.d:port`, where the address is canonical four-part decimal (`ipaddr.IPv4.isValidFourPartDecimal`: no leading zeros, no hex, no short forms);
- `[ipv6]:port`.

**Port:** decimal with no sign, leading zero or whitespace, in the range 1–65535. It is validated and then discarded.

**Refused:**
- non-strings and values over 64 characters;
- commas (repeated header or list), whitespace and zone IDs (`%`);
- unbracketed IPv6, malformed brackets and extra colons.

**Embedded dotted quads:** `ipaddr.js` silently rewrites the IPv4-compatible `::a.b.c.d` into the mapped form. So inside IPv6 a dotted quad is accepted only after an exact `::ffff:` prefix. `::a.b.c.d`, `0:0:0:0:0:ffff:a.b.c.d` and `2001:db8::a.b.c.d` are refused.

**IPv4-mapped IPv6:** `::ffff:a.b.c.d` and `::ffff:XXXX:XXXX` become the 4 IPv4 bytes. Their pseudonym equals the plain IPv4 one.

**Eligibility:** only addresses that `ipaddr.js` classifies as `unicast` are accepted. Everything else is refused:
- IPv4: private, loopback, link-local, unspecified, multicast, broadcast, carrier-grade NAT, reserved, AS112, AMT;
- IPv6: unique-local, 6to4, Teredo, NAT64 (`rfc6052`/`rfc6145`), discard, benchmarking, ORCHID, segment routing, reserved;
- **documentation ranges:** RFC 5737 and RFC 3849 are classified `reserved`, so they are refused.

**IPv6 decision (2026-12-30):**
- **Implemented:** bracketed IPv6 parsing is implemented and unit-tested.
- **Unobserved:** the live Amplify IPv6 `CloudFront-Viewer-Address` format has not been observed.
- **Fail closed:** if the actual format differs, IPv6 guests fail closed (`invalid_guest_source`, HTTP 503).
- **Not a Task 7.2 blocker:** Task 7.2 can complete for the observed current architecture without live IPv6 evidence, provided IPv4 admission, the limits, concurrency and the database behavior pass the live gate.
- **Compatibility limitation:** IPv6 remains a documented compatibility limitation. It is not a reason to weaken parsing, so the accepted forms are not broadened.
- **Format change:** a future observed format change requires a reviewed parser update.

**Raw value:** the raw header is never returned, logged or stored. After the pseudonym is computed, the adapter zeroes the canonical byte copy. JavaScript strings cannot be erased, so the header string is simply dropped when the call returns.

## HMAC contract

```text
actor_key = HMAC-SHA-256(key, "sovereignty-receipt:v1:guest-ip" || 0x00 || canonical_ip_bytes)
```

- **Key variable:** `SOVEREIGNTY_GUEST_HMAC_KEY` holds strict unpadded base64url (43 characters, canonical final character) that decodes to exactly 32 bytes.
  - It must be separate for preview and production.
  - It has no default and no fallback, and no `NEXT_PUBLIC_` variant exists.
- **Key handling:** the key is copied into a Node `KeyObject` and the decoded buffer is zeroed. It is never logged or returned.
- **Input:** only the 4 or 16 canonical address bytes go into the HMAC, never the port or the header text. The two input lengths keep IPv4 and IPv6 separate.
- **Output:** 32 bytes, which go to the function as `bytea`.

**Secret scope decision (2026-12-30).** Amplify variables have two scopes:
- `ALL`: build and application runtime;
- `BACKEND`: the Amplify backend only, not the Next.js application runtime.

The Next.js server runtime needs the key, so the approved scope is **`ALL`**. `BACKEND` is not used, because the application runtime would not receive the key. No other storage service or permission is added.

- **Storage:** stored as a sensitive variable (`--secret`).
- **Preview:** set only in `preview`, for the live Task 7.2 gate.
- **Production:** later receives a different, independently generated value.
- **Build exposure:** the build receives the secret, because no runtime-only scope exists. This is accepted under the documented build-role trust boundary (design TB-6A), where the build already holds every permission of the environment role.
- **Build-boundary controls:**
  - lifecycle scripts stay disabled (`npm ci --ignore-scripts`);
  - only approved source commits may build;
  - build scripts must never print environment variables (`deploy.build` is the fixed `npx @aws-amplifygen3/adapter-nextjs`);
  - the build and runtime logs are searched for the exact test secret during the live gate (L16).
- **Browser:** the value never enters browser code, and no `NEXT_PUBLIC_` variant exists.

## Database adapter contract

The only statement:

```sql
select private.admit_request($1::text, $2::bytea) as result
```

| Admission request | Parameters |
| --- | --- |
| `{ actorType: "authenticated", scope: "deployment_day" }` (exact keys) | `["authenticated", null]` (no user ID) |
| `{ actorType: "guest", cloudFrontViewerAddress }` (exact keys) | `["guest", <32-byte pseudonym>]` after parsing and HMAC |
| Anything else (extra keys such as `prompt`, `userId` or `xForwardedFor`, or a wrong kind or scope) | no database call; `unavailable` |

The kind is fixed in code. No limit, window or kind comes from the client. The database clock (`now()`) owns the windows.

**Not available:**
- a generic query method, other SQL, or direct `usage_counters` access;
- a Data API or `service_role` client;
- retry, refund or decrement;
- the prompt, which never reaches admission.

| Database outcome | Pipeline result |
| --- | --- |
| `admitted` | `admitted` |
| `guest_limit`, `deployment_limit` | `rate_limited` (HTTP 429) |
| Parser refusal (before any database work) | `invalid_guest_source` (HTTP 503 `GUEST_SOURCE_UNAVAILABLE`) |
| Missing or invalid HMAC key (guest) | `unavailable` (HTTP 503 `ADMISSION_UNAVAILABLE`) |
| Connector, token, connect, query, timeout or SQLSTATE error; zero, two or malformed rows; any other value | `unavailable` |

SQLSTATE codes and raw errors are never exposed.

**Missing-secret choice:** authenticated admission still works without the guest key, because it uses no guest address or pseudonym. Guest admission returns `unavailable`. Guest behavior is not weakened.

## Connection lifecycle

- **Nothing at import:** importing a module does no work, and creating the factory reads only `SOVEREIGNTY_GUEST_HMAC_KEY`.
- **Lazy connector:** the `db-js` connector is created on the first `admit` call and then reused, because it caches the short-lived Sign-In token. A failed creation is not cached.
- **One client per call:** each admission opens one `pg.Client`, closed in `finally` on every path. The client settings are:
  - the connector's `host`, `port`, `user`, `database`, password callback and `ssl` (certificate verification on);
  - `connectionTimeoutMillis: 5000`, `statement_timeout: 3000`, `query_timeout: 4000`;
  - `application_name: "sovereignty-receipt-admission"`.
- **Precedent:** the same connection-option shape worked against the preview relay in the Task 6.3 diagnostic (`docs/evidence/security/preview-runtime-policy.md`). That run did not show whether the relay enforces the timeouts (see "Open question").

**Approved composition (decision, 2026-12-30).** The factory API stays as it is. The singleton composition was implemented in Task 7.3 (`serverPreInvocationDeps` in `lib/server/pre-invocation.ts`) and is consumed by the permanent route in Task 8. That route must use it as follows:

- **One instance per server:** `createPreInvocationDeps(inferenceAdapter)` is called once per server instance, either at module scope or through one module-level lazy singleton.
- **Reuse:** the resulting admission adapter, and therefore its `db-js` connector and cached relay token, is reused across requests in that instance.
- **Per-request work:** each admission still opens exactly one `pg.Client` and closes it in `finally`. No global database client or pool stays open between requests.
- **Nothing at build or import:** no connector is created at build time or module import, before the lazy factory is first used.
- **Enforcement:** Task 7.3 added the tests and source guards that fail if the dependencies are rebuilt on every request. The Task 8 route must keep them passing.

## Pipeline integration

`lib/server/pre-invocation.ts` exports `createPreInvocationDeps(inference)`. It returns the session Auth adapter, the frozen policy, the integration-config reader, the real admission adapter (`createUsageAdmissionAdapter({ env: process.env })`) and the injected inference adapter.

The pipeline interface is unchanged. The raw header still goes only to admission. There is no Bedrock adapter, no route, and no database work at build or import time. The build output is unchanged.

## Tests

**`tests/usage-admission.test.mjs` (34 tests):**
- **Format:** IPv4, ports 1 and 65535, refused ports (0, 65536, signs, decimals, leading zeros, hex, whitespace, non-ASCII digits), missing port, repeated and listed values, malformed IPv4, bracketed IPv6 spellings, unreviewed IPv6 forms (unbracketed, malformed brackets, zone IDs, embedded quads), and mapped equivalence.
- **Eligibility:**
  - documentation fixtures are format-valid but ineligible;
  - real classification refuses private, loopback, link-local, unspecified, multicast, broadcast, CGNAT, unique-local, 6to4, Teredo, NAT64 and discard;
  - a synthetic `ipaddr.fromByteArray` stub returns every special-range name (all refused) and then `unicast` (accepted). No real public address appears in any fixture.
- **HMAC:**
  - key acceptance and rejection (missing, padded, 31 and 33 bytes, standard base64, `+` and `/`, whitespace, non-canonical);
  - the exact domain with its NUL byte;
  - output equal to an independent HMAC computation; 32 bytes; deterministic;
  - separation by key, address and family; port independence; mapped equivalence.
- **Database:**
  - the exact SQL and parameters, with `Buffer` for `bytea`;
  - one client per call with fixed settings, the connector reused, the client closed after success and after every failure;
  - the result mapping, including malformed rows;
  - connector, token, connect, query, timeout and end failures; no retry;
  - no arguments accepted by the authenticated call.
- **Adapter:**
  - malformed requests (`prompt`, `userId`, `ownerId`, `xForwardedFor`, wrong scope or kind, inherited keys) never reach the database;
  - missing or invalid secret;
  - the production factory reads only the key, does no early work and wires the real parser.
- **Pipeline integration:** a valid guest reaches the function and inference once; an invalid or ineligible guest gets no query and no inference; guest and deployment limits give 429; authenticated gets a NULL key; a missing secret fails guests and keeps authenticated working; an unavailable database gives 503 with the client closed. There is no prompt in the database calls and no address in inference.
- **Side effects:** zero console calls and zero `fetch` calls.

**`tests/usage-admission-guards.test.mjs` (12 source guards).** Each fails if:
- client or `app/` code imports `lib/server/`, `db-js`, `pg` or `ipaddr.js`;
- any SQL other than the one statement appears;
- more than one `.query(` call exists, or the call is not parameterized;
- `usage_counters` or receipts are accessed directly, or a Data API or `service_role` client appears;
- server modules log or read headers, or the prompt, a user ID or `process.env` appears in them;
- the address flows anywhere but the parser, or the port reaches the HMAC;
- the key gets a default, `NEXT_PUBLIC_` appears, or the key is read outside `lib/server/`;
- the build or npm scripts stop being fixed or could print environment variables or the key, or the live-plan command stops using `--secret --scope ALL --env preview` (or mentions `BACKEND`);
- the client is not closed in `finally`, or retry, refund or a pool appears;
- an unknown result maps to `admitted`;
- the composition does work at import or adds a model adapter;
- `app/api/infer` exists;
- Task 7.2, 7.3 or 7.4 is marked complete.

**`tests/dependency-risk.test.mjs` (3 new guards):**
- the exact pins match this record;
- `db-js` shares the single `auth-js` copy;
- no install script exists besides the pre-existing `esbuild`.

**Mutations:** each was applied temporarily, the full suite was run, and the source was restored. All 11 were caught.

| Mutation | Failing tests |
| --- | --- |
| HMAC the raw header instead of canonical bytes | 2 |
| Source port folded into the address bytes | 5 |
| Unkeyed SHA-256 instead of HMAC | 4 |
| Missing secret replaced by a default | 4 |
| `X-Forwarded-For` fallback in the request boundary | 2 |
| User ID added to the admission request | 5 |
| Direct `usage_counters` insert instead of the function | 3 |
| SQL built by string interpolation | 11 |
| Connection not closed | 4 |
| Unknown database result mapped to `admitted` | 2 |
| Counter incremented after the model call | 13 |

## Live preview test plan (not executed)

Each live step needs separate Product Owner authorization. Preview only; production is never touched.

**Preconditions:**
- this code is merged;
- a reviewed preview-only harness exists on a separate branch that is never merged, gated like the Task 6.3 diagnostic (token and absolute expiry).
  - It calls only `createUsageAdmissionAdapter(...).admit(...)`, through one module-level adapter instance, and returns the fixed result string.
  - It has no inference and no prompt.
  - It adds no test-only bypass to `private.admit_request`.
- The guest steps use the real `CloudFront-Viewer-Address` of the approved client network, so they produce a real viewer pseudonym.

**Sequencing rules:**
- **No manual counter changes:** counter rows are never reset or deleted by hand.
- **No key rotation for fresh pseudonyms:** the HMAC key is not changed between steps to manufacture a new pseudonym.
- **Windows:** a fresh guest window comes only from the database clock rolling into the next UTC hour.

| # | Window | Step | Pass condition |
| --- | --- | --- | --- |
| L1 | before | Confirm the flag spelling with local `aws amplifygen3 var set help`. Generate 32 random bytes as base64url, then run `printf %s "$KEY" \| aws amplifygen3 var set SOVEREIGNTY_GUEST_HMAC_KEY --secret --scope ALL --env preview` (the value is read from standard input) | The variable is present as a sensitive `ALL`-scope variable in `preview` only; the value appears in no output, history or file |
| L2 | before | Deploy the reviewed harness from a clean `git archive` export | The deployment succeeds; `/api/infer` does not exist |
| L3 | hour H | Five sequential guest admissions (pseudonym P) | All `admitted` |
| L4 | hour H | Sixth guest admission, P (**AT-5**) | `rate_limited`; the guest-hour row for P stays at 5 |
| L5 | hour H | Seventh guest admission, P | `rate_limited`; **neither** counter changes, so the deployment-day count is unchanged |
| L6 | hour H | One authenticated admission, then a read-only `db query` of the counter rows before the hour ends | `admitted`; only the `deployment_day` row increments; no new `guest_hour` row. P's hour-H row has `window_start` = start of H and `expires_at` = start of H+1 |
| L7 | hour H+1 | After the database clock rolls into the next UTC hour, 20 concurrent guest admissions with the same P | Exactly 5 `admitted` and 15 `rate_limited`; a new `guest_hour` row for H+1 at 5 (hour rollover); P's expired hour-H row is gone, removed by the opportunistic cleanup (at most 50 rows per call) |
| L8 | H+1 or later | Compare `window_start` and `expires_at` with database `now()` | Windows follow the database UTC clock, not the app clock |
| L9 | hour H+2 | Sequential authenticated admissions until the deployment-day count is about 95 | Every call `admitted`; only `deployment_day` increments; P's expired H+1 row is removed by the cleanup |
| L10 | hour H+2 | A concurrent mix of at most 3 guest admissions (P, with a fresh hour budget) and about 10 authenticated admissions | The `deployment_day` count never exceeds 100; the excess calls are `rate_limited` |
| L11 | hour H+2 | With the day at 100 and P still under 5 this hour, one more guest admission | `rate_limited` (`deployment_limit`); P's H+2 `guest_hour` row is unchanged |
| L12 | day boundary | Only if an approved window crosses 00:00 UTC: one admission before and one after | A new `deployment_day` row starts. **If midnight cannot be observed in the approved window, this evidence stays open.** The database clock and rows are never changed to simulate it |
| L13 | any | Measure relay connect plus function latency (p50 and p95, cold and warm); confirm each client closes | Within Amplify request limits; no leaked sessions, to the extent observable |
| L14 | any | Timeout validation (the open question below): only with explicit authorization, through a temporary read-only probe outside permanent code | `statement_timeout=3000` is enforced through the relay; the query timeout fires; the connection closes afterwards |
| L15 | after | Read `usage_counters` through a read-only `db query` | `actor_key` is 32 bytes and never the raw address; `deployment_day` uses the sentinel; there is no content column |
| L16 | after | Search the repository, the browser bundle, the **build logs** and the runtime logs for the exact test key value | Absent everywhere |
| L17 | after | Unset the harness variables, redeploy approved `main`, retire the harness deployment | The harness route is 404 |

**Alternative, when a second independent approved network is available:** use pseudonym P from network 1 for the sequential L3–L5 (AT-5), and pseudonym Q from network 2 for the L7 concurrency. Then L7 can run in hour H. All other rules stay the same.

**Restore:**
- Counter rows written by the test are left to expire, and they are cleaned up by later admissions.
- No counter row is deleted by hand unless the Product Owner separately approves it.
- `SOVEREIGNTY_GUEST_HMAC_KEY` stays set only if the Product Owner keeps it for Task 7.3; otherwise it is unset.
- L9–L11 use up the preview deployment-day budget for that UTC day.

**Completion rule:** Task 7.2 completes when L1–L11 and L13–L17 pass for IPv4. Live IPv6 evidence is not required (see the IPv6 decision). L12 may stay open if midnight is not observed, but that must be recorded as open, not inferred. L14 must pass or be explicitly accepted by the Product Owner.

## Decisions (2026-12-30)

1. **Variable scope:** `ALL` (build and runtime), stored with `--secret`, set only in `preview` for the live gate. Production later gets an independent value. Build exposure is accepted under TB-6A with the controls above. `BACKEND` is not used.
2. **Connector reuse:** the permanent Task 8 route uses the Task 7.3 singleton composition, which builds the dependencies once per server instance (at module scope or through one lazy module-level singleton). The adapter and its `db-js` connector are reused, and each admission opens and closes one `pg.Client`. Task 7.3 guards must fail on per-request rebuilding.
3. **IPv6:** bracketed parsing only. IPv6 is a documented compatibility limitation and does not block Task 7.2. Any change requires an observed format and a reviewed parser update.
4. **Concurrency sequence:** AT-5 runs in hour H and same-key concurrency in hour H+1, after database clock rollover, or with a second approved network. There is no manual reset, no key rotation and no test bypass.

## Open question (resolved 2026-12-30)

Resolved by the live `timeout_probe` in Window H: the relay enforces `statement_timeout=3000` (`statement_timeout` result after 3,209 ms), and the connection closed afterwards. See [`preview-usage-admission.md`](preview-usage-admission.md). The original question follows.


1. **Relay timeouts:** `statement_timeout=3000` (and `application_name`) are sent as connection parameters through the `db-js` relay. The Task 6.3 diagnostic connected with them, but the following is **not proven**: that the statement timeout is enforced, how the 4-second `query_timeout` behaves, and that the connection closes after a timeout. Validation is L14. Permanent application code gets no deliberately slow or destructive SQL. Any probe is temporary, read-only and explicitly authorized.
