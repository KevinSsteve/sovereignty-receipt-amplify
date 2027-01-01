# Authenticated `POST /api/infer`: live preview acceptance (Task 8.2)

> **Later status (2026-12-31, fix validated):** the chain-order fix was deployed as `5d3hxlyexp` (`474a5d8035759fef35375624f7fb23d61f7201cf`) and validated live past sequence 10: one user's chain reached sequence 21. **Task 8.2 closes again.** Evidence: [`receipt-failure-and-latency-live.md`](receipt-failure-and-latency-live.md).

> **Later status (2026-12-31):** the Task 8.3 latency run found that a user's chain stops at 10 receipts, because the read-latest statement ordered by the text cast of the sequence. **Task 8.2 is reopened** until the fix is deployed and validated live. Defect record: [`receipt-chain-order-defect.md`](receipt-chain-order-defect.md). The passes below remain accurate for their scope: sequence 1 in the single run and sequences 1–3 in the concurrency run.

**Task 8.2 live acceptance passes.**

- **Date:** 2026-12-31.
- **Gates, each separately authorized:**
  1. a read-only live preflight;
  2. the deployment gate (two permanent variables and one deployment);
  3. one single live receipt run;
  4. one three-request live concurrency run.

  All four passed.
- **Task 8.2** passes and is marked complete with this evidence. **Task 8.3** stays open. Guest receipts remain Task 10.1.
- **The route is authenticated-only until Task 10.1.**
- **Production** is untouched.
- **Sanitization:** this document contains no prompt, answer, email, password, user or owner ID, receipt ID, request or provider ID, cookie, token, receipt, signature, salt, hash value of content, KMS ARN, account ID, key UUID, endpoint or raw response.

## Source and deployment

| Item | Value |
| --- | --- |
| Reviewed and deployed source | `3a0d4810470471d72e23e8293cfc607c91f50459` (`main`, the PR #41 squash commit) |
| Deployment | `t6plmizzol`, preview, backend branch `source-upload` |
| Status | `SUCCEEDED`; `ManualUploadSource` / `SOURCE_CODE`, from a manual clean export; routing 100% to `t6plmizzol` |
| Timestamps (UTC) | created 17:37:02.96; started 17:37:05.00; ended 17:37:57.58 |
| Steps | Migration `SUCCEEDED` (17:37:05.28 → 17:37:28.83); Build `SUCCEEDED` (17:37:30.40 → 17:37:49.32); Deploy `SUCCEEDED` (17:37:49.55 → 17:37:57.58) |
| Migrations | 0 applied; the existing `20261230120000_create_receipts_and_usage_counters` skipped |
| Deployment count | 21 (was 20); `t6plmizzol` is the only new and the only active deployment; `dmi0py8xdf` is inactive |

The deploy used the isolated AWS CLI 2.44.10 with `CI=true`, one attempt and no `--yes`, `--allow-install` or `--allow-destroy`. There was no prompt, promote, rollback or retry.

**Provenance.** The clean `git archive` export of `3a0d481…` was byte-identical to the commit tree (180 of 180 files). Before the deployment, the 764 local tests passed on that export. A manual Amplify deployment has no AWS-native Git SHA attestation, so provenance rests on the byte-identical clean export.

## Permanent runtime configuration (names, types and scopes only)

| Variable | Type | Scope | Source |
| --- | --- | --- | --- |
| `BEDROCK_MODEL_ID` | PLAINTEXT | ALL | the gpt-oss integration (existing) |
| `BEDROCK_REGION` | PLAINTEXT | ALL | the gpt-oss integration (existing) |
| `SOVEREIGNTY_GUEST_HMAC_KEY` | SENSITIVE | ALL | set directly (existing) |
| `SOVEREIGNTY_KMS_KEY_ARN` | SENSITIVE | ALL | set directly (new) |
| `SOVEREIGNTY_APPLICATION_VERSION` | PLAINTEXT | ALL | set directly (new) |

- **Application version:** the public value is `3a0d4810470471d72e23e8293cfc607c91f50459`. Immediately before the write, it was checked equal to remote `main`, the PR #41 squash commit and the clean-export commit.
- **The KMS ARN:**
  - taken in memory from the reviewed preview IAM policy;
  - passed to `var set --secret` through standard input only;
  - never placed in an environment variable or a file;
  - not echoed by the CLI, and not recorded here.
  - **Correction (2026-12-31):** the `var set` path used standard input only, but the read-only KMS CLI commands (`describe-key`, `get-public-key`, `get-key-policy`, `list-grants`, `list-aliases`) in the preflight, the deployment gate and the live runs received the ARN transiently as a command-line argument. It was not printed or saved. Later runs use the AWS SDK with the ARN on standard input instead.

  The stored secret value cannot be read back. A malformed value fails closed with 503 `SERVICE_UNAVAILABLE`.
- **Variable values:** no value was read in any readback.

### KMS key and public-manifest binding

The binding between the private KMS ARN and the public manifest passed through `GetPublicKey`:
- the ARN in the IAM policy, `DescribeKey` and `GetPublicKey` all name the same key (compared in memory);
- the SPKI is strict DER and imports as canonical P-256;
- its fingerprint, `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`, equals the active key ID in `public/keys/v1.json`, and the SPKI is byte-identical to the manifest's;
- the key is `Enabled`, `ECC_NIST_P256`, `SIGN_VERIFY` and single-Region, with no deletion scheduled;
- 0 aliases and 0 grants;
- the key policy matches the reviewed final template (hash `15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa`).

### Approved state, unchanged before and after the deployment

- **Runtime role:** preview `FULL` with `sovereignty-receipt-preview-execution`. Permissions hash `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece` and trust hash `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4`, with no violations.
- **Integrations:** only `sovereignty-receipt-bedrock-gpt-oss-preview` is connected (preview, direct `openai.gpt-oss-20b-1:0` in `eu-west-1`). `sovereignty-receipt-bedrock-preview` (Nova) is kept and disconnected.
- **Retention and logging:** default project `default` / `active` / `inherit`; account and effective retention `none`; no model invocation `loggingConfig`.
- **Backend:** `READY`; 1 migration applied, 0 pending, no drift.

## Safe post-deployment checks (unauthenticated, no cookies)

| Request | Result |
| --- | --- |
| `GET /api/health` | 200, exactly `{"status":"ok"}` |
| `GET /api/infer` | 405 `METHOD_NOT_ALLOWED`, `Allow: POST` |
| `HEAD /api/infer` | 405, `Allow: POST` (status and headers only) |
| `OPTIONS /api/infer` | 405 `METHOD_NOT_ALLOWED`, `Allow: POST` |
| `POST /api/infer`, empty body | 400 `INVALID_REQUEST` |
| `POST /api/infer`, valid prompt, no cookie | 401 `INVALID_SESSION` |

- **Headers:** every response carried `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. JSON bodies were exactly `{error, request_id}`. `X-Application-Request-Id` was present, a valid UUID v4, and equal to the body `request_id` wherever a body was returned.
- **Scope:** these checks made no authenticated inference. That the 401 stops before readiness, admission, Bedrock, KMS and the database rests on the response plus the reviewed stage order. No log, CloudTrail or database observation was used to claim that anything downstream did not happen.

## Single live receipt run

- **Setup:**
  - one temporary verified synthetic user, created with `backend user create --email-verified`; a reserved test domain was used and no mailbox was accessed;
  - the email and password were typed into the CLI's interactive prompts through a pseudo-terminal, never passed as arguments, environment variables or files;
  - one in-memory session from the app's own `/signin` form;
  - the authoritative session lookup returned that user with `emailVerified === true`.
- **One authenticated inference request:** HTTP 200 with the no-store, JSON and nosniff headers.
  - Exactly `{ answer, receipt, persisted }`, with `persisted: true`.
  - The answer is 2 UTF-8 bytes; its content is omitted.
  - The body contained no owner ID, email, cookie or KMS ARN.
- **Receipt, verified locally against the committed manifest:**
  - strict schema `2.0`;
  - policy `eu-in-region-v1`, model `openai.gpt-oss-20b-1:0`, routing `in-region`, source Region `eu-west-1`, profile null, application version `3a0d481…`;
  - chain scope `user`, sequence 1, predecessor null;
  - signature key ID equals the active manifest key;
  - payload hash, P-256 signature, and prompt and answer content bindings all verified;
  - no prompt or answer in the signed payload.
- **Database:** one read through the backend's REST data API with the user's own token, so row-level security limits it to that user. It returned exactly the matching row.
  - All eight duplicated columns match the envelope or the session: owner, receipt ID, sequence, previous hash, byte-identical canonical payload, payload hash, DER signature and key ID.
  - The row holds no prompt or answer, and the envelope rebuilt from the row verifies.
- **Cleanup:**
  - the session was signed out;
  - `backend user delete` exited successfully;
  - the follow-up exact-user lookup returned no user object, but with an unclassified CLI error. Deletion is therefore recorded as **inferred**, not as an explicit typed not-found result;
  - the permanent append-only receipt remains.
- **Disclosures:**
  - The opaque user ID had to be passed transiently as an argument to the exact CLI `get` and `delete` operations, because the CLI has no safer selector. It was not printed or persisted.
  - The one data API read used the random receipt ID as a query parameter. The receipt ID is not content and not a secret, but the managed access-log retention was not inspected in this gate.

## Live concurrency run

- **Setup:** one separate temporary verified synthetic user, set up the same way. The session cookie was a single host-locked `__Host-` cookie (`Secure`, `Path=/`, no `Domain`).
- **Requests:**
  - three fixed prompts, released from one barrier with start times within 0.5 ms;
  - same session, no retry, redirect retry or warm-up;
  - all three awaited together.
- **Responses:**
  - statuses 200, 200, 200;
  - each exact `{ answer, receipt, persisted }` with `persisted: true`, and the fixed headers;
  - answers 2, 2 and 2 UTF-8 bytes; contents omitted.
- **Receipts:**
  - every schema, policy, model, routing, Region, profile and application-version check passed for all three;
  - every payload hash, P-256 signature, and prompt and answer content binding verified;
  - no prompt or answer in any signed payload.
- **Chain:**
  - returned sequences sort to 1, 2, 3;
  - sequence 1 has no predecessor, 2 links to 1, and 3 links to 2;
  - receipt IDs and receipt hashes are unique;
  - no stale envelope was returned.

### Database corroboration

| Check | Result |
| --- | --- |
| Reads | one, with the user's own token, relying on row-level security; no owner or receipt-ID filter supplied |
| Query | exactly the eight columns, ordered by sequence, limit 4 |
| Rows | exactly 3; no fourth row |
| Owners | all equal the session owner (compared in memory) |
| Rows against envelopes | each row matches one returned envelope (byte-identical canonical payload; payload hash, DER signature and key ID equal) |
| Chain | 1 → 2 → 3, continuous |
| Stale rows | none; no losing attempt was stored |
| Content | no prompt or answer in any row |
| Reconstruction | every envelope rebuilt from a row verifies |

### Auth cleanup

- Sign-out returned 200, and the session no longer resolved afterwards.
- `backend user delete` exited 0. The exact-user `get` returned no user object (exit 249), so the deletion passed under the authorized rule.
- Credentials, session material and identifiers ended with the process.
- The three permanent receipts remain.

## Operational limitations

- **Requests:** four authenticated inference requests occurred in total across both runs (1 + 3).
- **Bedrock:** four Converse calls are inferred from the successful route flow, not independently counted.
- **Admission:** four increments are inferred; the counters were not read.
- **KMS Sign:** the count was not observed, because CloudTrail and logs were not read. The authorized bounds were 3 for the single run and 9 for the concurrency run.
- **What the chains prove:** continuous final chains show correct persisted outcomes. They do not show the exact number of internal signatures.
- **Concurrency scope:** real PostgreSQL concurrency passed for this three-request case, not for arbitrary load.
- **Task 8.3** still owns failure injection and the full-path latency measurement (U-7).

## Permanent artefacts

- one permanent receipt from the single run's deleted synthetic owner;
- three permanent receipts from the concurrency run's deleted synthetic owner;
- **four new append-only receipts in total**, all content-free (no prompt or answer is stored);
- admission counters were not deleted or manually changed;
- the Auth users and sessions were removed;
- no receipt was deleted or updated.

No global database row count was read or is claimed here.

## Privacy and activity

- **Not committed:** no prompt, answer, credential, cookie, identity, receipt, signature, raw row or raw provider response.
- **Not read:** no CloudTrail, build, runtime or database log, and no AWS Support.
- **Production:** no change.
- **Requests:** no request beyond the authorized four authenticated inference requests across the two runs.
- **Hygiene:** code-only helpers lived outside the repository and were removed; the repository stayed clean throughout.
