# Usage admission: local server code and live test plan (Task 7.2)

- **Date:** 2026-12-30.
- **Status: Task 7.2 is NOT complete.** The permanent server code is implemented and passes local tests with mocked drivers. **No live database execution has happened.** `private.admit_request` has never been called by this code, no counter row was written, and `SOVEREIGNTY_GUEST_HMAC_KEY` is not set anywhere. Task 7.2 stays incomplete until the live preview matrix below passes.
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

**IPv6 limitation:** live IPv6 `CloudFront-Viewer-Address` values were never observed. Only the reviewed bracketed form is parsed. If CloudFront sends another form, those guests fail closed (`invalid_guest_source`, HTTP 503) until live evidence justifies a change. Parsing was not broadened by guesswork.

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
- **Precedent:** the same connection-option shape worked against the preview relay in the Task 6.3 diagnostic (`docs/evidence/security/preview-runtime-policy.md`).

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

**`tests/usage-admission-guards.test.mjs` (11 source guards).** Each fails if:
- client or `app/` code imports `lib/server/`, `db-js`, `pg` or `ipaddr.js`;
- any SQL other than the one statement appears;
- more than one `.query(` call exists, or the call is not parameterized;
- `usage_counters` or receipts are accessed directly, or a Data API or `service_role` client appears;
- server modules log or read headers, or the prompt, a user ID or `process.env` appears in them;
- the address flows anywhere but the parser, or the port reaches the HMAC;
- the key gets a default, `NEXT_PUBLIC_` appears, or the key is read outside `lib/server/`;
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
- a reviewed preview-only harness exists on a separate branch that is never merged, gated like the Task 6.3 diagnostic (token and absolute expiry). It calls only `createUsageAdmissionAdapter(...).admit(...)` and returns the fixed result string. It has no inference and no prompt.

| # | Step | Pass condition |
| --- | --- | --- |
| L1 | Generate 32 random bytes as base64url. `printf %s "$KEY" \| aws amplifygen3 var set SOVEREIGNTY_GUEST_HMAC_KEY --secret --env preview` (the value is read from standard input) | Variable present as a secret in preview only; the value appears in no output, history or file |
| L2 | Deploy the reviewed harness from a clean `git archive` export | Deployment succeeds; `/api/infer` does not exist |
| L3 | Five guest admissions from one client | All `admitted` |
| L4 | Sixth guest admission in the same UTC hour (**AT-5**) | `rate_limited`, and the guest-hour row count stays 5 |
| L5 | One authenticated admission | `admitted`; only the `deployment_day` row increments; no new `guest_hour` row |
| L6 | 20 concurrent guest admissions with one pseudonym (fresh hour) | Exactly 5 `admitted`; the guest-hour count is 5 |
| L7 | Mixed concurrent guest and authenticated admissions near the daily limit (for example from 95) | The `deployment_day` count never exceeds 100; excess calls are `rate_limited` |
| L8 | A guest rejected by `guest_limit` | Neither counter changes (the deployment-day count is unchanged) |
| L9 | A guest rejected by `deployment_limit` | That guest's `guest_hour` row is unchanged |
| L10 | Compare `window_start` and `expires_at` with database `now()` | Windows follow the database UTC clock, not the app clock |
| L11 | Calls on both sides of an hour boundary (and a day boundary, if scheduled) | A new window row starts; the old row expires |
| L12 | After expiry, one admission | Expired rows are removed opportunistically (at most 50 per call) |
| L13 | Measure relay connect plus function latency (p50 and p95, cold and warm); check the client closes | Within Amplify request limits; no leaked sessions (to the extent observable) |
| L14 | Read `usage_counters` through read-only `db query` | `actor_key` is 32 bytes and never the raw address; `deployment_day` uses the sentinel; there is no content column |
| L15 | Search the repository, the browser bundle, runtime logs and build logs for the key value | Absent everywhere |
| L16 | Unset the harness variables, redeploy approved `main`, retire the harness deployment | The harness route is 404 |

**Restore:**
- Counter rows written by the test are left to expire, and they are cleaned up by later admissions.
- No counter row is deleted by hand unless the Product Owner separately approves it.
- `SOVEREIGNTY_GUEST_HMAC_KEY` stays set only if the Product Owner keeps it for Task 7.3; otherwise it is unset.
- L7 uses up the preview deployment-day budget for that UTC day.

## Open questions

1. **Variable scope:** new Amplify variables default to scope `ALL`, so the build would also see `SOVEREIGNTY_GUEST_HMAC_KEY`. Should L1 restrict it to runtime if the CLI supports that?
2. **Connector reuse:** `createPreInvocationDeps` builds a new adapter, and therefore a new `db-js` connector, each time it is called. Task 7.3 should create it once per server instance so that one relay token is reused. Per-request creation would mint a token per request.
3. **Relay startup parameters:** `statement_timeout` and `application_name` are sent as connection parameters. The Task 6.3 diagnostic used them successfully, but the live run should confirm that a slow function is actually cut off at 3 s.
4. **IPv6 format:** the bracketed form is unverified live. If no IPv6 client is available for L3, IPv6 guests remain fail-closed.
