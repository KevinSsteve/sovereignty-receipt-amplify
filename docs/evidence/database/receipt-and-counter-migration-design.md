# Receipt and usage-counter migration design (Task 4.2)

**Status:** this document records the design as reviewed before application. The migration was later applied in `preview` and **Task 4.2 is complete**; see [`preview-migration-apply.md`](preview-migration-apply.md). At the time of writing it had **not** been applied, and nothing was deployed. Task 4.3 has not started. Production is untouched.

File: `migrations/20261230120000_create_receipts_and_usage_counters.sql`

## Official migration format

Source: the installed `aws-amplify` v3 skill (backend migration, grants/RLS, Postgres, Data API and server-SDK references).

- **Location and naming:** files live in `migrations/` and are named `<14-digit UTC timestamp>_<description>.sql`. Any other `*.sql` name there fails with `naming_error`.
- **What gets applied:** files are applied in file-name order, each file in **one transaction**, and there are no down migrations.
- **Records:** each applied file is recorded by name and SHA-256 checksum in `amplify.migrations`. An applied file must never be edited.
- **Commands:** `local migration create --description ...` writes an empty file in that format. It needs no container, but this file was written by hand in the same format so that no Amplify command ran. A cloud `deploy` applies pending files; there is no cloud `migration apply`.
- **No `COMMIT`:** a `COMMIT` inside a file breaks the one-transaction rule, so the file has none.

## Objects created

| Object | Kind | Notes |
|---|---|---|
| `private` | schema | Not served by the Data API (it serves only `public`). Usage revoked from `public`, `anon`, `authenticated` |
| `public.receipts` | table | The approved columns only |
| `receipts_pkey` | primary key | `(receipt_id)`. No default: server code supplies the ID that is inside the signed payload |
| `receipts_owner_sequence_key` | unique | `(owner_id, sequence)` |
| `receipts_owner_receipt_idx` | index | `(owner_id, receipt_id)` |
| checks | constraints | `sequence > 0`; sequence 1 has a null predecessor and later sequences a non-empty one; `owner_id`, `canonical_payload`, `payload_hash`, `signature_der` and `key_id` are non-empty |
| `private.receipts_reject_mutation()` | trigger function | `SECURITY INVOKER`, `search_path = ''`, raises `SRA01` "receipts are append-only" |
| `receipts_append_only_row` | trigger | `BEFORE UPDATE OR DELETE ... FOR EACH ROW` |
| `receipts_append_only_truncate` | trigger | `BEFORE TRUNCATE ... FOR EACH STATEMENT` |
| `receipts_select_own` | RLS policy | `FOR SELECT TO authenticated USING ((select auth.uid()) = owner_id)` |
| `public.usage_counters` | table | `scope`, `actor_key`, `window_start`, `count`, `expires_at` |
| `usage_counters_pkey` | primary key | `(scope, actor_key, window_start)` |
| `usage_counters_expires_idx` | index | `(expires_at)`, for bounded cleanup |
| checks | constraints | See "Counter constraints" |
| `private.admit_request(text, bytea)` | function | The only admission path |

**Index decision (approved, recorded in `design.md` 5.1):** the unique btree index on `(owner_id, sequence)` supports an owner filter and reverse sequence ordering, because PostgreSQL scans it backwards for `order by sequence desc`. A separate `(owner_id, sequence desc)` index is intentionally omitted. A later migration may add an index only if a real preview query plan shows a need.

**Not created:** no extension (no database UUID generation is needed, so no `pgcrypto`), no test rows, no users, no event or attempt table, no view, no `public` function.

## RLS and grants

| Object | `public` | `anon` | `authenticated` |
|---|---|---|---|
| `public.receipts` | revoked | revoked | `SELECT` only, filtered by the owner policy |
| `public.usage_counters` | revoked | revoked | revoked (RLS on, no policy) |
| schema `private` | revoked | revoked | revoked |
| both functions | `EXECUTE` revoked | revoked | revoked |

RLS is enabled explicitly on both tables (Amplify also enables it by default). No `USING (true)`, no RLS disable and no `SECURITY DEFINER` appears. There is no anonymous receipt lookup: `/verify` works on receipt JSON in the browser.

Explicit `revoke all` comes before the single grant, so the result does not depend on platform defaults. The migration does not name `service_role`: the approved server path does not use it (see below), so no grant to it is needed.

## Append-only mechanism

A row trigger rejects every `UPDATE` and `DELETE`, and a statement trigger rejects `TRUNCATE`. Triggers fire for every role in normal execution, including the server's `db-js` connection as the owner role `amplify_admin`. Only `INSERT` is possible. The error is the fixed SQLSTATE `SRA01` with no row data.

Consequences:

- Preview test rows cannot be deleted casually. Task 4.3 must use carefully designed synthetic fixtures, or tests that run in a transaction and roll back.
- A user deletion leaves that user's receipt rows in place. `owner_id` has no foreign key to `auth."user"`, deliberately: an `on delete cascade` would be blocked by the trigger, and a plain foreign key would block user deletion. Task 4.3's synthetic-user cleanup must account for this.
- The table owner can still disable a trigger with `ALTER TABLE`, which needs a migration or an admin session. The trigger stops application paths, not a schema change.
- A production deletion or compliance strategy is outside the hackathon receipt-ledger scope.

## Counter constraints

| Rule | Constraint |
|---|---|
| Allowed scopes | `scope in ('guest_hour', 'deployment_day')` |
| Actor key length | `octet_length(actor_key) = 32` (HMAC-SHA-256 output) |
| Deployment row | `deployment_day` rows use the fixed all-zero 32-byte sentinel; `guest_hour` rows may not use it |
| Count | `count > 0`; at most 5 for `guest_hour` and 100 for `deployment_day` (a second guard behind the function) |
| Windows | `guest_hour` starts on an exact UTC hour, `deployment_day` on an exact UTC day |
| Expiry | `expires_at > window_start`. The function sets it to the end of the window |

There is no raw IP, user ID, prompt or response column.

## Atomic admission design

`private.admit_request(p_request_kind, p_guest_key)` returns `'admitted'`, `'guest_limit'` or `'deployment_limit'`. Application code will map the two limit results to HTTP 429 later. An invalid argument raises `SRV01`.

**Arguments and fixed values:**

- `p_request_kind` is `'guest'` or `'authenticated'`; anything else is refused.
- A guest request requires a 32-byte key that is not the sentinel. An authenticated request requires `NULL`.
- The limits are constants (5 and 100). The scopes and windows come from the database clock (`now()`, truncated in UTC). None of them is taken from the caller, and no raw IP is accepted.

**Order of work:**

1. **Cleanup:** an opportunistic, bounded cleanup deletes at most 50 expired rows, using `FOR UPDATE SKIP LOCKED` so concurrent callers neither wait nor deadlock on it.
2. **Increments:** inside one `BEGIN ... EXCEPTION` block, which is a PL/pgSQL subtransaction:
   - **Guest request:** `INSERT ... ON CONFLICT (scope, actor_key, window_start) DO UPDATE SET count = count + 1 WHERE count < 5 RETURNING count`, then the same for the deployment row with `< 100`.
   - **Authenticated request:** the deployment row only.
3. **At a limit:** if an upsert returns no row, the function raises a private SQLSTATE (`SRG01` or `SRD01`). That rolls back every increment made in the block, so a guest admission consumes both counters or neither. The handler then returns the matching result.
4. **No refund:** a later downstream failure does not refund an admitted request, because nothing decrements.

**Lock order:** always the guest row first, then the shared deployment row. Authenticated calls lock only the deployment row, so no two callers can wait on each other in a cycle.

**Concurrency assumption (not yet proven):** under PostgreSQL's default `READ COMMITTED`, `ON CONFLICT DO UPDATE` locks the conflicting row and re-evaluates `WHERE count < limit` against its latest committed version. Concurrent callers therefore serialize on the row, and neither cap can be exceeded. The check constraints are a second guard. This is a reasoned assumption from PostgreSQL semantics, **not** evidence. It needs concurrent tests against the deployed database.

**Excluded mechanisms:**

- **Advisory locks:** the approved design excludes them. They add a second locking protocol outside the rows they protect, and they need careful key management.
- **Event ledger:** one row per attempt grows without bound and stores more than the design needs. The fixed-window counters cap growth at one row per guest-hour and one per day.

## Server database path and exposure decision (approved)

The Product Owner selected the official Amplify PostgreSQL relay, `@aws-amplifygen3/db-js`, for future server-only writes and admission. The full architecture and the controls on the privileged path are in `design.md` section 5.4.

- **Selected path:** `db-js` connects deployed server code to Postgres through the branch relay with the environment execution identity. It reaches PostgreSQL as `amplify_admin`, which owns the migrated objects. The server will use it to:
  - read the owner's latest sequence and payload hash;
  - insert complete signed receipts;
  - retry chain conflicts;
  - call `private.admit_request`.
- **Dependency not added yet:** the dependency is **not** added by this PR. The package version, connection lifecycle and server integration belong to the later server-path task.
- **The only approved admission path:** `private.admit_request` is the only approved application path for counter changes. It is **not** technically unbypassable: `amplify_admin` owns the table, and `service_role` has platform-default write grants on it.
- **Platform defaults found after application:** those `service_role` and `amplify_reader` grants were discovered only after the migration was applied. They are accepted as part of the managed-platform trust boundary, and **no corrective migration will revoke them** (decision recorded in `design.md` 5.4 and `preview-migration-apply.md`).
- **The function stays private:** `private.admit_request` remains in `private`, `SECURITY INVOKER`, with `EXECUTE` revoked from `public`, `anon` and `authenticated`. No public RPC, no `SECURITY DEFINER` wrapper and no grant to `service_role` is needed or created. The owner role executes it directly.
- **Browser reads:** the Data API remains the browser read path for `receipts` only, as `authenticated` under the owner RLS policy.
- **Accepted trust boundary:** `amplify_admin` bypasses RLS. That broad boundary is accepted only together with the narrow server-module controls in `design.md` 5.4: server-only imports, typed operations, parameterized queries, no DDL or trigger/RLS changes, no receipt update, delete or truncate, bounded timeouts, a conservative pool, and content-free errors.
- **Testing:** the server path must be tested after the migration is applied (see below).

## Test plan for a real preview database (Task 4.2 and 4.3)

| Area | What to test |
|---|---|
| Migration | `deploy` to `preview` applies the file, `migration list` shows it `applied`, and schema inspection shows only the approved columns and no prompt or response field |
| Lint | `aws amplifygen3 db lint --env preview --schema public,private --fail-on error` passes |
| Constraints | Each check rejects a bad row (sequence 0, a predecessor rule breach, empty fields, a bad scope, a wrong key length, an off-boundary window) |
| Append-only | `UPDATE`, `DELETE` and `TRUNCATE` fail with `SRA01` for the server path, inside a transaction that rolls back |
| RLS through the Data API | User A sees only A's rows. User B cannot read A's row by ID. `anon` gets `42501`. `authenticated` cannot insert, update or delete. `usage_counters` is unreachable for both roles. `/rest/rpc/admit_request` is not served |
| Admission | Five guest admissions pass and the sixth returns `guest_limit`. At deployment count 100, guest and authenticated calls return `deployment_limit`, and the guest row is unchanged |
| Concurrency | Parallel calls (for example 50 concurrent guest calls with one key, and mixed calls near 100) never exceed either cap, and no deadlock is reported |
| Window rollover | Behavior at an hour or day boundary, and cleanup of expired rows |


### Server path (later server-path task, after the migration is applied)

1. Install and exactly pin the official `@aws-amplifygen3/db-js`, with lifecycle scripts disabled. Review its licence and its `npm audit` result.
2. Confirm it is imported only by server-only modules, and that the browser bundles contain no database connector.
3. Connect through the documented branch relay from a preview deployment under `SCOPED` mode. Confirm the effective database role without printing credentials.
4. Call `private.admit_request` and check the guest, authenticated and limit results.
5. Insert a synthetic receipt through the server path. Prove the append-only triggers reject `UPDATE`, `DELETE` and `TRUNCATE`.
6. Prove there is no arbitrary-SQL endpoint, and that `/rest/rpc` does not serve the private function.
7. Measure connection acquisition and query latency.
8. Test bounded concurrency and pool behavior, and confirm every connection is closed or safely reused.

Fixtures must be synthetic and must account for the append-only rule: receipt rows written during testing stay in preview.

## Expected commands (not executed)

```bash
# Apply: the next authorized preview deployment applies pending migrations.
aws amplifygen3 deploy --app sovereignty-receipt --env preview
aws amplifygen3 migration list --app sovereignty-receipt --env preview

# Lint, including the private schema.
aws amplifygen3 db lint --app sovereignty-receipt --env preview --schema public,private --fail-on error
```

`db lint` and `local migration apply` need a container runtime or a local `psql` 16+, and none is available in this session. **No migration was applied, and no lint was run.**

## Optional read-only capability probe: not run

The probe (PostgreSQL major version, current role, whether `service_role` and `amplify_admin` exist, whether `private` exists, schema-creation privilege) was skipped. `aws amplifygen3 db query` runs `psql`, either in a local container or from a local `psql`. This session has neither, and installing one is out of scope. The decision does not depend on the probe: it follows the current Amplify documentation.

## Static tests

`tests/migrations.test.mjs` (14 tests, part of `npm test`) checks:

- the migration file name;
- the columns and types, and that no content or identity columns exist;
- the constraints, the index, and that both tables enable RLS;
- the single owner policy and the single grant, plus the revokes;
- the append-only triggers;
- the fixed limits, scopes, lock order and subtransaction in the admission function;
- `search_path` and schema qualification;
- that there are no advisory locks, event tables, `DROP`, `TRUNCATE`, extensions, `SECURITY DEFINER` or secret patterns.

A mutation check confirmed that each of these changes fails a test:

- a granted `INSERT`;
- `SECURITY DEFINER`;
- a changed limit;
- a disabled RLS;
- a removed `DELETE` trigger;
- an advisory lock.

Static tests read the SQL text. **They do not prove PostgreSQL behavior.**
