# Sovereignty Receipt MVP Implementation Plan

> **Approval gate:** This is a plan only. Do not execute implementation tasks, create AWS resources, deploy, or commit application changes until the Feature Spec is reviewed and approved. During implementation, ask before production deployment, IAM changes, KMS creation, or other hard-to-reverse AWS actions.

Every task is required unless marked optional. No optional product feature is included. Dependencies name task IDs that must be complete first.

## 0. Approve the Spec and freeze scope

- [ ] **0.1 Review and approve `requirements.md`, `design.md`, and this task plan.**
  - **Depends on:** none.
  - Confirm the proposed usage limits: 4,000 UTF-8 input bytes, 512 output tokens, five guest attempts/IP/hour, 20 verified-user attempts/hour, 100 guest attempts/UTC day, and 500 deployment-wide attempts/UTC day.
  - Confirm `eu-west-1` as the intended application/backend/KMS source Region.
  - Confirm that the OpenAI-compatible endpoint and API keys remain excluded.
  - **Validate:** Approval records any amendments; Part B and all listed non-goals remain absent.

- [ ] **0.2 Re-read the official competition rules and record a dated compliance snapshot.**
  - **Depends on:** 0.1.
  - Record deadline, submission requirements, ship gate, permitted video platforms, article fields, category, licensing, originality, and eligibility requirements from the [official rules](https://builder.aws.com/build/hackathons/f6996585-e410-3e91-911c-cffaf779e7ae/amplify-your-ideas?tab=rules).
  - Do not copy long rule text; link and summarize it.
  - **Validate:** A checklist maps every official submission requirement to Tasks 13–15.

## 1. Resolve AWS blockers before application work

- [ ] **1.1 Select and verify the exact European Bedrock profile.**
  - **Depends on:** 0.2.
  - From `eu-west-1`, list active system-defined inference profiles and select one exact `eu.*` profile suitable for the demo.
  - Call `GetInferenceProfile`; record the exact profile ARN/ID, model ID, source Region, and every destination model ARN/Region.
  - Reject any profile with a non-EU destination. Do not substitute a global profile.
  - **Validate:** Sanitized evidence shows all destinations in the approved EU set and closes U-1.

- [ ] **1.2 Verify Bedrock zero-retention behavior for the selected model and API path.**
  - **Depends on:** 1.1.
  - Query and record effective account/project data-retention mode `none` through the current retention API, and query the current model interface that exposes the selected model's `allowed_modes`; do not infer either from a successful runtime invocation.
  - Confirm cross-Region destination behavior and model invocation logging state using current AWS documentation and account responses.
  - Obtain AWS Support clarification if destination-Region application of the setting remains ambiguous.
  - **Validate:** The independent configuration evidence is complete, a real preview-scope invocation is permitted under `none`, no model-body logging destination exists, and U-2/U-3 are closed. Stop if not provable.

- [ ] **1.3 Verify the Amplify Gen 3 runtime assumptions.**
  - **Depends on:** 0.2.
  - Confirm the current Amplify Basic allowances/no-overage behavior, supported Node.js version, server execution limits, custom execution-role behavior, and Bedrock integration support for the selected system profile.
  - Confirm how production runtime-log retention is changed from its default.
  - **Validate:** Dated notes close the pricing/workflow portions of U-6, U-7, and U-9 without creating an app.

- [ ] **1.4 Verify the trusted client-IP source for guest limiting.**
  - **Depends on:** 1.3; a deployed preview from Task 3 may be needed for the final check.
  - Identify the Amplify-documented server request property that represents the viewer IP and test whether a client can spoof it.
  - **Validate:** U-4 closes before guest inference is enabled. If no trustworthy source exists, stop and revise the approved design.

## 2. Install and document the competition toolchain

- [ ] **2.1 Install and verify the AWS Agent Toolkit Amplify skill.**
  - **Depends on:** 0.2.
  - Use the official command `aws agent-toolkit add-skill --skill-name aws-amplify`, restart the agent, and verify the skill is available.
  - Capture tool versions and redacted output.
  - **Validate:** Evidence contains no credential, token, account ID, or secret.

- [ ] **2.2 Use the installed skill for the initial Amplify plan/scaffold session.**
  - **Depends on:** 2.1.
  - Give the agent an explicit prompt to use Amplify Gen 3, preserve this Spec, avoid production deployment, avoid extra features, and stop before resource creation if approval is missing.
  - Save a concise sanitized prompt/session excerpt under `docs/evidence/amplify-skill/`.
  - **Validate:** Evidence demonstrates both installation and actual skill use, not merely a command copied into documentation.

## 3. Create the minimal Amplify Gen 3 skeleton and preview

- [ ] **3.1 Scaffold the smallest supported Next.js application.**
  - **Depends on:** 1.3, 2.2.
  - Add only landing, sign-in entry, receipts placeholder, verifier placeholder, and health route structure.
  - Generate `amplify.jsonc` with the current `aws amplifygen3` workflow.
  - Add ignore rules for `.amplify/`, `.secrets/`, `amplify.local.json`, dotenv files, credentials, and generated local state.
  - Pin dependencies with a lockfile.
  - **Validate:** Local build, lint, type-check, and secret scan pass; tracked files contain no secret material.

- [ ] **3.2 Create an Amplify Basic preview only after explicit approval.**
  - **Depends on:** 3.1.
  - Create/deploy the preview environment with overages disabled. Do not deploy production yet.
  - Capture non-secret app/environment/deployment evidence and preview URL.
  - **Validate:** Preview is public, `/api/health` responds, plan/no-overage status is recorded, and no legacy Amplify workflow was used.

- [ ] **3.3 Complete deployed checks for client IP and platform limits.**
  - **Depends on:** 3.2.
  - Finish Tasks 1.4 and the measured portions of U-7/U-8 that require a real preview.
  - **Validate:** Trusted-IP behavior and basic public reachability are recorded before guest or inference work proceeds.

## 4. Add authentication and the secure database foundation

- [ ] **4.1 Configure verified email authentication.**
  - **Depends on:** 3.2.
  - Enable Amplify Gen 3 email/password auth, require email verification, set trusted preview/production origins, and use non-enumerating account behavior where supported.
  - Add sign-up, verify, sign-in, sign-out, and expired-session handling only. Server authorization must call Amplify Auth `getUser()` or the current documented authoritative equivalent before deriving an owner.
  - **Validate:** Unverified email cannot establish an accepted authenticated session; verified User A and User B can sign in independently.

- [ ] **4.2 Create the receipt and guest-rate migrations.**
  - **Depends on:** 4.1.
  - Implement the exact `receipts` and `inference_attempts` model, constraints, indexes, append-only trigger, explicit RLS, and grants from `design.md`. Include atomic per-actor and UTC-day global locking/count behavior.
  - Do not add content columns or broad views.
  - **Validate:** Migration applies locally and in preview; schema inspection shows no prompt/response field.

- [ ] **4.3 Prove RLS through the Data API.**
  - **Depends on:** 4.2.
  - Insert complete fixture receipt rows through the server/service path for User A and User B.
  - Test owner read, cross-user read by known ID, anonymous read, anonymous write, authenticated insert/update/delete, and append-only service update/delete.
  - Run `aws amplifygen3 db lint --fail-on error`.
  - **Validate:** AT-2 and AT-3 pass. Administrative database commands are not accepted as RLS evidence.

## 5. Define and test the receipt cryptographic core without AWS calls

- [ ] **5.1 Implement strict v1 receipt/request schemas.**
  - **Depends on:** 0.1.
  - Define exact fields, null behavior, duplicate-key rejection before ordinary parsing, Unicode-scalar/lone-surrogate rules, I-JSON/safe-integer rules, size/depth limits, base64url rules, and forbidden API override fields.
  - **Validate:** Malformed, unknown-key, non-I-JSON, oversized, owner-controlled, and model/profile/Region-controlled fixtures fail deterministically.

- [ ] **5.2 Implement content binding and RFC 8785 canonicalization.**
  - **Depends on:** 5.1.
  - Use a maintained RFC 8785 implementation, not a hand-rolled key sorter.
  - Implement exact domain-separated SHA-256 input/output hash functions and payload hash.
  - **Validate:** Official JCS vectors, Unicode/line-ending cases, safe-integer edges, and exact-text mismatch tests pass.

- [ ] **5.3 Implement and test the KMS signature envelope verifier.**
  - **Depends on:** 5.2.
  - Implement SPKI fingerprinting, strict DER signature parsing, P-256 low-S normalization/enforcement, browser P-256/SHA-256 conversion/verification, manifest lookup, and chain-link verification.
  - **Validate:** Fixed valid/invalid P-256 vectors pass; malformed, high-S, and non-canonical DER are rejected; changing a signed semantic payload value or canonical signature fails, while JSON whitespace/key order alone does not; no network call is needed except optional static manifest retrieval.

## 6. Establish least-privilege AWS boundaries

- [ ] **6.1 Create separate preview and production execution-role designs and review them.**
  - **Depends on:** 1.1, 1.2, 4.2.
  - Define exact Amplify backend connection, sign-in token, Bedrock profile/model, KMS, and necessary logging permissions.
  - Exclude `PowerUserAccess`, wildcard Bedrock models/profiles, IAM mutation, role assumption, unrelated storage, and KMS administration.
  - Document that Amplify build/install steps also receive the environment role's permissions. Accept this MVP trust boundary only with an approved public source commit, minimized dependencies/scripts, lockfile review, and explicit claim disclosure; do not describe the key as isolated from the build.
  - **Validate:** Policy lint/review passes, every action/resource maps to a requirement, and the build-role risk is present in the threat model and README plan.

- [ ] **6.2 Create the preview KMS signing key and public manifest after explicit approval.**
  - **Depends on:** 5.3, 6.1.
  - Create `ECC_NIST_P256`/`SIGN_VERIFY` in `eu-west-1`, with preview-only signing access.
  - Fetch public key through the setup identity, verify key spec/usage/algorithm, compute its fingerprint, and commit only the public manifest/public key.
  - **Validate:** Private key is not exportable or present; runtime identity has `kms:Sign` only on the preview key.

- [ ] **6.3 Connect the exact Bedrock integration and custom preview role.**
  - **Depends on:** 1.2, 6.1, 6.2.
  - Connect the exact system profile, never “all models.” Set the environment to full mode required for KMS and attach the reviewed custom role.
  - Confirm full mode is active and inspect the custom role, Bedrock integration, and KMS key policy after deployment. Do not expect or credit a limiting runtime session policy in full mode.
  - Exercise the IAM half of AT-4 only through the temporary preview-only fixed-call test mechanism from `design.md`; compile it out and remove its one-time secret before the release commit.
  - **Validate:** Exact profile invocation succeeds; direct model, global profile, non-EU profile, another KMS key, and unrelated AWS actions are denied. The temporary test hook is absent from the normal preview and all production builds.

## 7. Implement the fail-closed inference path

- [ ] **7.1 Build the pre-invocation policy and request pipeline.**
  - **Depends on:** 3.3, 5.1, 6.3.
  - Enforce strict POST JSON, duplicate-key/Unicode-scalar checks, UTF-8 byte limit, authoritative verified/guest classification, exact server configuration, `eu.` prefix, exact profile/model/source/destinations, and 512-token cap before the Bedrock adapter can run.
  - Client model/profile/Region/owner overrides return 403. Invalid or uncertain server policy configuration returns 503 and fails closed.
  - Define a mandatory usage-admission interface that must succeed before the Bedrock adapter is callable.
  - **Validate:** A global/non-EU/model/Region/owner override returns 403, invalid server policy returns 503, and both record zero Bedrock calls. The application half of AT-4 passes.

- [ ] **7.2 Implement atomic per-actor and deployment-wide usage admission.**
  - **Depends on:** 1.4, 4.2, 7.1.
  - HMAC the normalized trusted guest IP or authoritative verified user ID with an Amplify secret.
  - In one transaction, serialize on the actor pseudonym and UTC-day global key; enforce five guest attempts/hour, 20 verified-user attempts/hour, 100 guest attempts/day, and 500 total attempts/day before Bedrock.
  - Record an admitted attempt before Bedrock and keep it counted after downstream failure. Never store/log raw IP or raw user ID in rate state.
  - **Validate:** The Bedrock adapter cannot run without an admission result; concurrent requests from the same and different actors cannot exceed any limit; the HMAC secret is absent from repository/browser/logs; AT-5 passes.

- [ ] **7.3 Add non-streaming Bedrock invocation and sanitized errors.**
  - **Depends on:** 7.2.
  - Hold prompt/answer only in local request memory; capture provider request ID and token counts; disable caching and model-body logging.
  - Use one allowlisted structured logger and map raw SDK errors before logging/responding.
  - **Validate:** Success returns an internal result to the receipt stage; provider errors contain no prompt/answer or raw provider body in client/runtime logs.

- [ ] **7.4 Measure and corroborate the inference path.**
  - **Depends on:** 7.3.
  - Correlate real provider request IDs with source-Region CloudTrail `additionalEventData.inferenceRegion` and compare with the approved destination set.
  - Measure cold/warm latency against Amplify execution limits.
  - **Validate:** U-5 and U-7 close; receipt/UI wording does not call the app Region the effective inference Region.

## 8. Add signing, chain, and atomic persistence

- [ ] **8.1 Add KMS signing with strict response validation.**
  - **Depends on:** 5.3, 7.3.
  - Build the payload only after model success; enforce the 4,096-byte RAW limit; call KMS with `RAW` and `ECDSA_SHA_256`; verify returned key ARN/algorithm; normalize to canonical P-256 low-S DER; build the envelope.
  - **Validate:** A live KMS signature verifies in browser code against the committed manifest; an algorithm/key mismatch fails closed.

- [ ] **8.2 Add authenticated chain read, insert, and bounded conflict retry.**
  - **Depends on:** 4.3, 8.1.
  - Derive owner from the authoritative verified session, read predecessor, sign, verify every duplicated database value against the signed payload/envelope, insert the complete row, and on unique conflict rebuild/re-sign against the new predecessor.
  - Do not return answer/receipt before commit.
  - **Validate:** Parallel requests produce a continuous unique sequence; stale signatures are not stored; no update/delete path exists.

- [ ] **8.3 Prove signing and persistence failure behavior.**
  - **Depends on:** 8.2.
  - In unit/integration tests, inject unexpected KMS metadata, database failure, and exhausted chain conflicts through dependency seams that are not included in production.
  - For the deployed KMS-unavailable case, use a dedicated preview configuration that points the normal path to a nonexistent preview-only KMS key ARN after real Bedrock success; then restore and redeploy preview. Do not disable or mutate the real key and do not add a production fault route.
  - **Validate:** AT-6 passes; no answer, unsigned row, partial row, or stale signature is returned/stored; production contains no fault-injection control.

## 9. Complete public verification and export

- [ ] **9.1 Build the anonymous browser verifier.**
  - **Depends on:** 5.3, 8.1.
  - Add paste/file receipt input, optional predecessor, exact prompt/response checks, separate verdicts, responsive layout, and explicit claim limitations.
  - Keep all uploaded text/receipts in browser memory; do not call an API with them.
  - **Validate:** AT-1 and AT-8 pass on current mobile and desktop browsers; network inspection shows no receipt/text upload.

- [ ] **9.2 Build authenticated receipt list and JSON export.**
  - **Depends on:** 4.3, 8.2, 9.1.
  - Query through authenticated Data API/RLS with stable `(sequence, receipt_id)` cursor pagination until all owned rows are returned. Verify duplicated database metadata against each signed payload/envelope, reconstruct envelopes, and bundle the matching public manifest entry.
  - Exclude owner/user/email data.
  - **Validate:** User A exports only User A rows; an export fixture above the Data API's single-read limit is complete and ordered; any duplicated-column mismatch fails closed; export round-trips through `/verify`; prompt/response text is absent.

## 10. Complete guest receipt behavior

- [ ] **10.1 Sign but do not persist guest receipts.**
  - **Depends on:** 7.2, 8.1.
  - Use `chain_scope="none"` and null chain fields; return only after successful signing.
  - **Validate:** Valid guest receipt verifies; no guest receipt row exists; signing failure returns no answer.

## 11. Complete health, logs, and privacy controls

- [ ] **11.1 Finish the minimal health endpoint and daily monitor.**
  - **Depends on:** 4.2.
  - Health checks app liveness plus constant database readiness only and returns generic JSON.
  - Add a scheduled workflow that calls the public endpoint and surfaces failure without secrets.
  - **Validate:** Success/failure behavior is stable; no Bedrock/KMS call occurs; no sensitive detail is returned.

- [ ] **11.2 Configure bounded logs and audit all logging paths.**
  - **Depends on:** 7.3, 11.1.
  - Set runtime/access/database log retention to the approved minimum, keep access sampling minimal, leave S3 log delivery and model invocation logging off, and review dependency/framework defaults.
  - **Validate:** No indefinite runtime-log retention remains and no content-bearing query string exists.

- [ ] **11.3 Run the end-to-end canary privacy test.**
  - **Depends on:** 8.3, 10.1, 11.2.
  - Submit unique prompt/response canaries; search database, exports, runtime/access/database logs, CloudTrail/audit evidence, deployment logs, and any model-invocation logging destination.
  - **Validate:** AT-7 passes. If a canary appears, stop release, remove the persistence path, purge according to applicable retention controls, and rerun.

## 12. Run the complete quality and security gate

- [ ] **12.1 Run all automated checks from a clean checkout.**
  - **Depends on:** 9.2, 10.1, 11.3.
  - Run format, lint, type-check, unit, database integration, browser, build, migration lint, dependency audit, secret scan, and generated-file checks.
  - **Validate:** All pass with documented commands; repository contains no credentials or local state.

- [ ] **12.2 Run AT-1 through AT-8 in preview and save sanitized evidence.**
  - **Depends on:** 12.1.
  - Use separate test users and non-sensitive canary text.
  - **Validate:** Every acceptance row has date, environment, command/action, expected result, actual result, and evidence link. No administrator query substitutes for Data API RLS tests.

- [ ] **12.3 Review claim language across the product.**
  - **Depends on:** 12.2.
  - Search UI, README, comments, article draft, video script, receipt labels, and metadata for “attestation,” “EU-only,” “zero retention,” and equivalent claims.
  - **Validate:** Every claim matches `design.md` Section 14 and includes the global CDN, CloudTrail, key trust, chain completeness, and AWS retention boundaries where relevant.

## 13. Finish the public repository deliverables

- [ ] **13.1 Write the complete README.**
  - **Depends on:** 12.2.
  - Include problem/user, screenshots or flow, architecture, trust boundaries, receipt schema, local prerequisites, current Amplify/Agent Toolkit workflow, setup/migrations/tests/deployment, AWS profile/retention/IAM/KMS setup, secrets handling, cost estimate date, live URL, verifier instructions, acceptance results, limitations, license, and skill-evidence link.
  - Clearly separate commands that create resources or incur cost.
  - **Validate:** An external reader follows the documented local/test flow from a clean checkout; no hidden step or secret is assumed.

- [ ] **13.2 Audit open-source and repository compliance.**
  - **Depends on:** 13.1.
  - Preserve Apache-2.0, check third-party licenses/attributions, repository visibility, commit history for secrets, and originality status.
  - **Validate:** GitHub reports public/Apache-2.0; secret/history scan passes; skill evidence is public and sanitized.

- [ ] **13.3 Prepare and publish the reviewed release-candidate branch.**
  - **Depends on:** 13.2.
  - From a clean checkout, commit the application, `amplify.jsonc`, migrations, lockfile, tests, preview public-key material, evidence, and documentation on a review branch; push it and complete review according to repository policy. Never commit secrets or generated local state.
  - Keep the branch open for the production public-key manifest and final production evidence from Task 14.1; do not yet record it as the production source commit.
  - **Validate:** The public GitHub branch contains the complete release candidate, required checks pass there, and no local uncommitted file is required except the explicitly pending production public-key update.

## 14. Deploy and prove the production ship gate

- [ ] **14.1 Create and test production-only AWS boundaries after explicit approval.**
  - **Depends on:** 12.3, 13.3.
  - Create the production KMS key, key policy, custom execution role, exact Bedrock integration, retention/log settings, and backend using the reviewed preview configuration.
  - Production must not reuse preview database branches, roles, or signing keys.
  - Generate the production public-key manifest without private material.
  - Before final release, use the temporary protected production-role test build defined in `design.md` to make the fixed direct global/non-EU invocation attempt and record AWS access denied. Remove the hook/secret immediately afterward and record a digest of the unchanged production role policy.
  - **Validate:** Least-privilege diff is reviewed; the production-role half of AT-4 passes; Basic/no-overage status is captured; no test hook remains in the release candidate.

- [ ] **14.2 Finalize and publish the exact production source commit.**
  - **Depends on:** 14.1.
  - Add the production public-key manifest and sanitized production IAM-test evidence to the reviewed branch. Run all checks from a clean checkout, commit, push, complete review, and merge according to repository policy.
  - Record this final public commit as the only commit approved for production deployment.
  - **Validate:** The public repository at that commit contains all runnable code, `amplify.jsonc`, migrations, tests, README, skill evidence, and production public key; it contains no hook, one-time secret, private material, or uncommitted dependency.

- [ ] **14.3 Deploy production through the Amplify skill/current workflow.**
  - **Depends on:** 14.2.
  - Use `aws amplifygen3 deploy --env production` only after the required confirmation and from the exact clean public commit recorded in Task 14.2.
  - Confirm the production role-policy digest still matches Task 14.1.
  - **Validate:** The deployed source identifier matches that public commit; the public URL works without cookies/account; guest flow, `/verify`, and health work; AI/human accessibility closes U-8/U-9.

- [ ] **14.4 Repeat the release-relevant acceptance and privacy checks in production.**
  - **Depends on:** 14.3.
  - Avoid destructive production key/role changes; use safe invalid-input and test-user paths. Use Task 14.1's direct-denial evidence plus the unchanged role-policy digest for the production IAM half of AT-4.
  - **Validate:** Public verifier, RLS isolation, unauthenticated write denial, application policy rejection, production IAM denial evidence, guest limit, canary non-retention, health, export, CloudTrail region evidence, and signature verification pass.

## 15. Produce and submit competition materials

- [ ] **15.1 Record the demo video.**
  - **Depends on:** 14.4.
  - Follow the 2:45 narrative in `design.md`; verbally name the competition; show the live app and visible failure case; state cost and limitations.
  - Upload publicly to an allowed platform. Start the description with `#AWSAmplifyCompetition` and include no unlicensed third-party material.
  - **Validate:** Runtime is under three minutes; anonymous playback and link work.

- [ ] **15.2 Publish the Builder Center article.**
  - **Depends on:** 14.4, 15.1.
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
- Amplify Basic/no-overage deployment cannot meet the competition rule;
- exact-resource IAM cannot both invoke the selected EU profile and deny global/non-EU profiles;
- KMS signing cannot complete before Amplify's request limit without releasing a partial answer;
- prompt or response text appears in any prohibited store/log;
- any acceptance test fails;
- official rules change in a way that conflicts with this Spec;
- implementation would require a Part B feature or any stated non-goal.
