# Preview migration application (Task 4.2)

**Result: the migration applied successfully in `preview`, and the schema matches the approved model. Task 4.2 remains incomplete** because of one unreviewed finding: Amplify's platform default privileges gave two platform roles grants on the new tables that the migration did not write (see "Blocker"). Everything else on the Task 4.2 checklist passed. Production is untouched.

No database URL, backend URL, publishable key, endpoint, branch or role ARN, account ID, connection string, password, token or raw private response is recorded.

## Deployment and application

| Item | Value |
|---|---|
| Date (UTC) | 2026-12-30 |
| Source commit | `bc0ba1a260f9545bbe48be4a94e1452198089cfb` (`main` after squash-merging PR #9; clean tree) |
| Command | `aws amplifygen3 deploy --app sovereignty-receipt --env preview --no-wait` |
| Deployment | `m997gvv4w3`, `SUCCEEDED`, active |
| Backend branch | `preview` / `source-upload` |
| Backend status | `READY` |
| Permission mode | `SCOPED` |
| Migration step | `SUCCEEDED`. Applied: `20261230120000_create_receipts_and_usage_counters`. Skipped: none |
| `migration list` | 1 applied, 0 pending |
| Recorded checksum | `63438ed3e7c1cd12eadef3694fb84491f8312c541c044a65177ff1541adba83e`, identical to the merged file's SHA-256 |
| Other migrations | None. `amplify.migrations` holds only this file |

The file applied in one transaction and is now **immutable**: it must never be edited. Any change goes in a new migration.

The platform recorded the migration with `destructive = true`. The file has no `DROP`, no table rewrite and no row deletion, so this most likely comes from its keywords: the `BEFORE TRUNCATE` trigger and the `REVOKE` statements. The deploy asked for no confirmation.

## Isolated PostgreSQL client

`db lint` and `db query` need Docker or a named `psql` 16+. Neither existed, so an isolated **client-only** install was made under `/projects/sandbox/.tools/postgresql-client/`, outside the repository:

- **Packages:** `postgresql17-17.12-1.amzn2023.0.1.x86_64` and `postgresql17-private-libs-17.12-1.amzn2023.0.1.x86_64`, from the official Amazon Linux 2023 core repository (`cdn.amazonlinux.com`), located with `dnf repoquery`.
- **Provenance:** both RPMs passed `rpm -K` (V4 RSA/SHA512 header signature, and header and payload SHA-256 digests). The check used a private rpm database holding only the system's `RPM-GPG-KEY-amazon-linux-2023` key (key ID `d832c631`, Amazon Linux).
- **Install method:** extracted with `rpm2archive` and `tar`, with no `sudo` and no system package change. A wrapper sets the library path for the command only.
- **Result:** `psql (PostgreSQL) 17.12`. No PostgreSQL server binary was extracted, no cluster was initialized, no port was opened and no server process runs. There is no system `psql`, and no system package was replaced.
- **Use:** passed to the CLI per command with `AWS_AMPLIFY_PSQL_BIN`.

## Lint

```bash
AWS_AMPLIFY_PSQL_BIN=<isolated psql> aws amplifygen3 db lint --app sovereignty-receipt --env preview --schema public,private --fail-on error
```

**Exit status: 0.** Errors: 0.

Warnings: 1. `no_api_grant` on `public.usage_counters` ("neither anon nor authenticated has a privilege on it"). **Reviewed and intended:** browser roles must not reach the counter table.

The CLI also noted that `plpgsql_check` is not installed, so the plpgsql function bodies were **not** linted. The catalog and security checks still ran: RLS state, policies on tables, missing grants, views that bypass RLS, mutable `search_path`, always-true write policies and slow policy patterns.

## Read-only schema inspection

Every query ran with `db query` inside `BEGIN TRANSACTION READ ONLY ... ROLLBACK`, as the platform admin role, against PostgreSQL 17. No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` or function call was executed.

### `public.receipts`

| Check | Result |
|---|---|
| Columns | Exactly `receipt_id uuid`, `owner_id text`, `sequence bigint`, `previous_receipt_hash text` (nullable), `canonical_payload text`, `payload_hash text`, `signature_der text`, `key_id text`, `created_at timestamptz default now()` |
| Nullability | Every column except `previous_receipt_hash` is `NOT NULL` |
| `receipt_id` default | None (no database-generated ID) |
| Constraints | `receipts_pkey PRIMARY KEY (receipt_id)`, `receipts_owner_sequence_key UNIQUE (owner_id, sequence)`, `sequence > 0`, the predecessor rule, and non-empty checks on `owner_id`, `canonical_payload`, `payload_hash`, `signature_der` and `key_id` |
| Indexes | `receipts_pkey`, `receipts_owner_sequence_key`, `receipts_owner_receipt_idx (owner_id, receipt_id)` |
| Content or identity columns | None (no prompt, response, email, IP, token, password or session column) |
| Rows | **0** |

### `public.usage_counters`

| Check | Result |
|---|---|
| Columns | Exactly `scope text`, `actor_key bytea`, `window_start timestamptz`, `count integer`, `expires_at timestamptz`, all `NOT NULL` |
| Constraints | `PRIMARY KEY (scope, actor_key, window_start)`; the scope allow-list; `octet_length(actor_key) = 32`; the sentinel rule; `count > 0`; the per-scope caps 5 and 100; the UTC hour and day boundary checks; `expires_at > window_start` |
| Indexes | `usage_counters_pkey`, `usage_counters_expires_idx (expires_at)` |
| Content or identity columns | None |
| Rows | **0** |

### `private` schema and functions

| Check | Result |
|---|---|
| Functions | `private.receipts_reject_mutation()` and `private.admit_request(p_request_kind text, p_guest_key bytea)` exist |
| Security | Both are `SECURITY INVOKER` (`prosecdef = false`) with `search_path=""` |
| Function ACL | Owner only (`amplify_admin`). No `PUBLIC` entry |
| Schema ACL | Owner only |
| `public` functions | None. No wrapper and no `SECURITY DEFINER` function |
| Execute and usage | `anon`, `authenticated`, `service_role`, `amplify_reader` and `authenticator` have no `private` usage and no `EXECUTE` on either function |

### Triggers, RLS, policies and grants

| Check | Result |
|---|---|
| Triggers | `receipts_append_only_row` (BEFORE UPDATE OR DELETE, per row) and `receipts_append_only_truncate` (BEFORE TRUNCATE, per statement), both enabled, both calling `private.receipts_reject_mutation()` |
| RLS | Enabled on `receipts` and `usage_counters` |
| Policies | Exactly one: `receipts_select_own`, permissive, `SELECT`, `TO authenticated`, `USING ((select auth.uid()) = owner_id)` |
| `authenticated` | `SELECT` on `receipts` only; nothing on `usage_counters` |
| `anon` | No grants |
| `PUBLIC` | No table grants, no function or schema privilege |
| Other objects | `public` has 2 tables, 0 views, 0 materialized views, 0 sequences. Extensions: only `plpgsql`. Schemas: `amplify`, `auth`, `extensions`, `private`, `public` |

## Blocker: platform default grants (needs Product Owner review)

The migration grants only `SELECT` on `receipts` to `authenticated`. The catalog nevertheless shows these extra grants, created by **platform default privileges**. `pg_default_acl` shows `amplify_admin`'s defaults for new tables in `public`, which this migration did not set:

| Role | Bypasses RLS | `receipts` | `usage_counters` |
|---|---|---|---|
| `service_role` | yes | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE` | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE` |
| `amplify_reader` | yes | `SELECT` | `SELECT` |

Neither role is a browser role. Neither can use `private` or execute the admission function. The append-only triggers still reject `UPDATE`, `DELETE` and `TRUNCATE` for `service_role`, because triggers fire for every non-superuser. However:

- **Counter writes outside admission:** `service_role` (a SigV4 call from an identity with `amplifygen3:Connect`, which deployed code holds in `SCOPED` mode) can write `usage_counters` directly through the Data API, outside `private.admit_request`.
- **A second receipt write path:** `service_role` can `INSERT` into `receipts` through the Data API, besides the approved `db-js` path.
- **Read access:** `amplify_reader` can read both tables.

These grants were not in the approved design, and Part 9 requires "no additional policy or grant". Task 4.2 therefore stays open. Possible decisions:

1. **Accept** these platform defaults as a documented platform trust boundary, the same treatment as AWS-managed `client_ip` logging. `service_role` is reachable only from the owning AWS account.
2. **Revoke them** with a new, additive corrective migration: `revoke ... on public.receipts, public.usage_counters from service_role, amplify_reader`. Before deploying it, check whether Amplify tooling (console data browser, `db query` read paths) depends on `amplify_reader`.

The applied migration must not be edited in either case.

## Data API surface (anonymous, read-only GET requests)

| Check | Result |
|---|---|
| OpenAPI description as `anon` | No table, view or function exposed (only `/`) |
| `GET /rest/receipts` as `anon` | 401 `42501` |
| `GET /rest/usage_counters` as `anon` | 401 `42501` |
| `/rest/rpc/admit_request` | 404 `PGRST202` (not served) |
| `/rest/rpc/receipts_reject_mutation` | 404 `PGRST202` |
| `Accept-Profile: private` | 406 `PGRST106` (schema not served) |
| Public receipt lookup | None exists |

The authenticated view of `receipts` was not checked through the Data API, because no synthetic user was authorized in this phase. The catalog shows `authenticated` has `SELECT` on exactly the approved columns, filtered by the owner policy.

## Public regression

`/`, `/signin`, `/receipts` and `/verify` return 200. `/api/health` returns exactly `{"status":"ok"}`. `/signin` renders the sign-in and sign-up forms, so Auth is configured. Backend `READY`. Preview remains public. `backend user list` shows 0 users.

## Production

No active deployment, no backend branch, no variables, no integrations. Nothing was deployed to or applied in production.

## Status and remaining work

- **Task 4.2:** incomplete, pending the platform-grant decision above. All other Task 4.2 checks passed.
- **Task 4.3 and behavioral tests:** not started. They include:
  - RLS as User A, User B and `anon`;
  - append-only trigger behavior on real rows;
  - inserts through the `db-js` server path;
  - executing `private.admit_request`;
  - concurrency;
  - window rollover.

## AWS write command executed

- `aws amplifygen3 deploy --app sovereignty-receipt --env preview --no-wait`: created deployment `m997gvv4w3`, which applied the migration.

Everything else was read-only: `app get`, `env get`, `branch list`, `var list`, `integration list`, `migration list`, `deployment get`, `backend user list`, `db lint`, `db query` (read-only transactions), and anonymous Data API `GET` requests.
