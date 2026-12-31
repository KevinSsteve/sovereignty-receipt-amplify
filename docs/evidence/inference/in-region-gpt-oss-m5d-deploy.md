# Task 7.M M5-D: preview deployment of the In-Region source

## Status

- **Date:** 2026-12-31.
- **M5-D passed.** Exactly one manual deploy was made, and every readback and public HTTP check passed. No rollback was executed.
- **Pending:** M5-E (runtime acceptance) still needs a design and its own authorization. Task 7.M stays open, and M5 is not complete.
- **Scope:** app `sovereignty-receipt`, environment `preview`, Region `eu-west-1`.
- **Sanitization:** this document holds no account ID, ARN, principal, credential, secret or variable value.

## Local validation (before the deploy)

| Check | Result |
| --- | --- |
| Source commit | `70a6322469d19313693b1041452518b0d15e259f`; `main`, `origin/main` and the remote `main` were equal |
| Working tree | clean |
| `npm ci --ignore-scripts` | passed |
| Format, typecheck, build | passed |
| Lint | 1 pre-existing warning, 0 errors |
| Tests | 525/525 |
| Browser bench | 17/17, 17/17, 50/50 |
| `git diff --check` | clean |
| `npm audit` | the same 3 pre-existing high findings (GHSA-q747-mqgr-4gh7, accepted for preview only) |
| Identifier scan, bundle scan | 0 hits each |
| `/api/infer` | absent |
| Build routes | `/`, `/_not-found`, `/api/health`, `/receipts`, `/signin`, `/verify` |

## Clean export and provenance

- **Export:** `git archive` of the authorized commit, 166 files, each byte-identical to the committed tree.
- **Excluded:** local state, secrets, `node_modules`, `.next` and `amplify.local.json`. None of them was present in the export.
- **Unchanged since the previous deployment** (`vn4doi1xxl`, built from `d1696f7`): `amplify.jsonc` and `migrations/`.
- **Package changes since that deployment:** two dependencies, `@aws-sdk/client-bedrock-runtime` and `@aws-sdk/client-kms`. Both were already reviewed in Tasks 7.3 and 8.1.

## Preconditions

The complete precondition suite passed twice: once in the repeated dry run from the clean export and once in the real run immediately before the deploy. Both successful runs passed all 12 checks. An earlier dry-run attempt stopped before completing the suite, as recorded below.

| Check | Value |
| --- | --- |
| Account data-retention mode | `none` |
| Default project | `default` / `active` / `inherit` |
| Model invocation logging | no `loggingConfig` |
| IAM permissions normalized hash | `5f286d71…7ece` |
| Trust normalized hash | `52510448…8cb4` |
| Preview | `FULL` mode, custom role `sovereignty-receipt-preview-execution` |
| Connected integrations | exactly one, `sovereignty-receipt-bedrock-gpt-oss-preview` → `openai.gpt-oss-20b-1:0` / `eu-west-1` |
| Nova integration | preserved and disconnected |
| Preview variable names | `BEDROCK_MODEL_ID`, `BEDROCK_REGION` (from the gpt-oss integration), `SOVEREIGNTY_GUEST_HMAC_KEY` (sensitive); no values read |
| Active deployment | `vn4doi1xxl`; 17 deployments |
| Production | no deployment, backend, integration or variable; untouched |
| Migrations | 1 applied, 0 pending, no drift; checksum `63438ed3e7c1cd12eadef3694fb84491f8312c541c044a65177ff1541adba83e`; backend `READY` |

### Dry-run issue

- **What happened:** the first dry run was started from the wrong working directory, which has no `migrations/` folder. The CLI compares the applied migrations against the local folder, so it reported the applied migration as `missing_locally`, and the precondition failed.
- **No write occurred.** The check stopped as designed.
- **Repeated from the clean export:** run from the clean export, which contains `migrations/`, the migration precondition passed with no drift.
- The deploy started only after that.

## Deploy

| Item | Value |
| --- | --- |
| Command (exactly one) | `amplifygen3 deploy --app sovereignty-receipt --env preview --config amplify.jsonc --region eu-west-1` |
| Source | clean export of `70a6322` |
| CLI | isolated official AWS CLI 2.44.10 |
| Settings | `AWS_MAX_ATTEMPTS=1`, `CI=true`; no `--yes`, `--allow-destroy` or `--allow-install`; no prompt; no retry |
| Result | exit 0, about 40 s |
| Deployment | `h9z04n79wy` |
| Start / end | 2026-12-31 12:41:16Z – 12:41:48Z |
| Steps | Build, Migration and Deploy `SUCCEEDED` |
| Migration step | 0 applied; the one already-applied migration was skipped |

Build and runtime logs were not read or printed.

### Provenance limitation

- The AWS API records the deployment source only as `SourceType SOURCE_CODE`, and it does not expose a Git SHA for a manual deploy.
- The link to `70a6322` comes from the clean export, verified byte-identical to that commit's tree before the upload.
- This is **not** an AWS-native Git attestation, and no such claim is made.

## Readback (after the deploy)

| Check | Result |
| --- | --- |
| Active deployment | `h9z04n79wy`, `SUCCEEDED` |
| Total deployments | 18 (+1), all in `preview` |
| Preview | `FULL` mode, custom role |
| IAM and trust hashes | unchanged |
| Integrations | the gpt-oss integration is the only one connected; Nova is preserved and disconnected |
| Variable names | as expected for the environment; no value read |
| Retention and logging | `none`; no `loggingConfig` |
| Migrations | none pending, no drift |
| Production | untouched |

The deployment record also lists the variable names that the platform injects (`AMPLIFY_*`), alongside the three environment variables. Only names, types and scopes were reduced; no value was read.

## Public HTTP checks

Both calls went to the public preview URL with no cookies, no token and no user data:

| Request | Result |
| --- | --- |
| `GET /api/health` | HTTP 200, exact body `{"status":"ok"}` |
| `POST /api/infer` (empty body) | HTTP 404 |

No other route was called, and no model was invoked.

## Rollback

- **Not executed.**
- **Deployment rollback target:** `vn4doi1xxl` (historical).
- **Full rollback:** a complete rollback would also need the reverse M5-C (reconnect Nova) and the reverse M5-B (Nova role policy), because `vn4doi1xxl` expects the Nova target.
- Any future rollback needs its own authorization.

## Cleanup and activity

- The clean export was removed after the deploy.
- The external helper script holds no data and is not part of the repository.
- No raw AWS output was persisted.
- **Writes:** exactly one, the deploy.
- **Zero:** second deploys, promotes, model invocations, CloudTrail reads, log reads, IAM, integration, retention, variable or secret changes, KMS activity, database access, AWS Support reads and production changes.

## Next subgate: M5-E (plan only, not executed)

- **Goal:** validate the real runtime identity of the deployed preview. M5-E must show:
  - the direct model call (no inference profile);
  - the discard of `reasoningContent`;
  - the provider request ID and its CloudTrail correlation;
  - latency.
- **Blocker:** `/api/infer` does not exist. M5-E therefore needs either a reviewed temporary harness or the future permanent route (Task 8.2).
- **Authorization:** each deploy, invocation and cleanup in M5-E needs its own authorization.
- **M5 does not close before M5-E passes.**
