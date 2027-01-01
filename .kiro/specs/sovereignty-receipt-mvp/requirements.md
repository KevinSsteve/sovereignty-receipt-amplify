# Sovereignty Receipt MVP Requirements

## 1. Purpose and authority

This Feature Spec defines only the Sovereignty Receipt MVP for the AWS **Amplify Your Ideas** competition. Part A of *Sovereign AI Cloud — Spec & Blueprint* is the product source. Part B is context only and creates no implementation requirement.

Competition requirements come from the [official competition rules](https://builder.aws.com/build/hackathons/f6996585-e410-3e91-911c-cffaf779e7ae/amplify-your-ideas?tab=rules), last updated 9 December 2026. If the blueprint, repository, or this Spec conflicts with those rules, the official rules control competition compliance.

### 1.1 Success outcome

A judge can open a public AWS Amplify application, submit a bounded guest request or sign in by verified email, receive a Bedrock-generated answer with a signed receipt that contains no plaintext prompt or response, export owned receipts, and verify a supplied receipt at `/verify` without an account. All eight acceptance tests in Section 9 pass before submission.

### 1.2 Non-goals

The MVP SHALL NOT include private GPU serving, vLLM, Kubernetes, EKS, Karpenter, BYOC, on-premises deployment, RAG, Context Capsules, LoRA, hardware or GPU attestation, Nitro Enclaves for GPU inference, a deployment studio, a model registry, a broad analytics dashboard, the commercial product in Part B, or an OpenAI-compatible endpoint and project API keys.

The optional OpenAI-compatible endpoint mentioned in Part A is excluded because it is unnecessary for the eight acceptance tests and ship gate.

## 2. Competition and delivery requirements

### R1. Current Amplify workflow and skill evidence

1.1. The application SHALL use the competition-required current AWS Amplify workflow: AWS Amplify Gen 3, `aws amplifygen3`, `amplify.jsonc`, and the Amplify skill installed with `aws agent-toolkit add-skill --skill-name aws-amplify`, as documented by [AWS Amplify's agent deployment guide](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.html).

1.2. The repository SHALL contain non-secret evidence that the Amplify skill was installed and used. Evidence SHALL include the installation command, the agent prompt or session excerpt that used the skill, the relevant Amplify CLI commands, and the resulting non-secret deployment identifier or URL. Credentials, account secrets, and unredacted account identifiers SHALL NOT appear in evidence.

1.3. `amplify.jsonc` and database migrations SHALL be committed. `.amplify/`, `.secrets/`, `amplify.local.json`, downloaded environment files, credentials, and private keys SHALL be ignored and SHALL NOT be committed.

### R2. Public competition entry

2.1. The production application SHALL be deployed with AWS Amplify Gen 3 on the Amplify Basic plan, with Amplify overages disabled, and SHALL remain publicly reachable to the AI scoring system and human judges during judging.

2.2. The repository SHALL remain public and SHALL use an OSI-approved license.

2.3. The README SHALL let an external reader understand the problem, architecture, trust claim, limitations, prerequisites, local setup, migrations, tests, Amplify deployment workflow, AWS configuration, cost, live URL, verifier, and security controls without disclosing secrets.

2.4. The submission SHALL use the `#commercial-potential` category and SHALL describe an original application that was not previously published.

2.5. The demo video SHALL be publicly visible on a platform permitted by the rules, verbally mention the AWS Amplify Your Ideas Competition, begin its description with `#AWSAmplifyCompetition`, avoid unlicensed third-party marks/music/material, and run under three minutes. The internal production target SHALL remain no longer than 2 minutes 45 seconds.

2.6. The AWS Builder Center article SHALL contain at least 500 words and cover: build overview; why it matters and the problem solved; one key insight or “aha” moment; one community tip or resource; lessons learned and what would be done differently; operating cost; the `Commercial Potential` category; and links to the live app, public repository, and demo video.

2.7. The entrant SHALL register for the competition and confirm age, country, employment, team size of no more than five, one-entry limit, Builder Center profile, and other eligibility conditions directly against the official rules before submission. Software cannot prove entrant eligibility.

2.8. The public repository SHALL contain the application code and documentation at the exact source commit deployed to production; the submission SHALL identify that commit.

2.9. The final submission SHALL be completed before **15 January 2027 at 11:59 p.m. Pacific Time**.

2.10. *(Amended 2026-12-31: release model.)* Every production application/backend deployment SHALL use an exact public commit that passed the release gate (`design.md` Section 12.5) and has explicit Product Owner approval. An approved Release 1 MAY reach production before the final submission commit, and later approved releases MAY replace it, each through the same gate. After explicit Product Owner approval, non-application prerequisites (the production KMS key and key policy, the production execution role and the production Bedrock integration) MAY be prepared earlier, so the public key manifest can be committed before a release. If Amplify requires an environment before attaching prerequisites, only a documented minimum empty-environment operation is permitted; it SHALL deploy no application code, create no live backend, and expose no live application from an unapproved commit. The submission SHALL identify the commit deployed in production at submission time (2.8). Release 1 does not claim MVP completion: Section 10, Definition of done, still applies at submission.

## 3. Application access and identity

### R3. Public surfaces and email authentication

3.1. WHEN a visitor opens the application, THE SYSTEM SHALL expose a public landing/inference experience, a public `/verify` experience, and a public minimal health endpoint.

3.2. THE SYSTEM SHALL provide email-and-password authentication through the Amplify Gen 3 backend and SHALL require email verification before an authenticated session is accepted.

3.3. WHEN an API operation requires an owner, THE SYSTEM SHALL validate the server-side session with Amplify Auth's authoritative user lookup (`getUser()` or its current documented equivalent) and derive the owner ID only from that verified result. Reading or decoding a session cookie/token without the authoritative validation call is insufficient. Request bodies, query parameters, headers other than the verified session credential, and client-generated receipt data SHALL NOT control `owner_id`.

3.4. WHEN no verified session is present on the inference route, THE SYSTEM SHALL treat the request as a guest request rather than inventing an owner.

## 4. Inference policy and data residency

### R4. Policy before model invocation

*(Amended 2026-12-31 by Task 7.M M4: the target is the direct In-Region model below. The earlier `eu.*` inference-profile requirement is superseded; see `docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md`. The preview environment keeps running the earlier Nova profile until M5.)*

4.1. THE SYSTEM SHALL pin exactly one Amazon Bedrock foundation model, `openai.gpt-oss-20b-1:0`, invoked directly In-Region in `eu-west-1` through `bedrock-runtime` `Converse`, non-streaming, with `maxTokens` 512 and `temperature` 0, and with no inference profile, no fallback, no tools and no system prompt. The client SHALL NOT select a model, Region, profile, project or routing mode.

4.2. BEFORE every Bedrock invocation, THE SYSTEM SHALL validate the configured model against an immutable server-side policy `eu-in-region-v1` containing the exact routing mode (`in-region`), source Region, model ID, the absence of a profile, and the exact processing-Region set `["eu-west-1"]`.

4.3. WHEN a request contains a model/profile/Region/project/routing/owner override, THE SYSTEM SHALL return HTTP 403 with a plaintext-free policy error and SHALL NOT call Bedrock. WHEN server configuration is absent, names any inference profile, names another model or Region, or does not match the policy exactly, THE SYSTEM SHALL return HTTP 503, fail closed, and SHALL NOT call Bedrock.

4.4. Before release, THE SYSTEM SHALL confirm with a read-only `GetFoundationModel` in `eu-west-1` that the model is available on demand with lifecycle `ACTIVE`, and SHALL re-check the published lifecycle before preview deployment, the release candidate and submission. Prefix or name inspection alone SHALL NOT establish availability.

4.5. A model response SHALL contain at least one text block; a response with only `reasoningContent` blocks, or with any other block type, SHALL be an invalid response and SHALL NOT be released. `reasoningContent` SHALL be validated, bounded and discarded, and SHALL NOT enter the answer, the receipt, logs or storage. An empty text answer SHALL remain technically valid and SHALL be bound and signed like any other answer (decision D5). Repeated empty or `max_tokens` results without a useful answer MAY reject the model at the product or release gate; that is an operational suitability decision, not a structural error of an individual request. *(Added 2026-12-31, Task 7.M M4.)*

### R5. Independent IAM enforcement

5.1. The Amplify production environment SHALL use a dedicated least-privilege execution role, not the default `PowerUserAccess` role.

5.2. The role SHALL allow model invocation only on the exact foundation-model ARN `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0`, with no wildcard and no condition that widens it.

5.3. The role SHALL deny explicitly: any Bedrock invocation on a resource other than that ARN; any invocation through any inference profile (any request carrying `bedrock:InferenceProfileArn`); and response streaming.

5.4. Application policy SHALL remain a separate pre-invocation control. A passing application check SHALL NOT grant AWS permission.

5.5. WHEN the execution identity attempts any other model, any inference profile (including global or non-European profiles), any other Region, or streaming, AWS SHALL return access denied.

5.6. Because Amplify build/install steps receive the environment role's attached permissions, the build SHALL run only from the approved public source commit with a reviewed lockfile and minimized/scanned dependencies and lifecycle scripts. Product claims SHALL disclose that KMS signing authority is not isolated from the trusted Amplify build boundary.

5.7. Independent IAM denial SHALL be exercised only against the preview runtime identity using the exact reviewed policy intended for production. Before production deployment, THE RELEASE PROCESS SHALL normalize the preview-tested and production policies, replace only approved environment-specific ARN components, hash the normalized forms, and require semantic equality. Any broader action, resource pattern, or condition SHALL fail the release. Production SHALL contain no diagnostic route, temporary secret, test hook, special build, or alternate invocation path.

### R6. No prompt or response retention

6.1. Prompt and response text SHALL exist only in transient process/browser memory for the request and SHALL NOT be written to PostgreSQL, the Amplify Data API, application/runtime logs, access-log query strings, database logs, audit logs, analytics, traces, caches, object storage, receipt exports, or error messages.

6.2. The inference API SHALL use POST bodies, SHALL NOT echo prompt text in error paths, and SHALL NOT log request/response bodies or unsanitized dependency errors.

6.3. Bedrock model invocation logging SHALL be disabled for this workload. Disabled means that `GetModelInvocationLoggingConfiguration` returns no `loggingConfig` in `eu-west-1`, the only processing Region of the In-Region target. An existing configuration does not satisfy this requirement, even if all its delivery flags are `false`. *(Amended 2026-12-31, Task 7.M M4: previously checked in the six Regions of the Nova profile.)*

6.4. Before release, the Bedrock invocation scope SHALL have effective data-retention mode exactly `none`: in `eu-west-1`, the default project (ID `default`, status `active`, `dataRetention.mode` exactly `inherit`) and the account mode exactly `none`. For `openai.gpt-oss-20b-1:0`, compatibility with `none` SHALL be established only by the cumulative evidence in design section 8.4 (U-2): the direct model in `eu-west-1`, the effective `none` readback, the model card and abuse-detection documentation, a successful real call under `none`, the documented blocking rule, and invocation logging absent. Compatibility SHALL NOT be inferred from the model ID or a successful invocation alone. A model that requires retention SHALL fail the release gate rather than weaken the claim. The AWS documentation excludes `gpt-oss-20b` from the 30-day retention of classifier-flagged traffic that applies to other OpenAI models; the documented AWS Service Terms exception for content detected as potential CSAM SHALL still be disclosed, and the application SHALL NOT claim an exception-free guarantee. Reasoning content returned by the model SHALL be validated and discarded in memory and SHALL NOT be returned, bound, signed, stored or logged. See [Bedrock data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) and [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html). *(Amended 2026-12-31, Task 7.M M4.)*

6.5. THE SYSTEM SHALL use non-streaming inference so that no answer is released before policy validation, signing, and required persistence complete.

6.6. Until U-2 and U-3 are resolved with authoritative evidence, product language SHALL state only that **the application does not persist prompts or responses**. It SHALL NOT make a provider-level zero-retention claim.

## 5. Receipt creation and persistence

### R7. Canonical, KMS-signed receipt

7.1. AFTER a successful Bedrock response, THE SYSTEM SHALL construct the versioned receipt payload defined in `design.md`. It SHALL contain no prompt, response, email address, owner ID, IP address, session token, or secret.

7.2. THE SYSTEM SHALL reject prompt, response, and receipt strings containing lone UTF-16 surrogates; generate a fresh 32-byte cryptographically random salt for each inference; and compute domain-separated SHA-256 hashes over the salt and exact UTF-8 Unicode-scalar prompt/response bytes. The salt and hashes SHALL be part of the signed payload so verifier-supplied text can be checked.

7.3. THE SYSTEM SHALL reject duplicate JSON object keys before ordinary JSON parsing, canonicalize the payload with JCS RFC 8785, reject values outside I-JSON, and use the resulting bytes without Unicode normalization or whitespace changes. See [RFC 8785](https://www.rfc-editor.org/info/rfc8785/).

7.4. THE SYSTEM SHALL sign the canonical payload with an AWS KMS asymmetric key configured as `ECC_NIST_P256`, `SIGN_VERIFY`, using `ECDSA_SHA_256` and `MessageType=RAW`.

7.5. THE SYSTEM SHALL preserve the DER-encoded ECDSA signature returned by KMS, record its encoding, signing algorithm, and public key fingerprint/key ID, and make the public key available in the repository and through a versioned public key manifest. THE SYSTEM SHALL NOT normalize signatures to low-S, implement custom elliptic-curve arithmetic, or reject an otherwise valid KMS signature solely because it has a high-S representation. Any DER-to-WebCrypto conversion SHALL use a small maintained and reviewed library with a pinned version and fixed KMS-generated positive and negative vectors.

7.6. WHEN canonical payload bytes exceed the KMS RAW message limit, THE SYSTEM SHALL fail safely before signing. The MVP SHALL NOT silently switch message types or signing formats.

7.7. WHEN KMS signing fails or returns an unexpected key/algorithm, THE SYSTEM SHALL return a generic `NO_RECEIPT` failure, SHALL NOT release the model answer, and SHALL NOT insert a receipt row.

### R8. Per-user append-only hash chain

8.1. Every authenticated receipt payload SHALL include a one-based per-user sequence and the SHA-256 hash of the previous receipt's canonical payload. The first receipt SHALL have sequence `1` and `previous_receipt_hash=null`.

8.2. The database SHALL enforce uniqueness of `(owner_id, sequence)` and `receipt_id`.

8.3. WHEN a concurrent insert conflicts, THE SYSTEM SHALL discard the stale signed envelope, re-read the predecessor, rebuild and canonicalize the payload, obtain a new KMS signature, and retry a bounded number of times.

8.4. Authenticated receipt rows SHALL be append-only. Application code SHALL NOT update or delete receipts.

8.5. WHEN signing succeeds but persistence fails, THE SYSTEM SHALL not release the answer or receipt and SHALL return a generic persistence failure. It SHALL NOT store a partial or unsigned receipt.

### R9. Row-level security and server-only writes

9.1. Receipt metadata and signatures SHALL be stored in the Amplify managed PostgreSQL backend with RLS explicitly enabled.

9.2. The `authenticated` role SHALL have SELECT only. Its policy SHALL return only rows where `owner_id = auth.uid()`.

9.3. The `anon` role SHALL have no receipt-table grants. The `authenticated` role SHALL have no INSERT, UPDATE, or DELETE grants.

9.4. Only server-side code using the Amplify environment execution identity MAY insert receipt rows. Because this service path bypasses RLS, it SHALL validate the session and derive the owner before every write.

9.5. User A querying User B's receipt ID through the Data API SHALL receive zero rows. An unauthenticated Data API write SHALL be denied.

9.6. Before insertion and export, THE SYSTEM SHALL verify that every duplicated database column (`receipt_id`, `sequence`, `previous_receipt_hash`, `payload_hash`, and `key_id`) exactly matches the corresponding signed payload/envelope value. A mismatch SHALL fail closed.

## 6. Verification, export, guests, and health

### R10. Open verification

10.1. `/verify` SHALL work without an account on a mobile and desktop browser.

10.2. Verification SHALL run in the browser against receipt JSON supplied by file upload or paste. It SHALL not require public database lookup or send supplied receipt/text to the server.

10.3. The verifier SHALL canonicalize the payload with the same RFC 8785 implementation contract, verify the ECDSA P-256/SHA-256 signature against the versioned public key manifest, recompute the payload hash, and validate the previous-receipt hash when the predecessor is supplied.

10.4. WHEN optional prompt or response text is supplied by the verifier, THE SYSTEM SHALL recompute the corresponding salted hash over the exact UTF-8 bytes and report match or mismatch separately from signature validity.

10.5. WHEN a signed semantic payload value changes, signature verification SHALL fail even if JSON whitespace or object-key order changes. WHEN the DER signature is malformed, changed so that it no longer verifies, or made with a different key, verification SHALL fail. A structurally valid KMS signature SHALL NOT fail solely because it uses a high-S representation. WHEN supplied text changes, the content-binding comparison SHALL fail even if the receipt signature remains valid.

10.6. The verifier SHALL state that it verifies a signed application declaration and content binding, not hardware execution, GPU arithmetic, complete chain history, or independent AWS control.

### R11. Guest and cost limits

11.1. A guest SHALL receive at most five admitted inference attempts per trusted client-IP pseudonym in each fixed one-hour window. The fixed window SHALL be derived from UTC time. The sixth attempt in the same window SHALL return HTTP 429 before Bedrock invocation.

11.2. Guest and authenticated prompts SHALL be limited to **4,000 UTF-8 bytes**, and model output SHALL be capped at **512 tokens**.

11.3. The whole deployment SHALL admit at most **100 inference attempts per UTC day** across guests and authenticated users. An attempt counts when it is atomically admitted before Bedrock invocation, even if Bedrock, KMS, or persistence later fails.

11.4. Rate state SHALL use bounded counter rows, not one row per attempt. Guest actor keys SHALL be HMAC-SHA-256 pseudonyms of the trusted client IP; raw IP addresses SHALL NOT be stored by application code. The HMAC key SHALL be an Amplify secret and SHALL never be committed. The guest-hour counter and deployment-day counter SHALL be incremented atomically in one transaction; a rejected increment SHALL leave neither counter changed. Counter rows SHALL expire or be deleted after their enforcement period. Event ledgers and advisory-lock-based enforcement are outside this approved design; inability to enforce the counters atomically SHALL stop implementation for a Spec amendment.

11.5. A successful guest inference SHALL return a signed receipt with `chain_scope="none"`, `sequence=null`, and `previous_receipt_hash=null`; it SHALL NOT persist the receipt.

11.6. Guest receipts SHALL make no per-user chain or persistence claim.

### R12. Receipt export

12.1. A verified authenticated user SHALL be able to download their own receipts as JSON, including signed payloads, signatures, receipt hashes, and the applicable public-key manifest information.

12.2. Export SHALL use stable sequence/receipt-ID ordering and cursor pagination until all rows allowed by that user's RLS policy are included. It SHALL contain no prompt/response text or identity fields.

12.3. Export SHALL include receipts of schema `1.0` (historical) and `2.0` (current) in one chain, and SHALL read each stored payload only through the strict version-dispatching parser. *(Added 2026-12-31, Task 7.M M4; export is implemented in Task 9.2 and does not exist yet.)*

### R13. Minimal health check

13.1. `GET /api/health` SHALL require no account, return a small status-only JSON response, and disclose no account IDs, resource names, profile IDs, keys, database details, or stack traces.

13.2. The health response SHALL cover application liveness and a constant database readiness query. It SHALL not invoke Bedrock or KMS.

13.3. A daily workflow SHALL call the public health endpoint and produce a visible failure notification when the endpoint does not return the expected success response.

## 7. Evidence and claim boundaries

### R14. Region evidence

*(Amended 2026-12-31 by Task 7.M M4 for the In-Region target. Receipts issued before the migration keep schema `1.0` and its profile fields.)*

14.1. The signed receipt (schema `2.0`) SHALL declare the application Region, the routing mode `in-region`, the source Region `eu-west-1`, `profile_id: null`, the exact model ID, the requested EU geography, policy `eu-in-region-v1`, and the Bedrock request ID. It SHALL NOT claim to prove where inference ran.

14.2. Operational evidence SHALL correlate sample Bedrock request IDs with source-Region CloudTrail `Converse` events and check `awsRegion` `eu-west-1`, the exact model ID and the absence of an inference profile. If `additionalEventData.inferenceRegion` is present it SHALL be `eu-west-1`; the In-Region claim SHALL NOT depend on it.

14.3. The README, UI, receipt schema description, article, and video SHALL state that Amplify's CDN is global and TLS may terminate outside the EU. The EU claim applies to the selected In-Region Bedrock call in `eu-west-1` and the application/backend storage configuration, subject to verified AWS service behavior.

### R15. Receipt claim limitation

15.1. The product SHALL describe the receipt as integrity evidence for an application declaration: which policy/profile/model the application says it used, token counts reported by the provider, and whether later supplied text matches signed hashes.

15.2. The product SHALL NOT call the receipt hardware attestation, GPU attestation, confidential computing proof, proof of every model calculation, proof of complete chain history, proof that AWS controls were configured correctly, or independent proof of effective inference location.

15.3. The public-key trust statement SHALL explain that verification proves possession of the private key corresponding to the supplied/published public key. Trust in the application's key-to-operator binding comes from the repository/live domain or another independently obtained fingerprint.

## 8. Security and operational behavior

### R16. Secrets, errors, and observability

16.1. AWS credentials, database credentials, HMAC keys, private keys, session tokens, and secrets SHALL never be committed, exposed to browser bundles, included in receipts, or printed in logs.

16.2. Runtime logs SHALL contain only allowlisted structured fields: timestamp, application request ID, route, result code, latency, token counts, policy ID, receipt ID, and dependency error category. They SHALL exclude prompt/response text, hashes' source text, email, user ID, raw IP, authorization headers, and unsanitized SDK errors.

16.3. Access-log paths and query strings SHALL contain no user content. Production log retention SHALL be explicitly bounded rather than left at Amplify's default indefinite runtime-log retention.

16.4. Error responses SHALL use stable generic codes and SHALL not contain stack traces or provider payloads.

16.5. The system SHALL fail closed for policy uncertainty, unsupported profile/model data-retention mode, signing failure, chain conflict exhaustion, and receipt persistence failure.

## 9. Required acceptance tests

All tests SHALL run against a preview environment first and the release-relevant subset SHALL be repeated against production without destructive changes.

| ID | Test | Required result |
|---|---|---|
| AT-1 | Change a signed semantic payload value, alter the DER signature so it no longer verifies, then change one word of verifier-supplied text. | Payload/signature mutation invalidates verification; text mutation reports a binding mismatch. JSON whitespace or object-key reordering alone does not count as receipt alteration because JCS removes those representation differences. |
| AT-2 | As User B, query the Data API for User A's known receipt ID. | HTTP success with zero rows, without disclosing whether the row exists. |
| AT-3 | Attempt an unauthenticated receipt-table write through the Data API. | Denied; no row is created. |
| AT-4 | Submit a model, profile, Region, project or routing override; then, under the preview runtime identity using the reviewed production-policy template, attempt a direct invocation of another model, an invocation through any inference profile (global or non-European included), an invocation in another Region, and a streaming call. | Application returns 403 before Bedrock; AWS returns access denied for every attempt. Before production, normalized preview and production policy hashes match after only approved environment-specific ARN substitutions. *(Amended 2026-12-31, Task 7.M M4.)* |
| AT-5 | Make a sixth guest request from one test IP within one hour. | HTTP 429; Bedrock is not invoked. |
| AT-6 | Inject KMS unavailability after a successful model response. | `NO_RECEIPT`; no answer is released and no receipt row is stored. |
| AT-7 | Send unique canary prompt/response text, then search database, runtime/access/database logs, audit evidence, and configured model-invocation logs. | Canary text does not appear. |
| AT-8 | Open `/verify` anonymously in a mobile viewport and verify a valid fixture. | Works without an account and shows the claim limitation. |

## 10. Definition of done

The MVP is done only when all numbered requirements, AT-1 through AT-8, the Amplify Basic/no-overage cost gate, public repository/license/README gate, public live URL gate, skill evidence gate, demo-video gate, Builder Center article gate, and entrant eligibility check pass. Optional features do not delay or replace these gates.

## 11. External-source note

External AWS and RFC content is paraphrased in this Spec. Source links are provided inline for verification.