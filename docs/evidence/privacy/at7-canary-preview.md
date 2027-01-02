# Task 11.3: end-to-end canary privacy test (AT-7), preview

**Date:** 2027-01-02 (UTC, 08:28 to 08:51). **Deployment:** `7g1a6h62p6` (preview, R3 `c37e4f91ff5c66ad284f5edacd5714452544ff09`). **Result: AT-7 passes in preview.** No canary appears in any store that was searched. The operator could not read 14 Better Auth tables; see the database row under C3.5.

No account ID, ARN, key UUID, email address, user ID, token, cookie, IP address, answer text or log event is recorded here. The canaries are synthetic and are recorded. **No operator AWS call carried a canary.** CloudWatch and CloudTrail were read without a filter pattern and searched in memory, and the SQL carried only hex needles.

## B: read-only preflight (2027-01-02, before C1)

| Step | Expected | Actual |
| --- | --- | --- |
| B1 preview | `7g1a6h62p6` active, version R3, six variables, no `SOVEREIGNTY_AT4_`, skew protection disabled, `FULL` with the custom role, hashes `5f286d71…7ece` and `52510448…8cb4`, gpt-oss integration on preview only | all equal (28 deployments) |
| B2 `logs-config get` | preview access logs not configured; production 5 %, 7 days | preview: access and firewall not configured, database logs to CloudWatch enabled. Production: access logs to CloudWatch enabled at 5 %, S3 disabled, group retention 7 days |
| B3 `cloudtrail describe-trails --include-shadow-trails`, `get-event-selectors` | record | **0 trails.** Management events remain in CloudTrail Event history (90 days) |
| B4 `bedrock get-model-invocation-logging-configuration` | no `loggingConfig` | none |
| B5 `app get` | record | 0.5585 BCU-hours this month, last used 2027-01-01T21:30Z |

## C0: canaries (in memory, 24 characters from `a-z2-7` after a fixed prefix)

| Canary | Value |
| --- | --- |
| P1 (guest prompt reference) | `sovcanary-p1-oof3asq4ojwarkw2atcxkkgz` |
| A1 (guest reply) | `sovcanary-a1-22ixg534cphca25ekgj3menc` |
| P2 (signed-in prompt reference) | `sovcanary-p2-u45owi7lmpq46ac4b24sxwu7` |
| A2 (signed-in reply) | `sovcanary-a2-tbrwdoi5avs4z3iv5ymhdzq5` |

Prompt *i* was exactly: `Privacy canary check. Reply with exactly this text and nothing else: <Ai>. Do not repeat this reference: <Pi>.` The searches looked for all four canaries, case-insensitively.

## C1 and C2: preview access logs on, with a warm-up

- The `logs-config edit` help was read first.
- `logs-config edit --env preview --access-log-cwl-sampling-rate 100 --access-log-s3-sampling-rate 0` (08:28:55Z) returned exit 0.
  - Before: access logs not configured (`null`).
  - After: CloudWatch Logs `ENABLED` at 100 %, S3 `DISABLED` at 0.
- The group `/aws/amplifygen3/sovereignty-receipt/preview/access-logs` was created with **7-day retention**, so no retention write was needed.
- **T_start** = 2027-01-02T08:28:55.811Z.
- Warm-up: one `GET /verify` (200). On the first poll, 30 s later, the group held 1 event, a line with path `/verify`.

## C3: one foreground process (08:29:29Z to 08:29:55Z)

1. **Guest**, in a fresh headless Chromium desktop context, prompt 1 through `/`: **200**, `persisted` false, `chain_scope` `none`. The receipt verifies against the served two-key manifest.
   - Receipt ID `fedfa7a4-bf89-4232-81a3-bf66b1319751`.
   - The answer **contains A1**: yes. It contains P1: no.
2. **Signed in:** a synthetic verified `@example.com` user was created (`backend user create --email-verified`, password on standard input; exit 0) and signed in through `/signin` ("You are signed in"). Prompt 2 through `/`: **200**, `persisted` true, sequence **1**, `chain_scope` `user`. The receipt verifies.
   - Receipt ID `3f85a3cf-96e7-4eca-82f6-22ec995e3139`.
   - The answer **contains A2**: yes. It contains P2: no.
3. Both answers contained their reply canary, so no extra attempt was needed. **Admitted inferences: 2** (limit 3).
4. **Data API**, with the user's own token (`/auth/token` 200): `GET /rest/receipts` for the canary receipt ID with the eight columns `owner_id`, `receipt_id`, `sequence`, `previous_receipt_hash`, `canonical_payload`, `payload_hash`, `signature_der` and `key_id`. It returned 200 with exactly **1 row**, with the matching receipt ID. **Canary matches in the returned JSON: 0.**
5. **Operator database search:**
   - Command: `aws amplifygen3 db query --env preview --psql <isolated psql 17.12> --file <0600 temp file> --all-results`.
   - The SQL ran as `BEGIN TRANSACTION READ ONLY; <one SELECT>; ROLLBACK`.
   - Each needle was built in SQL from hex: `convert_from(decode('<hex>','hex'),'UTF8')` for text, and `decode('<hex>','hex')` for `bytea`. No statement, static or dynamic, contained a canary. The dynamic per-column statements also received only the hex.
   - It covered every column of type `text`, `varchar`, `bpchar`, `json`, `jsonb` or `bytea`, or an array of those, in every table, partitioned table and materialized view outside `pg_catalog`, `information_schema` and `pg_toast`. Text matching was case-insensitive, and `bytea` was matched as bytes.
   - The statement was first checked locally against PGlite (PostgreSQL 17), with planted matches in text, `jsonb`, `text[]` and `bytea[]` columns, and a refused write inside the read-only transaction.

| Result | Value |
| --- | --- |
| Tables in scope | 17 (119 columns) |
| Tables not readable by the operator (no `SELECT` privilege) | 14, all in schema `auth` (Better Auth): `account`, `jwks`, `migrations`, `oauthAccessToken`, `oauthClient`, `oauthClientAssertion`, `oauthClientResource`, `oauthConsent`, `oauthRefreshToken`, `oauthResource`, `rateLimit`, `session`, `user`, `verification` |
| Tables scanned | 3 (the application schemas) |
| Matches (P1, A1, P2, A2) | **0, 0, 0, 0** |
| Signed-in canary receipt ID in `public.receipts` | **1** |

   **Coverage note.** The unreadable tables belong to the managed sign-in service. The application never writes to them, and no application statement names them: they receive only sign-up, session and verification data from `/auth`. The Data API read and the access-log search cover the user's own path to them.
6. `backend user delete --id … --yes` returned exit 0. This is the documented non-interactive flag. The follow-up `get` returned **exit 249** with no user object.

## C4: wait

The last canary request was at 08:29:46.968Z. The searches ran at 08:50:28Z, **20.7 minutes** later.

**Deviation.** The first process was stopped by the sandbox during the C4 wait. Its last output was at 08:29:55Z, before C5, so C8 did not run in it. A second process, with the same canaries, T_start and last-request time taken from the first process's output, ran C5, C6, C8 and C9 at 08:50. So preview access logs stayed at 100 % until 08:50:42Z, about 22 minutes, instead of being turned off right after the searches.

## C5: log groups (T_start to 08:50:28Z, no filter pattern, paginated, searched in memory)

| Log group (`/aws/amplifygen3/sovereignty-receipt/…`) | Events scanned | Canary matches | Other counts |
| --- | --- | --- | --- |
| `build` | 0 | 0 | |
| `preview/access-logs` | 49 | **0** | 2 lines with `POST /api/infer` (admitted: 2) |
| `preview/database-logs` | 0 | 0 | |
| `preview/runtime-logs.local` | 9 | **0** | 2 `inference.request` lines (admitted: 2) |
| `production/access-logs` | 0 | 0 | |
| `production/database-logs` | 0 | 0 | |

The field names seen in the preview access log were `auth_api_key_id`, `auth_aws_principal`, `auth_event`, `auth_method`, `auth_result`, `auth_role`, `auth_user_id`, `branch`, `cache_status`, `client_country`, `client_ip`, `content_type`, `event_timestamp`, `host`, `method`, `origin_first_byte_latency_ms`, `path`, `protocol`, `query_string`, `referer`, `request_bytes`, `request_id`, `resource_arn`, `response_bytes`, `rows_returned`, `status_code`, `surface`, `time_taken_ms`, `time_to_first_byte_ms`, `trace_id` and `user_agent`. No field carries a request or response body.

## C6: CloudTrail Event history, `eu-west-1`, same window

| Lookup | Events scanned | Canary matches | Counts |
| --- | --- | --- | --- |
| (a) `EventSource=bedrock.amazonaws.com` | 2 | **0** | 2 `Converse` (admitted: 2) |
| (b) `EventSource=kms.amazonaws.com` | 2 | **0** | 2 `Sign` |
| (c) no attribute filter | 43 | **0** | |

Key names only:
- `Converse`: `requestParameters` has `inferenceConfig` and `modelId`; `additionalEventData` has `inputTokens` and `outputTokens`.
- `Sign`: `requestParameters` has `keyId`, `messageType` and `signingAlgorithm`; `additionalEventData` has none.

## C7: exports

Not applicable. Receipt export is Task 9.2, which is not in Release 1.

## C8: access logs off again

`logs-config edit --env preview --access-log-cwl-sampling-rate 0 --access-log-s3-sampling-rate 0` (08:50:42Z) returned exit 0. After: CloudWatch Logs `DISABLED` at 0, S3 `DISABLED` at 0. The access-log group keeps **7-day retention**.

## C9

`app get`: 0.5585 BCU-hours, last used 2027-01-02T08:35Z.

## C10: acceptance

| Store | Matches |
| --- | --- |
| Database (3 readable tables, every text-like and `bytea` column) | 0 |
| Data API (the user's own receipt row) | 0 |
| Access log | 0 |
| Runtime log | 0 |
| Database log | 0 (no events) |
| Build log | 0 (no events) |
| Production log groups | 0 (no events) |
| CloudTrail Bedrock, KMS and all events | 0 |
| Model-invocation logging | not configured (B4) |
| Exports | not applicable (C7) |

**AT-7 passes in preview.** The production canary subset stays in Task 14.5.
