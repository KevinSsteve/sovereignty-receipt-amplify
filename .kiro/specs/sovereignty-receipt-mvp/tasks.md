# Sovereignty Receipt MVP Implementation Plan

> **Approval gate:** This is a plan only. Do not execute implementation tasks, create AWS resources, deploy, or commit application changes until the Feature Spec is reviewed and approved. During implementation, ask before production deployment, IAM changes, KMS creation, or other hard-to-reverse AWS actions.

Every task is required unless marked optional. No optional product feature is included. Dependencies name task IDs that must be complete first.

## Critical path

Execute the MVP in this order, without bypassing a gate:

1. Spec approval (Task 0).
2. AWS and competition preflight (Task 1).
3. Amplify skill evidence (Task 2).
4. Local scaffold, then preview (Task 3).
5. Auth and RLS (Task 4).
6. Receipt cryptography (Task 5).
7. Bedrock and KMS boundaries (Task 6).
8. Inference, counters, signing, and persistence (Tasks 7–8 and 10).
9. Verifier and export (Task 9).
10. AT-1 through AT-8 and privacy/security gates (Tasks 11–12).
11. Repository materials and release candidate (Task 13).
12. Production approval, prerequisites, final source commit, and first deployment (Task 14).
13. Video, article, and submission (Task 15).

A task may perform local work in parallel only when its declared dependencies are complete. The production sequence in Task 14 is strictly serial.

## Critical path to submission (amended 2026-12-31)

_(Amended 2026-12-31: release model, requirement 2.10.)_ Production ships in releases. Each release passes the same gate (`design.md` Section 12.5) and needs explicit Product Owner approval. The prerequisite checklist, the acceptance-test status and the ordered AWS write steps are in [`docs/release/production-readiness-plan.md`](../../../docs/release/production-readiness-plan.md). The Better Auth production recommendation is in [`docs/security/production-dependency-risk-review.md`](../../../docs/security/production-dependency-risk-review.md); it is decided only in Task 14.1.

Target dates (proposed by the Product Owner; every deployment and live execution still needs its own authorization):

1. **31 December 2026:** Task 8.3 evidence and this amendment merged. _(Actual: the Task 8.3 evidence merged on 1 January 2027, PR #44; this amendment merges when the Product Owner approves it. No later date moves.)_
2. **By 3 January 2027:** Tasks 8.4, 10.1, 10.2 and 9.1 implemented, deployed to preview and checked live.
3. **2–4 January 2027, in parallel:** Task 14.1 (including the Better Auth decision), the Task 14.2 prerequisites, the U-9 plan evidence, and the AT-4 live denials under the gpt-oss policy (a temporary preview-only harness, as in Task 6.3).
4. **4–6 January 2027:** the Release 1 gate: Tasks 11.1, 11.2, 11.3, 12.1–12.3 and 13.1–13.3.
5. **By 6 January 2027:** Tasks 14.3–14.5; Release 1 in production.
6. **6–9 January 2027:** Task 9.2 and the Release 2 gate, then a production update.
7. **9–12 January 2027:** Tasks 15.1–15.3.
8. **13 January 2027:** Task 15.4; Task 15.5 through judging.

**Release 1 scope:** Tasks 8.4, 9.1, 10.1 and 10.2, plus the gate. **Release 2:** Task 9.2 and anything not ready for Release 1, through an abbreviated gate: Task 12.1, the affected acceptance tests in Task 12.2, Task 12.3, the Task 13.x updates and Tasks 14.3–14.5.

**Per-release dependencies:** Tasks 12.1–14.5 run once per release. Task 12.1 requires Task 9.2 only for the release that includes it. Task 8.4 must be complete before Task 14.3 adds the production key. For Release 1, Task 14.1 approves the production prerequisites before the gate completes (step 3 above); the deployment itself still waits for Tasks 12.3, 13.3 and 14.3.

## 0. Approve the Spec and freeze scope

- [x] **0.1 Review and approve `requirements.md`, `design.md`, and this task plan.**
  - **Depends on:** none.
  - Confirm the fixed MVP usage limits: 4,000 UTF-8 input bytes, 512 output tokens, five guest attempts per IP pseudonym per fixed UTC hour, and 100 deployment-wide attempts per UTC day.
  - Confirm `eu-west-1` as the intended application/backend/KMS source Region.
  - Confirm that the OpenAI-compatible endpoint and API keys remain excluded.
  - **Validate:** Approval records any amendments; Part B and all listed non-goals remain absent.

- [x] **0.2 Re-read the official competition rules and record a dated compliance snapshot.**
  - **Depends on:** 0.1.
  - Record deadline, submission requirements, ship gate, permitted video platforms, article fields, category, licensing, originality, and eligibility requirements from the [official rules](https://builder.aws.com/build/hackathons/f6996585-e410-3e91-911c-cffaf779e7ae/amplify-your-ideas?tab=rules).
  - Do not copy long rule text; link and summarize it.
  - **Validate:** A checklist maps every official submission requirement to Tasks 13–15.

## 1. Resolve AWS blockers before application work

- [x] **1.1 Select and verify the exact European Bedrock profile.**
  - **Depends on:** 0.2.
  - From `eu-west-1`, list active system-defined inference profiles and select one exact `eu.*` profile suitable for the demo.
  - Call `GetInferenceProfile`; record the exact profile ARN/ID, model ID, source Region, and every destination model ARN/Region.
  - Reject any profile with a non-EU destination. Do not substitute a global profile.
  - **Validate:** Sanitized evidence shows all destinations in the approved EU set and closes U-1.

- [x] **1.2 Establish the Bedrock retention evidence plan.**
  - **Depends on:** 1.1.
  - Query and record the current account/project data-retention configuration; do not infer provider behavior from application behavior. Nova 2 Lite is `bedrock-runtime`-only and that control plane exposes no per-model retention signal, so no per-model query is planned.
  - Identify the authoritative evidence required for cross-Region destinations and model invocation logging. Open an AWS Support question if current documentation is ambiguous.
  - **Validate:** The required evidence sources and preview verification procedure are documented. U-2 stays open until the future cumulative evidence of design section 8.4 is complete (Task 7.4 gates G1 and G5). U-3 stays open until Task 7.4 gate G0 passes. No provider-level zero-retention claim is made. Plan: `docs/evidence/inference/task-7-4-live-validation-plan.md`. _(Later status, 2026-12-31: U-2 is closed for the application runtime path and U-3 is superseded / not applicable, by Task 7.M M5-E; evidence `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`.)_

- [x] **1.3 Verify the Amplify Gen 3 runtime assumptions.**
  - **Depends on:** 0.2.
  - Confirm the current Amplify Basic allowances/no-overage behavior, supported Node.js version, server execution limits, custom execution-role behavior, and Bedrock integration support for the selected system profile.
  - Confirm how production runtime-log retention is changed from its default.
  - **Validate:** Dated notes close the pricing/workflow portions of U-6, U-7, and U-9 without creating an app.

- [x] **1.4 Define the trusted client-IP validation procedure.**
  - **Depends on:** 1.3.
  - Identify the documented candidate Amplify request property for viewer IP and define preview tests for spoofing, proxy chains, IPv4/IPv6 normalization, and HMAC input stability.
  - **Validate:** The preview procedure and stop condition are documented. U-4 remains open until Task 3.3 proves a trustworthy source.

## 2. Install and document the competition toolchain

- [x] **2.1 Install and verify the AWS Agent Toolkit Amplify skill.**
  - **Depends on:** 0.2.
  - Use the official command `aws agent-toolkit add-skill --skill-name aws-amplify`, restart the agent, and verify the skill is available.
  - Capture tool versions and redacted output.
  - **Validate:** Evidence contains no credential, token, account ID, or secret.

- [x] **2.2 Use the installed skill for the initial Amplify plan/scaffold session.**
  - **Depends on:** 2.1.
  - Give the agent an explicit prompt to use Amplify Gen 3, preserve this Spec, avoid production deployment, avoid extra features, and stop before resource creation if approval is missing.
  - Save a concise sanitized prompt/session excerpt under `docs/evidence/amplify-skill/`.
  - **Validate:** Evidence demonstrates both installation and actual skill use, not merely a command copied into documentation.

## 3. Create the minimal Amplify Gen 3 skeleton and preview

- [x] **3.1 Scaffold the smallest supported Next.js application.**
  - **Depends on:** 1.3, 2.2.
  - Add only landing, sign-in entry, receipts placeholder, verifier placeholder, and health route structure.
  - Generate `amplify.jsonc` with the current `aws amplifygen3` workflow.
  - Add ignore rules for `.amplify/`, `.secrets/`, `amplify.local.json`, dotenv files, credentials, and generated local state.
  - Pin dependencies with a lockfile.
  - **Validate:** Local build, lint, type-check, and secret scan pass; tracked files contain no secret material.

- [x] **3.2 Create an Amplify Basic preview only after explicit approval.**
  - **Depends on:** 3.1.
  - Create/deploy the preview environment with overages disabled. Do not deploy production yet.
  - Capture non-secret app/environment/deployment evidence and preview URL.
  - **Evidence:** `docs/evidence/preview/deployment.md`. For this preview gate, Basic is supported by AWS's documented default plus no paid-plan/overage acceptance; the inspected API did not return the actual account plan, so U-9 remains open for release. Manual `SOURCE_CLI` deployment did not return a Git SHA; provenance is the recorded clean `main` commit, validation, exact command, AWS upload/deployment ID, and clean post-deploy tree, not AWS-native source attestation.
  - **Validate:** Preview is public, `/api/health` responds, plan/no-overage status is recorded, and no legacy Amplify workflow was used.

- [x] **3.3 Complete deployed checks for client IP and platform limits.**
  - **Depends on:** 3.2.
  - Finish Tasks 1.4 and the measured portions of U-7/U-8 that require a real preview.
  - **Validate:** Trusted-IP behavior and basic public reachability are recorded before guest or inference work proceeds.
  - **Evidence:**
    - diagnostic results: `docs/evidence/preview/client-ip-diagnostic-results.md` (2026-12-29);
    - client-IP source decision: `docs/evidence/preview/client-ip-source-decision.md` (2026-12-30).
  - **Status:**
    - **Reachability:** basic public reachability of preview was proven without a session (`/`, `/api/health`, `/signin`, `/receipts`, `/verify` returned 200).
    - **Header behavior:** tested in preview. `CloudFront-Viewer-Address` was replaced by infrastructure and unaffected by spoofed `X-Forwarded-For` prefixes. `X-Forwarded-For`, `True-Client-IP` and `Forwarded` keep caller values.
    - **U-4:** closed for the current Amplify architecture by Product Owner decision. `CloudFront-Viewer-Address` is the approved guest source. It is normalized and HMAC-pseudonymized in Task 7.2, and any architecture change requires revalidation.
    - **U-7:** open. The full Bedrock, KMS and database latency is measured, and U-7 closes, in Task 8.3 (Task 7.4 records preliminary admission + Bedrock latency only; ownership updated 2026-12-30). _(Later status, 2026-12-31: U-7 is resolved for the measured workload by Task 8.3; see `docs/evidence/receipts/receipt-failure-and-latency-live.md`.)_

## 4. Add authentication and the secure database foundation

- [x] **4.1 Configure verified email authentication.**
  - **Depends on:** 3.2.
  - Enable Amplify Gen 3 email/password auth, require email verification, set trusted preview/production origins, and use non-enumerating account behavior where supported.
  - Add sign-up, verify, sign-in, sign-out, and expired-session handling only. Server authorization must call Amplify Auth `getUser()` or the current documented authoritative equivalent before deriving an owner.
  - **Validate:** Unverified email cannot establish an accepted authenticated session; verified User A and User B can sign in independently.
  - **Reopened 2027-01-01:** on deployed environments, sign-out does not remove the `__Host-` session cookie, because the deletion header lacks `Secure`. Fix in PR #48. Evidence: docs/evidence/release/release-1-preview.md. Closes after the fix passes a live preview check.
  - **Closed again (2027-01-01):** on the deployed preview (deployment `kre6hwdt6k`, source `3d190e6267a197935679833a57d7025ca1886710`), sign-out removes the `__Host-` session cookie on desktop and in a mobile viewport: the sign-out response carries `Path=/`, `Secure`, a 1970 expiry and no `Domain`, the backend revokes the session, and an ended session can sign out and return to guest mode. Evidence: `docs/evidence/auth/sign-out-host-cookie-fix-live.md`.

- [x] **4.2 Create the receipt and usage-counter migrations.**
  - **Depends on:** 4.1.
  - Implement the exact `receipts` and bounded `usage_counters` models, constraints, indexes, append-only trigger, explicit RLS, and grants from `design.md`.
  - Implement the atomic conditional-upsert transaction for guest-hour and deployment-day counters. Do not add an event-per-attempt table or advisory locks. If Amplify/PostgreSQL cannot enforce the limits atomically with bounded counter rows, stop and request a Spec amendment.
  - Do not add content columns or broad views.
  - **Validate:** Migration applies locally and in preview; schema inspection shows no prompt/response field.
  - **Evidence:** `docs/evidence/database/preview-migration-apply.md`. The migration was applied in preview with a matching checksum, a READY backend and a passing `db lint`. The schema matched with zero rows and no prompt/response columns, and the expected triggers, RLS, policies and private functions are present. Platform-default grants were reviewed and accepted, and production is untouched. Local application was not possible (no container runtime); preview application is the accepted evidence.

- [x] **4.3 Prove RLS through the Data API.**
  - **Depends on:** 4.2.
  - Insert complete fixture receipt rows through the server/service path for User A and User B.
  - Test owner read, cross-user read by known ID, anonymous read, anonymous write, authenticated insert/update/delete, and append-only service update/delete.
  - Run `aws amplifygen3 db lint --fail-on error`.
  - **Validate:** AT-2 and AT-3 pass. Administrative database commands are not accepted as RLS evidence.
  - **Evidence:** `docs/evidence/database/preview-rls-validation.md`. All RLS results come from Data API requests. AT-2 and AT-3 pass. Owner reads are isolated, cross-user known-ID reads return 200 with 0 rows, and anonymous and authenticated writes are denied. Admin `UPDATE`, `DELETE` and `TRUNCATE` fail with `SRA01`, and `db lint` passed. Two permanent content-free fixture rows remain in preview, and both synthetic users were deleted. Fixtures were seeded through the admin relay (`db query`); `db-js` server-path inserts remain for the server-path task.

## 5. Define and test the receipt cryptographic core without AWS calls

- [x] **5.1 Implement strict v1 receipt/request schemas.**
  - **Depends on:** 0.1.
  - Define exact fields, null behavior, duplicate-key rejection before ordinary parsing, Unicode-scalar/lone-surrogate rules, I-JSON/safe-integer rules, size/depth limits, base64url rules, and forbidden API override fields.
  - **Validate:** Malformed, unknown-key, non-I-JSON, oversized, owner-controlled, and model/profile/Region-controlled fixtures fail deterministically.
  - **Evidence:** `docs/evidence/crypto/strict-schema-design.md`. Pure modules in `lib/schema/` with a bounded duplicate-key-aware scanner (no new dependency). Strict request, override, payload v1 and envelope v1 validation, plus Unicode, I-JSON, bound and base64url checks, covered by 56 tests (106 in the suite, all passing, mutation-checked).

- [x] **5.2 Implement content binding and RFC 8785 canonicalization.**
  - **Depends on:** 5.1.
  - Use a maintained RFC 8785 implementation, not a hand-rolled key sorter.
  - Implement exact domain-separated SHA-256 input/output hash functions and payload hash.
  - **Validate:** Official JCS vectors, Unicode/line-ending cases, safe-integer edges, and exact-text mismatch tests pass.
  - **Evidence:** `docs/evidence/crypto/jcs-content-hashing.md`. Uses `canonicalize` 5.1.0 (exact pin, 0 dependencies). RFC 8785 reference vectors pass byte for byte. The 4,096-byte canonical limit holds at the boundaries. Domain-separated content hashes match independent vectors. Salts are random and testable, the payload hash covers exact canonical bytes, and the verification helper gives separate input/output verdicts. 27 Node tests (133 total) and 17 browser checks pass, and 11 mutations were caught.

- [x] **5.3 Select, pin, and test the KMS DER verification adapter.**
  - **Depends on:** 5.2.
  - Select a small maintained and reviewed library for DER-to-WebCrypto signature conversion, pin its exact version, and document the review rationale.
  - Implement SPKI fingerprinting, library-backed DER conversion, browser P-256/SHA-256 verification, manifest lookup, and chain-link verification. Preserve KMS DER signatures unchanged and implement no custom elliptic-curve arithmetic or low-S normalization.
  - **Validate:** Fixed KMS-generated positive and negative vectors pass; malformed DER and signatures that do not verify are rejected; an otherwise valid high-S KMS signature is not rejected solely for its representation; changing a signed semantic payload value fails while JSON whitespace/key order alone does not.
  - **Gates:** this task has a local implementation gate and a real KMS vector gate. The checkbox is marked only when both pass.
  - **Local implementation gate: complete** (PR #14). Evidence: `docs/evidence/crypto/der-signature-verifier.md`. Implemented with `@noble/curves` 2.5.2: DER-to-P1363 adapter, strict DER handling, manifest schema, SPKI fingerprint/import, browser signature verification, high-S behavior, chain-link verification, local/public test vectors, and Node.js 24 and Chromium tests.
  - **Real KMS vector gate: complete** (run by Task 6.2 on 2026-12-30). Evidence: `docs/evidence/security/preview-kms-key-and-vector.md`. A real preview-KMS signature (high-S, DER unchanged) over the fixed synthetic canonical payload verifies in Node.js and Chromium against `public/keys/v1.json`. The semantic-change, wrong-hash, wrong-key, malformed-DER and changed-signature variants fail as expected, and the high-S/low-S counterpart verifies. Tasks 5.3 and 6.2 are complete together.

## 6. Establish least-privilege AWS boundaries

- [x] **6.1 Create and review one environment-parameterized execution-role policy.**
  - **Depends on:** 1.1, 1.2, 4.2.
  - Define one policy template for preview and production with exact Amplify backend connection, sign-in token, Bedrock profile/model, KMS, and necessary logging permissions.
  - Exclude `PowerUserAccess`, wildcard Bedrock models/profiles, IAM mutation, role assumption, unrelated storage, and KMS administration.
  - Define the policy normalizer, SHA-256 hashing procedure, and explicit allowlist of environment-specific ARN substitutions. Any broader action, resource pattern, principal, or condition must fail semantic comparison.
  - Document that Amplify build/install steps also receive the environment role's permissions. Accept this MVP trust boundary only with an approved public source commit, minimized dependencies/scripts, lockfile review, and explicit claim disclosure; do not describe the key as isolated from the build.
  - **Validate:** Policy lint/review passes, every action/resource maps to a requirement, normalization is deterministic, and the build-role risk is present in the threat model and README plan.
  - **Evidence:** `docs/evidence/security/execution-role-policy-design.md`. Templates are in `infra/iam/`; the normalizer is `lib/security/policy-normalizer.mjs`. Preview and production normalize to the same hashes (permissions `bdb7e6ac…5111`, trust `52510448…b8cb4`). IAM Access Analyzer `ValidatePolicy` returned 0 findings for all four documents. 35 new tests pass (194 total), and 8 required mutations were caught. Nothing was created or attached; Task 6.3 applies the role.

- [x] **6.2 Create the preview KMS signing key and public manifest after explicit approval.**
  - **Depends on:** 6.1, and the Task 5.3 **local implementation gate** documented in `docs/evidence/crypto/der-signature-verifier.md`. It does **not** depend on the Task 5.3 checkbox or its real KMS vector gate, because this task performs that gate.
  - Create `ECC_NIST_P256`/`SIGN_VERIFY` in `eu-west-1`, with preview-only signing access.
  - Fetch public key through the setup identity, verify key spec/usage/algorithm, compute its fingerprint, and commit only the public manifest/public key.
  - **Task 5.3 real KMS vector gate (performed here):**
    1. After explicit approval, create the preview `ECC_NIST_P256`/`SIGN_VERIFY` key.
    2. Fetch the public SPKI and validate it (key spec, usage, algorithm, P-256 import, fingerprint).
    3. Create the public key-manifest entry.
    4. Sign fixed, non-sensitive canonical payload bytes with `MessageType=RAW` and `SigningAlgorithm=ECDSA_SHA_256`.
    5. Preserve the returned DER signature unchanged.
    6. Run Node and browser verification through the Task 5.3 implementation.
    7. Run negative variants (tampered payload, wrong key, malformed DER, the high-S/low-S counterpart).
    8. Commit only public material (canonical test payload, DER signature, SPKI, fingerprint, manifest).
    9. Mark Task 5.3 and Task 6.2 complete together, and only if all vector checks pass.
  - **Validate:** Private key is not exportable or present; runtime identity has `kms:Sign` only on the preview key; the real KMS vector gate above passes.
  - **Plan evidence:** `docs/evidence/security/preview-kms-key-policy-plan.md`. The role and key creation sequence, the bootstrap and final key-policy templates (`infra/iam/kms-key-policy-*.template.json`, hashes `45b1e604…a80d` and `15946394…72fa`, including the root-only recovery path), the vector procedure, the bootstrap-to-final transition and the failure plan are reviewed. Nothing was created. Execution needs explicit approval and the Product Owner's confirmation that root recovery access with MFA exists.
  - **Evidence:** `docs/evidence/security/preview-kms-key-and-vector.md` (executed 2026-12-30 with explicit approval):
    - the unattached role `sovereignty-receipt-preview-execution`, with trust hash `52510448…` and its one inline policy at hash `bdb7e6ac…`;
    - one `ECC_NIST_P256`/`SIGN_VERIFY` single-Region key in `eu-west-1`, created with the bootstrap policy (`45b1e604…`);
    - the public manifest `public/keys/v1.json` (`key_id` `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`) and the vector `tests/vectors/kms/preview-kms-vector-v1.json`;
    - the final key policy (`15946394…`) applied, after which the operator's `Sign` is denied, `GetPublicKey` still works, and there are 0 grants and 0 aliases.

    The role is not attached to Amplify (Task 6.3).

- [x] **6.3 Connect the exact Bedrock integration and test the preview runtime policy.**
  - **Depends on:** 1.2, 6.1, 6.2.
  - Connect the exact system profile, never “all models.” Set preview to full mode required for KMS and attach the reviewed environment-parameterized policy.
  - Confirm full mode is active and inspect the custom role, Bedrock integration, and KMS key policy after deployment. Do not expect or credit a limiting runtime session policy in full mode.
  - Exercise the IAM half of AT-4 only under the preview runtime identity with a fixed non-content call to a global/non-EU profile. Keep any preview-only harness outside production code and ensure production has no diagnostic route, temporary secret, test hook, special build, or alternate invocation path.
  - Normalize the deployed preview policy and save its SHA-256 hash as sanitized evidence.
  - **Validate:** Exact profile invocation succeeds; direct model, global profile, non-EU profile, another KMS key, and unrelated AWS actions are denied; the preview policy hash is reproducible; no preview IAM-test mechanism can enter the production source/deployment path.
  - **Evidence:** `docs/evidence/security/preview-runtime-policy.md` (2026-12-30).
    - **State:** preview runs on the custom role in `FULL` mode with the exact `eu.amazon.nova-2-lite-v1:0` integration. The session policy is allow-all; role policy hash `bdb7e6ac…`, trust `52510448…`, key policy `15946394…`, all unchanged.
    - **Matrix (one run):**
      - **allowed:** db-js relay (narrowed Sign-In resource), KMS `Sign`, the approved profile;
      - **denied:** global, other-EU, `us-east-1` non-EU, direct model, streaming, KMS `DIGEST` and wrong algorithm, EC2, IAM;
      - **unexpected:** the nonexistent key was `not_found` (static `DenyKmsSignOtherKeys` evidence).
    - **Logging:** the log marker was delivered without `logs:DescribeLogGroups`.
    - **Cleanup:** diagnostic variables removed, approved `main` redeployed (`4myd93xidw`), route 404. The temporary PR #18 was closed unmerged, and diagnostic deployment `y1fskm22te` is retired. Production was untouched.
    - **AT-4:** IAM half passed in preview.

## 7. Implement the fail-closed inference path

- [x] **7.1 Build the pre-invocation policy and request pipeline.**
  - **Depends on:** 3.3, 5.1, 6.3.
  - Enforce strict POST JSON, duplicate-key/Unicode-scalar checks, UTF-8 byte limit, authoritative verified/guest classification, exact server configuration, `eu.` prefix, exact profile/model/source/destinations, and 512-token cap before the Bedrock adapter can run.
  - Client model/profile/Region/owner overrides return 403. Invalid or uncertain server policy configuration returns 503 and fails closed.
  - Define a mandatory usage-admission interface that must succeed before the Bedrock adapter is callable.
  - **Validate:** A global/non-EU/model/Region/owner override returns 403, invalid server policy returns 503, and both record zero Bedrock calls. The application half of AT-4 passes.
  - **Evidence:** `docs/evidence/inference/pre-invocation-pipeline.md` (2026-12-30).
    - **Boundary:** a pure server module (`lib/inference/pipeline.mjs`) with injected Auth, configuration, admission and inference adapters. There is no public route. The permanent `POST /api/infer` route belongs to Task 8, after signing and persistence (updated 2026-12-30; it was originally planned for Task 7.3). No AWS SDK, database connector or real adapter existed in Task 7.1.
    - **Order:** method and content type, 32 KiB bounded read, strict parse, override 403, Auth (a present invalid session is 401, never guest), policy and config 503, guest `CloudFront-Viewer-Address` presence 503, mandatory admission, then inference only on `admitted`.
    - **Tests:** 46 new (34 behavioral, 12 source guards); 271 total pass. All 13 mutations were caught.
    - **AT-4:** the application half passes in local deterministic tests. Deployed application evidence is pending the permanent route (Task 8.2) and a preview run (ownership updated 2026-12-30). The IAM half passed in preview (Task 6.3).

- [x] **7.2 Implement atomic fixed-window usage admission.**
  - **Depends on:** 3.3, 4.2, 7.1.
  - For guests, HMAC the normalized trusted client IP with an Amplify secret and derive the fixed UTC-hour window. Never store/log the raw IP.
  - In one transaction, conditionally upsert the guest-hour counter up to five and the deployment UTC-day counter up to 100. Authenticated requests increment only the deployment-day counter.
  - Roll back all increments if any required limit is reached. Keep an admitted increment counted after downstream failure. Delete expired counter rows opportunistically.
  - **Validate:** The Bedrock adapter cannot run without admission; concurrent requests cannot exceed either limit; rejected guest transactions leave neither counter changed; the HMAC secret is absent from repository/browser/logs; AT-5 passes.
  - **Evidence:**
    - local design: `docs/evidence/inference/usage-admission-local-design.md`;
    - live preview results: `docs/evidence/inference/preview-usage-admission.md` (2026-12-30, four windows; harness PR #23 closed unmerged).
  - **Results:**
    - **AT-5:** passed. 5 per guest hour, sequentially and under 10-way concurrency.
    - **Hour rollover:** a new window plus opportunistic cleanup of the expired row.
    - **Authenticated admission:** increments `deployment_day` only.
    - **Daily cap:** exactly 100 under mixed concurrency (11 → 91, then 9 more).
    - **Atomic rollback:** a guest refused at the daily limit leaves no guest row.
    - **Timeout:** the relay enforces `statement_timeout`, and the client closes.
    - **Privacy:** the HMAC key and tokens are absent from the repository, bundles and logs, and no raw IP is logged or stored.
  - **Limitations:** live IPv6 and day rollover are untested (documented). The HMAC key stays in preview only, scope `ALL`.

- [x] **7.3 Add non-streaming Bedrock invocation and sanitized errors.**
  - **Depends on:** 7.2.
  - Hold prompt/answer only in local request memory; capture provider request ID and token counts; disable caching and model-body logging.
  - Use one allowlisted structured logger and map raw SDK errors before logging/responding.
  - **Validate:** Success returns an internal result to the receipt stage; provider errors contain no prompt/answer or raw provider body in client/runtime logs.
  - **Evidence:** `docs/evidence/inference/bedrock-adapter-local.md` (2026-12-30). Complete for implementation, with local mocked tests only.
    - **Adapter:** the non-streaming `ConverseCommand` adapter uses the exact EU profile in `eu-west-1`, with `maxAttempts` 1, a 45 s abort, no retry or fallback, and strict input and response validation. It returns the internal result `{answer, providerRequestId, inputTokens, outputTokens, stopReason}`.
    - **Errors:** fixed categories from the error name only. The public result is always `503 INFERENCE_FAILED`.
    - **Logging:** one allowlisted structured logger, plus application request IDs (UUID v4).
    - **Composition:** once per server instance (`serverPreInvocationDeps`).
    - **Receipt-or-nothing:** there is no `/api/infer` and no unsigned answer.
    - **Still for Task 7.4:** live invocation, retention, CloudTrail and latency.
    - **Target amended (2026-12-31, Task 7.M M4):** the source code now targets the direct In-Region model `openai.gpt-oss-20b-1:0` in `eu-west-1` with no inference profile. At least one text block is still required (reasoning alone is `invalid_response`) and an empty text answer stays valid (D5). The Nova profile description above is the historical 7.3 state. The preview runtime keeps the Nova profile until M5. Evidence: `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.

- [x] **7.M Migrate the selected inference target to gpt-oss-20b In-Region.**
  - **Plan and decisions:** `docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md` (decisions D1–D8, retention-scope gate, gates M0–M5). Inventory: `docs/evidence/inference/in-region-gpt-oss-impact-inventory.md`.
  - **Target:** Amazon Bedrock `bedrock-runtime` `Converse`, In-Region in `eu-west-1`, direct model `openai.gpt-oss-20b-1:0` with no inference profile; non-streaming; `maxTokens` 512; `temperature` 0; no fallback, tools or system prompt; effective retention mode exactly `none`. Receipt schema `2.0` (`routing_mode: "in-region"`, `source_region: "eu-west-1"`, `profile_id: null`), policy `eu-in-region-v1`; v1 stays valid for historical receipts and vectors only.
  - **Gates, each needing explicit Product Owner authorization:**
    - **M0:** plan PR reviewed and merged.
    - **M1:** retention-scope decision; the account must be confirmed dedicated before any `PutAccountDataRetention`, otherwise stop.
    - **M2:** read-only AWS preflight.
    - **M3:** M3-R retention enforcement/readback + M3-C synthetic compatibility. M3-R proves effective `none` (with a write only on a confirmed dedicated account, then a readback); M3-C is one synthetic direct Converse call, only after the M3-R readback passes. No call ever happens under `inherit`.
    - **M4:** one local implementation PR (Spec, policy, adapter, schema v2, verifier and export foundations, IAM, tests). The export foundations are the validators, raw parsers, canonicalization and verifier for v1/v2; the authenticated list and export product stays in Task 9.2.
    - **M5:** preview migration with rollback, in subgates M5-A (read-only baseline), M5-B (runtime role policy), M5-C (integration replacement), M5-D (preview deploy) and M5-E (runtime acceptance), each with its own authorization. M5 does not configure retention; each subgate re-reads that the mode is still `none` and stops if it is not.
  - **Sequencing:** PR #29 is reviewed first and, if approved, merged with its local v1/Nova implementation; the M4 PR then adapts those modules to receipt v2.
  - **Complete (2026-12-31):** M0–M4 and M5-A to M5-E passed, so M5 is complete. Evidence: `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`.
  - **Targets by layer (after M5-E):**
    - **source, IAM, integration and active preview deployment:** the direct In-Region model `openai.gpt-oss-20b-1:0`;
    - **active preview deployment:** `dmi0py8xdf`, a clean export of approved `main`, restored by M5-E5;
    - **temporary harness deployment** `wlya0zeqf5`: permanently retired, never to be promoted or restored;
    - **no inference route;** production untouched;
    - **G0 and U-3:** superseded / not applicable. The AWS Support case is not a dependency and remains unread.
  - **Progress (2026-12-31):**
    - **M0, M1, M2 passed:** M0 by the PR #30 merge; M1 by the Product Owner's confirmation that the account is dedicated (Bedrock Runtime in `eu-west-1`); M2 by the sanitized read-only inventory and the Pricing query. Evidence: `docs/evidence/inference/in-region-gpt-oss-m1-m2-preflight.md`.
    - **M3 passed (2026-12-31):**
      - M3-R passed with one authorized `PutAccountDataRetention none`. The effective account mode is now `none`, with the default project at `inherit`.
      - M3-C passed with a single synthetic direct Converse call: a `reasoningContent` block then a non-empty `text` block, and the CloudTrail correlation matched.
      - Evidence: `docs/evidence/inference/in-region-gpt-oss-m3-evidence.md`.
    - **M4 passed (2026-12-31), merged in PR #33:** Spec, policy `eu-in-region-v1`, adapter (direct model, strict `reasoningContent` parsing and discard, empty text answer valid per D5), receipt schema `2.0` with `1.0` kept for history, export foundations (validators, raw parsers, canonicalization) and the verifier for both versions; export itself does not exist and stays in Task 9.2, IAM templates and generator for the single foundation-model ARN, guards, local v2 vectors and tests. Zero AWS, database or deploy activity. Evidence: `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.
    - **M5-A passed (2026-12-31), read-only with zero writes:**
      - retention `none` and the model `ACTIVE`, with no invocation logging;
      - the preview still runs the Nova role policy (normalized hash `bdb7e6ac…5111`), the Nova integration and deployment `vn4doi1xxl`;
      - production is untouched.
      - Evidence: `docs/evidence/inference/in-region-gpt-oss-m5a-readback.md`.
    - **M5-B passed (2026-12-31):** one `iam put-role-policy` on the preview role. The readback hash is the M4 target `5f286d71…7ece`, the trust is unchanged and no rollback was needed. Evidence: `docs/evidence/security/in-region-gpt-oss-m5b-iam.md`.
    - **M5-C passed (2026-12-31):** one disconnect of the Nova integration and one connect of `sovereignty-receipt-bedrock-gpt-oss-preview` (`openai.gpt-oss-20b-1:0`, `eu-west-1`, preview only). The old integration is kept and disconnected, the IAM hashes are unchanged and no rollback was needed. Evidence: `docs/evidence/inference/in-region-gpt-oss-m5c-integration.md`.
    - **M5-D passed (2026-12-31):** one manual deploy of a clean export of `70a6322` to preview, giving active deployment `h9z04n79wy`. Readbacks passed, `GET /api/health` returned 200 and `POST /api/infer` returned 404, and no rollback was needed. The AWS API exposes no Git SHA; provenance rests on the byte-identical clean export. Evidence: `docs/evidence/inference/in-region-gpt-oss-m5d-deploy.md`.
    - **M5-E passed (2026-12-31):** design `docs/evidence/inference/in-region-gpt-oss-m5e-plan.md`; evidence `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`.
      - One accepted request and one Bedrock invocation through the real adapter and the preview runtime role. A live `reasoningContent` block was validated and discarded.
      - CloudTrail correlated the request ID, the direct model, `eu-west-1` and the runtime role.
      - Cleanup removed the three temporary variables and restored approved `main` as `dmi0py8xdf`. The harness PR #39 was closed unmerged.
    - **Task 8.2 is the immediate next implementation task.**
      - No planning-only PR is needed before it unless an actual architectural contradiction is found.
      - Task 8.1 stays complete for its KMS-signer scope, and Task 8.2's mocked local module progress is kept.
      - Task 7.4 does not block Task 8.2.
    - **Assumption status:**
      - **U-2:** closed for the application runtime path. The cumulative evidence is design section 8.4: M3 for the direct path, plus the M5-E preview runtime call under effective `none` with logging absent.
      - **U-5:** closed for runtime request-ID correlation (M5-E).
      - **U-3 and G0:** superseded / not applicable for the deployed direct In-Region architecture.
      - **U-7:** stays open (Task 8.3). _(Later status, 2026-12-31: resolved for the measured workload by Task 8.3; see `docs/evidence/receipts/receipt-failure-and-latency-live.md`.)_
    - No other task changes status because of this migration.
  - **Validate:** M0–M5 all pass; a preview readback confirms the direct In-Region model and no active profile; U-2 closes on the D3 cumulative evidence; U-5 closes on the revised In-Region correlation.

- [x] **7.4 Measure and corroborate the inference path.**
  - **Superseded (2026-12-31):** U-2, U-3 and U-5 were resolved or superseded by Task 7.M (M3, M5-E), and the preliminary latency by the full-path measurement of Task 8.3 (U-7). The remaining check, that no wording presents the application Region as the effective inference Region, moves to Task 12.3. The body below is kept as the historical record; none of its gates may be executed.
  - **Superseded Nova gates (2026-12-31, Task 7.M M5-E):** the details below are the **historical Nova cross-Region plan**. G0 and its Nova-specific gates are **superseded / not applicable** and are **not an active blocker**: no Nova path is deployed, and the AWS Support case is not a dependency. None of the Nova invocation steps below may be executed. Task 7.4 stays open for a later direct In-Region measurement plan, and it does not block Task 8.2. Evidence: `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`.
  - **Depends on:** 7.3.
  - **Plan and gates:** `docs/evidence/inference/task-7-4-live-validation-plan.md`, gates G0–G7. Each gate needs explicit Product Owner authorization.
  - **G0 first:** U-3 must first be resolved by official documentation or an AWS Support answer for exactly `bedrock-runtime` + `Converse` + the system-defined EU profile. G0 passes only if that source explicitly establishes that the source Region's effective `none` governs all processing in every destination Region, that no destination-Region setting weakens or replaces it, and that inputs and outputs are not retained in any Region except for the documented CSAM exception. Any other answer, even a complete one, is a stop that requires a new architectural review. Question: `docs/evidence/inference/aws-support-question-cross-region-retention.md`, submitted once on 2026-12-30; G0 is `awaiting response` and no substantive response has been received or evaluated (`docs/evidence/inference/aws-support-case-submission.md`). **Before G0, none of the following may happen for the Nova cross-Region path (no longer deployed since Task 7.M M5-D), even with a synthetic prompt:**
    - no deployment;
    - no invocation through the Nova cross-Region application or runtime path (no longer deployed since Task 7.M M5-D);
    - no Task 7.4 Nova harness.

    This prohibition does not cover the direct In-Region synthetic call separately authorized under Task 7.M / M3-C. M3-C used no application route, no runtime role, no Amplify integration and no Nova profile. M3-C does not make G0 pass, and G0 keeps applying to the Nova path until M5 of Task 7.M.

    Since Task 7.M M4 (2026-12-31) the source code targets the direct In-Region model, and since M5-D the deployed preview does too (role, integration and active deployment); no Nova path is deployed any more. By decision D2, G0 and U-3 are formally marked superseded / not applicable only after M5-E; until then G0 stays administratively `awaiting response`. _(Later status, 2026-12-31: M5-E passed, so G0 and U-3 are now superseded / not applicable; see the notice at the top of this task.)_

  - **U-2 cumulative evidence (design section 8.4):** no `projectIdentifier` (default project); G1 reads, read-only with the isolated official CLI 2.44.10, the default project (`get-project --project-identifier default`: `id` exactly `default`, `status` exactly `active`, `dataRetention.mode` exactly `inherit`) and the account mode (`get-account-data-retention`: exactly `none`), so the effective mode is `none`; any other value stops, and the project is never updated; Nova 2 Lite runtime-only with no per-model `allowed_modes`; a successful real invocation under `none` (G5); the documented rule that a model requiring retention is blocked. Never run `put-account-data-retention` in this task.
  - **Logging absent:** confirm (G2) that `loggingConfig` is absent/null in each of the six profile Regions (`eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1`, `eu-west-3`). Any existing configuration stops, even with every delivery flag `false`. Recheck the profile (G3).
  - **CloudTrail (G6):** correlate all six successful provider request IDs (1 cold + 5 warm) with CloudTrail `requestID` in `eu-west-1`, checking `eventSource`, `eventName`, `awsRegion`, `eventType`, `managementEvent` and `additionalEventData.inferenceRegion` against the six profile Regions. Poll every 15 seconds, at most 40 times, over one fixed window, with no new invocation; record the first-visible upper bound per call.
  - Measure **preliminary** cold/warm latency of admission + Bedrock only. This does not close U-7, which needs the full Bedrock → KMS → required database persistence path (Task 8.3).
  - **Execution boundary:**
    - **Harness:** the live checks use only a temporary preview harness on a temporary branch that is never merged.
      - It is preview-only, gated by a token and an absolute expiry of at most two hours, like the Task 7.2 harness.
      - The token is sent only in a request header, never in the path or query string.
    - **Prompt:** the harness sends one synthetic, fixed prompt defined on the server. The caller supplies no content.
    - **Response:** a strictly allowlisted diagnostic response with `Cache-Control: no-store`, containing only:
      - the application request ID;
      - the provider request ID;
      - the UTC timestamp of the invocation start;
      - `durationMs`, `inputTokens` and `outputTokens`;
      - `stopReason` on success, or the fixed category on failure.
        It never returns the prompt or the answer.
    - **Provider request ID:** it never enters the normal logger, the database, a cache or any application storage. It appears only in the authorized harness response, and in the sanitized evidence needed for the correlation.
    - **CloudTrail:** the correlation is done separately by the authorized operator, using the returned provider request ID and timestamp. No CloudTrail permission is added to the runtime role.
    - **Permanent route:** `POST /api/infer` belongs to Task 8.2, after signing and persistence.
    - **Authorization:** any Task 7.4 deployment or live execution still requires explicit Product Owner authorization.
  - **Validate:** U-2 closes only on the complete cumulative evidence; U-3 closes only on G0 authoritative evidence; U-5 closes only if G6 correlates all six provider request IDs; U-7 stays open (preliminary latency recorded only); receipt/UI wording does not call the app Region the effective inference Region; no provider-level zero-retention claim appears before the evidence is complete.

## 8. Add signing, chain, and atomic persistence

- [x] **8.1 Add KMS signing with strict response validation.**
  - **Depends on:** 5.3, 7.3.
  - Build the payload only after model success; enforce the 4,096-byte RAW limit; call KMS with `RAW` and `ECDSA_SHA_256`; verify the returned key ARN/algorithm; preserve the returned DER bytes unchanged; build the envelope.
  - **Validate:** A live KMS signature verifies in browser code against the committed manifest; an algorithm/key mismatch fails closed.
  - **Complete (2026-12-30) for implementation:** `lib/server/kms-receipt-signer.mjs`. Evidence: `docs/evidence/crypto/kms-signing-adapter-local.md`.
    - **Adapter:** `createKmsReceiptSigner({ keyArn, keyId })`; one `SignCommand` with the key ARN, the exact canonical bytes, `RAW` and `ECDSA_SHA_256`; `maxAttempts` 1; 5 s abort timeout; a strict response check (`KeyId`, algorithm, strict DER, high-S preserved); a strict, deeply frozen envelope; fixed internal categories.
    - **Tested with mocked clients only.** No new KMS signature was created and the adapter was not invoked live. The live semantics come from the existing Task 6.2 vector, which still verifies in Node.js and in the browser against `public/keys/v1.json`.
    - **Still for Task 8.2:** composition with the environment and manifest, mapping every signing failure to `NO_RECEIPT`, persistence and the route. `/api/infer` does not exist. _(Later status (2026-12-31): Task 8.2 implemented and deployed the authenticated receipt-or-nothing route; see `docs/evidence/receipts/authenticated-infer-route-live.md`.)_

- [x] **8.2 Add authenticated chain read, insert, and bounded conflict retry.**
  - **Depends on:** 4.3, 8.1.
  - Derive owner from the authoritative verified session, read predecessor, sign, verify every duplicated database value against the signed payload/envelope, insert the complete row, and on unique conflict rebuild/re-sign against the new predecessor.
  - Do not return answer/receipt before commit.
  - **Permanent route:** the permanent public `POST /api/infer` route is wired here, only after signing and required persistence exist. It never returns an answer or a receipt before the mandatory steps complete (receipt-or-nothing). It reuses `serverPreInvocationDeps` once per server instance.
  - **Validate:** Parallel requests produce a continuous unique sequence; stale signatures are not stored; no update/delete path exists.
  - **Historical progress (2026-12-30), local internal-module phase; the task was still open then:**
    - **Done:** the local implementation of the internal modules (payload builder, active-key selection with post-signature verification, the two-statement receipt store, and the receipt-or-nothing orchestrator with at most 3 attempts), tested with mocks only. Evidence: `docs/evidence/receipts/authenticated-persistence-local.md`.
    - **Still pending:** the real database, runtime composition, the permanent route and live concurrency.
    - **G0 is superseded / not applicable after Task 7.M M5-E** (no Nova path is deployed). It no longer blocks the deployed preview.
    - **Separately gated:** live deployment, model invocation, KMS signatures, database writes, live concurrency tests and CloudTrail reads each still need their own explicit authorization.
    - `/api/infer` stays absent until Task 8.2 implements it. Runtime composition and the live database are still pending. _(Later status, 2026-12-31: the route and the runtime composition are implemented locally; see the route-phase progress below.)_
    - **Next:** Task 8.2 is the immediate next implementation task after Task 7.M (M5-E evidence merged), starting with local and mocked work.
    - **Adapted by Task 7.M M4 (2026-12-31):** the payload builder, signer and active-key check now produce and require receipt schema `2.0` (`eu-in-region-v1`); the verifier accepts `1.0` and `2.0`, and a chain may cross from `1.0` to `2.0`. The store, retry and orchestrator were not reimplemented. Evidence: `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.
  - **Historical progress (2026-12-31), local route phase before live acceptance; the task was still open then:**
    - **Done locally, with mocks only:** the permanent `POST /api/infer` route (`app/api/infer/route.ts`), the request flow (`lib/server/infer-handler.mjs`), the receipt runtime composition (`lib/server/receipt-runtime.mjs`) and the authenticated-only entry point `runAuthenticatedPreInvocationPipeline`. Evidence: `docs/evidence/receipts/authenticated-infer-route-local.md`.
    - **The route is authenticated-only until Task 10.1:** no session cookie returns 401 `INVALID_SESSION` before the guest source, admission, Bedrock, KMS and the database. `runPreInvocationPipeline` is unchanged for Task 10.1.
    - **Fail closed before admission and Bedrock:** a malformed `SOVEREIGNTY_KMS_KEY_ARN` or `SOVEREIGNTY_APPLICATION_VERSION`, an invalid manifest, or an active key that fails `importManifestKey` (fingerprint, canonical P-256 SPKI, Web Crypto import) returns 503 `SERVICE_UNAVAILABLE`. The receipt runtime is initialized once per instance (async, shared by concurrent requests), only from the readiness check after Auth, policy and integration.
    - **Known limits (revised 2026-12-31 after review):** a well-formed ARN of the wrong key is detected only after signing: no answer or receipt is released (`NO_RECEIPT`), but admission and Bedrock have already run. The application version is SHA-shaped only (40 lowercase hex, not all-zero) and is not proven to be a Git commit; manual Amplify deploys have no AWS-native Git attestation.
    - **Receipt-or-nothing:** the answer is returned only with the verified envelope and `persisted: true`, after the insert is confirmed.
    - **Strict boundaries (final review, 2026-12-31):** readiness also requires a complete `importManifestKey` result (a real non-extractable public ECDSA P-256 `CryptoKey`, usage `verify` only) and narrow store and signer products, created once; the signer factory serves only the active key ID. The handler strictly re-reads the runtime's success (exact keys, answer bounds, `validateReceiptEnvelopeV2` copy) before serializing it. This supplements, and does not replace, the service's signature verification and confirmed insert.
    - **Still pending:** a live `GetPublicKey` fingerprint preflight against the active manifest key, comparing the version with the reviewed head and clean export commit, the preview variables, the real database run, a deployed run of the full path and live concurrency. Each needs its own explicit authorization. _(Later status, 2026-12-31: all of these passed; see the completion record below.)_
  - **Reopened (2026-12-31): the chain stops at 10 receipts.** Defect record: `docs/evidence/receipts/receipt-chain-order-defect.md`.
    - **Found by:** the Task 8.3 latency run on `ggszi78agy`. Requests 1–10 returned 200 with sequences 1–10; request 11 returned 503 `RECEIPT_PERSISTENCE_FAILED`, and exactly 10 rows were stored. Receipt-or-nothing held.
    - **Cause:** `RECEIPT_READ_LATEST_SQL` selected `sequence::text as sequence` and ordered by the bare name `sequence`. PostgreSQL resolves that name to the output column, so the order was textual ("9" after "10"). From 10 receipts on, every attempt targets an existing sequence, and the three-attempt bound ends in `RECEIPT_PERSISTENCE_FAILED`. The unique `(owner_id, sequence)` constraint kept every stored link correct; availability failed.
    - **Fix (this record's PR):** the read orders by the table-qualified bigint column `r.sequence`, with a structural guard that every ORDER BY, GROUP BY or DISTINCT ON term in the store is table-qualified. The migration is unchanged.
    - **Closes again only when** the fix is deployed to preview and a live run goes past sequence 10. Until then the Validate line ("a continuous unique sequence") is not met beyond 10 receipts.
  - **Closed again (2026-12-31): the chain continues past 10 receipts.** Evidence: `docs/evidence/receipts/receipt-failure-and-latency-live.md`, section 4; defect record: `docs/evidence/receipts/receipt-chain-order-defect.md`.
    - **Fix deployed:** PR #43 squash-merged as `474a5d8035759fef35375624f7fb23d61f7201cf`, deployed to preview as `5d3hxlyexp` (`SUCCEEDED`, 0 migrations applied), with `SOVEREIGNTY_APPLICATION_VERSION` set to that commit.
    - **Live validation:** one user, 21 strictly sequential authenticated requests, all 200 with verified schema-v2 receipts at sequences 1–21 and continuous predecessor links. One RLS-scoped read returned exactly 21 matching rows, with no stale, partial or extra row. Sequences 11–21 prove the fix.
    - **Concurrency:** live concurrency ran at sequences 1–3, before the fix. For chains of up to nine receipts, the old and fixed statements return the same row. The fix changes only the ORDER BY term, and the conflict path is unchanged, so concurrency beyond 10 receipts was not rerun.
  - **Historical completion record (2026-12-31), accurate for sequences 1 and 1–3; superseded by the reopening above:** `docs/evidence/receipts/authenticated-infer-route-live.md`.
    - **Gates:** a read-only live preflight, the deployment gate, one single live receipt run and one three-request concurrency run, each separately authorized, all passed.
    - **Deployment:** `t6plmizzol` (`SUCCEEDED`), a manual clean export of `3a0d4810470471d72e23e8293cfc607c91f50459`; 0 migrations applied. The permanent preview variables are `SOVEREIGNTY_KMS_KEY_ARN` (SENSITIVE / ALL) and `SOVEREIGNTY_APPLICATION_VERSION` (PLAINTEXT / ALL, the reviewed commit). The KMS `GetPublicKey` fingerprint equals the active manifest key.
    - **Single receipt:** one authenticated request returned 200 with a verified schema-v2 receipt, sequence 1 and `persisted: true`; the RLS-scoped row matched the envelope.
    - **Concurrency:** three simultaneous requests on one session returned 200, 200, 200. The receipts formed the continuous sequence 1 → 2 → 3 with unique IDs and hashes. The RLS-scoped read returned exactly three matching rows: no stale row and no fourth row. This meets the Validate line for this three-request case.
    - **Permanent artefacts:** four content-free append-only receipts remain under deleted synthetic owners. The KMS Sign count was not independently observed (no CloudTrail or log read).
    - **The route remains authenticated-only until Task 10.1.**

- [x] **8.3 Prove signing and persistence failure behavior.**
  - **Next:** Task 8.3 is the immediate next task after Task 8.2. Every deployment, fault configuration or live execution for it still needs its own explicit Product Owner authorization.
  - **Latency run stopped (2026-12-31):** the latency-only run on `ggszi78agy` stopped at request 11 with 503 `RECEIPT_PERSISTENCE_FAILED`, because of the Task 8.2 chain-order defect (`docs/evidence/receipts/receipt-chain-order-defect.md`). The latency measurement must be rerun after the fix is deployed; Task 8.3 stays open.
  - **Depends on:** 8.2.
  - In unit/integration tests, inject unexpected KMS metadata, database failure, and exhausted chain conflicts through dependency seams that are not included in production.
  - For the deployed KMS-unavailable case, use a dedicated preview configuration that points the normal path to a nonexistent preview-only KMS key ARN after real Bedrock success; then restore and redeploy preview. Do not disable or mutate the real key and do not add a production fault route.
  - **Latency (U-7):** measure cold and warm p95 and failure behavior of the full authenticated receipt-or-nothing path (admission → Bedrock → KMS → required database persistence) in preview against the Amplify execution limits. Any deployment or live execution requires explicit Product Owner authorization.
  - **Validate:** AT-6 passes; no answer, unsigned row, partial row, or stale signature is returned/stored; production contains no fault-injection control; U-7 closes with the measured full-path latency.
  - **Complete (2026-12-31) with live preview evidence:** `docs/evidence/receipts/receipt-failure-and-latency-live.md`.
    - **Local failure injection:** unexpected KMS metadata, database failure and exhausted conflicts are covered by named existing tests (section 1). The seams are constructor parameters, not reachable from a request, header, query or environment variable.
    - **AT-6 passes:** fault deployment `wayta1fpcq` pointed `SOVEREIGNTY_KMS_KEY_ARN` at a proven-nonexistent key. One authenticated request returned 503 `NO_RECEIPT` with no answer, and 0 rows were stored. CloudTrail showed one runtime-role `Converse` and one failed runtime-role `Sign`; tying that `Sign` to the fake ARN was not established, a limitation the Product Owner accepted. Restored as `ggszi78agy`; `wayta1fpcq` is permanently retired.
    - **No answer, unsigned, partial or stale row:** the fault request and the defect run's request 11 released no answer and stored no row. Every stored row in the latency runs matched its signed envelope and verified (10 and 21 rows).
    - **No production fault control:** the only routes are `/api/health` and `/api/infer`; the fault seams are constructor parameters only; production is untouched.
    - **U-7 resolved for the measured workload:** on `5d3hxlyexp`, a first-after-deploy candidate took 3,002 ms, and twenty sequential warm requests had p50 631 ms, p95 861 ms and max 893 ms, all below the 60-second hosting-compute timeout. These are client-observed round trips for one user, one fixed prompt and 36 output tokens; there was no load test, and long outputs were not measured. The worst-case configured timeout budget exceeds 60 seconds; this is recorded as a residual risk.

- [x] **8.4 Select the signing key per environment.**
  - **Depends on:** 8.2.
  - Implement `design.md` Section 6.5: the runtime reads `SOVEREIGNTY_SIGNING_KEY_ID` (plaintext, the public key ID) and requires exactly one manifest key with that `key_id` and status `active`, with the fingerprint and import readiness check and no fallback. The verifier keeps accepting every manifest key by `key_id`; the manifest schema is unchanged.
  - Local implementation first, then one preview deployment that sets `SOVEREIGNTY_SIGNING_KEY_ID` to the preview key ID. That deployment needs explicit Product Owner authorization.
  - Must be complete before Task 14.3 adds the production key to the manifest.
  - **Validate:** preview keeps signing with the preview key; a manifest with two active keys works; a missing, unknown or retired key ID fails closed before admission.
  - **Progress (2027-01-01): local implementation done; open until the preview gate.** The runtime reads exactly three variables and selects the key by `SOVEREIGNTY_SIGNING_KEY_ID`, with no fallback; two active synthetic keys each sign under their own ID; missing, malformed, unknown and retired IDs are not ready before admission. The next preview deployment must set `SOVEREIGNTY_SIGNING_KEY_ID` to `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`. Evidence: `docs/evidence/release/release-1-local.md`.
  - **Complete (2027-01-01) with live preview evidence:** deployment `1m5drvsg2y` (source `56caa211ac5c9c219777bb0af3bb62fbc8c44a21`) runs with `SOVEREIGNTY_SIGNING_KEY_ID` set to the preview key ID. It signed 2 guest and 2 signed-in receipts with that key. Two active keys are proven locally only and run live at Tasks 14.3 to 14.5. Evidence: `docs/evidence/release/release-1-preview.md`.

## 9. Complete public verification and export

- [x] **9.1 Build the anonymous browser verifier.**
  - **Depends on:** 5.3, 8.1.
  - Add paste/file receipt input, optional predecessor, exact prompt/response checks, separate verdicts, responsive layout, and explicit claim limitations.
  - Keep all uploaded text/receipts in browser memory; do not call an API with them.
  - **Validate:** AT-1 and AT-8 pass on current mobile and desktop browsers; network inspection shows no receipt/text upload.
  - **Progress (2027-01-01): local implementation done; open until the preview gate.** `/verify` runs entirely in the browser with the bundled manifest and makes no request; the real KMS vector and the local v1/v2 vectors (guest and chained) verify; each AT-1 mutation fails; malformed input is a local error; a local headless check passed on mobile and desktop. AT-1 and AT-8 in preview remain. Evidence: `docs/evidence/verify/verify-page-local.md`.
  - **Complete (2027-01-01) with live preview evidence:** AT-1 and AT-8 passed in headless Chromium on desktop and in a mobile viewport against the preview. The guest, chained and first receipts verified with matching bindings, each AT-1 mutation failed, the page made 0 requests after load, and storage and URL stayed clean. WebKit and a real iOS device were not tested; a real-device check goes to Task 12.2. Evidence: `docs/evidence/release/release-1-preview.md`.

- [ ] **9.2 Build authenticated receipt list and JSON export.**
  - **Depends on:** 4.3, 8.2, 9.1.
  - Query through authenticated Data API/RLS with stable `(sequence, receipt_id)` cursor pagination until all owned rows are returned. Verify duplicated database metadata against each signed payload/envelope, reconstruct envelopes, and bundle the matching public manifest entry.
  - Exclude owner/user/email data.
  - **Receipt versions (noted 2026-12-31, Task 7.M M4):** export does not exist yet and this task stays open. M4 provides only the foundations: the strict generic parsers `parseReceiptPayload`/`parseReceiptEnvelope`, the v1/v2 validators, canonicalization and the verifier. This task must use the generic parsers (no ad hoc `JSON.parse`) and must test a mixed-version export (a v1 predecessor followed by v2 receipts).
  - **Validate:** User A exports only User A rows; an export fixture above the Data API's single-read limit is complete and ordered; any duplicated-column mismatch fails closed; export round-trips through `/verify`; prompt/response text is absent.

## 10. Complete guest receipt behavior

- [x] **10.1 Sign but do not persist guest receipts.**
  - **Depends on:** 7.2, 8.1.
  - Use `chain_scope="none"` and null chain fields; return only after successful signing.
  - _(Amended 2026-12-31.)_ Switch `POST /api/infer` from the authenticated-only entry point to the guest-capable pipeline: guests get no-chain signing and no persistence, under the Task 7.2 limits and receipt-or-nothing. Signed-in users keep the authenticated path unchanged.
  - **Validate:** Valid guest receipt verifies; no guest receipt row exists; signing failure returns no answer.
  - **Progress (2027-01-01): local implementation done; open until the preview gate.** `/api/infer` uses one guest-capable entry point with readiness for both actors; guest receipts are schema 2.0 with `chain_scope` `none`, signed, verified and never stored (zero store calls); an invalid session stays 401. Evidence: `docs/evidence/release/release-1-local.md`.
  - **Complete (2027-01-01) with live preview evidence:** two guest receipts (`persisted` false, `chain_scope` `none`, null chain fields, preview key) verified in `/verify`, and an ended session got 401 `INVALID_SESSION` and never a guest answer. The database-side search for guest rows and the log search go to Task 11.3 (AT-7). Evidence: `docs/evidence/release/release-1-preview.md`.

- [x] **10.2 Build the public inference page.**
  - **Depends on:** 8.2, 10.1.
  - Build `/` as specified in `design.md` Section 4.1 (amended 2026-12-31). `/api/infer` stays the only inference path; no new API route.
  - **Validate:** a signed-in user and a guest each get an answer with a receipt from `/` on mobile and desktop; the downloaded receipt verifies (in `/verify` once Task 9.1 exists); no prompt or answer appears in the URL, browser storage, logs or analytics; every error shows its fixed message and the application request ID.
  - **Progress (2027-01-01): local implementation done; open until the preview gate.** `/` has the prompt form, the byte count, the fixed error messages with request IDs, the receipt summary and download, and the claim limitation; a local headless check passed on mobile and desktop with a synthetic receipt. The live signed-in and guest checks remain. Evidence: `docs/evidence/release/release-1-local.md`.
  - **Complete (2027-01-01) with live preview evidence:** a guest and a signed-in user each got an answer with a receipt from `/` on desktop and in a mobile viewport, and the downloaded receipts verified. No prompt or answer appeared in a URL, browser storage or cookie. Fixed error messages with request IDs were shown, including for the ended session. The database-side search and the log search go to Task 11.3 (AT-7). Evidence: `docs/evidence/release/release-1-preview.md`.

## 11. Complete health, logs, and privacy controls

- [x] **11.1 Finish the minimal health endpoint and daily monitor.**
  - **Depends on:** 4.2.
  - Health checks app liveness plus constant database readiness only and returns generic JSON.
  - Add a scheduled workflow that calls the public endpoint and surfaces failure without secrets.
  - **Validate:** Success/failure behavior is stable; no Bedrock/KMS call occurs; no sensitive detail is returned.
  - **Progress 2027-01-01 (local only; open until the live check):** the route, the bounded `select 1` probe and the twice-daily monitor are implemented and tested locally ([`docs/evidence/operations/health-monitor-local.md`](../../../docs/evidence/operations/health-monitor-local.md)). The live check confirms that a health call updates the backend's Last used, and measures whether a cookie-less `GET /` changes it.
  - **Done 2027-01-01 (live):** deployment `7g1a6h62p6` (R3): `/api/health` 200 with the exact body and headers; three cookie-less views of `/` left the backend's Last used unchanged while one guest prompt moved it; the first request after 21 minutes idle returned 200; the dispatched monitor run passed on attempt 1 ([`docs/evidence/operations/health-monitor-live.md`](../../../docs/evidence/operations/health-monitor-live.md)).

- [x] **11.2 Configure bounded logs and audit all logging paths.**
  - **Depends on:** 7.3, 11.1.
  - Set runtime/access/database log retention to the approved minimum, keep access sampling minimal, leave S3 log delivery and model invocation logging off, and review dependency/framework defaults.
  - **Validate:** No indefinite runtime-log retention remains and no content-bearing query string exists.
  - **Done 2027-01-01:** preview runtime log retention 7 days and build log 30 days; every log group of the app is bounded; the audit of every logging path found no content-bearing log or query string ([`docs/evidence/operations/logging-audit.md`](../../../docs/evidence/operations/logging-audit.md)). The production runtime log group is bounded after Task 14.4 (P-9). Next.js build telemetry is recorded as an observation with a recommendation. AWS-managed access logs hold personal metadata (IP address, user agent, and the user ID on backend lines); Task 13.1 discloses it.

- [x] **11.3 Run the end-to-end canary privacy test.**
  - **Depends on:** 8.3, 10.1, 11.2.
  - Submit unique prompt/response canaries; search database, exports, runtime/access/database logs, CloudTrail/audit evidence, deployment logs, and any model-invocation logging destination.
  - **Validate:** AT-7 passes. If a canary appears, stop release, remove the persistence path, purge according to applicable retention controls, and rerun.
  - **Done 2027-01-02 (preview):** AT-7 passes. Two admitted canary inferences (guest and signed in); 0 matches in the database, the Data API row, every app log group, and CloudTrail Bedrock, KMS and all-event history; model-invocation logging is off and exports are not in Release 1 ([`docs/evidence/privacy/at7-canary-preview.md`](../../../docs/evidence/privacy/at7-canary-preview.md)). The operator cannot read the 14 Better Auth tables. The production canary subset remains in Task 14.5.

## 12. Run the complete quality and security gate

- [x] **12.1 Run all automated checks from a clean checkout.**
  - **Depends on:** 9.2, 10.1, 11.3. _(Amended 2026-12-31: runs once per release; 9.2 is required only for the release that includes it.)_
  - Run format, lint, type-check, unit, database integration, browser, build, migration lint, dependency audit, secret scan, and generated-file checks.
  - **Validate:** All pass with documented commands; repository contains no credentials or local state.
  - **Progress 2027-01-02:** the tooling is added: `npm run check:release` (format, lint, type check, tests, build, tests after the build, browser tests, dependency audit, secret scan and generated-file check) and the CI workflow ([`docs/operations/release-checks.md`](../../../docs/operations/release-checks.md)). The task closes after it passes on the merged `main`.
  - **Done 2027-01-02:** `check:release` passed on the merged `main` (M59 `d013e3d`): CI run `53280533192` (push) and `53280390353` (PR #59), both success; locally 953 of 953 after the build ([`docs/evidence/release/release-1-acceptance-preview.md`](../../../docs/evidence/release/release-1-acceptance-preview.md)).

- [x] **12.2 Run AT-1 through AT-8 in preview and save sanitized evidence.**
  - **Depends on:** 12.1.
  - Use separate test users and non-sensitive canary text.
  - **Validate:** Every acceptance row has date, environment, command/action, expected result, actual result, and evidence link. No administrator query substitutes for Data API RLS tests.
  - **Done 2027-01-02 (preview, M59 on `4sttotgns0`):** AT-1 to AT-8 pass, with three separate synthetic users, RLS through the Data API only, 9 inferences, and the AT-6 fault deployment `xe79rdtjss` retired ([`docs/evidence/release/release-1-acceptance-preview.md`](../../../docs/evidence/release/release-1-acceptance-preview.md)). The real iOS device check (AT-8) stays with the Product Owner.

- [x] **12.3 Review claim language across the product.**
  - **Depends on:** 12.2.
  - Search UI, README, comments, article draft, video script, receipt labels, and metadata for “attestation,” “EU-only,” “zero retention,” and equivalent claims.
  - _(Moved from Task 7.4, 2026-12-31.)_ Confirm that no wording presents the application Region as the effective inference Region.
  - **Validate:** Every claim matches `design.md` Section 14 and includes the global CDN, CloudTrail, key trust, chain completeness, and AWS retention boundaries where relevant.
  - **Done 2027-01-02:** 24 hits reviewed (16 accurate, 3 needed qualification, 1 wrong, 4 signed values); the eyebrow, the `/receipts` text and the declared summary labels changed, and the README was rewritten ([`docs/release/claims-review.md`](../../../docs/release/claims-review.md)). It runs again for the article draft and video script (Tasks 15.1 and 15.2).

## 13. Finish the public repository deliverables

- [x] **13.1 Write the complete README.**
  - **Depends on:** 12.2.
  - Include problem/user, screenshots or flow, architecture, trust boundaries, receipt schema, local prerequisites, current Amplify/Agent Toolkit workflow, setup/migrations/tests/deployment, AWS profile/retention/IAM/KMS setup, secrets handling, cost estimate date, live URL, verifier instructions, acceptance results, limitations, license, and skill-evidence link.
  - Clearly separate commands that create resources or incur cost.
  - **Validate:** An external reader follows the documented local/test flow from a clean checkout; no hidden step or secret is assumed.
  - **Done 2027-01-02:** README rewritten for an external reader in 13 sections, with two screenshots; the local flow was followed from a clean export ([`README.md`](../../../README.md), [`docs/operations/local-flow-check.md`](../../../docs/operations/local-flow-check.md), [`docs/images/README.md`](../../../docs/images/README.md)).

- [x] **13.2 Audit open-source and repository compliance.**
  - **Depends on:** 13.1.
  - Preserve Apache-2.0, check third-party licenses/attributions, repository visibility, commit history for secrets, and originality status.
  - **Validate:** GitHub reports public/Apache-2.0; secret/history scan passes; skill evidence is public and sanitized.
  - **Done 2027-01-02:** public, Apache-2.0; history scan 0 findings in 758 blobs; third-party licenses listed with three observations; originality and skill evidence recorded ([`docs/compliance/repository-compliance.md`](../../../docs/compliance/repository-compliance.md)).

- [ ] **13.3 Prepare and publish the reviewed release-candidate branch.**
  - **Depends on:** 13.2.
  - From a clean checkout, commit the application, `amplify.jsonc`, migrations, lockfile, tests, preview public-key material, evidence, and documentation on a review branch; push it and complete review according to repository policy. Never commit secrets or generated local state.
  - Keep the branch open for the production public-key manifest and sanitized prerequisite/policy-comparison evidence from Task 14.2; do not yet record it as the production source commit.
  - **Validate:** The public GitHub branch contains the complete release candidate, required checks pass there, and no local uncommitted file is required except the explicitly pending production public-key update.
  - **Progress 2027-01-02:** the release candidate is open for review as the `release/r1-candidate` pull request (Tasks 12.3, 13.1 and 13.2). Task 14.3 merges it and records the final commit.

## 14. Approve and deploy production in strict order

_(Amended 2026-12-31: release model.)_ Tasks 14.1 and 14.2 are one-time prerequisites done for Release 1. Each later release repeats Tasks 14.3–14.5 from its own approved commit. The ordered AWS write steps and their authorizations are in [`docs/release/production-readiness-plan.md`](../../../docs/release/production-readiness-plan.md).

- [x] **14.1 Obtain explicit human approval for production prerequisites.**
  - **Depends on:** 12.3, 13.3.
  - Present the release-candidate commit, preview acceptance evidence, unresolved-assumption status, expected resources/cost, and rollback plan.
  - Do not create or change production resources until approval is recorded.
  - _(Amended 2026-12-31.)_ Record the Better Auth production decision from [`docs/security/production-dependency-risk-review.md`](../../../docs/security/production-dependency-risk-review.md). No production deployment happens without a recorded decision.
  - _(Amended 2026-12-31.)_ For Release 1 this approval may run before Tasks 12.3 and 13.3 complete. It then presents the current `main` commit and the preview evidence available at that time, and authorizes only the Task 14.2 prerequisites. The Release 1 deployment still requires Tasks 12.3, 13.3 and 14.3.
  - **Validate:** Approval explicitly authorizes only Task 14.2 prerequisites and preserves the prohibition on deploying application code or a live backend before Task 14.3 completes.
  - **Approved 2027-01-01:** the Product Owner approved Task 14.1 for the Task 14.2 prerequisites only (P-1, P-3, P-4, P-5, P-6 without the version, and P-14). Better Auth option A is recorded. No production deployment happens before Task 14.3. See [`docs/release/task-14-1-production-prerequisites-approval.md`](../../../docs/release/task-14-1-production-prerequisites-approval.md).

- [x] **14.2 Prepare non-application production prerequisites and public evidence.**
  - **Depends on:** 14.1.
  - Create the production KMS key/key policy and production execution role from the reviewed template. Prepare other non-application prerequisites without deploying application code or creating a live backend.
  - Normalize the preview-tested and production IAM policies, substitute only the approved environment-specific ARN components, calculate SHA-256 hashes, and perform a semantic diff. Fail if any action, resource pattern, principal, or condition is broader.
  - Generate the public production key manifest and sanitized prerequisite/policy-comparison evidence. Production must not reuse preview database branches, roles, or signing keys.
  - _(Amended 2026-12-31.)_ Add the production Bedrock integration (direct `openai.gpt-oss-20b-1:0`, `eu-west-1`, no profile) and the production variables: `SOVEREIGNTY_GUEST_HMAC_KEY` and `SOVEREIGNTY_KMS_KEY_ARN` (both sensitive), `SOVEREIGNTY_APPLICATION_VERSION`, and `SOVEREIGNTY_SIGNING_KEY_ID` (the production key ID).
  - If Amplify requires an environment before an integration or role can be attached, document and perform only the minimum empty-environment operation: no application code, no live backend, no public application from an unapproved commit. Stop if Amplify requires more.
  - **Validate:** Normalized policy hashes match; only approved ARN substitutions differ; the public manifest contains no private material; no production application/backend deployment or diagnostic path exists.
  - **Done 2027-01-01:** the production role, key, `FULL` mode, separate Bedrock integration, three variables and disabled skew protection exist; the normalized hashes match preview; the operator's `Sign` was denied; no deployment and no backend branch. The public manifest entry is prepared and added in Task 14.3. Evidence: [`docs/evidence/security/production-prerequisites.md`](../../../docs/evidence/security/production-prerequisites.md).

- [ ] **14.3 Finalize, review, and merge the exact production source commit.**
  - **Depends on:** 14.2.
  - Add only the production public-key manifest and sanitized prerequisite/policy-comparison evidence to the reviewed release branch.
  - _(Amended 2026-12-31.)_ Add the production key to `public/keys/v1.json` as a second `active` key and keep the preview key (`design.md` Section 6.5). Requires Task 8.4. Later releases repeat this task without a key change unless a key rotates.
  - _(Amended 2027-01-01: P-2 done early by Product Owner decision, PR #54. Task 14.3 still re-reads GetPublicKey and confirms it matches the committed entry.)_
  - **Key re-read 2027-01-02 (read-only):** both keys `Enabled`, `ECC_NIST_P256`, `SIGN_VERIFY`, no deletion date, 0 grants, 0 aliases, policies clean (production published hash `91112718…0af6`, preview `15946394…72fa`); each `GetPublicKey` SPKI is byte-equal to its `public/keys/v1.json` entry at M60, with fingerprints `DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM` and `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`.
  - Run all checks from a clean checkout, commit, push, complete review, and merge according to repository policy.
  - Record this final public commit as the only commit approved for the first production application/backend deployment.
  - **Validate:** The public repository at that commit contains all runnable code, `amplify.jsonc`, migrations, tests, README, skill evidence, production public key, and sanitized evidence; it contains no diagnostic route, temporary secret, test hook, special build, alternate invocation path, private material, or uncommitted dependency.

- [ ] **14.4 Deploy the production application and backend for the first time.**
  - **Depends on:** 14.3.
  - Use `aws amplifygen3 deploy --env production` through the approved Amplify skill/current workflow, only after the required confirmation and from a clean checkout of the exact commit recorded in Task 14.3.
  - _(Amended 2026-12-31.)_ For Release 1 this is the first production deployment, from the approved Release 1 commit, including the backend and the migrations. Later releases deploy their own approved commit.
  - Create the production backend only as part of this first approved deployment and attach/connect the already reviewed prerequisites as the current Amplify workflow requires.
  - **Validate:** The deployed source identifier exactly matches the approved public commit; the normalized production policy hash remains unchanged; the public URL works without cookies/account; AI/human accessibility closes U-8/U-9.

- [ ] **14.5 Execute the safe production acceptance-test subset.**
  - **Depends on:** 14.4.
  - Use only safe invalid-input, test-user, guest, verifier, export, health, canary, and CloudTrail checks. Do not add a diagnostic route or directly exercise an alternate model/profile from production.
  - Use the preview runtime denial evidence plus the matching normalized production policy hash and semantic diff for the IAM half of AT-4.
  - **Validate:** Public verifier, RLS isolation, unauthenticated write denial, application policy rejection, policy parity, guest fixed-hour limit, deployment daily limit, canary non-persistence, health, export, CloudTrail region evidence, and signature verification pass.

## 15. Produce and submit competition materials

- [ ] **15.1 Record the demo video.**
  - **Depends on:** 14.5.
  - Follow the 2:45 narrative in `design.md`; verbally name the competition; show the live app and visible failure case; state cost and limitations.
  - Upload publicly to an allowed platform. Start the description with `#AWSAmplifyCompetition` and include no unlicensed third-party material.
  - **Validate:** Runtime is under three minutes; anonymous playback and link work.

- [ ] **15.2 Publish the Builder Center article.**
  - **Depends on:** 14.5, 15.1.
  - Write at least 500 words with every field and link required by R2.6 and the official rules.
  - **Validate:** Word count, category, cost date, app/repository/video links, and claim limitations are checked by a second reader.

- [ ] **15.3 Complete final eligibility and rule review.**
  - **Depends on:** 15.2.
  - Entrant confirms competition registration, Builder Center profile, age, residence, employment, team size no greater than five, one-entry limit, originality, rights, and conflict conditions.
  - Re-read the live official rules for changes.
  - **Validate:** Signed-off checklist contains no unresolved eligibility or compliance item.

- [ ] **15.4 Submit with a two-day buffer and preserve evidence.**
  - **Depends on:** 15.3.
  - Submit live app, public GitHub repository, video, article, category, and skill evidence before the internal target of 13 January 2027 and before the official deadline of 15 January 2027 at 11:59 p.m. PT.
  - **Validate:** Submission confirmation is saved; all public links are rechecked anonymously.

- [ ] **15.5 Keep the application available through judging.**
  - **Depends on:** 15.4.
  - Monitor daily health and the official communication channel; preserve Basic allowances; make only necessary reliability/security fixes.
  - **Validate:** The app remains publicly reachable throughout the judging period and any communicated finalist revision window.

## Stop conditions

Stop implementation and request a Spec decision if any of the following occurs:

- no suitable `eu.*` profile from an EU source Region;
- any profile destination is outside the approved EU set;
- Bedrock retention mode `none` cannot be proven for the selected model/path;
- no trustworthy client IP is available for the required guest limit;
- Amplify/PostgreSQL cannot enforce the guest-hour and deployment-day limits atomically with bounded counter-row upserts;
- Amplify Basic/no-overage deployment cannot meet the competition rule;
- exact-resource IAM cannot both invoke the selected EU profile and deny global/non-EU profiles;
- KMS signing cannot complete before Amplify's request limit without releasing a partial answer;
- prompt or response text appears in any prohibited store/log;
- any acceptance test fails;
- official rules change in a way that conflicts with this Spec;
- implementation would require a Part B feature or any stated non-goal.
