# Production readiness plan

**Status:** plan only (2026-12-31, amendment of the Spec for a fast path to production). It is built from repository evidence only. No AWS read, write or deployment was made to prepare it. Every AWS step below needs its own explicit Product Owner authorization.

**Links:** release model in requirement 2.10 of [`requirements.md`](../../.kiro/specs/sovereignty-receipt-mvp/requirements.md); gate in Section 12.5 of [`design.md`](../../.kiro/specs/sovereignty-receipt-mvp/design.md); dates in "Critical path to submission (amended 2026-12-31)" of [`tasks.md`](../../.kiro/specs/sovereignty-receipt-mvp/tasks.md); Better Auth review in [`production-dependency-risk-review.md`](../security/production-dependency-risk-review.md).

## 1. Current production state

From the latest sanitized readbacks recorded in the repository (no new read):

| Item                      | State                                                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Environment `production`  | Declared in `amplify.jsonc` (`"production": {}`). Permission mode `SCOPED`, with the Amplify-created default role |
| Deployments               | None                                                                                                              |
| Backend branch            | None (no database, no Auth backend)                                                                               |
| Environment variables     | None                                                                                                              |
| Bedrock integration       | None connected                                                                                                    |
| Production KMS key        | None; `public/keys/v1.json` lists only the preview key                                                            |
| Production execution role | None; the reviewed templates are in `infra/iam/`                                                                  |

Preview, for comparison: active deployment `5d3hxlyexp` (source `474a5d8…`), `FULL` mode with the reviewed custom role (permissions hash `5f286d71…7ece`, trust hash `52510448…8cb4`), the gpt-oss integration connected, preview KMS key ID `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`.

## 2. Prerequisite checklist

| #    | Prerequisite                                                                                                                                                                                                                                                     | Owner task                              | Required authorization                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------- |
| P-1  | Production KMS key (`ECC_NIST_P256`, `SIGN_VERIFY`) and key policy from `infra/iam/kms-key-policy-*.template.json`, signing limited to the production execution role                                                                                             | 14.2                                    | Product Owner, after 14.1              |
| P-2  | Production key added to `public/keys/v1.json` as a second `active` key; the preview key stays (design 6.5)                                                                                                                                                       | 14.3 (needs 8.4)                        | Review and merge of the release commit |
| P-3  | **Blocked until the production backend branch name is confirmed (section 3).** Production execution role from the reviewed templates. Its normalized permissions hash equals preview's (`5f286d71…7ece`) after only the approved substitutions (`infra/iam/substitution-allowlist.json`); trust hash equal; semantic diff shows nothing broader | 14.2                                    | Product Owner                          |
| P-4  | Production permission mode switched to `FULL` with that role                                                                                                                                                                                                     | 14.2                                    | Product Owner                          |
| P-5  | Production Bedrock integration: direct `openai.gpt-oss-20b-1:0` in `eu-west-1`, no profile                                                                                                                                                                       | 14.2                                    | Product Owner                          |
| P-6  | Production variables: `SOVEREIGNTY_GUEST_HMAC_KEY` and `SOVEREIGNTY_KMS_KEY_ARN` (both sensitive, production-only values), `SOVEREIGNTY_APPLICATION_VERSION` (the approved commit), `SOVEREIGNTY_SIGNING_KEY_ID` (the production key ID)                         | 14.2 (version per release in 14.4)      | Product Owner                          |
| P-7  | Bedrock retention re-read: default project `inherit` and account mode `none` (account-wide, so it covers production too); no invocation `loggingConfig` in `eu-west-1`; model lifecycle `ACTIVE` (U-1, U-2)                                                      | 14.2, again before 14.4 and 15.4        | Product Owner (read-only)              |
| P-8  | Amplify Basic plan and no overage captured (U-9)                                                                                                                                                                                                                 | critical path step 3; again at 15.3     | Product Owner (read-only)              |
| P-9  | Bounded runtime log retention on the production log group after it exists (11.2); access-log sampling reviewed                                                                                                                                                   | 11.2 for preview; production after 14.4 | Product Owner (CloudWatch write)       |
| P-10 | Auth verification email delivered in production for a real sign-up, within the sending quota                                                                                                                                                                     | 14.5                                    | Product Owner                          |
| P-11 | First production deployment with backend and migrations, from the approved Release 1 commit (14.4)                                                                                                                                                               | 14.4                                    | Product Owner, explicit confirmation   |
| P-12 | Anonymous reachability of the production URL without cookies, including from a mobile network (U-8)                                                                                                                                                              | 14.4 / 14.5                             | none beyond 14.4                       |
| P-13 | Better Auth production decision recorded                                                                                                                                                                                                                         | 14.1                                    | Product Owner                          |

## 3. Design gaps found in the repository

| Gap                                                                                                                                                     | File and line                                                                                                                             | Resolution                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The runtime requires exactly one `active` manifest key (`active.length !== 1`), so adding the production key would make both environments misconfigured | `lib/server/receipt-signing-key.mjs:32-37`, called at `lib/server/authenticated-receipt.mjs:156` and `lib/server/receipt-runtime.mjs:231` | Task 8.4 (design 6.5): select by `SOVEREIGNTY_SIGNING_KEY_ID` |
| The runtime reads only two named variables (`SOVEREIGNTY_KMS_KEY_ARN`, `SOVEREIGNTY_APPLICATION_VERSION`)                                               | `lib/server/receipt-runtime.mjs:70-71`                                                                                                    | Task 8.4 adds the third                                       |
| `/api/infer` is authenticated-only                                                                                                                      | `app/api/infer/route.ts:1`                                                                                                                | Task 10.1                                                     |
| `/` is a placeholder with no prompt form, and its "Current phase" text says inference and signing are not implemented (stale)                           | `app/page.tsx:28-34`                                                                                                                      | Task 10.2                                                     |
| `/verify` is a placeholder                                                                                                                              | `app/verify/page.tsx:3-14`                                                                                                                | Task 9.1                                                      |
| `/receipts` is a placeholder                                                                                                                            | `app/receipts/page.tsx:3-13`                                                                                                              | Task 9.2 (Release 2)                                          |
| Stale comment: "Do not deploy this block until the Product Owner authorizes a preview backend."                                                         | `amplify.jsonc:14`                                                                                                                        | Update during Task 13.3 (wording only)                        |
| The Region `eu-west-1` is fixed by design in the policy, the receipt and the KMS ARN check                                                              | `lib/server/kms-receipt-signer.mjs:58`                                                                                                    | No change: production uses the same Region                    |
| **Blocker for P-3.** The production role is rendered with the backend branch name and attached (P-4) before the first deployment, so the branch must be known before P-3. `lib/security/execution-role-policy.mjs` expects `production`; the preview manual-upload branch is `source-upload`. The local CLI help (AWS CLI 2.44.10, `aws amplifygen3 deploy help`, `branch help`, `branch get help`; read 2027-01-01, no AWS call) says Amplify picks `production` in the production environment and `source-upload` in any other environment, and that in production only the `production` branch is accepted. That is documentation, not a readback of this app, so the code stays unchanged | `lib/security/execution-role-policy.mjs:26-28` | Before P-3 renders the production role: a separately authorized read-only check confirms the production branch name (or, if no branch exists yet, confirms the documented rule for this app and environment). If it is not `production`, stop and amend the template parameters |

No other preview-specific value was found in `app/` or `lib/`.

## 4. Acceptance tests

| AT   | Status                                                                                               | Evidence                                                     | What remains                                                                                                                                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AT-1 | Verifier core covered by local tests                                                                 | `docs/evidence/crypto/der-signature-verifier.md`             | The `/verify` UI (9.1), then 12.2 in preview                                                                                                                                                             |
| AT-2 | Passed in preview (Task 4.3)                                                                         | `docs/evidence/database/preview-rls-validation.md`           | Rerun in 12.2; production in 14.5                                                                                                                                                                        |
| AT-3 | Passed in preview (Task 4.3)                                                                         | `docs/evidence/database/preview-rls-validation.md`           | Rerun in 12.2; production in 14.5                                                                                                                                                                        |
| AT-4 | Application half passes locally; IAM half passed in preview under the earlier Nova policy (Task 6.3) | `docs/evidence/security/preview-runtime-policy.md`           | The live IAM denials have not been exercised under the gpt-oss policy. They need a temporary preview-only harness, as in Task 6.3 (critical path step 3). Production relies on policy-hash parity (14.5) |
| AT-5 | Passed in preview (Task 7.2)                                                                         | `docs/evidence/inference/preview-usage-admission.md`         | Rerun through `/api/infer` after 10.1 in 12.2                                                                                                                                                            |
| AT-6 | Passed in preview (Task 8.3)                                                                         | `docs/evidence/receipts/receipt-failure-and-latency-live.md` | Rerun in 12.2 only if the signing path changes (8.4 changes key selection)                                                                                                                               |
| AT-7 | Pending                                                                                              | none                                                         | Task 11.3                                                                                                                                                                                                |
| AT-8 | Pending                                                                                              | none                                                         | Task 9.1, then 12.2                                                                                                                                                                                      |

## 5. Operating risks

- **Shared daily cap:** the admission cap is 100 attempts per UTC day for the whole deployment (`migrations/20261230120000_create_receipts_and_usage_counters.sql:153`), shared by every judge and every user; guests also have 5 per hour per IP pseudonym (line 152). A busy judging day can exhaust it, and requests then return 429. Changing it needs a Spec amendment and a migration.
- **Email quotas:** sign-up depends on Auth verification email delivery. The production sending quota has not been measured (P-10). Judges can still use guest mode after Task 10.1.
- **Cost:** Bedrock, KMS `Sign` and CloudWatch cost scale with the daily cap. The dated estimate is due in Task 13.1. Basic plan and no overage stay a gate (U-9).
- **Dependency:** the Better Auth advisory stays open until an official `auth-js` release adopts the fix (see the risk review).
- **Latency:** measured for one user and short outputs only (U-7 residual risk; the worst-case timeout budget exceeds 60 seconds).

## 6. Ordered AWS write steps

Each step needs explicit Product Owner authorization given for that step. Read-only checks before and after each step are part of the same authorization.

1. Preview deployment for Task 8.4 (sets `SOVEREIGNTY_SIGNING_KEY_ID` in preview).
2. Preview deployments for Tasks 10.1, 10.2 and 9.1, and the live checks.
3. Temporary preview-only AT-4 harness deployment under the gpt-oss policy, then restoration of the approved preview deployment.
4. Production KMS key creation and key policy (P-1).
5. Production execution role creation from the templates (P-3), then the switch to `FULL` mode (P-4).
6. Production Bedrock integration (P-5).
7. Production variables (P-6).
8. Only if Amplify requires it: the documented minimum empty-environment operation (no application code, no live backend).
9. Merge of the Release 1 commit containing the production manifest key (14.3; GitHub, not AWS).
10. First production deployment with backend and migrations from that commit (14.4).
11. Production runtime log retention (P-9).
12. Safe production acceptance subset (14.5), including synthetic test users and their deletion.
13. For each later release: a preview deployment, the abbreviated gate, then a production deployment of the approved commit (14.3–14.5).
