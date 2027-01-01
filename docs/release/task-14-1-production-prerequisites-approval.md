# Task 14.1: production prerequisites approval request

**Status:** awaiting Product Owner approval

**Prepared:** 2027-01-01. Nothing here is a production action. No production resource was created or changed, and no AWS write was made to prepare this document. Every pricing figure was read on 2027-01-01 from the URL beside it.

The approval scope is stated in section 9, after the prerequisites it refers to.

## 1. Current state

| Item | State |
| --- | --- |
| `main` | R2 `3d190e6267a197935679833a57d7025ca1886710` (squash of PR #49; tree `6a07064c…`) |
| Preview | Deployment `kre6hwdt6k`, source R2, 26 deployments, `SOVEREIGNTY_SIGNING_KEY_ID` set to the preview key ID, role mode `FULL`. The Release 1 gate ran on `1m5drvsg2y` (source R1). The sign-out evidence is in [PR #50](https://github.com/KevinSsteve/sovereignty-receipt-amplify/pull/50) |
| Production | Environment `production` exists (`SCOPED`, created with the app), with no deployment, no backend branch, no variables and no integration |
| Production dependency risk | Option A accepted on 2027-01-01 with six conditions: [`production-dependency-risk-review.md`](../security/production-dependency-risk-review.md) |

## 2. Preview acceptance evidence available

### Acceptance tests

| AT | Status | Evidence | Remains |
| --- | --- | --- | --- |
| AT-1 | Passed live in preview (desktop and a mobile viewport, Chromium): a changed value, an altered signature and a changed word fail as expected, and whitespace alone still verifies | [`release-1-preview.md`](../evidence/release/release-1-preview.md), [`verify-page-local.md`](../evidence/verify/verify-page-local.md) | Real-device check (Task 12.2); production (14.5) |
| AT-2 | Passed in preview (Task 4.3) | [`preview-rls-validation.md`](../evidence/database/preview-rls-validation.md); one RLS-scoped read repeated in the Release 1 gate | Rerun in 12.2; production in 14.5 |
| AT-3 | Passed in preview (Task 4.3) | [`preview-rls-validation.md`](../evidence/database/preview-rls-validation.md) | Rerun in 12.2; production in 14.5 |
| AT-4 | Application half passes. IAM half passed under the earlier Nova policy (Task 6.3) | [`preview-runtime-policy.md`](../evidence/security/preview-runtime-policy.md) | **Live denials under the gpt-oss policy not exercised.** They need a temporary preview-only harness with its own code-enforced expiry |
| AT-5 | Passed in preview (Task 7.2) | [`preview-usage-admission.md`](../evidence/inference/preview-usage-admission.md) | Rerun through `/api/infer` in 12.2 |
| AT-6 | Passed in preview (Task 8.3) | [`receipt-failure-and-latency-live.md`](../evidence/receipts/receipt-failure-and-latency-live.md) | Rerun in 12.2 only if the signing path changes |
| AT-7 | Pending | none | Task 11.3 (database-side search for guest rows, and the log search) |
| AT-8 | Passed live in preview on a 390×844 mobile viewport (Chromium) | [`release-1-preview.md`](../evidence/release/release-1-preview.md) | Real iOS device (Task 12.2) |

### Tasks completed

- Tasks 4.1 (reopened and fixed; closing evidence in PR #50), 4.2, 4.3, 7.2, 7.3, 7.M, 8.1, 8.2, 8.3, 8.4, 9.1, 10.1 and 10.2 are complete.
- Task 7.4 is superseded.
- Evidence: [`release-1-preview.md`](../evidence/release/release-1-preview.md), [`receipt-failure-and-latency-live.md`](../evidence/receipts/receipt-failure-and-latency-live.md), [`in-region-gpt-oss-m5e-runtime-acceptance.md`](../evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md).
- **Not done:** Tasks 9.2, 11.1 to 11.3, 12.1 to 12.3 and 13.1 to 13.3. They are the Release 1 gate steps before Task 14.3.

## 3. Unresolved assumptions (design section 13)

| ID | Status |
| --- | --- |
| U-1 | Read on 2026-12-31 (lifecycle `ACTIVE`, on demand, text in and out). Re-read before Task 14.2, before the release candidate and before submission |
| U-2 | Resolved for the application runtime path (M5-E) |
| U-3 | Superseded / not applicable (direct In-Region target) |
| U-4 | Resolved (2026-12-30): `CloudFront-Viewer-Address` |
| U-5 | Resolved (2026-12-31, M5-E) |
| U-6 | Resolved for preview (role and integration inspected, hashes unchanged at every gate). Production parity is checked by hash comparison in Task 14.2 and again after Task 14.4 |
| U-7 | Resolved for the measured workload (Task 8.3); residual risk that the worst-case timeout budget exceeds 60 seconds |
| U-8 | **Open.** Production reachability, including from a mobile network (Task 14.4). Preview was reached anonymously without cookies |
| U-9 | **Open.** The CLI shows no plan, overage or billing field (`app get` and `env get` on 2027-01-01 show only `DatabaseUsage` and `Security.Firewall`). Capture the plan and no-overage evidence before release and again before submission |

## 4. Task 14.2 prerequisites to approve

### P-1: production KMS key and key policy

- **What:** a single-Region `ECC_NIST_P256`, `SIGN_VERIFY` KMS key in `eu-west-1`, with the reviewed final key policy (root-recovery statements, administrator, setup reader, and `Sign` for the production execution role only). The same two-phase order as preview applies (bootstrap, then final), because the role policy names the key and the key policy names the role.
- **Code gap to fix before P-1 (found while preparing this request):** `lib/security/kms-key-policy.mjs` validates that the runtime principal is the preview role (`PREVIEW_EXECUTION_ROLE_NAME`, used at line 221), so the production key policy cannot be rendered or checked until a reviewed change makes the role name a parameter. This is a small local change with tests and needs no AWS call. It is not part of this approval request; flag it so the approval of P-1 can depend on it.
- The production public key then goes into `public/keys/v1.json` as a second active key in Task 14.3, which Task 8.4 already supports.

### P-3 and P-4: production execution role, and `FULL` mode

- **What:**
  - A role rendered from `infra/iam/execution-role-policy.template.json` and `execution-role-trust.template.json`. Proposed names: `sovereignty-receipt-production-execution` and `sovereignty-receipt-production-execution-policy`.
  - Its normalized permissions hash must equal preview's `5f286d71…7ece` after only the approved substitutions, and the trust hash must equal `52510448…8cb4`.
  - Then the production environment is switched to `FULL` mode with that role: `aws amplifygen3 env edit --env production --role-arn … --role-permissions-mode full`. The CLI help says: "'full' gives the app every permission attached to the role; use it for custom integrations, or when the scoped policy would be longer than the 2,048-character limit AWS sets for it."
- **Backend branch (Phase B3 result):**
  - A `production` environment exists with no branches, so there is no branch to read back.
  - The local CLI help (`aws amplifygen3 deploy help`) says: "Amplify picks the branch: production in the production environment, and source-upload in any other environment. It creates the branch, with a new database, the first time a deploy needs it." For `--branch-arn` it says: "In the production environment only the production branch is accepted."
  - The code expects `production` (`lib/security/execution-role-policy.mjs`). The branch name is confirmed at the first production readback (Task 14.4). The P-3 blocker in the readiness plan stays open for the reviewer.

### P-5: production Bedrock integration

- **What:** connect the existing gpt-oss integration (`openai.gpt-oss-20b-1:0`, `eu-west-1`, direct model, no profile) to the production environment. It registers no new resource: the CLI help says "one integration can be connected to environments in several apps" and "Connecting to an environment that is already connected does nothing". Naming is a Product Owner choice: keep `sovereignty-receipt-bedrock-gpt-oss-preview`, or register a second integration with a production name for the same model.
- **Variables:** `BEDROCK_MODEL_ID` and `BEDROCK_REGION` **come from the integration and must not be set by hand.** The preview variable readback shows both with the integration as their source, and the CLI help says "A variable with the same name as one provided by an integration cannot be set" and "Your app gets BEDROCK_REGION, plus BEDROCK_MODEL_ID (the model or profile id) when --arn is passed".

### P-6: the four production variables

| Variable | Type | Value |
| --- | --- | --- |
| `SOVEREIGNTY_GUEST_HMAC_KEY` | SENSITIVE, scope ALL | A new random production-only value, never reused from preview |
| `SOVEREIGNTY_KMS_KEY_ARN` | SENSITIVE, scope ALL | The production key ARN from P-1 |
| `SOVEREIGNTY_SIGNING_KEY_ID` | PLAINTEXT, scope ALL | The production key's SPKI fingerprint (from `GetPublicKey` in P-1) |
| `SOVEREIGNTY_APPLICATION_VERSION` | PLAINTEXT, scope ALL | The approved release commit, set before each production deployment (Task 14.4) |

### Minimum empty-environment operation: not needed

The CLI help (`aws amplifygen3 env create help`) says: "Every app already has preview and production environments, created by aws amplifygen3 app create." The production environment already exists, so the role, the integration and the variables can be attached to it without creating any environment and without any deployment. The documented empty-environment operation is therefore not required.

## 5. Expected cost (read 2027-01-01)

The bound uses the admission cap of 100 attempts per UTC day: **3,100 requests in a 31-day month**. Each admitted request makes one Bedrock call and one KMS `Sign` (up to 3 signs with database conflicts, authenticated path only).

| Item | Source | Rate read | Monthly figure |
| --- | --- | --- | --- |
| KMS key | https://aws.amazon.com/kms/pricing/ | $1 per key-month, prorated hourly | $1.00 |
| KMS `Sign` (ECC 256) | same | $0.15 per 10,000 requests, excluded from the free tier | measured use 3,100 signs = $0.05; worst case 9,300 signs = $0.14 |
| Bedrock `gpt-oss-20b`, Standard | https://aws.amazon.com/bedrock/pricing/ | **The extract shows only Asia Pacific (Sydney): $0.0721 per 1M input tokens and $0.3090 per 1M output tokens. The `eu-west-1` (Ireland) rate for this model was not in the fetched text.** For a comparable OpenAI model the Ireland rate is about 1.11 times Sydney (GPT OSS Safeguard 20B: $0.08 and $0.23 in Ireland, against $0.0721 and $0.2060 in Sydney) | See below, using an assumed ceiling of $0.10 per 1M input and $0.40 per 1M output, about 1.3 times Sydney |
| Amplify hosting, compute and database | https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html | Basic $0 per month, **no overage on Basic**. Allowances: 5 vCPU-hours and 400 GB-hours of compute including builds, 1 million CDN requests, 100 GB of transfer, 100 BCU-hours per backend, up to 2 GB-months of database storage (1 GB-month per branch). Limits: 2 environments per app, 2 backends per account. Pro is $20 per month with overage optional | $0 on Basic, if the account is on Basic (U-9 is open). Production would be the account's second backend. Preview's backend used 0.0917 BCU-hours so far (`DatabaseUsage`) |
| CloudWatch Logs | https://aws.amazon.com/cloudwatch/pricing/ | The fetched extract gives US East examples only (ingestion $0.50 per GB for vended logs, storage $0.03 per GB). The Ireland rates were not read | Under $0.10 per month: the app logs one short structured line per request (about 0.4 KB), so even 100 MB a month at a ceiling of $1 per GB is $0.10 |

**Bedrock arithmetic** (ceiling rate $0.10 in, $0.40 out per 1M tokens):
- **Measured workload:** 81 input and 36 to 48 output tokens per request (Task 8.3 and M5-E). 3,100 requests give 251,100 input tokens ($0.025) and 148,800 output tokens ($0.060), about **$0.09**.
- **Worst case:** the 4,000-byte prompt limit, taken as 4,000 input tokens, and 512 output tokens per request. That gives 12.4M input tokens ($1.24) and 1.587M output tokens ($0.63), about **$1.88**.

| Bound | Total per month |
| --- | --- |
| Measured workload (KMS $1.05, Bedrock $0.09, logs under $0.01, Amplify $0) | about **$1.15** |
| Worst case (KMS $1.14, Bedrock $1.88, logs $0.10, Amplify $0) | about **$3.1** |

The US$10 AWS Budget from Part A stays an operator control, not a hard stop. The Bedrock Ireland rate and the CloudWatch Ireland rates were not read, so the reviewer should confirm them on the AWS pricing pages before approving. If the account is on a paid Amplify plan, add $20 per month for Pro.

## 6. Rollback plan

| Prerequisite | How to undo | What cannot be undone |
| --- | --- | --- |
| P-1 key and key policy | `DisableKey` (allowed to the administrator by the reviewed policy) stops signing. A policy change reviewed in advance can add `ScheduleKeyDeletion`; a key pending deletion is not charged, and `CancelKeyDeletion` is allowed during the waiting period | Deletion itself. `ScheduleKeyDeletion` is deliberately absent from the reviewed policy (also from the root-recovery statements), so deleting needs an approved policy change first, then a **7 to 30 day waiting period**. Once deleted, receipts signed by the key still verify through the public key in the manifest, but the key can never sign again |
| P-3 role | Detach it from the environment (`env edit --role-arn` back to the Amplify default role, mode `scoped`), then delete the role | Nothing beyond IAM history. A deployment that already ran used the role |
| P-4 `FULL` mode | `env edit --role-permissions-mode scoped` | Nothing |
| P-5 integration | Disconnect it from the production environment (the integration and the model stay) | Nothing. The variables it supplies disappear from the next deployment |
| P-6 variables | `var unset` for the four variables | Values of sensitive variables that were already in a deployment's build-time snapshot stay in that deployment |
| Deployments (Task 14.4 onward) | A clean-export redeploy of the last approved commit with the matching `SOVEREIGNTY_APPLICATION_VERSION`. **Never `rollback` or `promote`.** | The previous deployment's variable snapshot and its source stay. See the skew-protection effect below: pages already open keep talking to the deployment that served them |

## 7. Skew-protection options for production

**What is measured.** The preview environment has skew protection enabled, with a cookie lifetime of 86,400 seconds (`Web.SkewProtectionConfig` read on 2027-01-01). In the Task 4.1 live run, after deployment `kre6hwdt6k` superseded `1m5drvsg2y`:
- A navigation request returned the new build and set a new `__odpl` cookie.
- A non-navigation request and a Next.js data request, each carrying the old `__odpl` cookie, were still served by the **superseded** deployment (0.7 and 1.9 minutes after supersession).
- The same requests with no cookie, or with the new cookie, got the new deployment.

The end of the window (24 hours) was not measured. The details are in the evidence of [PR #50](https://github.com/KevinSsteve/sovereignty-receipt-amplify/pull/50).

The CLI exposes `env edit --skew-protection enable|disable` and `--skew-cookie-max-age` (0 to 604800 seconds, "How long, in seconds, a visitor keeps being served by the deployment their page was loaded from"). Enabling on an environment with no stored value needs both flags together.

| Option | Effect | Trade-offs |
| --- | --- | --- |
| Keep 24 hours (the default) | An open page keeps calling its own deployment for up to a day | A page never breaks across a release. The cost: a fix or restoration deploy does not reach open pages for up to 24 hours, so a known-bad deployment can keep serving requests from pages that loaded it. A temporary harness deployment keeps its own code-enforced expiry |
| Shorten (for example minutes to a few hours) | The same, for a shorter window | Open pages move sooner after a fix. A page held open longer than the window may fail when its old assets or server actions no longer match the new deployment, and the user reloads |
| Disable | Every request goes to the active deployment at once | A fix or restoration reaches everyone at once. A deployment during use can break open pages: a server action or script from the old build meets a new build. With few releases and a short demo, that is a small risk |

No recommendation is given here; the reviewer makes it.

## 8. What the Product Owner decides

1. Approve P-1, P-3, P-4, P-5 and P-6 as listed (all or a subset), or ask for changes.
2. Settle the two points the reviewer should check first: the P-1 code change, and the Bedrock and CloudWatch Ireland rates.
3. Decide whether the P-3 blocker is resolved by the CLI help, or wait for the first production readback.
4. Choose the skew-protection setting for production, or defer it to a later gate.
5. The Product Owner marks Task 14.1 complete later, through a final approval commit. Until then Task 14.1 stays open.

## 9. Approval scope

This approval authorizes only the Task 14.2 prerequisites listed above. It does not authorize any production application deployment or live backend before Task 14.3 completes.
