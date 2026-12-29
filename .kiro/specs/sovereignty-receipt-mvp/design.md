# Sovereignty Receipt MVP Design

## 1. Design status

**Status:** Proposed for review. No application code or AWS resources are created by this Spec.

**Normative input:** Part A of *Sovereign AI Cloud — Spec & Blueprint* and `requirements.md`.

**Competition authority:** [AWS Amplify Your Ideas official rules](https://builder.aws.com/build/hackathons/f6996585-e410-3e91-911c-cffaf779e7ae/amplify-your-ideas?tab=rules).

### 1.1 Repository inspection

Inspected repository: `KevinSsteve/sovereignty-receipt-amplify`, branch `main`, commit `91e49e4`.

| Item | Observed state | Consequence |
|---|---|---|
| Visibility | Public | Meets the public-repository rule. |
| License | Apache-2.0, recognized by GitHub | Meets the OSI-license rule. |
| README | One heading only | Does not yet meet the competition README requirement. |
| Application/spec/config | Absent | No implementation constraint beyond this approved Spec exists yet. |
| Amplify skill evidence | Absent | Must be produced during implementation. |
| Live app/video/article | Absent | Must be produced before submission. |
| Working tree before this Spec | Clean on `main` | No existing implementation was displaced. |

### 1.2 Source and rule conflict ledger

| Topic | Blueprint or repository | Official/current source | Resolution |
|---|---|---|---|
| Amplify cost tier | Part A says no free tier is assumed. | Rules require an Amplify front end built on the Amplify free tier. Current [Amplify pricing](https://aws.amazon.com/amplify/pricing/) calls the no-charge plan `Basic`, pauses usage at allowances, and bills other AWS services separately. | Use Amplify Basic with overages off. Bedrock, KMS, CloudWatch, and any other AWS charges remain separate estimates. |
| Amplify generation/workflow | Part A names Amplify Gen 3. | Current AWS docs prescribe Gen 3, `aws amplifygen3`, `amplify.jsonc`, and the Agent Toolkit `aws-amplify` skill. | No conflict. Use the current documented workflow, not legacy Gen 1/2 commands. |
| Video duration | Part A targets 2:45. | Rules require less than three minutes. | Keep 2:45 as the stricter internal target. |
| Video disclosure | Part A does not list every disclosure/platform condition. | Rules require a verbal competition mention, `#AWSAmplifyCompetition` at the start of the description, a permitted public platform, and rights to included material. | Add all official conditions to the ship gate. |
| Article | Part A lists a narrative and cost. | Rules require 500+ words, specified lessons/resources/category content, and links to app/repository/video. | Add all official fields to the ship gate. |
| No retention | Part A promises no application persistence. | Current Bedrock docs allow model-specific retention unless effective mode is `none`, with a service-terms exception for detected potential CSAM. | Require effective mode `none` and a compatible model. Limit the claim to AWS's documented boundary and disclose the exception. |
| Effective inference Region | Part A says CloudTrail must corroborate it. | Bedrock records `additionalEventData.inferenceRegion` in source-Region CloudTrail events, but that evidence is not part of the synchronous model response. | The immediate receipt declares source Region/profile/EU policy, not actual destination. Correlate request IDs with CloudTrail separately. |
| README | Repository has only a title. | Rules require application code and a useful README. | Treat README completion as a release blocker. |
| License/repository | Public Apache-2.0 repository. | Public GitHub repository with an approved OSI license is required. | Already compliant; preserve both. |

No official rule requires every AWS service to be free. The rule specifically requires the Amplify front end to use the free tier. The design therefore does not mislabel Bedrock or KMS as free.

## 2. Architecture decisions

### 2.1 Selected shape

Use one full-stack Next.js application deployed by AWS Amplify Gen 3 in `eu-west-1`:

- Amplify hosting and server code for pages and route handlers.
- Amplify Gen 3 managed PostgreSQL, Auth, and Data API.
- Email/password sign-in with required email verification.
- One pinned first-party Bedrock integration targeting one system-defined `eu.*` profile.
- One asymmetric KMS signing key in `eu-west-1`.
- A custom least-privilege Amplify environment execution role.
- Browser-side receipt verification.
- CloudTrail as separate corroborating evidence for actual Bedrock destination Regions.

`eu-west-1` follows Part A. The exact model/profile remains a release-gate selection because availability and model data-retention modes can change.

### 2.2 Why this shape

Amplify Gen 3 directly supplies the minimal required hosting, Postgres, email auth, Data API, migrations, and RLS workflow. It avoids a separate API gateway, container service, database product, or auth service. The [Amplify Gen 3 overview](https://docs.aws.amazon.com/amplify/latest/userguide/welcome.html) and [RLS guidance](https://docs.aws.amazon.com/amplify/latest/userguide/backend-rls.html) match Part A's architecture.

KMS is not currently a first-party Amplify integration. Amplify's [permission model](https://docs.aws.amazon.com/amplify/latest/userguide/add-IAM-roles.html) requires `full` environment permission mode for an uncovered AWS service. To avoid exposing the default `PowerUserAccess` role at runtime, production uses `full` mode with a custom least-privilege role containing only backend connection, pinned Bedrock, KMS signing, and required platform permissions.

### 2.3 System diagram

```text
Untrusted browser
  |
  | HTTPS through global Amplify/CloudFront edge
  v
Amplify Gen 3 Next.js app, eu-west-1
  |-- public pages: /, /verify
  |-- route handlers: /api/infer, /api/health
  |-- verified session extraction and policy gate
  |-- transient prompt/response memory only
  |
  +--> Amplify Auth (email verification and sessions)
  |
  +--> Amplify Data API / managed PostgreSQL, eu-west-1
  |      |-- receipts: owner SELECT through RLS
  |      |-- server inserts through service_role
  |      `-- guest rate metadata, no client grants
  |
  +--> Amazon Bedrock Runtime, eu-west-1 source endpoint
  |      `-- exact geography-scoped eu.* inference profile
  |
  +--> AWS KMS, eu-west-1
  |      `-- ECC_NIST_P256 SIGN_VERIFY key, ECDSA_SHA_256
  |
  `--> runtime/access/database logs with no plaintext prompt or response

CloudTrail in source Region
  `-- separate request-ID correlation to additionalEventData.inferenceRegion

Public repository and /keys/v1.json
  `-- public signing key and fingerprint trust reference
```

## 3. Trust boundaries and principals

| Boundary | Trusted side | Untrusted or less-trusted side | Required control |
|---|---|---|---|
| TB-1 Browser to Amplify | Server route handler | All browser input, uploaded receipts, optional text, extra JSON fields | Strict schemas, size limits, no owner/model/Region control, generic errors. |
| TB-2 Edge to EU server | Amplify server runtime in `eu-west-1` | Global CDN/TLS edge and public internet | Do not claim EU-only network termination; POST content; HTTPS. |
| TB-3 Session to owner | Verified Amplify Auth session | Request-supplied IDs and bearer strings not verified by Auth | Server extracts verified subject; no `owner_id` input. |
| TB-4 Server to database | Dedicated environment role/service path | Browser Data API callers | RLS for reads; no client writes; service code rechecks ownership before bypassing RLS. |
| TB-5 Server to Bedrock | Exact policy allowlist and IAM role | Client overrides, changed configuration, non-EU/global profiles | Pre-invocation application gate plus exact-resource IAM allowlist. |
| TB-6 Server to KMS | Exact key ARN and key policy | Browser, other keys/algorithms, and unrelated AWS principals | `kms:Sign` only; expected key/algorithm validation; no private-key export. |
| TB-6A Amplify build to production role | Reviewed source, lockfile, and approved production commit | Package lifecycle/build scripts and compromised dependencies | Amplify gives build steps the environment role's permissions. Minimize scripts/dependencies, review lockfile changes, deploy only the approved public commit, and disclose that the receipt does not attest build integrity. |
| TB-7 Receipt to verifier | Canonical payload, signature, independently trusted fingerprint | Uploaded JSON, key manifest fetched from same operator, supplied text | Strict receipt schema, JCS, signature check, explicit key-binding limitation. |
| TB-8 Runtime to logs | Allowlisted metadata logger | Prompt/response, identity, raw dependency errors | Structured logger and canary search test. |
| TB-9 AWS evidence | CloudTrail event | Application's own region declaration | Correlate request ID; check `inferenceRegion`; do not fold delayed evidence into immediate claim. |

The operator, source repository, build dependencies, AWS account configuration, and public-key publication remain trusted. The receipt does not remove those trust assumptions.

## 4. Components and interfaces

### 4.1 Pages

- `/`: short product explanation, guest/authenticated prompt form, answer, receipt summary/download, sign-in entry, and clear claim limitation.
- `/receipts`: authenticated list and JSON export of the current user's receipts. Data comes through the authenticated Data API and RLS.
- `/verify`: anonymous client-side verifier with receipt paste/file input, optional predecessor receipt, optional exact prompt/response fields, and plain-language verdicts.

No analytics dashboard is included.

### 4.2 Route handlers

#### `POST /api/infer`

Accepted JSON:

```json
{
  "prompt": "text"
}
```

Any `owner_id`, `user_id`, `model`, `modelId`, `profile`, `profileId`, `region`, or equivalent override is a policy violation and returns 403. Other unknown fields are rejected. The prompt is bounded by UTF-8 byte length, not JavaScript character count.

Success response:

```json
{
  "answer": "transient model output",
  "receipt": { "payload": {}, "receipt_hash": "...", "signature": {} },
  "persisted": true
}
```

For guests, `persisted` is `false`. The answer and receipt are returned only after all required steps succeed.

Stable errors include `INVALID_REQUEST`, `POLICY_DENIED`, `RATE_LIMITED`, `INFERENCE_FAILED`, `NO_RECEIPT`, and `RECEIPT_PERSISTENCE_FAILED`. They contain a generated application request ID but no content or provider payload.

#### `GET /api/health`

Returns only:

```json
{ "status": "ok" }
```

A constant readiness query such as `select 1` runs server-side. Failure returns a generic 503. Bedrock and KMS are deliberately excluded to avoid cost, signatures without receipts, and provider coupling.

#### Public key manifest

`/keys/v1.json` is a static, cacheable manifest generated from KMS `GetPublicKey` output during controlled setup. The same manifest is tracked in the repository. It contains public material only.

### 4.3 Authentication

`amplify.jsonc` enables email/password, requires verification, sets a suitable minimum password length, and lists only trusted production/preview callback origins. The server uses Amplify's supported server-side Auth client and calls `getUser()` (or the current documented authoritative equivalent) before treating a session as authenticated or deriving `owner_id`. Reading or decoding a cookie/token alone is not authorization. The route treats an absent session as guest and an invalid/expired session as unauthenticated.

## 5. Data model

### 5.1 `receipts`

| Column | Type | Purpose |
|---|---|---|
| `receipt_id` | UUID primary key | Public receipt identifier generated server-side. |
| `owner_id` | text not null | Verified Auth subject; never included in exported payload. |
| `sequence` | bigint not null | One-based sequence within owner chain. |
| `previous_receipt_hash` | text nullable | Base64url SHA-256 of predecessor canonical payload. |
| `canonical_payload` | text not null | Exact RFC 8785 JSON bytes represented as UTF-8 text; contains metadata/hashes only. |
| `payload_hash` | text not null | Base64url SHA-256 of `canonical_payload` bytes. |
| `signature_der` | text not null | Base64url KMS DER ECDSA signature. |
| `key_id` | text not null | SHA-256 public-key fingerprint identifier. |
| `created_at` | timestamptz not null | Database insertion time. |

Constraints:

- unique `(owner_id, sequence)`;
- unique `receipt_id`;
- payload/signature/hash/key fields non-empty;
- sequence greater than zero;
- first sequence requires null predecessor; later sequences require non-null predecessor;
- an append-only trigger rejects UPDATE and DELETE;
- index `(owner_id, sequence desc)`;
- index `(owner_id, receipt_id)`.

Before every insert, server code recomputes and compares the duplicated `receipt_id`, `sequence`, `previous_receipt_hash`, `payload_hash`, and `key_id` columns against the canonical signed payload/envelope. Export repeats this check and fails closed on a mismatch, preventing database metadata from diverging from signed metadata.

RLS/grants:

- Explicitly enable RLS.
- Grant SELECT to `authenticated` only.
- `SELECT USING ((select auth.uid()) = owner_id)`.
- No INSERT/UPDATE/DELETE grants to `authenticated`.
- No grants or policies for `anon`.

The server's SigV4 `service_role` bypasses RLS, as documented by [Amplify API keys and roles](https://docs.aws.amazon.com/amplify/latest/userguide/backend-keys.html). This is why owner derivation and narrow route code are separate mandatory controls.

### 5.2 `inference_attempts`

| Column | Type | Purpose |
|---|---|---|
| `attempt_id` | bigint identity | Internal key. |
| `actor_type` | text not null | `guest` or `user`. |
| `actor_hmac` | bytea not null | HMAC-SHA-256 of normalized trusted client IP or verified user ID. |
| `attempted_at` | timestamptz not null | Rolling-hour and UTC-day counting. |
| `expires_at` | timestamptz not null | Bounded retention and deletion eligibility. |

No `anon` or `authenticated` grants. A server-side transaction serializes on the actor pseudonym, deletes expired rows, counts the actor's prior hour, and records an admitted attempt before Bedrock invocation. The same transaction obtains a UTC-day global advisory lock and checks guest-day and all-actor-day counts, so concurrent requests from different actors cannot exceed 100 guest attempts or 500 total attempts. Verified users are limited to 20 attempts per rolling hour. An admitted attempt continues to count if Bedrock, KMS, or persistence later fails; this prevents dependency failures from bypassing cost controls.

The application never stores a raw IP. Amplify platform access logs may record client IP under AWS's logging behavior; they remain outside the application table and are covered by explicit retention.

### 5.3 No content columns

No table, view, materialized view, audit table, error table, analytics event, or rate-limit table has a prompt or response column. Database migration review and `aws amplifygen3 db lint --fail-on error` are release gates.

## 6. Receipt contract and cryptography

### 6.1 Signed payload v1

Field names are snake_case and fixed by schema. Optional values are represented as explicit `null`; undefined values are forbidden.

```json
{
  "schema_version": "1.0",
  "receipt_id": "uuid",
  "issued_at": "RFC3339 UTC with millisecond precision",
  "chain_scope": "user",
  "sequence": 1,
  "previous_receipt_hash": null,
  "application": {
    "name": "Sovereignty Receipt",
    "version": "source commit identifier",
    "region": "eu-west-1"
  },
  "inference": {
    "provider": "amazon-bedrock",
    "profile_id": "eu.<exact-profile-id>",
    "model_id": "exact-model-id",
    "requested_geography": "EU",
    "provider_request_id": "bedrock-request-id"
  },
  "policy": {
    "id": "eu-only-v1",
    "decision": "allow"
  },
  "usage": {
    "input_tokens": 0,
    "output_tokens": 0
  },
  "content_binding": {
    "algorithm": "SHA-256",
    "text_encoding": "UTF-8",
    "salt": "base64url-32-random-bytes",
    "input_hash": "base64url-sha256",
    "output_hash": "base64url-sha256"
  },
  "signing": {
    "algorithm": "ECDSA_SHA_256",
    "key_id": "base64url-sha256-spki-fingerprint"
  }
}
```

Guest changes are limited to `chain_scope="none"`, `sequence=null`, and `previous_receipt_hash=null`.

The payload intentionally omits `effective_region`. AWS's actual destination is known from delayed CloudTrail evidence, not the synchronous response.

### 6.2 Content hashes

For a 32-byte random `salt`:

```text
input_hash  = SHA-256(UTF8("sovereignty-receipt:v1:input\0")  || salt || UTF8(prompt))
output_hash = SHA-256(UTF8("sovereignty-receipt:v1:output\0") || salt || UTF8(response))
```

Hashes and salts use unpadded base64url. The exact string is used; the implementation does not trim, normalize Unicode, or normalize line endings. Public salts prevent cross-receipt rainbow tables but do not make low-entropy text secret from an attacker who already has a receipt. The UI states this limitation.

### 6.3 Canonicalization and hash chain

- Reject duplicate object keys before ordinary JSON parsing.
- Reject lone UTF-16 surrogates and accept only Unicode scalar values before UTF-8 encoding.
- Parse/construct only I-JSON values.
- Token counts and sequence are non-negative safe integers; no floats, `NaN`, or values above JavaScript's safe-integer range.
- Canonicalize the payload with a tested RFC 8785 library.
- `payload_hash = SHA-256(canonical_payload_bytes)`.
- For receipt `n`, `previous_receipt_hash` equals receipt `n-1`'s `payload_hash`.

Each payload is independently signed, so binding the predecessor payload hash is sufficient. The chain detects modification/reordering when the relevant receipts are available. It cannot prove that the operator has supplied the complete prefix or suffix, and there is no external transparency log in this MVP.

### 6.4 KMS signature envelope

AWS KMS `Sign` receives canonical bytes using:

- key spec: `ECC_NIST_P256`;
- key usage: `SIGN_VERIFY`;
- signing algorithm: `ECDSA_SHA_256`;
- message type: `RAW`.

The envelope is:

```json
{
  "payload": { "...": "signed payload" },
  "receipt_hash": "base64url SHA-256 of JCS(payload)",
  "signature": {
    "algorithm": "ECDSA_SHA_256",
    "encoding": "DER",
    "value": "base64url DER signature",
    "key_id": "public key fingerprint"
  }
}
```

KMS returns ECDSA signatures as ANSI X9.62 DER, documented by [KMS Sign](https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html). The signer strictly parses `(r,s)`, rejects malformed or out-of-range values, normalizes `s` to the P-256 low-S value `min(s, n-s)`, and re-encodes canonical DER before storage. The verifier rejects non-canonical or high-S DER, then converts the accepted signature to the fixed-width P-256 `r || s` form required by browser Web Crypto. This removes ECDSA's alternate high-S representation. Compatibility is proven with fixed KMS-generated vectors on supported mobile/desktop browsers.

The public key manifest uses the DER X.509 SubjectPublicKeyInfo returned by [KMS GetPublicKey](https://docs.aws.amazon.com/kms/latest/APIReference/API_GetPublicKey.html):

```json
{
  "schema_version": "1.0",
  "keys": [{
    "key_id": "base64url SHA-256 of SPKI DER",
    "key_spec": "ECC_NIST_P256",
    "key_usage": "SIGN_VERIFY",
    "algorithm": "ECDSA_SHA_256",
    "spki_der": "base64 standard encoding",
    "status": "active",
    "valid_from": "RFC3339 timestamp"
  }]
}
```

The runtime role needs `kms:Sign`, not `kms:GetPublicKey`. Public-key extraction is a controlled setup step. The KMS key policy grants signing only to the production execution role and designated setup/admin identity.

## 7. Request flows

### 7.1 Authenticated inference

1. Receive a POST body and assign a random application request ID.
2. Reject duplicate object keys, strictly validate JSON fields/Unicode scalar values, and enforce the 4,000-byte prompt bound. Reject model/Region/profile/owner overrides.
3. Validate the Amplify session with the authoritative Auth user lookup and take its subject as `owner_id`.
4. Atomically admit the verified-user attempt: enforce 20 attempts per rolling hour and the 500-attempt deployment UTC-day cap before Bedrock.
5. Load only server-managed configuration.
6. Validate exact profile ID, `eu.` prefix, source Region, model, prevalidated destination set, output cap, and Bedrock retention-mode release assertion. **No Bedrock call occurs before this point.**
7. Generate the server salt and input hash in memory.
8. Invoke non-streaming Bedrock through the pinned `eu.*` profile with a 512-token output cap.
9. Capture answer, provider request ID, and token counts in memory. Compute output hash.
10. Read the owner's latest sequence/payload hash through the server database path.
11. Construct and JCS-canonicalize the payload. Reject a payload over 4,096 bytes.
12. Call KMS Sign. Validate returned key ARN and algorithm, normalize to canonical low-S DER, then build the envelope.
13. Verify all duplicated database metadata against the signed payload/envelope and insert the complete row. On `(owner_id, sequence)` conflict, repeat steps 10–13 with the new predecessor and a new signature.
14. Only after commit, return answer and receipt.
15. Drop content references. Log only allowlisted metadata.

The model can be billed even if signing or persistence fails. The application still fails closed and returns no answer because an unsigned answer would break the product promise.

### 7.2 Guest inference

The guest path performs the same strict parsing and server policy validation but has no owner or stored receipt. Before Bedrock:

1. Derive the client IP only from the Amplify-documented trusted request source, normalize it, and HMAC it with a deployment secret.
2. In one transaction, serialize on the guest actor pseudonym and UTC-day global key; enforce five attempts in the prior hour, 100 guest attempts in the UTC day, and 500 total attempts in the UTC day.
3. Record the admitted attempt before Bedrock. It remains counted if a downstream dependency fails.
4. Invoke Bedrock and sign a no-chain guest payload.
5. Return answer and signed receipt without inserting a receipt row.

The trusted client-IP source is an unresolved platform assumption and a ship blocker in Section 13.

### 7.3 Verification

1. Browser reads pasted/uploaded JSON; no content is uploaded.
2. Validate envelope and payload schemas with size/depth limits.
3. Select the exact key by `key_id` from bundled export data or `/keys/v1.json`.
4. Recompute SPKI fingerprint, JCS bytes, and payload hash.
5. Convert the strict DER signature and verify P-256/SHA-256.
6. If a predecessor is supplied, verify it and compare its payload hash with `previous_receipt_hash` and its sequence with the current sequence.
7. If exact prompt/response text is supplied, recompute each domain-separated salted hash.
8. Display separate verdicts for signature, payload hash, chain link, prompt binding, and response binding, followed by the claim limitation.

A malformed receipt produces a local validation error and is never evaluated as valid.

### 7.4 Export

The authenticated browser queries `receipts` through the Data API. RLS restricts rows. Export pages in stable `(sequence, receipt_id)` order with a cursor until no rows remain, rather than assuming the Data API's single-read limit covers the chain. Export code verifies duplicated columns against each signed payload/envelope, parses each canonical payload, packages its envelope, and adds the matching public manifest entry. No owner column is exported.

## 8. IAM and AWS control boundaries

### 8.1 Environment role

Production and preview use separate custom roles. Production uses full permission mode because KMS has no first-party Amplify integration. The role contains only:

- `amplifygen3:Connect` to that environment's exact backend branch ARN;
- `signin:CreateOAuth2Token` for the Amplify service principal;
- Bedrock invoke permissions described below;
- `bedrock:GetInferenceProfile` for the exact approved profile if runtime validation needs it;
- `kms:Sign` for the exact production signing-key ARN;
- only platform logging permissions proven necessary by the Amplify deployment;
- no IAM mutation, role assumption, secret listing, database administration, KMS administration, S3, or unrelated Bedrock actions.

The default Amplify-created `PowerUserAccess` role is not accepted for production. Preview cannot sign with the production key or connect to the production backend.

Amplify also gives `deploy.install` and `deploy.build` the environment role's attached permissions. Full mode therefore does not isolate `kms:Sign`, Bedrock, or backend access from the build. The MVP accepts this documented platform trust boundary rather than adding a signing service: production builds run only from the approved public commit, lockfile changes and package lifecycle scripts receive review, dependencies are minimized and scanned, and the README/claim limitation states that a receipt is not build-proven attestation. A future isolated signer is outside this MVP.

### 8.2 Bedrock policy shape

The role has two positive grants, following AWS's [geographic cross-Region IAM guidance](https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html):

1. `bedrock:InvokeModel` (and `InvokeModelWithResponseStream` only if a library requires it; otherwise omit it) on the exact source-Region inference-profile ARN.
2. `bedrock:InvokeModel` on each exact source/destination foundation-model ARN, conditioned on `bedrock:InferenceProfileArn` equaling the exact approved profile ARN.

No wildcard model/profile grant exists. No direct model ARN has an unconditional allow. IAM's implicit deny is the independent enforcement boundary for every other profile/model. A release test proves global and non-EU denial under the deployed runtime identity.

The Amplify Bedrock integration is created with the exact system-defined inference-profile ARN, never the “all models” option. Application inference profiles are not used because the current Amplify integration does not support them.

### 8.3 KMS key policy

- Region `eu-west-1`.
- Asymmetric `ECC_NIST_P256`, `SIGN_VERIFY`.
- Runtime role: `kms:Sign` only.
- Setup identity: `kms:GetPublicKey` and narrowly required describe operations.
- No browser, Data API role, or guest identity has KMS permission.
- No private key can be exported.

### 8.4 Bedrock data retention and invocation logging

Before release:

- query and record the effective account/project data-retention mode `none` through the current Bedrock retention API for the invocation scope;
- query the current model interface that exposes the selected model's `allowed_modes` and confirm it includes `none`; do not infer this from a successful runtime call;
- obtain authoritative AWS documentation or Support confirmation for how that source-scope setting applies to geographic cross-Region destinations;
- verify an actual invocation succeeds under the independently established `none` configuration;
- ensure model invocation logging is off and no destination S3/CloudWatch log group captures model bodies;
- record sanitized command output in release evidence.

If cross-Region inference applies the retention setting differently in destination Regions, implementation stops until AWS documentation or Support confirms the effective behavior. The design does not infer it.

## 9. Logging and privacy

### 9.1 Application logger

Route code uses one wrapper that accepts a fixed metadata type. It cannot accept request/response objects, arbitrary error objects, prompt text, answer text, session objects, or headers. Dependency errors map to internal categories before logging.

Allowed fields:

- timestamp;
- application request ID;
- route and result code;
- latency buckets;
- input/output token counts;
- policy ID;
- receipt ID after creation;
- dependency category (`bedrock`, `kms`, `database`), without raw message.

### 9.2 AWS-managed logs

Amplify access logs record paths and metadata but not request bodies. Prompt endpoints therefore use POST and no content-bearing query string. Runtime logs contain stdout/stderr and cannot be disabled, so code review and canary tests are mandatory. Set runtime log-group retention to seven days. Keep production access logs at the minimal useful sample and seven-day retention; do not enable S3 log delivery. Database errors must not interpolate content because content never enters SQL.

CloudTrail is retained according to the account's existing security policy. Bedrock and KMS CloudTrail management/data evidence must not contain prompt/response bodies; this is verified, not assumed.

## 10. Failure behavior

| Failure | Client behavior | Persistence | Logging |
|---|---|---|---|
| Invalid/oversize body | 400 `INVALID_REQUEST` | None | Request ID, route, code. |
| Profile/Region/model/owner override | 403 `POLICY_DENIED` | None; no Bedrock call | Policy ID and code only. |
| EU policy configuration uncertain | 503 `POLICY_DENIED` | None; no Bedrock call | Configuration category only. |
| Guest hourly/daily limit | 429 `RATE_LIMITED` | Rate attempt metadata only | No raw IP. |
| Bedrock denied/unavailable | 502/503 `INFERENCE_FAILED` | No receipt | Sanitized Bedrock category. |
| KMS unavailable/wrong algorithm/key | 503 `NO_RECEIPT`; no answer | No receipt | Sanitized KMS category. |
| Chain insert conflict | Internal bounded retry with rebuilt payload and new signature | Only winning complete row | Conflict counter, no owner/content. |
| Conflict retries exhausted | 503 `RECEIPT_PERSISTENCE_FAILED`; no answer | No partial row | Database category. |
| Other insert failure after signing | 503 `RECEIPT_PERSISTENCE_FAILED`; no answer | No partial row | Database category. |
| Key not found in verifier | Local “unknown key” | None | No server event beyond static manifest fetch. |
| Malformed/altered receipt | Local invalid verdict | None | None. |
| Health database check fails | 503 generic status | None | Request ID and database category. |

No fallback changes model, profile, geography, key, algorithm, or persistence behavior.

## 11. Verification and test strategy

### 11.1 Automated layers

- Unit: strict request/receipt schemas, UTF-8 byte bounds, policy gate order, domain-separated hashes, RFC 8785 vectors, DER parsing/conversion, key fingerprint, error sanitizer, guest counters.
- Database integration: migrations, constraints, append-only trigger, RLS as User A/User B/anon, service insert, chain conflict.
- AWS integration in preview: exact `eu.*` invocation, IAM denial, KMS Sign/GetPublicKey vectors, retention mode, CloudTrail correlation.
- Browser: anonymous verifier on mobile/desktop, tampering, text mismatch, export round trip.
- Privacy: unique canary search across all configured stores/logs/evidence.
- Deployment: public URL, AI-crawler-compatible access, health, Basic plan/no overages, no secret files.

AT-4's runtime-IAM denial is exercised in preview and once against the distinct production environment role before final release. Each uses a temporary build with a fixed, non-content test call and a one-time protected hook that is compile-time absent from the final production commit. The hook and secret are removed, and the production role-policy digest is confirmed unchanged between the denial test and final deployment. IAM policy simulation supplements but does not replace the real denial. AT-6 uses a dedicated preview configuration pointing the normal inference path at a nonexistent preview-only KMS key ARN after a real model response, then restores and redeploys preview. No final production diagnostic or fault-injection route exists.

### 11.2 Acceptance mapping

| Acceptance test | Primary design controls |
|---|---|
| AT-1 | JCS, KMS signature, content-binding hashes, browser verifier. |
| AT-2 | SELECT-only owner RLS. |
| AT-3 | No anon grants and no client write grants. |
| AT-4 | Pre-invocation policy gate and exact-resource IAM. |
| AT-5 | Atomic pseudonymous `inference_attempts` table with per-actor and global locks. |
| AT-6 | Sign-before-insert and no-response-before-sign. |
| AT-7 | No content columns, POST-only content, structured logger, invocation logging off. |
| AT-8 | Client-side public `/verify`, static key manifest, responsive UI. |

## 12. Competition delivery design

### 12.1 Skill evidence

Store sanitized evidence under `docs/evidence/amplify-skill/`:

- `README.md` with date, tool version, install command, restart confirmation, and prompt used;
- redacted terminal transcript showing `aws agent-toolkit` skill listing and `aws amplifygen3` create/deploy commands;
- screenshot or text artifact showing the preview/live URL;
- no credentials, tokens, private URLs, raw account IDs, or environment files.

### 12.2 Cost controls

- Amplify Basic plan, overages disabled.
- At most the competition-needed app and preview/production backends within current Basic allowances.
- Guest IP, verified-user, guest-day, deployment-day, input, and output limits from R11.
- One fixed model/profile.
- No periodic model/KMS call in health.
- AWS Budget at US$10 is an operator control from Part A, but its availability, notifications, and whether creating it is necessary for submission are confirmed during implementation. It is not represented as a hard service stop.
- README/article show dated estimates for Bedrock, KMS, CloudWatch, and any budget/CloudTrail costs.

### 12.3 Demo sequence

Target 2:45:

1. State the competition and user problem.
2. Submit a guest or authenticated prompt and show answer plus receipt.
3. Export/open `/verify` anonymously.
4. Verify, alter one word, and show mismatch.
5. Show a global profile rejected by app policy and IAM evidence.
6. Show architecture, Amplify skill evidence, cost, and receipt limitations.

### 12.4 Article outline

Overview/problem, architecture, trust and IAM design, `eu.*`/CloudTrail evidence, KMS/JCS/hash chain, one build insight, one community resource, lessons and changes, exact operating-cost estimate, Commercial Potential category, limitations, and required links.

## 13. Unresolved assumptions and ship blockers

These points must be verified during implementation. The Spec deliberately does not invent answers.

| ID | Assumption/question | Required resolution before dependent work |
|---|---|---|
| U-1 | Which exact active system-defined `eu.*` profile/model is available from `eu-west-1` on the implementation date? | Use `ListInferenceProfiles` and `GetInferenceProfile`; record exact profile ARN, model ID, and immutable EU destination set. Amend configuration/tests if unavailable; do not substitute global routing. |
| U-2 | Does the selected model support effective Bedrock retention mode `none` for this account and API path? | Query current model/account/project retention data and run a real preview invocation. A retention-required model is rejected. |
| U-3 | For cross-Region inference, which account/project/Region retention configuration controls destination processing? | Obtain explicit current AWS documentation or AWS Support confirmation. Do not claim provider zero retention until resolved. |
| U-4 | Which request property supplied to Amplify Gen 3 server code is the trustworthy viewer IP for guest limiting, and can clients spoof it? | Validate against current Amplify docs and a deployed request. If no trustworthy source exists, stop and revise the guest-limit architecture before release. |
| U-5 | Does Bedrock's CloudTrail event request ID reliably match the runtime response request ID for the selected API/model, and what is event latency? | Correlate real preview calls and document the query. If correlation differs, use the documented correlation field. |
| U-6 | Does the Amplify Bedrock integration and custom full-mode role exactly permit the selected geography profile and destination models? | Inspect the integration, confirm full mode is active, and inspect the custom role and KMS key policy after deployment. Full mode has no limiting runtime session policy, so do not treat `SessionPolicy` as enforcement. |
| U-7 | Does KMS plus Bedrock plus database latency fit Amplify Gen 3 server execution limits under a cold backend? | Measure preview p95 and failure behavior. Keep non-streaming; do not release partial answers. |
| U-8 | Can the production URL be reached by anonymous AI scoring and human judges with default Amplify firewall/access-control settings? | Test externally without session/cookies and from a mobile network; do not disable platform security beyond what public access requires. |
| U-9 | Does Amplify Basic plan status and no-overage configuration satisfy the rules at submission time? | Capture current plan/settings evidence and re-read official rules immediately before submission. |
| U-10 | Are entrant identity, residence, employment, originality, and team conditions satisfied? | Entrant confirms directly; this cannot be solved in code. |

U-1 through U-9 are release blockers for the production competition ship gate. U-10 is a submission blocker that the entrant must close. U-2/U-3 are also claim blockers: until resolved, only “the application does not persist prompt/response text” may be stated.

## 14. Explicit claim limitations

A valid receipt establishes only that:

- the payload bytes are unchanged since the holder of the matching KMS private key signed them;
- the application declared the included policy/profile/model/region metadata and provider-reported token counts;
- supplied text matches the signed salted hashes when the verifier reports a match;
- a supplied predecessor links to the current receipt when the chain check passes.

It does not establish:

- hardware, GPU, Nitro, enclave, TPM, or confidential-computing attestation;
- correctness of model execution or every arithmetic operation;
- that the operator's source, dependencies, Amplify build, deployment, IAM, database, or CloudTrail configuration was honest; the Amplify build uses the same environment role that can call KMS;
- actual destination Region without separate AWS evidence;
- completeness of an omitted chain history;
- secrecy of low-entropy text once a public salt and hash are disclosed;
- exception-free provider non-retention beyond applicable AWS documentation and terms;
- EU-only CDN delivery or TLS termination.

The public key proves cryptographic continuity only to the extent a verifier trusts its binding to this operator through the public repository, live domain, or an independently obtained fingerprint.

## 15. Sources

- [Official competition rules](https://builder.aws.com/build/hackathons/f6996585-e410-3e91-911c-cffaf779e7ae/amplify-your-ideas?tab=rules)
- [Deploy Amplify with AI coding agents](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.html)
- [AWS Amplify Gen 3 overview](https://docs.aws.amazon.com/amplify/latest/userguide/welcome.html)
- [Amplify permissions](https://docs.aws.amazon.com/amplify/latest/userguide/add-IAM-roles.html)
- [Amplify Bedrock integration](https://docs.aws.amazon.com/amplify/latest/userguide/integrations-amazon-bedrock.html)
- [Amplify RLS](https://docs.aws.amazon.com/amplify/latest/userguide/backend-rls.html)
- [Amplify access logs](https://docs.aws.amazon.com/amplify/latest/userguide/using-access-logs.html)
- [Bedrock cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html)
- [Bedrock geographic inference IAM](https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html)
- [Bedrock profile support and destination verification](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference-support.html)
- [Bedrock data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html)
- [KMS Sign](https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html)
- [KMS GetPublicKey](https://docs.aws.amazon.com/kms/latest/APIReference/API_GetPublicKey.html)
- [RFC 8785](https://www.rfc-editor.org/info/rfc8785/)

External source content is paraphrased; links are provided for verification.