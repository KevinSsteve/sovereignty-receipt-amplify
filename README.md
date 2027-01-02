# Sovereignty Receipt

Next.js and AWS Amplify Gen 3 app for the Sovereignty Receipt hackathon MVP.

## Public preview

https://preview-ubad--sovereignty-receipt.amplify.app

The preview is public competition evidence. It is not the final MVP. It provides verified email sign-in and, for signed-in users only, `POST /api/infer`: one answer with a KMS-signed, persisted receipt, or no answer at all. It does not yet provide guest inference, a receipt list or export, or a verification page.

## Path to submission

Production is not deployed yet. The target for Release 1 in production is 6 January 2027, through the gate and dates in the [critical path to submission](.kiro/specs/sovereignty-receipt-mvp/tasks.md#critical-path-to-submission-amended-2026-12-31). Production still waits on the prerequisites in the [production readiness plan](docs/release/production-readiness-plan.md) and on the Better Auth decision in Task 14.1 ([risk review](docs/security/production-dependency-risk-review.md)).

## Inference target (Task 7.M complete)

- **Target:** the direct In-Region Amazon Bedrock model `openai.gpt-oss-20b-1:0` in `eu-west-1`, with no inference profile, non-streaming `Converse`, policy `eu-in-region-v1`.
- **Receipts:** new receipts use schema `2.0`. Historical schema `1.0` receipts and vectors (including the real preview KMS vector) stay verifiable.
- **Retention:** the account data-retention mode was set to `none` and read back during Task 7.M M3-R, and re-read before M5-E. Evidence: [`docs/evidence/inference/in-region-gpt-oss-m3-evidence.md`](docs/evidence/inference/in-region-gpt-oss-m3-evidence.md).
- **Runtime acceptance passed (Task 7.M M5-E, 2026-12-31).** Evidence: [`docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`](docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md).
  - One synthetic preview runtime acceptance call succeeded under effective Bedrock data-retention mode `none`, with model invocation logging absent.
  - Direct In-Region routing and the runtime identity were corroborated through CloudTrail.
  - **M5 and Task 7.M are complete.**
  - AWS qualifies `none` with "except as the AWS Service Terms describe for content that automated systems flag as potential CSAM" (see the migration plan); that exception stays disclosed. This is evidence for the documented path only: not general production availability, and no stronger provider guarantee than the cited cumulative evidence.
- **Deployed preview:**
  - active deployment `5d3hxlyexp`, a manual clean export of `main` `474a5d8035759fef35375624f7fb23d61f7201cf`, with `SOVEREIGNTY_APPLICATION_VERSION` set to the same commit;
  - the direct gpt-oss role and integration stay active;
  - **never promote or restore:** `t6plmizzol` and `ggszi78agy` (chain-order defect), `wayta1fpcq` (Task 8.3 fault configuration) or `wlya0zeqf5` (retired harness). Restore only by a clean-export deploy of `474a5d8…` or a later reviewed commit, with the version variable set to the same commit.
- **`/api/infer` is deployed to preview. Tasks 8.2 and 8.3 are complete.**
  - **Chain-order defect fixed and validated live:** the read-latest statement had ordered by the text cast of the sequence, so chains stopped at 10 receipts. The fix is deployed in `5d3hxlyexp`, and one user's chain reached sequence 21. Defect record: [`docs/evidence/receipts/receipt-chain-order-defect.md`](docs/evidence/receipts/receipt-chain-order-defect.md).
  - **Task 8.3 (failure behavior and latency):** a KMS failure after a successful model response returned 503 `NO_RECEIPT` with no answer and no row (AT-6).
  - **U-7 resolved for the measured workload:** a first-after-deploy candidate took 3,002 ms, and twenty sequential warm requests had p95 861 ms and max 893 ms, all below the 60-second hosting-compute timeout. These are client-observed round trips for one user and one short prompt; no load test was run. Evidence and limits: [`docs/evidence/receipts/receipt-failure-and-latency-live.md`](docs/evidence/receipts/receipt-failure-and-latency-live.md).
  - It is authenticated-only until Task 10.1. A request without a verified session gets 401 `INVALID_SESSION`, and guest inference is not available yet.
  - Receipt-or-nothing acceptance passed live for one single request and for three concurrent requests, which produced the continuous chain 1 → 2 → 3.
  - Evidence: [`docs/evidence/receipts/authenticated-infer-route-live.md`](docs/evidence/receipts/authenticated-infer-route-live.md). It contains no test content or identifiers, and none may be added.
- **G0 and U-3:** superseded / not applicable. The AWS Support case is not a dependency.
- **Next:** the remaining MVP tasks (9 to 15). Guest inference is still unavailable (Task 10.1).
- **Production:** untouched. The Better Auth advisory still blocks production.

Plan: [`docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md`](docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md). M4 evidence: [`docs/evidence/inference/in-region-gpt-oss-m4-local.md`](docs/evidence/inference/in-region-gpt-oss-m4-local.md).

## Current scope

Tasks 2.1, 2.2, 3.1, 3.2, 4.1, 4.2 and 4.3 are complete. The app and its Amplify-managed backend (Auth, PostgreSQL branch and Data API) are deployed only to the built-in `preview` environment. The mandatory built-in `production` environment has no active deployment, no backend branch and no published content.

The current app contains:

- public landing page;
- `/signin`: email-and-password sign-up, sign-in and sign-out with mandatory email verification;
- receipts placeholder;
- public verifier placeholder;
- liveness-only `GET /api/health` route;
- authenticated-only `POST /api/infer` route (Task 8.2): one answer with a KMS-signed, persisted receipt, or no answer.

The `receipts` and `usage_counters` tables exist in `preview`. `receipts` includes permanent, content-free synthetic rows: 2 Task 4.3 RLS fixtures, 4 Task 8.2 live-acceptance receipts and 31 Task 8.3 receipts, all owned by deleted synthetic users. The append-only rule keeps them. `usage_counters` may contain bounded counters left by preview acceptance tests until their windows expire and later admissions clean them up. The authenticated `/api/infer` route is the only inference path. No guest inference, verification UI, receipt list or export, Git deployment connection, custom domain or production deployment exists.

The fail-closed pre-invocation pipeline (Task 7.1) is now wired to the deployed authenticated-only `POST /api/infer` route. It performs strict request parsing, override refusal, authoritative session validation, exact `eu-in-region-v1` policy and integration validation, receipt-runtime readiness, mandatory usage admission and Bedrock invocation. Missing or invalid sessions stop before admission and Bedrock. The guest-capable stages remain in the shared pipeline for Task 10.1, but the deployed route uses the authenticated-only entry point. Evidence: [`docs/evidence/inference/pre-invocation-pipeline.md`](docs/evidence/inference/pre-invocation-pipeline.md).

## Email authentication (Task 4.1, complete in preview)

Email verification is link-based, which is the official Amplify behavior: sign-up sends a verification email, opening the link verifies the address without signing the user in, and the user then signs in with email and password. An unverified address cannot sign in, and every sign-in and sign-up failure shows a generic message. The server derives the signed-in user only from the Amplify `getUser()` lookup.

The preview evidence, including the verification-link and natural-expiry limits, is in [`docs/evidence/auth/preview-email-auth.md`](docs/evidence/auth/preview-email-auth.md). Earlier local work is in [`docs/evidence/auth/local-email-auth.md`](docs/evidence/auth/local-email-auth.md).

Open dependency risk, accepted for preview only and prohibited for production: [`docs/security/dependency-risk-acceptance.md`](docs/security/dependency-risk-acceptance.md).

Client-IP source selection (U-4) is closed for the current Amplify-hosted architecture: guest limits will use `CloudFront-Viewer-Address`. Guest inference does not exist yet: `/api/infer` is authenticated-only until Task 10.1. The Bedrock adapter (non-streaming, one attempt, sanitized errors; since Task 7.M M4 it targets the direct In-Region model above) and the allowlisted structured logger serve the authenticated route. No answer is returned without a signed, persisted receipt (Task 8.2). See [`docs/evidence/inference/bedrock-adapter-local.md`](docs/evidence/inference/bedrock-adapter-local.md). **Task 7.2 (usage admission) is complete and AT-5 passed in `preview`.**

- **How it works:** the server code normalizes the header with `ipaddr.js`, HMAC-pseudonymizes the canonical address bytes, and calls `private.admit_request` through `db-js`. The raw IP is never stored.
- **What the live tests showed:** 5 per guest hour under concurrency, authenticated requests counted against the daily cap only, a daily cap of 100 under mixed concurrency, and atomic rollback.
- **HMAC secret boundary:** `SOVEREIGNTY_GUEST_HMAC_KEY` exists only in `preview`, as a sensitive Amplify variable with scope `ALL`. The build therefore also receives it, which is accepted under the documented build trust boundary. It never reaches browser code, and it has no `NEXT_PUBLIC_` variant. Production has none.
- **Test counters:** rows written by the tests are left to expire with their hour and day windows, and later admissions clean them up.

Evidence: [`docs/evidence/inference/preview-usage-admission.md`](docs/evidence/inference/preview-usage-admission.md), with the design in [`docs/evidence/inference/usage-admission-local-design.md`](docs/evidence/inference/usage-admission-local-design.md). Any change to hosting, proxying, CDN or origin exposure requires revalidation. Evidence: [`docs/evidence/preview/client-ip-source-decision.md`](docs/evidence/preview/client-ip-source-decision.md).

## Prerequisites

- Node.js 24 or later
- npm 11 or later
- AWS CLI v2 `2.43.0` or later from the official installer; `2.43.0` is the first official changelog release that includes `amplifygen3`
- Docker or Finch, only to run a full local backend (Auth and PostgreSQL). The checks below need no container runtime.

## Local dependency setup

```bash
npm ci --ignore-scripts
```

Lifecycle scripts are disabled by project security policy (see "Amplify configuration" below).

## Validation

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Run all checks together with:

```bash
npm run check
```

The release checks (Task 12.1) add the browser tests, the dependency audit against the accepted advisories, the secret scan and the generated-file check, in one command: `CHROMIUM_PATH=/path/to/chromium npm run check:release`. See [`docs/operations/release-checks.md`](docs/operations/release-checks.md). CI runs it on every pull request.

`npm audit` is not clean. It reports three high entries for one known advisory (GHSA-q747-mqgr-4gh7) in a transitive dependency of the official Amplify Auth package: `better-auth`, `@aws-amplifygen3/auth-js`, and `@aws-amplifygen3/db-js`, which depends on `auth-js`. They are accepted for `preview` development only, and production stays blocked. See [`docs/security/dependency-risk-acceptance.md`](docs/security/dependency-risk-acceptance.md).

## Local development

```bash
npm run dev
```

The development server is optional and is not started by the validation workflow. Without a backend, `/signin` reports that authentication is not configured, and the other pages work as normal.

A full local Auth backend uses the official Amplify local workflow, `aws amplifygen3 local run`, which needs Docker or Finch. It runs entirely on your machine and creates no AWS resources. Ordinary setup never requires deploying anything to AWS.

## Amplify configuration

The current `amplify.jsonc` on `main` has an **active** `backend.auth` block:

- email-and-password sign-in with `requireEmailVerification: true`;
- passwords of 12 to 128 characters;
- no plugins.

The backend is deployed only to `preview`. There it consists of Amplify-managed Auth, a PostgreSQL backend branch and the Data API. Task 4.2 is complete in `preview`. Its migration, `migrations/20261230120000_create_receipts_and_usage_counters.sql`, **is applied in `preview`** and is now **immutable**: never edit it, and put any schema change in a new migration. It created the `receipts` and `usage_counters` tables and the private admission and append-only functions. `public.receipts` includes permanent, content-free synthetic rows: 2 Task 4.3 fixtures, 4 Task 8.2 live-acceptance receipts and 31 Task 8.3 receipts. All are owned by deleted synthetic users and remain append-only in `preview`. `public.usage_counters` may contain bounded counters left by preview acceptance tests until their windows expire and later admissions clean them up. Production has received neither table, because production has no backend branch or active deployment. Browser roles (`anon`, `authenticated`) remain restricted by RLS and the approved grants. Privileged Amplify platform and server roles that bypass RLS are documented and accepted in [`docs/evidence/database/preview-migration-apply.md`](docs/evidence/database/preview-migration-apply.md). Task 4.3 validated RLS through the real Data API: owners see only their own rows, cross-user and anonymous reads are refused or empty, browser writes are denied, and the append-only triggers block administrative `UPDATE`, `DELETE` and `TRUNCATE`. See [`docs/evidence/database/preview-rls-validation.md`](docs/evidence/database/preview-rls-validation.md).

`production` has no active deployment and no backend branch. **Deploying the current configuration to `production` is prohibited without explicit Product Owner approval**, because it would create a production backend.

`amplify.jsonc` must stay strict JSONC (no trailing commas, which `aws amplifygen3 local run` rejects), so it is listed in `.prettierignore`.

### Setup history

The system AWS CLI `2.38.0` did not contain `amplifygen3`. An isolated, signature-verified official AWS CLI `2.44.10` was installed outside the repository without replacing the system CLI. See `docs/evidence/amplify-skill/aws-cli-update.md`.

The original Task 3.1 scaffold was frontend-only, generated with this official local command, which created no AWS resource:

```bash
AWS_AMPLIFY_TELEMETRY=0 <ISOLATED_AWS> amplifygen3 local init \
  --app sovereignty-receipt \
  --type frontend-only \
  --skip-install \
  --output json
```

Task 4.1 then ran `aws amplifygen3 local init --type fullstack --skip-install`, which activated the `backend` block. That change was deployed to `preview` only. The required Next.js adapter is pinned in `package-lock.json`. Machine-local Amplify state (`.secrets/`, `amplify.local.json`) is gitignored and never committed.

### Build security

Amplify cloud builds install dependencies with `npm ci --ignore-scripts`. Lifecycle scripts are disabled because Amplify install/build steps receive the environment execution role's attached permissions. This narrows the build-time supply-chain boundary. A dependency that requires a lifecycle script must not be added silently: it needs explicit review, a documented reason, and a narrowly scoped alternative. The current application installs and builds successfully with lifecycle scripts disabled.

### Preview KMS key and custom role (Task 6.2)

- **Preview KMS signing key:** one `ECC_NIST_P256`/`SIGN_VERIFY` single-Region key exists in `eu-west-1` for `preview` only. It costs about **US$1.05/month**: $1.00 per key-month plus $0.15 per 10,000 signatures, which are excluded from the free tier.
- **Public key manifest:** [`public/keys/v1.json`](public/keys/v1.json), whose fingerprint `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4` is derived from the public key.
- **Real verification vector:** [`tests/vectors/kms/preview-kms-vector-v1.json`](tests/vectors/kms/preview-kms-vector-v1.json). Evidence: [`docs/evidence/security/preview-kms-key-and-vector.md`](docs/evidence/security/preview-kms-key-and-vector.md).
- **Custom preview role (Task 6.3):** `preview` now runs on `sovereignty-receipt-preview-execution` in **`full`** permission mode, so the role's reviewed inline policy is the only runtime enforcement.
- **Bedrock integration (preview only):** since M5-C, `sovereignty-receipt-bedrock-gpt-oss-preview` is the only connected integration, for the direct In-Region model `openai.gpt-oss-20b-1:0` in `eu-west-1`. The earlier `sovereignty-receipt-bedrock-preview` (Nova EU profile) is kept, disconnected. The active deployment `5d3hxlyexp` carries these variables plus `SOVEREIGNTY_KMS_KEY_ARN` (sensitive) and `SOVEREIGNTY_APPLICATION_VERSION`. The app invokes Bedrock only through the authenticated `/api/infer` route.
- **Runtime-policy test (Task 6.3, Nova-era role):** global, non-EU, other-EU and direct-model calls were denied under the earlier Nova policy. Since M5-B the preview role carries the M4 policy for the direct In-Region model; M5-E exercised its allowed path live (one direct-model call through the runtime role); its denials have not been exercised live. Evidence: [`docs/evidence/security/preview-runtime-policy.md`](docs/evidence/security/preview-runtime-policy.md).
- **Production:** untouched, with no key, no custom role and no integration.

### Execution-role design (Task 6.1)

The least-privilege execution-role design is reviewed and committed. The preview role was created in Task 6.2 and attached in `full` mode in Task 6.3. `production` still uses its Amplify-created role in `scoped` mode.

- `infra/iam/` holds one permissions template and one trust template for both environments, with named placeholders only.
- `lib/security/policy-normalizer.mjs` normalizes and hashes the rendered policies. Preview and production must produce the same hash.
- Details: [`docs/evidence/security/execution-role-policy-design.md`](docs/evidence/security/execution-role-policy-design.md).

**Build-role threat boundary:**

- `deploy.install` and `deploy.build` receive all permissions of the environment role, in either permission mode.
- `full` mode, which KMS signing will need, also removes the runtime session-policy restriction.
- The build can therefore reach the backend, Bedrock and KMS `Sign`. **The signing key is not isolated from the build, and a receipt is not a build-proven attestation.**
- Production deploys only from an approved public commit.
- Lifecycle scripts stay disabled, lockfile changes are reviewed, and dependencies stay minimized and audited.
- Arbitrary build scripts are prohibited.
- No pull request from an untrusted contributor is deployed with the privileged role without review.

Do not run `aws amplifygen3 create` or `aws amplifygen3 deploy` without the approval required by the Feature Spec.
