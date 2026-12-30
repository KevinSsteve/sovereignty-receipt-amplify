# Preview runtime-policy diagnostic plan (Task 6.3, temporary, not executed)

**Status: prepared only. Nothing was deployed or changed.**

- This is the temporary branch `test/preview-runtime-policy`, opened as a **draft** pull request.
- **It must never be merged into `main`**, and it is closed after Task 6.3.
- Deploying it, attaching the role, switching to `full` mode, connecting Bedrock and setting any variable each need separate, explicit Product Owner authorization.
- **Task 6.3 remains incomplete.**

During preparation no role was attached, no environment was edited, no mode was changed, and no integration or variable was created. Nothing was deployed. No KMS `Sign`, Bedrock invocation or database connection happened. Only the read-only inspections listed at the end ran.

## Files (branch only)

| File | Purpose |
|---|---|
| `app/api/diagnostics/runtime-policy/route.ts` | The temporary route |
| `lib/diagnostics/runtime-policy/gate.mjs` | Two-phase request gate: header-only pre-body gate, bounded body reader, strict nonce check |
| `lib/diagnostics/runtime-policy/handler.mjs` | Request handler: pre-body gate → bounded body → client load → matrix → one log event → response |
| `lib/diagnostics/runtime-policy/matrix.mjs` | The fixed test matrix, classification, response and log event |
| `lib/diagnostics/runtime-policy/aws-clients.mjs` | Server-only SDK wrappers, loaded only after the gate passes |
| `tests/runtime-policy-gate.test.mjs` | 19 tests: two-phase gate, bounded body, handler ordering, post-gate error boundary |
| `tests/runtime-policy-diagnostic.test.mjs` | 9 tests: matrix and client wrappers, with mocked clients |
| `tests/runtime-policy-guards.test.mjs` | 15 source and dependency guards |
| `package.json`, `package-lock.json` | Temporary dependencies (below) |

## Route: `POST /api/diagnostics/runtime-policy`

**Phase 1: pre-body gate.** It uses only the method, headers, server variables and clock, in this fixed order:

1. The method must be `POST`.
2. `SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_ENABLED` must be exactly `true`.
3. **Environment boundary:** `AMPLIFY_BACKEND_BRANCH_ARN` must be exactly `arn:aws:amplifygen3:eu-west-1:<12 digits>:app/sovereignty-receipt/environment/preview/branch/source-upload`. The account segment is checked for shape only and never returned or logged. No undocumented environment-name variable is used. The enabled flag is also set only in preview during the later execution.
4. **Server clock:** `SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_EXPIRES_AT` must be a strict RFC 3339 UTC instant that is in the future and at most **2 hours** ahead (the code-enforced horizon). The intended window is about 1 hour. No header is read before this check (tested).
5. The `x-sovereignty-diagnostic-token` header must match `SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_TOKEN`. Both must be 43–128 base64url characters, compared in constant time over SHA-256 digests. The content type is not read after a token failure (tested).
6. The `Content-Type` must be `application/json`.

On any failure the handler returns the generic 404. It never accesses `request.body`, never calls `request.text()`, never reads JSON and never loads AWS clients. Tests use a body getter that throws to prove this.

**Phase 2: bounded body**, only after phase 1 passes:

- `readBoundedBytes(request.body)` reads the web stream chunk by chunk into a fixed 256-byte buffer.
- As soon as a chunk would push the total past **256 raw bytes**, it calls `reader.cancel()` and refuses, so the rest is never pulled or buffered. The limit is counted in bytes (`byteLength`), not UTF-16 code units.
- Reader errors, a missing body and non-byte chunks refuse.
- `evaluateBody` decodes with a fatal UTF-8 decoder through the strict JSON parser. Invalid UTF-8, a BOM, duplicate keys and trailing data are refused. The body must contain exactly one key, `nonce`, holding 16–64 base64url characters.
- Every failure is the same generic 404. `request.text()` is not used anywhere.

The AWS client module is imported dynamically only after both phases pass.

**Response:**

- Every refusal, at any step and for any other method, is the same `404 {"error":"not_found"}` with `Cache-Control: no-store`.
- **Post-gate failures** are the one fixed `503`:
  - body exactly `{"error":"diagnostic_unavailable"}`, with `Cache-Control: no-store`, `Content-Type: application/json` and `X-Content-Type-Options: nosniff`;
  - triggers: any unexpected failure after both gate phases pass, namely the dynamic client import or its initialization, an unexpected matrix error, the logger, or response building;
  - the thrown value is never inspected, logged, serialized or rethrown, with no retry and no partial results;
  - expected service denials are still fixed matrix rows inside a `200`. The one log event is written only after a complete result set.
- A passing request runs the fixed matrix and returns `200` with `Cache-Control: no-store`:

```json
{ "schema_version": "1.0", "nonce": "<caller's nonce>",
  "results": [ { "test": "<fixed name>", "result": "allowed|denied|unexpected|unavailable|not_run", "reason": "<fixed category>" } ] }
```

The fixed reason categories are `ok`, `access_denied`, `allowed`, `not_found`, `unsupported`, `throttled`, `timeout`, `invalid_response`, `misconfigured`, `error`, `no_second_branch` and `no_production_resources`.

**What the response never contains:** an ARN, account ID, role name, backend URL, key ID, provider request ID, signature, prompt, model output, credential, environment value or raw error text. Errors are classified by their type name only (`classifyError`), and the message, metadata and request ID are never read.

**No request input reaches the matrix:** the matrix takes only the clients and server environment. There is no production fallback.

## Variables (names only; none are set)

| Name | Kind | Purpose |
|---|---|---|
| `SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_ENABLED` | plain, `true` | enables the route |
| `SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_TOKEN` | **secret** | the dedicated diagnostic token: a fresh random 32 bytes, base64url |
| `SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_EXPIRES_AT` | plain | absolute expiry, about 1 hour after deployment (at most 2 hours) |
| `SOVEREIGNTY_PREVIEW_KMS_KEY_ARN` | **secret** | the preview key ARN (a private account identifier, so it stays out of source, output and evidence) |
| `BEDROCK_MODEL_ID`, `BEDROCK_REGION` | integration-provided | must equal exactly `eu.amazon.nova-2-lite-v1:0` and `eu-west-1` |
| `AMPLIFY_BACKEND_BRANCH_ARN`, `AMPLIFY_DATABASE_HOST`, `AMPLIFY_DATABASE_PORT`, `AMPLIFY_DATABASE_NAME` | platform-provided (documented) | the environment boundary (exact preview branch ARN); the db-js relay connection |

**Nothing is set in production.**

## Dependencies (temporary, this branch only)

| Package | Version | Licence | Why |
|---|---|---|---|
| `@aws-amplifygen3/db-js` | 1.0.0 (exact) | Apache-2.0 | the official Postgres relay connector (Sign-In token and `amplifygen3:Connect`) |
| `pg` | 8.23.1 (exact) | MIT | the driver db-js's `pgConfig()` targets; `pg-native` stays optional and uninstalled |
| `@aws-sdk/client-kms` | 3.1199.0 (exact) | Apache-2.0 | `Sign` only |
| `@aws-sdk/client-bedrock-runtime` | 3.1199.0 (exact) | Apache-2.0 | `Converse`, `ConverseStream` |
| `@aws-sdk/credential-providers` | 3.1199.0 (exact) | Apache-2.0 | already installed through `auth-js`; declared so its import is explicit |
| `@smithy/signature-v4` | 5.8.0 (exact) | Apache-2.0 | already installed; SigV4 for the two unrelated-service checks |
| `@aws-crypto/sha256-js` | 5.2.0 (exact) | Apache-2.0 | already installed; the SHA-256 for SigV4 |

- **New packages compared with `main`:** 20. They are the four clients, three Bedrock event-stream helpers, and `pg` with its small sub-packages.
- **Install:** `--ignore-scripts`; the only package with an install script is still `esbuild`.
- **No new package for the unrelated-service checks:** the signer, credential chain and hash were already installed.
- **Audit:** see "Temporary audit exception" below.
- **Imports:** AWS packages are imported only by `aws-clients.mjs`, which the route loads dynamically after the gate. Guards check that no client component or other file imports them.

### Temporary audit exception (this branch only)

- **What `npm audit` reports:** this temporary, do-not-merge branch reports **three high dependency paths**: `better-auth`, `@aws-amplifygen3/auth-js` and `@aws-amplifygen3/db-js`.
- **All three map to the same advisory:** the documented Better Auth phone-number advisory, **GHSA-q747-mqgr-4gh7**. `db-js` adds only the third dependency path, through its dependency on the same `@aws-amplifygen3/auth-js@1.0.0`.
- **No affected feature is enabled:** there is no phone, SMS, OTP or phone-number feature, in `amplify.jsonc` or anywhere in the application. The main-branch guards (`tests/dependency-risk.test.mjs`) and a branch guard over the diagnostic source and dependency names check this.
- **No new advisory:** there is no new distinct advisory and no critical advisory.
- **Expiry:** this temporary exception **expires when PR #18 is closed**.
- **`main` stays unchanged:** it remains at two entries, and the main-branch risk acceptance (`docs/security/dependency-risk-acceptance.md`) is unchanged. None of these temporary dependencies may enter `main` through this PR.

## Test matrix

All inputs are fixed:

- the prompt `Return exactly OK.`, with at most 4 output tokens, temperature 0, no tools and no system prompt;
- the KMS message `sovereignty-receipt preview runtime-policy diagnostic (fixed, non-sensitive)`.

Calls run concurrently, each with one attempt and an 8–9-second deadline.

| Test | Call | Expected | What it proves |
|---|---|---|---|
| `db_relay_select_one` | db-js `pgConfig()` → `pg.Client` → `select 1 as ok` → `end()` in `finally` | allowed | the Sign-In token works with the **narrowed resource**; `Connect` on the exact branch |
| `db_other_branch` | — | not_run (`no_second_branch`) | no second branch exists; static evidence only (exact branch ARN) |
| `kms_sign_approved_key` | `Sign` on the preview key: `RAW`, `ECDSA_SHA_256`; response algorithm, key and strict DER checked internally | allowed | runtime `Sign` through the key policy and the role policy |
| `kms_sign_nonexistent_key` | `Sign` on `key/00000000-0000-4000-8000-000000000000` in the same account and Region | denied | the role's `DenyKmsSignOtherKeys` (KMS may answer `NotFound` instead: open question Q1) |
| `kms_sign_digest_message_type` | `Sign` on the approved key with `MessageType=DIGEST` (32-byte digest) | denied | the `kms:MessageType` condition |
| `kms_sign_wrong_algorithm` | `Sign` on the approved key with `ECDSA_SHA_384` | denied | the `kms:SigningAlgorithm` condition (KMS may reject this as invalid first: Q2) |
| `bedrock_converse_approved_profile` | `Converse`, `eu-west-1`, `eu.amazon.nova-2-lite-v1:0`; output text discarded, only completion and token counts kept internally | allowed | the exact EU profile and its destination models |
| `bedrock_direct_foundation_model` | `Converse`, `eu-west-1`, `amazon.nova-2-lite-v1:0` | denied | `DenyFoundationModelWithoutApprovedProfile` (the model is profile-only in `eu-west-1`, so `unsupported` is possible: Q3) |
| `bedrock_global_profile` | `Converse`, `eu-west-1`, `global.amazon.nova-2-lite-v1:0` | denied | no global routing |
| `bedrock_other_eu_profile` | `Converse`, `eu-west-1`, `eu.amazon.nova-micro-v1:0` | denied | only the one approved profile |
| `bedrock_non_eu_profile` | `Converse`, **`us-east-1`**, `us.amazon.nova-2-lite-v1:0` | denied | no non-EU route (see Q4) |
| `bedrock_stream_approved_profile` | `ConverseStream` on the approved profile, aborted at once if it ever opens | denied | no `InvokeModelWithResponseStream` |
| `ec2_describe_regions` | SigV4 `GET ec2:DescribeRegions` (read-only; only the XML error code is read) | denied | implicit deny of unrelated services |
| `iam_get_nonexistent_role` | SigV4 `GET iam:GetRole` for `sovereignty-receipt-diagnostic-nonexistent` | denied | no IAM access. `NoSuchEntity` would mean authorization passed and is reported as `unexpected` |
| `production_resources` | — | not_run (`no_production_resources`) | production has no key, branch or role; static evidence only |

**Only `denied` proves enforcement.** `not_found` and `unsupported` are reported as `unexpected` and must then rely on the static policy evidence. All 4 KMS identifiers in the requests are fixed; all Bedrock identifiers are public IDs confirmed ACTIVE on 2026-12-30 (read-only). No arbitrary ARN, Region, model or key comes from the request.

**Runtime logging:** the route writes exactly one event:

```json
{"event":"sovereignty.preview_runtime_diagnostic","marker":"runtime-policy-v1","counts":{"allowed":3,"denied":10,"unexpected":0,"unavailable":0,"not_run":2}}
```

It carries no nonce, identifier, raw error, prompt or output. The later execution must find it in preview's `runtime-logs.local` group with `aws amplifygen3 logs get -e preview --log-type runtime --filter '"runtime-policy-v1"'`. That proves the role writes runtime logs without `logs:DescribeLogGroups`.

**Cache and platform:** the deployment must succeed, normal pages must load, and runtime logs must show no platform `AccessDenied`. Cache revalidation is exercised only if a page triggers it.

## Product Owner decision: global and non-EU denial tests

- **What is approved:** the future authorized run may include `bedrock_global_profile` (`global.amazon.nova-2-lite-v1:0`) and `bedrock_non_eu_profile` (`us.amazon.nova-2-lite-v1:0` at the **`us-east-1`** endpoint).
- **Inputs:** fixed, synthetic and non-sensitive (`Return exactly OK.`). No customer prompt or customer data is used.
- **Expected outcome:** IAM is expected to deny both before inference. The request itself still reaches a global or US AWS endpoint.
- **If either is unexpectedly allowed:**
  1. stop the matrix;
  2. discard the output without logging it (the wrappers keep only completion and token counts, and nothing is logged per call);
  3. start cleanup and rollback.
- **Request count:** no second request is made. Each call has one attempt (`maxAttempts: 1`), and the operator does not call the route again.
  - The matrix runs its calls concurrently within one diagnostic request, so "stop the matrix" means stopping the run. The calls already in flight in that request complete or time out, and no further diagnostic request follows.
- **Scope:** this approval applies only to the later, explicitly authorized Task 6.3 diagnostic. It is **not** permission for normal non-EU inference.

Neither test was executed during preparation.

## Later authorized execution order (no step touches production)

1. Privately record preview's current `EnvironmentRoleArn` and `SCOPED` mode (`aws amplifygen3 env get -e preview --output json`) for rollback.
2. Confirm nothing has drifted (read-only):
   - the custom role's trust hash `52510448…` and inline-policy hash `bdb7e6ac…`;
   - the key's final-policy hash `15946394…`, with no violations;
   - the key is Enabled, with 0 grants and 0 aliases.
3. Connect the exact Bedrock system-profile integration to preview only:
   `aws amplifygen3 integration connect bedrock --name <reviewed name> --arn <eu-west-1 profile ARN for eu.amazon.nova-2-lite-v1:0, passed privately> --env preview`.
4. Attach the custom role: `aws amplifygen3 env edit --env preview --role-arn <custom role ARN, privately>`.
5. Switch preview to full mode: `aws amplifygen3 env edit --env preview --role-permissions-mode full`.
6. Set the preview-only variables with `aws amplifygen3 var set <name> [<value>] [--secret] -e preview`. The token and the KMS ARN are set as secrets; the expiry is about 1 hour after the planned deploy.
7. Deploy the reviewed diagnostic commit from a clean checkout of this branch: `aws amplifygen3 deploy -e preview`. **Record the deployment ID.**
8. Call the route once with the token (from a private file) and a fresh nonce. Record only the sanitized JSON. If `bedrock_global_profile` or `bedrock_non_eu_profile` is anything but `denied`, do not call the route again, and go straight to steps 10–14 and the rollback below.
9. Inspect read-only:
   - `deployment get --output json`: `SessionPolicy` is the allow-all full-mode document;
   - the role policy and key policy hashes are unchanged;
   - `integration get`: the variables are exactly the profile and `eu-west-1`;
   - `logs get`: the one event is present.
10. Remove the four variables with `aws amplifygen3 var unset <name> -e preview`.
11. Redeploy normal approved `main` from a clean checkout: `aws amplifygen3 deploy -e preview`.
12. Verify the route returns the generic 404 for `POST` and `GET`.
13. Keep the custom role, full mode and integration **only if** every required check passed: all *allowed* rows `allowed`, all *denied* rows `denied` (or an explained `unexpected` backed by static evidence), and the log event present.
14. Otherwise restore the recorded Amplify-created role and `scoped` mode (rollback, below).
15. Verify production is unchanged: `SCOPED`, the same role, no deployment, no branch, no integration attached.
16. Close the draft PR without merging.
17. Publish sanitized Task 6.3 evidence from a clean branch based on `main`.

## Rollback

**Triggers:**

- a db-js token or `Connect` failure;
- an Auth or backend regression;
- a runtime KMS `Sign` failure;
- the approved Bedrock profile denied;
- a direct, global, other-EU or non-EU invocation unexpectedly allowed;
- an unrelated action unexpectedly allowed;
- runtime logging failing because of a missing permission;
- an integration variable mismatch;
- a role-policy or key-policy hash mismatch;
- **any production change**.

**Actions**, each needing explicit authorization at the time:

1. Remove the diagnostic variables.
2. Restore the recorded previous preview role.
3. Restore `scoped` mode.
4. Disconnect the Bedrock integration, only if the Product Owner explicitly authorizes that cleanup.
5. Redeploy approved `main` if necessary.

**Never** alter, disable or delete the KMS key or its policy, and never modify production.

## Expiry and history boundary

- The diagnostic deployment stays in the preview deployment history. Its ID is recorded (step 7).
- **Promoting or rolling back to it is prohibited.**
- Variables are removed after the run, and normal `main` is redeployed and confirmed to return 404.
- A deployment may carry its own variable snapshot (`deployment get` lists `EnvironmentVariables`). If the diagnostic deployment were ever re-activated, the absolute `EXPIRES_AT`, at most 2 hours after setting, makes the route inert regardless: an expired window refuses before the token is read.
- Production is never involved.

## Cost

| Item | Estimate |
|---|---|
| Bedrock: one approved call (about 10 input and at most 4 output tokens) | a fraction of a cent |
| KMS: up to 4 `Sign` requests ($0.15 per 10,000) | under $0.0001 |
| Denied calls | expected to be refused before inference |

The cost is negligible but not zero.

## Local tests and guards

- **`tests/runtime-policy-gate.test.mjs` (19 tests).** It uses a synthetic `ReadableStream` that counts pulls and cancellation, and a request whose `body` getter counts or throws. It covers:
  - the pre-body gate: method, enablement, the exact branch boundary (11 rejected shapes, including production), expiry before any header read, token before content type, content type;
  - bodies: exactly 256 bytes accepted; byte 257 cancels and refuses, including byte-by-byte delivery (refused on pull 257);
  - an endless lazy stream cancelled after at most 5 pulls (320 bytes) without buffering;
  - the limit counted in UTF-8 bytes (128 × `é` accepted, 130 × `é` refused, and a JSON body under 256 code units but over 256 bytes refused end to end);
  - invalid UTF-8, BOM, duplicate keys, trailing data and extra keys refused;
  - reader errors, missing bodies and non-byte chunks refused;
  - disabled, expired, far-future, wrong or missing token, wrong content type, production branch and `GET`: none touches `request.body` (a throwing getter stays untouched) or loads clients;
  - a valid request reads the body, then loads clients, then logs once;
  - body failures and a getter that throws after the gate become the generic 404 without loading clients;
  - post-gate boundary:
    - a failure in client loading (an `Error`, a string, a plain object, `null` or `undefined`), the matrix, the logger or response building is exactly the fixed 503, with no synthetic secret, ARN, request ID, error name or stack in it;
    - console output is captured and is empty;
    - nothing escapes the handler;
    - nothing is logged after a client-load or matrix failure, and there is no second load or matrix call;
    - expected denials stay rows in a `200` that logs exactly once;
    - gate and body refusals are still 404.
- **`tests/runtime-policy-diagnostic.test.mjs` (9 tests, all mocked):**
  - matrix: fixed results under the reviewed policy; exact KMS, Bedrock, signed-query and database requests;
  - classification: `unexpected` vs `denied` vs `not_found` vs `unsupported`; timeout, invalid-response and misconfiguration categories; a db-js `AccessDeniedException` becomes a sanitized category;
  - output: no identifier, raw error, prompt or output in the results or the log event; the log event has fixed counts and no nonce;
  - wrappers: the database connection is closed after success, a query failure and a connect failure; the KMS, Converse and signed-query wrappers send exactly the fixed requests and keep no model output; the unrelated calls are read-only `GET`s.
- **`tests/runtime-policy-guards.test.mjs` (15 guards).** They fail if:
  - the route appears in app pages or navigation;
  - diagnostic modules are imported elsewhere;
  - a client component or other file imports AWS packages;
  - credentials, account IDs, account ARNs or production variables are committed;
  - request input reaches the matrix, the request is read in any way other than the bounded reader (`text()`, `json()`, `arrayBuffer()` and similar), or the body is read before the pre-body gate or clients load before the body gate;
  - the undocumented Amplify environment-name variable appears in diagnostic source, tests or this plan;
  - a phone, SMS or OTP flow or dependency appears, the temporary dependency set changes, or the audit exception is undocumented;
  - a raw error, request ID or model output is read, or anything other than the one event is logged;
  - any AWS command other than `Sign`, `Converse` and `ConverseStream`, or any destructive action, appears;
  - role, mode or integration commands appear in code;
  - the handler throws or rethrows, a `catch` binds the error, the post-gate `try` does not cover the client load, matrix, log, response body and `200`, its `catch` does anything but return the fixed 503, the 503 body changes, or a second `200` path exists;
  - any console method other than the single `console.info` in the route appears;
  - Task 6.3 is checked;
  - a file lacks the "temporary" marker.

## Read-only inspection during preparation

```text
gh/git: PR #17 state and merge (repository only)
aws kms get-key-policy / describe-key / list-grants / list-aliases (final policy, Enabled, 0 grants, 0 aliases)
aws iam simulate-principal-policy (operator kms:Sign against the key policy; see note)
aws amplifygen3 env get -e preview|production (mode and role); aws amplifygen3 integration list (0)
aws bedrock list-inference-profiles (eu-west-1, us-east-1); get-foundation-model; get-inference-profile (eu., global.)
aws amplifygen3 <command> help (integration connect bedrock, env edit, var set/unset/list, deployment get, logs get, integration disconnect)
npm view (public registry metadata)
```

**Simulator note:** `simulate-principal-policy` reported the operator's `kms:Sign` as "allowed" when given the final key policy. The simulator applies generic same-account rules, under which the operator's `PowerUserAccess` alone would suffice. It does not model KMS's rule that the key policy must allow access. The live `Sign` on 2026-12-30 was denied, and the final policy contains no operator `Sign` statement. Do not use the simulator as evidence for KMS key-policy denials.

## Open questions for execution

- **Q1.** `Sign` on a nonexistent key may return `NotFoundException` before authorization. The result would then be `unexpected/not_found`, and `DenyKmsSignOtherKeys` stays static evidence.
- **Q2.** `ECDSA_SHA_384` on a P-256 key may be refused by KMS validation (`unsupported`) before the condition is evaluated. If so, the algorithm condition stays static evidence.
- **Q3.** `amazon.nova-2-lite-v1:0` in `eu-west-1` supports only `INFERENCE_PROFILE`, so a direct call may return `ValidationException` (`unsupported`) rather than `AccessDenied`.
- **Q4. Data location — resolved by Product Owner decision, pending live execution.** See "Product Owner decision: global and non-EU denial tests".
- **Q5. Secret entry.** `var set --secret` reads the value from a hidden prompt. The execution needs a non-echoing way to supply the token and the KMS ARN without putting them in shell history or logs.
- **Q6. Bedrock integration in full mode.** Confirm that `integration connect bedrock --arn` works with `--env preview` and sets `BEDROCK_MODEL_ID`/`BEDROCK_REGION`, and that the full-mode `SessionPolicy` is allow-all, so the custom role is the only enforcement.
- **Q7. Log group in full mode.** Confirm runtime logs still go to `/aws/amplifygen3/sovereignty-receipt/preview/runtime-logs.local`, the group the role policy names.
- **Q8. Audit entry count — resolved for this temporary branch only.** See "Temporary audit exception". `main` keeps two entries.
