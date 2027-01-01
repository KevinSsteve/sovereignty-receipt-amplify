# Task 14.1: production prerequisites approval request

**Status:** approved by the Product Owner on 2027-01-01

**Prepared:** 2027-01-01. Nothing here is a production action. No production resource was created or changed, and no AWS write was made to prepare this document. Every pricing figure was read on 2027-01-01 from the URL beside it.

The approval scope is stated in section 9, after the prerequisites it refers to.

## 1. Current state

| Item | State |
| --- | --- |
| `main` | M52 `e2174f9382732cb4bef037114d7cd387159f2518` (squash of PR #52; tree `902a53c1918f745b1962a8e96eb197d9770da756`) |
| Preview | Deployment `kre6hwdt6k`, source R2, 26 deployments, `SOVEREIGNTY_SIGNING_KEY_ID` set to the preview key ID, role mode `FULL`. The Release 1 gate ran on `1m5drvsg2y` (source R1). The sign-out evidence is in [`sign-out-host-cookie-fix-live.md`](../evidence/auth/sign-out-host-cookie-fix-live.md) |
| Production | Environment `production` exists (`SCOPED`, created with the app), with no deployment, no backend branch, no variables, no integration connection and no `sovereignty-receipt-production-execution` role. Read-only preflight of 2027-01-01: [`production-readonly-preflight.md`](../evidence/release/production-readonly-preflight.md) |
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

- Tasks 4.1 (reopened and fixed; closing evidence in [`sign-out-host-cookie-fix-live.md`](../evidence/auth/sign-out-host-cookie-fix-live.md)), 4.2, 4.3, 7.2, 7.3, 7.M, 8.1, 8.2, 8.3, 8.4, 9.1, 10.1 and 10.2 are complete.
- Task 7.4 is superseded.
- Evidence: [`release-1-preview.md`](../evidence/release/release-1-preview.md), [`receipt-failure-and-latency-live.md`](../evidence/receipts/receipt-failure-and-latency-live.md), [`in-region-gpt-oss-m5e-runtime-acceptance.md`](../evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md).
- **Not done:** Tasks 9.2, 11.1 to 11.3, 12.1 to 12.3 and 13.1 to 13.3. They are the Release 1 gate steps before Task 14.3.

## 3. Unresolved assumptions (design section 13)

| ID | Status |
| --- | --- |
| U-1 | Re-read on 2027-01-01 ([`production-readonly-preflight.md`](../evidence/release/production-readonly-preflight.md), B6): `openai.gpt-oss-20b-1:0` in `eu-west-1` is `ACTIVE`, `ON_DEMAND`, text in and text out, `AUTHORIZED` and `AVAILABLE`. Re-read again before Task 14.2, before the release candidate and before submission |
| U-2 | Resolved for the application runtime path (M5-E) |
| U-3 | Superseded / not applicable (direct In-Region target) |
| U-4 | Resolved (2026-12-30): `CloudFront-Viewer-Address` |
| U-5 | Resolved (2026-12-31, M5-E) |
| U-6 | Resolved for preview (role and integration inspected, hashes unchanged at every gate). Production parity is checked by hash comparison in Task 14.2 and again after Task 14.4 |
| U-7 | Resolved for the measured workload (Task 8.3); residual risk that the worst-case timeout budget exceeds 60 seconds |
| U-8 | **Open.** Production reachability, including from a mobile network (Task 14.4). Preview was reached anonymously without cookies |
| U-9 | **Open.** The CLI shows no plan, overage or billing field. The plan shows only in the Amplify console (the Amplify plan and its usage page), so the Product Owner captures it there before release and again before submission. BCU-hours: **0.3417 used this month** of the 100 that Basic gives each backend, read 2027-01-01 17:15Z ([`production-readonly-preflight.md`](../evidence/release/production-readonly-preflight.md)). No overage exists on Basic |

## 4. Task 14.2 prerequisites to approve

### P-1: production KMS key and key policy

- **What:** a single-Region `ECC_NIST_P256`, `SIGN_VERIFY` KMS key in `eu-west-1`, created directly with the production key policy (root-recovery statements, administrator, setup reader, and `Sign` for the production execution role only). Preview's bootstrap phase and temporary vector signer do not apply: production needs no test vector.
- **Production sequence:**
  1. the production execution role with its trust policy only (P-3);
  2. the key, created directly with the production policy rendered from `infra/iam/kms-key-policy-production.template.json`;
  3. `GetPublicKey` and the SPKI fingerprint;
  4. the role's permissions policy with the real key (P-3).
- **Code:** the production key-policy code is in [PR #52](https://github.com/KevinSsteve/sovereignty-receipt-amplify/pull/52) (a reviewed template, strict parameters, a checker, a pinned published hash, and a comparison showing it equals the preview final policy except the runtime signer's Sid and principal). **P-1 can run only after PR #52 is merged.**
- The production public key then goes into `public/keys/v1.json` as a second active key in Task 14.3, which Task 8.4 already supports.

### P-3 and P-4: production execution role, and `FULL` mode

- **What:**
  - A role rendered from `infra/iam/execution-role-policy.template.json` and `execution-role-trust.template.json`. Proposed names: `sovereignty-receipt-production-execution` and `sovereignty-receipt-production-execution-policy`. The preflight confirmed that the role does not exist yet (`NoSuchEntity`).
  - Its normalized permissions hash must equal preview's `5f286d71…7ece` after only the approved substitutions, and the trust hash must equal `52510448…8cb4`.
  - Then the production environment is switched to `FULL` mode with that role: `aws amplifygen3 env edit --env production --role-arn … --role-permissions-mode full`. The CLI help says: "'full' gives the app every permission attached to the role; use it for custom integrations, or when the scoped policy would be longer than the 2,048-character limit AWS sets for it."
- **Backend branch: resolved (reviewer decision).**
  - A `production` environment exists with no branches, so there is no branch to read back. The CLI help (`aws amplifygen3 deploy help`) states the rule: "Amplify picks the branch: production in the production environment, and source-upload in any other environment. It creates the branch, with a new database, the first time a deploy needs it." For `--branch-arn` it says: "In the production environment only the production branch is accepted."
  - The branch appears in the role policy only as the resource of `amplifygen3:Connect`, the backend-branch ARN (`lib/security/execution-role-policy.mjs`). A wrong name denies the database connection and cannot widen access.
  - So the documented rule resolves the blocker. The first production readback in Task 14.4 must show the branch `production`. If it does not, stop before any retry and amend the parameters.

### P-5: production Bedrock integration

- **Recommendation: register a separate production integration.** Register `sovereignty-receipt-bedrock-gpt-oss-production` for the same model ARN and connect it only to production. Changes to the preview integration, such as the AT-4 harness, then never touch production. The command form is the one in [`in-region-gpt-oss-m5c-integration.md`](../evidence/inference/in-region-gpt-oss-m5c-integration.md):
  `aws amplifygen3 integration connect bedrock --name sovereignty-receipt-bedrock-gpt-oss-production --arn arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0 --env production --app sovereignty-receipt`
- The alternative is to connect the existing preview integration to production. The CLI help says "one integration can be connected to environments in several apps" and "Connecting to an environment that is already connected does nothing". It is shorter, but it couples the two environments.
- **Variables:** `BEDROCK_MODEL_ID` and `BEDROCK_REGION` **come from the integration and must not be set by hand.** The preview variable readback shows both with the integration as their source. The CLI help says "A variable with the same name as one provided by an integration cannot be set" and "Your app gets BEDROCK_REGION, plus BEDROCK_MODEL_ID (the model or profile id) when --arn is passed".

### P-6: the production variables set in Task 14.2

Task 14.2 sets three variables. `SOVEREIGNTY_APPLICATION_VERSION` is set in Task 14.4, before the first production deployment.

| Variable | Type | Value | Set in |
| --- | --- | --- | --- |
| `SOVEREIGNTY_GUEST_HMAC_KEY` | SENSITIVE, scope ALL | A new random production-only value, never reused from preview | Task 14.2 |
| `SOVEREIGNTY_KMS_KEY_ARN` | SENSITIVE, scope ALL | The production key ARN from P-1 | Task 14.2 |
| `SOVEREIGNTY_SIGNING_KEY_ID` | PLAINTEXT, scope ALL | The production key's SPKI fingerprint (from `GetPublicKey` in P-1) | Task 14.2 |
| `SOVEREIGNTY_APPLICATION_VERSION` | PLAINTEXT, scope ALL | The approved release commit | Task 14.4 (and before each later deployment) |

### P-14: disable skew protection in production (reviewer recommendation, new)

- **Command:** `aws amplifygen3 env edit --env production --skew-protection disable`.
- **Effect:** every request goes to the active deployment at once, so a fix or restoration deploy reaches every open page at once. Only one commit serves production at a time, which keeps "the deployed source is the approved commit" true.
- **Cost:** a page open across a deployment may need a reload. The only server actions are on `/signin`. `POST /api/infer` keeps its contract across releases, and `/verify` makes no request after it loads.
- **Reversal:** `aws amplifygen3 env edit --env production --skew-protection enable --skew-cookie-max-age 86400`.
- **Preview:** disable it at the start of the AT-4 harness gate, under that gate's own authorization, so that the harness restoration reaches open pages at once and preview matches production.
- Basis: the probe data in section 7.

### Minimum empty-environment operation: not needed

The CLI help (`aws amplifygen3 env create help`) says: "Every app already has preview and production environments, created by aws amplifygen3 app create." The production environment already exists, so the role, the integration and the variables can be attached to it without creating any environment and without any deployment. The documented empty-environment operation is therefore not required.

## 5. Expected cost (read 2027-01-01)

The bound uses the admission cap of 100 attempts per UTC day: **3,100 admitted requests in a 31-day month**. Each admitted request makes one Bedrock call and one KMS `Sign`. The authenticated path can sign up to 3 times with database conflicts, so the worst case uses 3 signs per request.

### Rates

The Bedrock, CloudWatch and KMS rates are the AWS Price List API values for `eu-west-1`, read by the reviewer on 2027-01-01 from the publications below. The builder did not re-fetch these large files. It cross-checked the KMS figures against https://aws.amazon.com/kms/pricing/ and the Basic plan against https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html (both read 2027-01-01).

| Item | Source (publication) | Rate |
| --- | --- | --- |
| Bedrock `gpt-oss-20b`, Standard on-demand, `eu-west-1` | https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/20261229164034/eu-west-1/index.json (2026-12-29T16:40:34Z) | input $0.00008 per 1K tokens (**$0.08 per 1M**), output $0.00035 per 1K tokens (**$0.35 per 1M**). The flex, priority and batch rates do not apply |
| CloudWatch Logs, `eu-west-1` | https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudWatch/20261217171758/eu-west-1/index.json (2026-12-17T17:17:58Z) | custom log data ingested (Standard class) $0.57 per GB; storage $0.03 per GB-month. The Amplify pricing page (https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html, "Costs covered by your plan") says the CloudWatch free tier includes 5 GB of log data each month, shared across ingestion, archive storage and Logs Insights |
| KMS, `eu-west-1` | https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/awskms/20261210175552/eu-west-1/index.json (2026-12-10T17:55:52Z) | $1 per customer managed key version per month; asymmetric requests $0.15 per 10,000 (RSA 2048 excluded). https://aws.amazon.com/kms/pricing/ says `Sign` on asymmetric keys is excluded from the 20,000-request free tier, and a key scheduled for deletion is not charged |
| Amplify hosting, compute and database | https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html | Basic is $0 a month with **no overage**. Allowances are in the subsection below. Pro is $20 a month |

### Arithmetic (3,100 requests)

**Measured workload** (81 input and at most 48 output tokens per request, Task 8.3 and M5-E):
- Bedrock input: 3,100 × 81 = 251,100 tokens × $0.08 per 1M = $0.0201.
- Bedrock output: 3,100 × 48 = 148,800 tokens × $0.35 per 1M = $0.0521. Bedrock total $0.0722, about **$0.07**.
- KMS: $1.00 for the key, plus 3,100 signs / 10,000 × $0.15 = $0.0465 (about $0.05). KMS total about **$1.05**.
- Logs: about 0.4 KB a request, so roughly 1.2 MB a month, inside the 5 GB free tier: **$0**.
- Amplify: **$0** on Basic.
- **Total about $1.12 a month.**

**Worst case** (a 4,000-byte prompt taken as 4,000 input tokens, 512 output tokens, 3 signs per request):
- Bedrock input: 3,100 × 4,000 = 12,400,000 tokens × $0.08 per 1M = $0.992 (about $0.99).
- Bedrock output: 3,100 × 512 = 1,587,200 tokens × $0.35 per 1M = $0.5555 (about $0.56). Bedrock total about **$1.55**.
- KMS: $1.00 for the key, plus 9,300 signs / 10,000 × $0.15 = $0.1395 (about $0.14). KMS total about **$1.14**.
- Logs: $0 inside the free tier. One GB above it would cost $0.57 ingested plus $0.03 stored, at most **$0.60**.
- Amplify: **$0** on Basic.
- **Total about $2.69 a month, or $3.29 with that log ceiling.**

**Cross-check with the reviewer (F3).** The reviewer's figures are $1.12 for the measured workload and $2.69 ($3.29 with the log ceiling) for the worst case. They match these to the cent. They replace the figures in the first version of this request ($1.15 and $3.1), which used an assumed Bedrock ceiling before the Ireland rates were known.

The preview key's existing $1 a month is separate and is not in these totals. The US$10 AWS Budget from Part A stays an operator control, not a hard stop. If the account is on a paid Amplify plan, add $20 a month for Pro.

### Basic plan limits that affect availability

**Facts** (AWS documentation read 2027-01-01):
- Quotas (https://docs.aws.amazon.com/amplify/latest/userguide/quotas-chapter.html):
  - "Max backends per app: 1", a backend "which serves every environment of the app". **The first production deployment therefore creates a second branch, `production`, of the app's one backend. It does not create a second backend.** The first version of this request said otherwise.
  - Max branches per account: up to 10 on Basic, configurable only on paid plans. New accounts can start with reduced backend and branch quotas. A deployment that needs a new branch over the quota fails with `BRANCH_LIMIT_EXCEEDED`.
  - Max concurrent deployments per account: 1 on Basic.
  - Max auth emails per account per day: 100 with the shared sender, across all backends.
- Pricing (https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html):
  - On Basic, each backend gets 100 BCU-hours a month **across all of its branches**, so preview and production share one allowance.
  - Compute is 5 vCPU-hours and 400 GB-hours a month for the whole account, builds included. Past it, server-side compute pauses and builds are blocked until the allowance resets.
  - Past 1 million CDN requests or 100 GB of transfer, Amplify stops serving the website until the reset or an upgrade.
  - Overage is not available on Basic. The billing cycle is the calendar month.
- Capacity (https://docs.aws.amazon.com/amplify/latest/userguide/backend-capacity.html):
  - The backend sleeps after 5 minutes without traffic, and BCU-hours are not metered while it sleeps.
  - On the free plan, Amplify pauses the backend when none of its branches has been used for 7 days, or when it has used up its monthly BCU-hours. It pauses every branch.
  - A paused backend serves no requests, and a request does not resume it. `backend resume` is refused while the BCU-hours are used up, until the count resets on the 1st of the month (UTC) or the plan is upgraded.

**Consequences:**
- Preview testing spends production's backend allowance.
- An exhausted allowance pauses preview and production together until 1 February 2027, unless the plan is upgraded.
- Any client that sends a database-touching request at least every 5 minutes keeps the backend awake. A valid guest `POST /api/infer` runs admission in the database even when the answer is 429.
- Task 11.1's monitor must use the database at least once a day to prevent the 7-day pause, and `/api/health` must bound its database use so that public callers cannot keep the backend awake.
- It is unknown whether a cookie-less `GET /` wakes the backend: `app/page.tsx` calls `getUser()` even without a session cookie, and the SDK then calls the backend's `get-session`. Task 11.1's live check should measure it through Last used.
- GitHub disables scheduled workflows in a public repository after 60 days without repository activity, and can drop queued scheduled runs under load (https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows). This matters for Tasks 11.1 and 15.5.

**Headroom (production preflight, 2027-01-01, [`production-readonly-preflight.md`](../evidence/release/production-readonly-preflight.md)):**
- BCU-hours: 0.3417 used of 100 this month (0.34%).
- Branches: 1 in use plus 1 for `production` is 2, against 10 (documented Basic limit) or 20 (Service Quotas applied value). It fits under both.
- Service Quotas shows the account's applied values (5 backends, 20 branches, 3 concurrent deployments). They differ from the documented Basic limits, and the plan itself shows only in the console.

**Mitigations:**
- Task 11.1's monitor uses the database at least daily, runs twice a day at an off-hour minute, and its live check shows Last used updating.
- `/api/health` bounds its database use.
- BCU-hours are read at every gate (`app get`).
- **Pause runbook:**
  1. Read `app get` for the cause.
  2. After an inactivity pause, run `backend resume` under an authorization.
  3. If the BCU-hours are used up, `backend resume` is refused until 1 February 2027 unless the plan is upgraded. Upgrading to Pro ($20 a month) is a Product Owner decision in the console and needs a Spec amendment, because Basic with no overage is a gate. Then run `backend resume`.

## 6. Rollback plan

| Prerequisite | How to undo | What cannot be undone |
| --- | --- | --- |
| P-1 key and key policy | `DisableKey` (allowed to the administrator by the reviewed policy) stops signing. A policy change reviewed in advance can add `ScheduleKeyDeletion`; a key pending deletion is not charged, and `CancelKeyDeletion` is allowed during the waiting period | Deletion itself. `ScheduleKeyDeletion` is deliberately absent from the reviewed policy (also from the root-recovery statements), so deleting needs an approved policy change first, then a **7 to 30 day waiting period**. Once deleted, receipts signed by the key still verify through the public key in the manifest, but the key can never sign again |
| P-3 role | Detach it from the environment (`env edit --role-arn` back to the Amplify default role, mode `scoped`), then delete the role | Nothing beyond IAM history. A deployment that already ran used the role |
| P-4 `FULL` mode | `env edit --role-permissions-mode scoped` | Nothing |
| P-5 separate production integration (`sovereignty-receipt-bedrock-gpt-oss-production`) | `integration disconnect --name sovereignty-receipt-bedrock-gpt-oss-production --env production --app sovereignty-receipt`, then `integration delete --name sovereignty-receipt-bedrock-gpt-oss-production --yes` (refused while connected). The preview integration is not touched | Nothing. The variables it supplies disappear from the next deployment |
| P-6 variables | `var unset` for the three Task 14.2 variables | Values of sensitive variables that were already in a deployment's build-time snapshot stay in that deployment |
| P-14 skew protection disabled | `env edit --env production --skew-protection enable --skew-cookie-max-age 86400` | Nothing. Requests served while it was disabled went to the active deployment |
| Deployments (Task 14.4 onward) | A clean-export redeploy of the last approved commit with the matching `SOVEREIGNTY_APPLICATION_VERSION`. **Never `rollback` or `promote`.** | The previous deployment's variable snapshot and its source stay. With skew protection disabled in production (P-14), the redeploy reaches every open page at once. In preview, while skew protection is enabled there, pages already open keep calling the deployment that served them |

## 7. Skew-protection options for production

**What is measured.** The preview environment has skew protection enabled, with a cookie lifetime of 86,400 seconds (`Web.SkewProtectionConfig` read on 2027-01-01). In the Task 4.1 live run, after deployment `kre6hwdt6k` superseded `1m5drvsg2y`:
- A navigation request returned the new build and set a new `__odpl` cookie.
- A non-navigation request and a Next.js data request, each carrying the old `__odpl` cookie, were still served by the **superseded** deployment (0.7 and 1.9 minutes after supersession).
- The same requests with no cookie, or with the new cookie, got the new deployment.

The end of the window (24 hours) was not measured. The details are in [`sign-out-host-cookie-fix-live.md`](../evidence/auth/sign-out-host-cookie-fix-live.md).

The CLI exposes `env edit --skew-protection enable|disable` and `--skew-cookie-max-age` (0 to 604800 seconds, "How long, in seconds, a visitor keeps being served by the deployment their page was loaded from"). Enabling on an environment with no stored value needs both flags together.

| Option | Effect | Trade-offs |
| --- | --- | --- |
| Keep 24 hours (the default) | An open page keeps calling its own deployment for up to a day | A page never breaks across a release. The cost: a fix or restoration deploy does not reach open pages for up to 24 hours, so a known-bad deployment can keep serving requests from pages that loaded it. A temporary harness deployment keeps its own code-enforced expiry |
| Shorten (for example minutes to a few hours) | The same, for a shorter window | Open pages move sooner after a fix. A page held open longer than the window may fail when its old assets or server actions no longer match the new deployment, and the user reloads |
| Disable | Every request goes to the active deployment at once | A fix or restoration reaches everyone at once. A deployment during use can break open pages: a server action or script from the old build meets a new build. With few releases and a short demo, that is a small risk |

**Reviewer recommendation (F7): disable skew protection in production (P-14).** Reasons:
- A fix or restoration deploy reaches every visitor at once, instead of up to 24 hours later.
- A known-bad deployment cannot keep serving requests from pages that loaded it.
- With few releases and a short demo, the risk of an open page meeting a new build is small. A visitor who hits it reloads.
- It costs nothing. It is reversed with one command (section 6).

The preview environment is a separate step. Its skew protection is disabled at the start of the AT-4 harness gate, under that gate's own authorization. This document does not authorize it.

## Product Owner decision

Decision of 2027-01-01, in the Product Owner's words (first paragraph of the authorization):

> Aprovo a Task 14.1 nos termos do PR #51 revisado: autorizo somente os pré-requisitos de produção P-1, P-3, P-4, P-5 (integração própria de produção), P-6 (as três variáveis; a versão fica para a 14.4) e P-14 (skew protection desligado em produção). Aceito a regra documentada da branch de produção, com confirmação na 14.4. Não autorizo nenhum deploy de aplicação nem backend ativo em produção antes da Task 14.3.

## 8. What the Product Owner decides

Each decision below was approved by the Product Owner on 2027-01-01, as recommended by the reviewer.

1. **P-1 key and key policy.** **Approved as listed.** PR #52 (production key policy code) must merge first. Task 14.2 creates the key only from the merged policy.
2. **P-3 role.** **Approved as listed.** The Product Owner accepts the documented branch rule, with confirmation in Task 14.4. The branch blocker is resolved by the documented CLI rule (F6). The first production readback in Task 14.4 must show the branch `production`.
3. **P-4 `FULL` mode.** **Approved as listed.**
4. **P-5 integration.** **Approved** as a separate production integration, `sovereignty-receipt-bedrock-gpt-oss-production` (F8). The preview integration is not reused.
5. **P-6 variables.** **Approved as listed:** the three Task 14.2 variables. `APPLICATION_VERSION` is set in Task 14.4.
6. **P-14 skew protection.** **Approved: disabled in production** (F7, section 7).
7. **U-9 plan capture.** Not part of the authorization. The Product Owner captures the Amplify plan and BCU reading in the console. U-9 is captured before Task 14.4, the first production deployment. It does not block Task 14.2, which creates no Amplify-billed resource. The CLI cannot read them.
8. Task 14.1 is marked complete in the approval commit that records this decision.

## 9. Approval scope

This approval authorizes only the Task 14.2 prerequisites listed above. It does not authorize any production application deployment or live backend before Task 14.3 completes.
