# Preview migration application (Task 4.2)

**Result: the migration applied successfully in `preview`, and the schema matches the approved model. Task 4.2 is complete.** Amplify's platform default privileges gave two platform roles grants the migration did not write. The Product Owner reviewed them and accepted them as an Amplify-managed platform trust boundary (see "Platform default grants"). Production is untouched.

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

The platform recorded the migration with `destructive = true`, although it dropped no object, deleted no row, rewrote no table and requested no destructive confirmation. The likely cause is conservative keyword classification of the `REVOKE` statements or the `BEFORE TRUNCATE` trigger. That cause is **not proven**.

**Operational rule:** any future deploy that requests `--allow-destroy` or a destructive confirmation stops for separate Product Owner approval. Safety is never inferred because this earlier additive migration carried the same flag. No workaround for the flag is used.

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

## Platform default grants (reviewed and accepted)

The migration grants only `SELECT` on `receipts` to `authenticated`. The catalog also shows these grants, created by **Amplify platform default privileges** (`pg_default_acl` for `amplify_admin` in `public`), not by the migration:

| Role | Bypasses RLS | `receipts` | `usage_counters` |
|---|---|---|---|
| `service_role` | yes | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE` | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE` |
| `amplify_reader` | yes | `SELECT` | `SELECT` |

Observed facts:

- **Private schema:** neither role can use `private` or execute `private.admit_request`.
- **Browser access:** neither role is available to browser callers. `anon` and `authenticated` keep exactly the approved grants and RLS.
- **Receipts:** the append-only triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on `receipts` for every non-superuser, `service_role` included. `service_role` can still insert receipts.
- **Counters and reads:** `service_role` can technically write `usage_counters` outside the admission function, and `amplify_reader` can technically read both tables.

**Decision:** the Product Owner accepted these privileges as an Amplify-managed platform trust boundary. **No corrective migration is planned.** Revocation was rejected because:

- the grants come from platform defaults;
- `service_role` is the documented SigV4 server role;
- Amplify-managed inspection or operation may need `amplify_reader`;
- revoking could break supported platform behavior;
- the approved `db-js` path already uses the more privileged `amplify_admin`;
- database-admin roles are part of the trusted server and platform boundary.

Consequences, recorded in `design.md` section 5.4:

- **What RLS protects.** RLS isolates `anon` and `authenticated` users only. It is not a boundary for `service_role`, `amplify_reader` or `amplify_admin`.
- **Counters.** `private.admit_request` is the only approved application counter path. It cannot technically stop the privileged roles.
- **Privileged-role behavior** is constrained at the application-code boundary, and tested there:
  - server-only credentials;
  - no signed Data API writes to these tables;
  - one typed admission operation;
  - tests that fail on a second write path.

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

- **Task 4.2:** complete. The migration applied, the checksum matches, the backend is `READY`, `db lint` passed, the schema matched with zero rows and no prompt/response columns, and the triggers, RLS, policies and private functions are as designed. The platform-default grants were reviewed and accepted, and production is untouched. Local application was not possible (no container runtime), so preview application is the evidence.
- **Task 4.3 and behavioral tests:** not started. They include:
  - RLS as User A, User B and `anon`;
  - append-only trigger behavior on real rows;
  - inserts through the `db-js` server path;
  - executing `private.admit_request`;
  - concurrency;
  - window rollover;
  - checks that the application has no second write path to either table.

## AWS write command executed

- `aws amplifygen3 deploy --app sovereignty-receipt --env preview --no-wait`: created deployment `m997gvv4w3`, which applied the migration.

Everything else was read-only: `app get`, `env get`, `branch list`, `var list`, `integration list`, `migration list`, `deployment get`, `backend user list`, `db lint`, `db query` (read-only transactions), and anonymous Data API `GET` requests.
