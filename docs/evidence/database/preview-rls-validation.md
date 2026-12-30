# Preview RLS and append-only validation (Task 4.3)

**Result: Task 4.3 is complete. AT-2 and AT-3 pass.** Every RLS result below comes from real Data API requests against the `preview` backend. Administrative SQL was used only to seed two fixtures and to test the append-only triggers; it is not RLS evidence. Production was not touched.

No synthetic email, password, user ID, receipt ID, payload, hash, signature, key ID, cookie, token, publishable key, backend URL, database endpoint, account ID, ARN or raw private response is recorded.

## Context

| Item | Value |
|---|---|
| Test date (UTC) | 2026-12-30 |
| Source | `main` `a54c46b9a4dfe3384e9f907af18cea51b109fc30` (after squash-merging PR #10) |
| Deployed migration commit | `bc0ba1a260f9545bbe48be4a94e1452198089cfb`, deployment `m997gvv4w3` |
| Migration | `20261230120000_create_receipts_and_usage_counters`, checksum `63438ed3e7c1cd12eadef3694fb84491f8312c541c044a65177ff1541adba83e` (unchanged before and after) |
| Backend | `READY`, `SCOPED` |
| Client tools | Isolated AWS CLI 2.44.10. Isolated `psql` 17.12 client (AL2023 RPM) for `db query` and `db lint` |

## Row and user counts

| When | `receipts` | `usage_counters` | Auth users | Enabled `receipts` triggers |
|---|---|---|---|---|
| Before testing | 0 | 0 | 0 | 2 |
| After the fixture transaction | 2 | 0 | 2 | 2 |
| After the Data API tests | 2 | 0 | 2 | 2 |
| After the trigger tests | 2 | 0 | 2 | 2 |
| After user cleanup (final) | **2** | **0** | **0** | 2 |

## Synthetic users and fixtures

- **Users:** exactly two verified users, User A and User B, were created with `backend user create --email-verified`. Their unique `@example.com` addresses and random passwords lived in process memory only, and passwords went on standard input. Each user's authoritative ID came from `backend user get`. The two IDs differ. No unverified user and no third user was created.
- **Fixtures:** exactly two content-free rows, one per user, each `sequence = 1` with a `NULL` predecessor. The canonical payload holds only these synthetic metadata keys: `fixture`, `key_id`, `non_production_test_evidence: true`, `previous_receipt_hash: null`, `receipt_id`, `schema: "test-fixture-v0"` and `sequence: 1`. Keys are sorted with compact separators.
  - `payload_hash` is the base64url SHA-256 of the exact payload bytes.
  - `signature_der` is a base64url DER ECDSA P-256 signature made by an **ephemeral local test key**, generated, used and discarded inside one Node process and never written to disk.
  - `key_id` is `test-fixture-` plus the SHA-256 of that ephemeral public key.
  - **This is not a KMS signature and not a valid production receipt.** No KMS or Bedrock call was made.
- **Content check:** the payload contains no prompt, response, answer, email, user or owner ID, IP, user agent, password, cookie, token, session or Bedrock data. It was checked before insertion.
- **One transaction:** both rows were inserted in **one explicit transaction** through the admin relay (`db query`). Before `COMMIT`, a `DO` block checked:
  - each stored `payload_hash` against SHA-256 of the stored payload;
  - each `receipt_id`, `sequence`, predecessor and `key_id` against the payload;
  - exactly 2 receipt rows and 0 counter rows.

  It would have raised `SRX01` and rolled back otherwise. It committed on the first attempt with no retry. A read-only check confirmed one row per owner, both with sequence 1.

## AT-2: owner reads (Data API, `authenticated`)

Each user signed in independently through `/auth/sign-in/email`, with separate cookie jars and separate JWTs from `/auth/token`. `/auth/get-session` returned the expected user for each session (in-memory comparison).

| Check | User A | User B |
|---|---|---|
| `GET /rest/receipts?select=*` | 200, exactly 1 row, the user's own | 200, exactly 1 row, the user's own |
| Returned columns | exactly the 9 approved columns | exactly the 9 approved columns |
| The other user's known `receipt_id` | 200, **0 rows** | 200, **0 rows** |
| Indistinguishable from a random unknown ID | yes (identical status and body) | yes |

The application UI shows no receipt or owner data yet; `/receipts` is still a placeholder.

## AT-3 and other write denials

| Caller | Attempt | Result |
|---|---|---|
| `anon` | `SELECT receipts` | 401 `42501` |
| `anon` | `SELECT usage_counters` | 401 `42501` |
| `anon` | `INSERT receipts` | 401 `42501`, no row |
| `anon` | `INSERT usage_counters` | 401 `42501`, no row |
| `anon` | `POST /rest/rpc/admit_request` | 404 `PGRST202` |
| `anon` | schema description | only `/`; no table, view or function exposed |
| `anon` | `Accept-Profile: private` | 406 `PGRST106` |
| User A | `INSERT receipts` | 403 `42501` |
| User A | `UPDATE` own receipt | 403 `42501` |
| User A | `DELETE` own receipt | 403 `42501` |
| User A | `SELECT usage_counters` | 403 `42501` |
| User A | `INSERT usage_counters` | 403 `42501` |
| User A | `POST /rest/rpc/admit_request` | 404 `PGRST202` |
| User A | `POST /rest/rpc/receipts_reject_mutation` | 404 `PGRST202` |
| User B | `INSERT receipts` | 403 `42501` |
| User B | `UPDATE` own receipt | 403 `42501` |
| User B | `DELETE` own receipt | 403 `42501` |

Every attempted insert body was also deliberately invalid: `sequence = 0`, empty fields, a bad scope and window. So even an unexpected grant could not have created a row, and the function arguments would have been rejected. The counts afterwards were unchanged: 2 receipts, 0 counters. `private.admit_request` was never executed.

## Append-only triggers (admin relay, expected denials)

Each statement ran in its own explicit transaction ending in `ROLLBACK`. No trigger was disabled, no table altered and no `CASCADE` used.

| Statement | Result |
|---|---|
| `UPDATE public.receipts` (no-op change on the two fixtures) | refused, SQLSTATE `SRA01` "receipts are append-only" |
| `DELETE FROM public.receipts` (the two fixtures) | refused, `SRA01` |
| `TRUNCATE public.receipts` | refused, `SRA01` |

No error contained payload or owner data. Afterwards, both receipt IDs, owners, sequences and hashes were identical to the post-insert snapshot. The counts stayed at 2 and 0, and both triggers stayed enabled.

## Lint and grants

`db lint --app sovereignty-receipt --env preview --schema public,private --fail-on error` exited **0** with 0 errors. It reported only the previously reviewed `no_api_grant` warning on `usage_counters`.

A read-only catalog check after testing showed:

- **Grants:** identical to the accepted set. `authenticated` has `SELECT` on `receipts`. The platform defaults for `service_role` and `amplify_reader` are unchanged, and `amplify_admin` is the owner.
- **Other objects:** 1 policy, 2 functions, 2 relations, 1 migration. No grant, policy or schema object was added.

The platform-default grants remain the accepted Amplify-managed trust boundary ([`preview-migration-apply.md`](preview-migration-apply.md)).

## User cleanup and the permanent orphan rows

- Both users were deleted with `backend user delete --email <synthetic> --yes`, and `backend user list` reports **0 users**.
- 35 seconds later, both old session cookies returned no session. Both old JWTs were refused by the Data API with 401 `invalid_credential`.
- Temporary scripts, SQL files, IDs, passwords, cookies, tokens and fixture material were removed, and no test process remains.
- **The two fixture receipts remain permanently in preview**, as authorized. Their `owner_id` values now refer to deleted synthetic users. The append-only triggers forbid deleting them, and nothing tried to. They contain no content and no real user data. Future preview checks must expect exactly these two rows as the baseline.

## Status

- **AT-2:** pass. Cross-user known-ID reads return 200 with zero rows and do not reveal whether the row exists.
- **AT-3:** pass. Unauthenticated writes are denied and create no row. Authenticated writes are also denied.
- **Task 4.3:** complete.
- **Production:** no active deployment, no backend branch. Untouched.

## Remaining work (later tasks)

- **Server path:** install and pin `@aws-amplifygen3/db-js`, keep it server-only, and test inserts through it and `private.admit_request` execution.
- **Admission correctness:** the 5-per-hour and 100-per-day caps under concurrency, window rollover and cleanup.
- **Write-path guard:** tests that fail on a second application write path to either table.
- **Real receipts:** KMS-signed receipts and their cryptographic verification (Task 5 and later).

## AWS and database writes executed

- `aws amplifygen3 backend user create --env preview --email <synthetic> --email-verified` (password on stdin): 2 users.
- `aws amplifygen3 db query --env preview --file <0600 temp file>`: **one** transaction inserting the 2 fixture rows (committed).
- `aws amplifygen3 db query --env preview`: three expected-denial transactions (`UPDATE`, `DELETE`, `TRUNCATE`), each refused with `SRA01` and rolled back.
- Data API write attempts: anonymous `INSERT` ×2 and `POST rpc`; User A `INSERT` ×2, `PATCH`, `DELETE` and `POST rpc` ×2; User B `INSERT`, `PATCH` and `DELETE`. All were denied.
- `aws amplifygen3 backend user delete --env preview --email <synthetic> --yes`: 2 users.

Everything else was read-only: `app get`, `env get`, `branch list`, `var list`, `integration list`, `migration list`, `deployment get`, `backend user get` and `list`, `db lint`, `db query` read-only transactions, and Data API `GET`s.
