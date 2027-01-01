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
- One pinned first-party Bedrock integration targeting the direct In-Region model `openai.gpt-oss-20b-1:0` in `eu-west-1` (no inference profile). *(Amended 2026-12-31, Task 7.M M4; the preview environment keeps the earlier Nova `eu.*` profile until M5.)*
- One asymmetric KMS signing key in `eu-west-1`.
- A custom least-privilege Amplify environment execution role.
- Browser-side receipt verification.
- CloudTrail as separate corroborating evidence for the Bedrock call (`awsRegion`, model ID, no profile).

`eu-west-1` follows Part A. The selected model is `openai.gpt-oss-20b-1:0` In-Region (migration plan `docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md`). Its availability and lifecycle are re-checked at each release gate because they can change.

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
  +--> Amplify Data API, eu-west-1 (browser reads only)
  |      `-- receipts: owner SELECT through RLS as `authenticated`
  |
  +--> Amplify PostgreSQL relay via @aws-amplifygen3/db-js (server only)
  |      |-- receipt chain reads and complete signed inserts
  |      |-- private.admit_request (bounded counters, one transaction)
  |      `-- privileged: bypasses RLS; narrow typed server module only
  |
  +--> Amazon Bedrock Runtime, eu-west-1 source endpoint
  |      `-- direct In-Region model openai.gpt-oss-20b-1:0 (eu-west-1, no profile)
  |
  +--> AWS KMS, eu-west-1
  |      `-- ECC_NIST_P256 SIGN_VERIFY key, ECDSA_SHA_256
  |
  `--> runtime/access/database logs with no plaintext prompt or response

CloudTrail in source Region
  `-- separate request-ID correlation in eu-west-1 CloudTrail (model ID, no profile)

Public repository and /keys/v1.json
  `-- public signing key and fingerprint trust reference
```

## 3. Trust boundaries and principals

| Boundary | Trusted side | Untrusted or less-trusted side | Required control |
|---|---|---|---|
| TB-1 Browser to Amplify | Server route handler | All browser input, uploaded receipts, optional text, extra JSON fields | Strict schemas, size limits, no owner/model/Region control, generic errors. |
| TB-2 Edge to EU server | Amplify server runtime in `eu-west-1` | Global CDN/TLS edge and public internet | Do not claim EU-only network termination; POST content; HTTPS. |
| TB-3 Session to owner | Verified Amplify Auth session | Request-supplied IDs and bearer strings not verified by Auth | Server extracts verified subject; no `owner_id` input. |
| TB-4 Server to database | Server-only `db-js` relay module authenticated by the environment execution identity | Browser Data API callers | Browser: Data API reads under RLS, no client writes. Server: privileged relay that bypasses RLS, so the server module is the authorization boundary (section 5.4). |
| TB-5 Server to Bedrock | Exact policy allowlist and IAM role | Client overrides, changed configuration, any profile, other models or Regions | Pre-invocation application gate plus exact-resource IAM allowlist. |
| TB-6 Server to KMS | Exact key ARN and key policy | Browser, other keys/algorithms, and unrelated AWS principals | `kms:Sign` only; expected key/algorithm validation; no private-key export. |
| TB-6A Amplify build to production role | Reviewed source, lockfile, and approved production commit | Package lifecycle/build scripts and compromised dependencies | Amplify gives `deploy.install` and `deploy.build` all permissions of the environment role, in either permission mode, so the build can reach the backend, Bedrock and KMS `Sign`; the signing key is not isolated from the build. Disable lifecycle scripts, minimize and audit dependencies, review lockfile changes, prohibit arbitrary build scripts, deploy only the approved public commit, never deploy an untrusted contributor's pull request with the privileged role without review, and disclose that the receipt does not attest build integrity. Evidence: `docs/evidence/security/execution-role-policy-design.md`. |
| TB-7 Receipt to verifier | Canonical payload, signature, independently trusted fingerprint | Uploaded JSON, key manifest fetched from same operator, supplied text | Strict receipt schema, JCS, signature check, explicit key-binding limitation. |
| TB-8 Runtime to logs | Allowlisted metadata logger | Prompt/response, identity, raw dependency errors | Structured logger and canary search test. |
| TB-9 AWS evidence | CloudTrail event | Application's own region declaration | Correlate request ID; check `awsRegion`, model ID and no profile (`inferenceRegion`, if present, `eu-west-1`); do not fold delayed evidence into immediate claim. |

The operator, source repository, build dependencies, AWS account configuration, and public-key publication remain trusted. The receipt does not remove those trust assumptions.

## 4. Components and interfaces

### 4.1 Pages

- `/`: short product explanation, guest/authenticated prompt form, answer, receipt summary/download, sign-in entry, and clear claim limitation.

  *(Amended 2026-12-31: `/` page design; implemented by Task 10.2.)*
  - Prompt form with a live UTF-8 byte count against the 4,000-byte limit. The request is non-streaming.
  - The page calls only `POST /api/infer` with a JSON body. The prompt and the answer never appear in the URL, the query string, cookies, `localStorage`, `sessionStorage` or analytics.
  - The success view shows the answer; a receipt summary (schema, policy, model, Region, the sequence or "not stored" for a guest, the receipt hash and the key ID); a button that downloads the receipt JSON; and a link to `/verify`.
  - A signed-in user sees that the receipt is stored (`persisted: true`). After Task 10.1, a guest sees that the receipt is not stored, plus the guest and daily limits.
  - Each stable error code maps to one fixed message, shown with the application request ID. Raw errors never appear.
  - The section 14 claim limitation is visible on the page.
  - The layout works on mobile and desktop.
  - `/api/infer` stays the only inference path. The page adds no API route.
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

Stable errors include `INVALID_REQUEST`, `POLICY_DENIED`, `INVALID_SESSION`, `POLICY_UNAVAILABLE`, `GUEST_SOURCE_UNAVAILABLE`, `RATE_LIMITED`, `ADMISSION_UNAVAILABLE`, `INFERENCE_FAILED`, `NO_RECEIPT`, and `RECEIPT_PERSISTENCE_FAILED`. Non-POST methods return 405 `METHOD_NOT_ALLOWED` with `Allow: POST`. They contain a generated application request ID but no content or provider payload.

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
- an append-only trigger rejects UPDATE and DELETE (a statement trigger also rejects TRUNCATE);
- index `(owner_id, receipt_id)`.

Index decision: owner-scoped reads in reverse sequence order use the unique btree index on `(owner_id, sequence)`, which PostgreSQL scans backwards for `order by sequence desc`. A separate `(owner_id, sequence desc)` index is intentionally omitted. A later migration may add an index only if a real preview query plan shows a need.

Before every insert, server code recomputes and compares the duplicated `receipt_id`, `sequence`, `previous_receipt_hash`, `payload_hash`, and `key_id` columns against the canonical signed payload/envelope. Export repeats this check and fails closed on a mismatch, preventing database metadata from diverging from signed metadata.

RLS/grants:

- Explicitly enable RLS.
- Grant SELECT to `authenticated` only.
- `SELECT USING ((select auth.uid()) = owner_id)`.
- No INSERT/UPDATE/DELETE grants to `authenticated`.
- No grants or policies for `anon`.

Server writes do not use the Data API. They go through the privileged server database path in section 5.4, which bypasses RLS. This is why owner derivation and narrow route code are separate mandatory controls.

### 5.2 `usage_counters`

| Column | Type | Purpose |
|---|---|---|
| `scope` | text not null | `guest_hour` or `deployment_day`. |
| `actor_key` | bytea not null | Guest IP HMAC for `guest_hour`; a fixed non-identity sentinel for `deployment_day`. |
| `window_start` | timestamptz not null | UTC hour or UTC day boundary. |
| `count` | integer not null | Number of admitted attempts in this scope/window. |
| `expires_at` | timestamptz not null | Deletion eligibility after the enforcement period. |

The primary key is `(scope, actor_key, window_start)`. No `anon` or `authenticated` grants exist. There is no event-per-attempt row.

For a guest request, one transaction attempts two conditional upserts:

1. increment the guest's `guest_hour` row only while `count < 5`;
2. increment the shared `deployment_day` row only while `count < 100`.

For an authenticated request, the transaction increments only the shared deployment-day row. If any required upsert returns no row because its limit is reached, the transaction rolls back, so no counter is partially consumed. `INSERT ... ON CONFLICT ... DO UPDATE ... WHERE count < limit RETURNING count` is the PostgreSQL mechanism, inside the private function `private.admit_request`, which the server calls through the relay in section 5.4. Advisory locks and attempt ledgers are not part of this design. If Amplify/PostgreSQL cannot provide atomic enforcement with bounded counter rows, implementation stops and this Spec must be amended before another mechanism is introduced.

The guest `actor_key` is the 32-byte HMAC-SHA-256 of the canonical client-IP bytes, keyed with the environment secret `SOVEREIGNTY_GUEST_HMAC_KEY` (separate for preview and production). The secret is a sensitive Amplify variable with scope `ALL`, because the Next.js server runtime needs it and `BACKEND` scope does not reach the app runtime. The build therefore also receives it, which is accepted under TB-6A: lifecycle scripts are disabled, only approved commits build, build scripts never print environment variables, and build logs are searched for the test secret during the live gate. No `NEXT_PUBLIC_` variant exists. The IP comes only from `CloudFront-Viewer-Address`, with the source port stripped and the address normalized as described in section 7.2. Neither the raw header nor the raw IP is ever stored by application code. Expired hourly rows and completed prior-day rows are deleted opportunistically during admission; the 100-attempt daily cap bounds row growth even before cleanup. Amplify platform access logs may record client IP under AWS's logging behavior; they remain outside the application table and are covered by explicit retention.

### 5.3 No content columns

No table, view, materialized view, audit table, error table, analytics event, or rate-limit table has a prompt or response column. Database migration review and `aws amplifygen3 db lint --fail-on error` are release gates.

### 5.4 Database access paths

**Browser data path.**

- The authenticated browser reads `receipts` through the Amplify Data API as the `authenticated` role.
- PostgreSQL RLS limits rows by `(select auth.uid()) = owner_id`.
- Browser roles have no receipt write permission, and `anon` has no receipt access.
- `usage_counters` and the `private` schema are not exposed through the Data API: the Data API serves only `public`, and neither has a grant for browser roles.

**Server database path.**

- Deployed Next.js server code uses the official Amplify PostgreSQL relay through `@aws-amplifygen3/db-js`.
- The relay authenticates with the Amplify environment execution identity. No static database credential is stored in code or environment variables.
- The connection reaches PostgreSQL as the documented server/admin database role (`amplify_admin`). That role owns the migrated objects and bypasses RLS, so application code is the authorization boundary.
- Before every receipt operation, the server calls the authoritative Auth lookup and derives `owner_id` from it. Request-controlled owner IDs never enter a database query.
- This path is used for:
  - reading the owner's latest sequence and payload hash;
  - inserting a complete signed receipt;
  - retrying chain conflicts in a bounded workflow;
  - calling `private.admit_request`;
  - other transactions that separate Data API requests cannot express safely.
- `private.admit_request` stays in the private schema as `SECURITY INVOKER`. It has no grant to `anon` or `authenticated`, no public wrapper and no `SECURITY DEFINER`, so no browser caller can execute it.

**Trust boundary.** The direct server database path is privileged: it can bypass RLS. Therefore:

- it exists only in server-only modules and is never imported into browser code;
- it exposes narrowly typed operations, never arbitrary SQL, and request text never becomes SQL;
- every value is passed as a query parameter;
- runtime code performs no DDL, never disables triggers or RLS, and never updates, deletes or truncates receipts;
- transaction and statement timeouts are bounded;
- the connection pool is conservative for Amplify hosting compute, and connection cleanup or reuse follows the official `db-js` guidance. For admission, the route builds its dependencies once per server instance (module scope or one lazy module-level singleton). It reuses the admission adapter and its `db-js` connector, which caches the relay token, and opens one `pg.Client` per admission, closed in `finally`. No global client or pool stays open, and nothing connects at build or import time (evidence: `docs/evidence/inference/usage-admission-local-design.md`);
- errors map to fixed, content-free categories.

**Privileged platform roles (observed after the migration was applied, accepted).** Amplify's platform default privileges in `public` give two roles access to every new table, in addition to the grants the migration writes:

| Role | Bypasses RLS | `receipts` | `usage_counters` | `private` schema / `admit_request` |
|---|---|---|---|---|
| `amplify_admin` (owner; the `db-js` relay role) | yes | all | all | owner |
| `service_role` (SigV4 server role) | yes | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE` | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE` | no usage, no execute |
| `amplify_reader` (Amplify-managed read role) | yes | `SELECT` | `SELECT` | no usage, no execute |

The Product Owner accepted these as an Amplify-managed platform trust boundary. **No grant-revocation migration will be written**, because:

- they come from platform default privileges;
- `service_role` is the documented SigV4 server role;
- Amplify-managed inspection or operation may need `amplify_reader`;
- revoking them could break supported platform behavior;
- the approved `db-js` path already uses the more privileged `amplify_admin`.

Security interpretation:

- **What RLS protects.** RLS is the browser and user isolation boundary for `anon` and `authenticated` only. It is **not** a security boundary for `service_role`, `amplify_reader` or `amplify_admin`.
- **Server credentials are high-trust.** The environment execution credentials are privileged and stay server-only. A compromise of server code or its AWS credentials can bypass row isolation. This is an explicit platform trust assumption of the MVP.
- **No credentials in the browser.** Browser code never receives AWS credentials. No `NEXT_PUBLIC_*` or equivalent value contains them.
- **No generic endpoints.** Server code never exposes a generic full-access Data API or SQL endpoint.
- **Receipts.** `service_role` insert capability is compatible with "only verified server code inserts receipts". The append-only triggers are the database enforcement against `UPDATE`, `DELETE` and `TRUNCATE` for every role, `service_role` included. Server code derives `owner_id` from the authoritative Auth lookup and verifies the duplicated signed metadata before every insert.
- **Usage counters.** `private.admit_request` is the canonical and only approved application path. It is **not** unbypassable by the privileged roles: `service_role` and `amplify_admin` can technically write `usage_counters` directly. Application code must not use a signed Data API client, or any query other than the admission function, to insert or update `usage_counters`. The future server database module exposes only the typed admission operation, and code review and tests must fail if a second application counter-write path appears.
- **`amplify_reader`.** It is an observed Amplify-managed read role. Application code never uses it, and customer authorization never relies on it. Receipt confidentiality from platform operators is **not** claimed: its `SELECT` access is part of the managed-platform trust boundary.

Required controls in the future server module, in addition to the list above:

- no signed (`service_role`) Data API client for `receipts` or `usage_counters` writes;
- counter state changes only through `private.admit_request`;
- receipt inserts only after authoritative owner derivation and signed-metadata verification;
- no export of server credentials or connection details to any client-visible value;
- tests that fail on a second write path to either table.

**Migration classification.** Amplify recorded the applied migration as destructive, although it dropped no object, deleted no row, rewrote no table and requested no confirmation. The likely cause, not proven, is conservative keyword classification of `REVOKE` or the `TRUNCATE` trigger. Any future deploy that requests `--allow-destroy` or a destructive confirmation stops for separate Product Owner approval. Safety is never inferred from this earlier additive migration having carried the same flag.

**Why the Data API is not used for admission.**

- `private` is not served by the Data API.
- Guest admission needs two conditional counter increments in one all-or-nothing transaction. Separate Data API calls cannot provide that.
- A public RPC would add browser-visible attack surface for no benefit.

The private PostgreSQL function called through the server relay is therefore the smallest supported design.

## 6. Receipt contract and cryptography

### 6.1 Signed payload (schema 2.0 current, schema 1.0 historical)

Field names are snake_case and fixed by schema. Optional values are represented as explicit `null`; undefined values are forbidden.

```json
{
  "schema_version": "2.0",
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
    "routing_mode": "in-region",
    "source_region": "eu-west-1",
    "profile_id": null,
    "model_id": "openai.gpt-oss-20b-1:0",
    "requested_geography": "EU",
    "provider_request_id": "bedrock-request-id"
  },
  "policy": {
    "id": "eu-in-region-v1",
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

**Schema versions (amended 2026-12-31, Task 7.M M4).** The payload above is schema `2.0`, which every new receipt uses. Schema `1.0` stays valid only for historical receipts and vectors (including the real Task 6.2 KMS vector, which is never changed): its `inference` object has exactly `provider`, `profile_id` (an `eu.*` profile), `model_id`, `requested_geography` and `provider_request_id`, and its policy ID is `eu-only-v1`. The verifier accepts both versions by `schema_version` and refuses any other value; the shared validators, raw parsers (`parseReceiptPayload`, `parseReceiptEnvelope`) and canonicalization do the same, and are the foundations the export (section 7.4, Task 9.2) must use. Export itself does not exist yet. A chain may mix versions, because links use `payload_hash`, `sequence` and `previous_receipt_hash`. `requested_geography` is the requested policy; `routing_mode` and `source_region` describe the routing mechanism the application used. No database migration is needed.

The payload intentionally omits `effective_region`. The receipt declares the In-Region call; it is not proof of where AWS processed it. CloudTrail is separate, delayed evidence.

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

KMS returns ECDSA signatures as ANSI X9.62 DER, documented by [KMS Sign](https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html). The application stores and exports those DER bytes unchanged. The browser verifier uses a small maintained and reviewed library, pinned to an exact version, to parse DER and convert it to the signature form required by Web Crypto. Application code performs no custom elliptic-curve arithmetic and no low-S normalization. The verifier rejects malformed DER and any signature that does not verify against the JCS payload and published P-256 key, but it does not reject an otherwise valid KMS signature solely because it uses a high-S representation. Fixed positive and negative vectors generated by the configured KMS key prove conversion and verification behavior on supported mobile and desktop browsers.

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

### 6.5 Per-environment signing key

*(Amended 2026-12-31; implemented by Task 8.4. This section changes no code by itself.)*

- The manifest MAY list several keys with status `active`. Each environment signs with exactly one of them: preview with the preview key, production with the production key.
- A new server variable, `SOVEREIGNTY_SIGNING_KEY_ID` (plaintext), holds the public key ID of the environment's signing key. It is not a secret.
- The runtime requires exactly one manifest key whose `key_id` equals that value and whose status is `active`. It runs the existing fingerprint and import readiness check on that key. A missing, unknown or non-active key ID makes the runtime misconfigured before admission. There is no fallback to another key.
- The KMS key ARN stays a separate variable (`SOVEREIGNTY_KMS_KEY_ARN`). IAM limits each execution role to its own environment's key. A wrong pairing of ARN and key ID therefore fails closed after signing, because the envelope does not verify against the selected key (`NO_RECEIPT`).
- The verifier keeps accepting every manifest key by `key_id`, so receipts from both environments and from retired keys keep verifying.
- The manifest schema is unchanged. The README lists the preview and production key IDs.

## 7. Request flows

### 7.1 Authenticated inference

1. Receive a POST body and assign a random application request ID.
2. Reject duplicate object keys, strictly validate JSON fields/Unicode scalar values, and enforce the 4,000-byte prompt bound. Reject model/Region/profile/project/routing/owner overrides.
3. Validate the Amplify session with the authoritative Auth user lookup and take its subject as `owner_id`. A request with no session cookie is a guest (section 7.2). A present session that does not resolve to a verified user returns 401 `INVALID_SESSION` and is never downgraded to guest.
4. Load only server-managed configuration.
5. Validate the exact policy `eu-in-region-v1`: routing mode `in-region`, source Region `eu-west-1`, model `openai.gpt-oss-20b-1:0`, no profile, processing Regions exactly `["eu-west-1"]`, output cap 512 and non-streaming, and that the integration configuration names exactly that model and Region. Invalid or uncertain configuration returns 503 `POLICY_UNAVAILABLE` before any counter is touched. *(Amended 2026-12-31, Task 7.M M4.)*
6. Atomically increment the deployment's shared 100-attempt UTC-day counter. **No Bedrock call occurs before this point**, and the Bedrock adapter runs only on an `admitted` result.

Steps 1–6 are the Task 7.1 pre-invocation pipeline (`lib/inference/pipeline.mjs`, evidence `docs/evidence/inference/pre-invocation-pipeline.md`). The retention-mode release assertion belongs to Task 7.4 and the release gate. It is not part of the Task 7.1 code.
7. Generate the server salt and input hash in memory.
8. Invoke non-streaming Bedrock `Converse` on the direct model `openai.gpt-oss-20b-1:0` in `eu-west-1` with `maxTokens` 512 and `temperature` 0. `reasoningContent` blocks are validated and discarded in memory; only text blocks form the answer, and at least one text block is required (reasoning alone is `invalid_response`). An empty text answer stays technically valid and is bound like any other answer (decision D5). Repeated empty or `max_tokens` results without a useful answer can reject the model at the product or release gate; that is an operational decision about suitability, not a structural error of one request.
9. Capture answer, provider request ID, and token counts in memory. Compute output hash.
10. Read the owner's latest sequence/payload hash through the server database path.
11. Construct and JCS-canonicalize the payload. Reject a payload over 4,096 bytes.
12. Call KMS Sign. Validate the returned key ARN and algorithm, preserve the returned DER signature unchanged, then build the envelope.
13. Verify all duplicated database metadata against the signed payload/envelope and insert the complete row. On `(owner_id, sequence)` conflict, repeat steps 10–13 with the new predecessor and a new signature.
14. Only after commit, return answer and receipt.
15. Drop content references. Log only allowlisted metadata.

The model can be billed even if signing or persistence fails. The application still fails closed and returns no answer because an unsigned answer would break the product promise.

### 7.2 Guest inference

The guest path performs the same strict parsing and server policy validation but has no owner or stored receipt. Before Bedrock:

1. Derive the client IP only from `CloudFront-Viewer-Address`. Reject a missing, repeated or malformed value. Strip the source port, normalize the address to canonical bytes, and HMAC it with the environment secret (normalization contract below).
2. Derive the fixed UTC hour window and current UTC day.
3. In one transaction, conditionally increment the guest's hourly counter up to five and the deployment-wide daily counter up to 100. Roll back both increments if either limit is reached.
4. Keep the admitted attempt counted even if a downstream dependency fails.
5. Invoke Bedrock and sign a no-chain guest payload.
6. Return answer and signed receipt without inserting a receipt row.

**Guest client-address source (U-4, resolved).** `CloudFront-Viewer-Address` is the approved source for the current Amplify-hosted deployment. Evidence: `docs/evidence/preview/client-ip-source-decision.md`.

- **Trust:** the header is trusted only inside the Amplify-managed request path (managed firewall and CloudFront, then Amplify compute). It is a coarse rate-limit bucket key, not a user, person, account or device identity. Shared addresses (NAT, proxies, VPNs) and rotating IPv6 privacy addresses are accepted limitations.
- **Rejected sources:** `X-Forwarded-For`, `True-Client-IP`, `Forwarded` and client-supplied `X-Real-IP` are never used. No cookie, fingerprint or user-agent key replaces the header.
- **Normalization contract (implemented in Task 7.2):**
  - accept only canonical IPv4 with a port, or bracketed IPv6 with a port;
  - reject multiple values, a missing or invalid port, malformed addresses, and private, loopback, link-local and unspecified addresses;
  - discard the port;
  - normalize with a maintained parser, mapping IPv4-mapped IPv6 to one form;
  - HMAC only the canonical IP bytes, and persist only the 32-byte pseudonym.
- **Fail closed:** a missing or rejected header stops guest inference before admission and before Bedrock, with no fallback source. Authenticated requests do not use IP as identity.
- **Revalidation:** changing hosting, adding custom proxying or a custom CDN, exposing an origin outside the managed path, or any other network-architecture change invalidates this decision and requires revalidation before guest inference relies on the header. A custom domain remains acceptable only when it terminates through the same managed Amplify/CloudFront path.

### 7.3 Verification

1. Browser reads pasted/uploaded JSON; no content is uploaded.
2. Validate envelope and payload schemas with size/depth limits.
3. Select the exact key by `key_id` from bundled export data or `/keys/v1.json`. *(Amended 2027-01-01, Task 9.1.)* The /verify page uses the manifest from public/keys/v1.json bundled at build time, the same file served at /keys/v1.json, and makes no request.
4. Recompute SPKI fingerprint, JCS bytes, and payload hash.
5. Pass the DER signature to the pinned reviewed conversion library and verify P-256/SHA-256 with Web Crypto.
6. If a predecessor is supplied, verify it and compare its payload hash with `previous_receipt_hash` and its sequence with the current sequence.
7. If exact prompt/response text is supplied, recompute each domain-separated salted hash.
8. Display separate verdicts for signature, payload hash, chain link, prompt binding, and response binding, followed by the claim limitation.

A malformed receipt produces a local validation error and is never evaluated as valid.

### 7.4 Export

The authenticated browser queries `receipts` through the Data API. RLS restricts rows. Export pages in stable `(sequence, receipt_id)` order with a cursor until no rows remain, rather than assuming the Data API's single-read limit covers the chain. Export code verifies duplicated columns against each signed payload/envelope, parses each canonical payload, packages its envelope, and adds the matching public manifest entry. No owner column is exported. **Versions (amended 2026-12-31, Task 7.M M4):** export is not implemented yet (Task 9.2). When it is, it must parse each stored `canonical_payload` with the strict generic parser `parseReceiptPayload` (schema `1.0` or `2.0`, never an ad hoc `JSON.parse`) and must be tested with a chain that mixes both versions.

## 8. IAM and AWS control boundaries

### 8.1 Environment role

Production and preview use separate custom roles. Production uses full permission mode because KMS has no first-party Amplify integration. The role contains only:

- `amplifygen3:Connect` to that environment's exact backend branch ARN;
- `signin:CreateOAuth2Token` for the Amplify service principal;
- Bedrock invoke permissions described below;
- `kms:Sign` for the exact environment signing-key ARN;
- only platform logging and cache-revalidation permissions documented for an Amplify custom role;
- no IAM mutation, role assumption, secret listing, database administration, KMS administration, S3, or unrelated Bedrock actions.

`bedrock:GetInferenceProfile` is not included: runtime validation does not need it. The reviewed templates, the explicit denies, the trust policy, the normalizer and the published hashes are in `infra/iam/` and `docs/evidence/security/execution-role-policy-design.md` (Task 6.1).

The default Amplify-created `PowerUserAccess` role is not accepted for production. Preview cannot sign with the production key or connect to the production backend.

Amplify also gives `deploy.install` and `deploy.build` the environment role's attached permissions. Full mode therefore does not isolate `kms:Sign`, Bedrock, or backend access from the build. The MVP accepts this documented platform trust boundary rather than adding a signing service: production builds run only from the approved public commit, lockfile changes and package lifecycle scripts receive review, dependencies are minimized and scanned, and the README/claim limitation states that a receipt is not build-proven attestation. A future isolated signer is outside this MVP.

### 8.2 Bedrock policy shape

*(Amended 2026-12-31, Task 7.M M4. The preview role carries this shape since M5-B.)*

The role has one positive Bedrock grant: `bedrock:InvokeModel` on the exact foundation-model ARN `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0`, with no condition and no wildcard. `Converse` is authorized by `bedrock:InvokeModel`.

Explicit denies:
1. `bedrock:InvokeModel*` on every resource other than that ARN (`NotResource`).
2. `bedrock:InvokeModel*` on any resource when the request carries `bedrock:InferenceProfileArn` (`Null` condition `false`), so no inference profile can be used.
3. `bedrock:InvokeModelWithResponseStream` on any resource (no streaming).

The real denial test (AT-4) runs only under the preview runtime identity, using the exact reviewed policy template intended for production; production contains no alternate invocation path.

Before production deployment, the preview-tested and production policies are normalized by parsing JSON, sorting semantically unordered statement/action/resource/condition collections, and replacing only an explicit allowlist of environment-specific ARN components such as account ID, environment name, backend branch ARN, and KMS key ARN. SHA-256 hashes of the normalized policies must match. A semantic diff must show no broader action, resource wildcard/pattern, principal, or condition. Any difference beyond the approved substitutions fails the release. The normalized policy documents, hashes, substitution list, and comparison result are saved as sanitized evidence.

The Amplify Bedrock integration is created with the exact foundation-model ARN `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0`, never the “all models” option and never an inference profile. *(Amended 2026-12-31, Task 7.M M4; the integration change itself happens in M5.)*

### 8.3 KMS key policy

- Region `eu-west-1`.
- Asymmetric `ECC_NIST_P256`, `SIGN_VERIFY`.
- Runtime role: `kms:Sign` only, conditioned on `kms:SigningAlgorithm` = `ECDSA_SHA_256`, `kms:MessageType` = `RAW`, `kms:KeySpec` = `ECC_NIST_P256` and `kms:KeyUsage` = `SIGN_VERIFY`, with an explicit deny of `kms:Sign` on any other key.
- Setup identity: `kms:GetPublicKey` and narrowly required describe operations.
- The key policy itself is written in Task 6.2; its requirements are in `docs/evidence/security/execution-role-policy-design.md`.
- No browser, Data API role, or guest identity has KMS permission.
- No private key can be exported.

### 8.4 Bedrock data retention and invocation logging

Before release:

- **U-2: cumulative evidence for `openai.gpt-oss-20b-1:0` (amended 2026-12-31, Task 7.M M4).** U-2 closes only when all of the following hold together:
  - (a) the direct model `openai.gpt-oss-20b-1:0`, with no inference profile and no `projectIdentifier` (default project);
  - (b) the source Region `eu-west-1`;
  - (c) the default project `default` / `active` / `inherit` and the account mode exactly `none`, read back with `GetProject` and `GetAccountDataRetention`, so the effective mode is exactly `none`;
  - (d) the model card and abuse-detection documentation (the model is excluded from the 30-day classifier-flagged retention of other OpenAI models);
  - (e) a successful real call under that `none`;
  - (f) the documented rule that a model incompatible with `none` is blocked (`ValidationException` on `bedrock-runtime`);
  - (g) model invocation logging absent in `eu-west-1`.

  Compatibility is never inferred from the model ID or an invocation alone. No Bedrock API key, Bedrock project or `projectIdentifier` is used. Status: **resolved for the application runtime path (2026-12-31).** M3 produced this evidence for a direct synthetic call, and M5-E confirmed it through the preview runtime identity under effective `none` with logging absent (`docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`).
- **U-3: cross-Region behavior.** It has no subject under In-Region routing: there is no profile and no destination Region. It becomes **not applicable only after M5** (the preview integration, role and runtime migrated, with no active profile). The preview integration, role and runtime were migrated in M5-B, M5-C and M5-D, so no Nova path is deployed any more; by decision D2, U-3 and gate G0 (`docs/evidence/inference/task-7-4-live-validation-plan.md`) were to be formally marked not applicable only after M5-E. **Status (2026-12-31): M5-E passed, so U-3 is superseded / not applicable for direct In-Region routing, and G0 is historical and superseded / not applicable** (`docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`). At M5-E, the active preview deployment was `dmi0py8xdf` (approved `main`); the temporary harness deployment `wlya0zeqf5` is permanently retired; production is untouched.
- ensure model invocation logging is off: `GetModelInvocationLoggingConfiguration` returns no `loggingConfig` in `eu-west-1`. Any existing configuration is a stop, even with every delivery flag `false`;
- record sanitized command output in release evidence.

For the earlier Nova profile path, the design never inferred cross-Region retention from the `eu.` prefix, the destination list, CloudTrail `inferenceRegion`, a successful invocation, or reading destination settings (`docs/evidence/inference/task-7-4-live-validation-plan.md`). The In-Region target removes that question; the M0–M5 gates are in `docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md`.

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
| Non-POST method | 405 `METHOD_NOT_ALLOWED`, `Allow: POST` | None | Code only. |
| Present session not resolving to a verified user | 401 `INVALID_SESSION`; never downgraded to guest | None; no counter row | Code only. |
| EU policy configuration uncertain | 503 `POLICY_UNAVAILABLE` | None; no counter row; no Bedrock call | Configuration category only. |
| Guest `CloudFront-Viewer-Address` missing, repeated or structurally malformed, or refused by admission | 503 `GUEST_SOURCE_UNAVAILABLE`; no Bedrock call | None; no counter row | Fixed reason code only; no raw header or IP. |
| Guest fixed-hour or deployment UTC-day limit | 429 `RATE_LIMITED` | Bounded counter rows only | No raw IP. |
| Admission unavailable or unrecognized result | 503 `ADMISSION_UNAVAILABLE`; no Bedrock call | No partial counter change | Database category. |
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

- Unit: strict request/receipt schemas, UTF-8 byte bounds, policy gate order, domain-separated hashes, RFC 8785 vectors, pinned DER-conversion library vectors, key fingerprint, error sanitizer, and conditional counter upserts.
- Database integration: migrations, constraints, append-only trigger, RLS as User A/User B/anon, server-path (`db-js`) insert, `private.admit_request`, chain conflict.
- AWS integration in preview: exact `eu.*` invocation, IAM denial, KMS Sign/GetPublicKey vectors, retention mode, CloudTrail correlation.
- Browser: anonymous verifier on mobile/desktop, tampering, text mismatch, export round trip.
- Privacy: unique canary search across all configured stores/logs/evidence.
- Deployment: public URL, AI-crawler-compatible access, health, Basic plan/no overages, no secret files.

AT-4's real runtime-IAM denial is exercised only in preview with the exact reviewed policy template intended for production. Before production deployment, normalized preview and production policy documents and SHA-256 hashes must match after only approved environment-specific ARN substitutions; any broader semantic difference blocks release. Production has no diagnostic route, temporary secret, test hook, special build, or alternate invocation path. IAM policy simulation supplements but does not replace the preview runtime denial. AT-6 uses a dedicated preview configuration pointing the normal inference path at a nonexistent preview-only KMS key ARN after a real model response, then restores and redeploys preview. No production fault-injection route exists.

### 11.2 Acceptance mapping

| Acceptance test | Primary design controls |
|---|---|
| AT-1 | JCS, KMS signature, content-binding hashes, browser verifier. |
| AT-2 | SELECT-only owner RLS. |
| AT-3 | No anon grants and no client write grants. |
| AT-4 | Pre-invocation policy gate and exact-resource IAM. |
| AT-5 | Atomic conditional upserts on bounded guest-hour and deployment-day counter rows. |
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
- Guest fixed-hour, deployment UTC-day, input, and output limits from R11.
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

### 12.5 Production release sequence

*(Amended 2026-12-31: release model, requirement 2.10.)* Every production release (Release 1, Release 2 and any later update) follows the same ordered gate below, each with its own explicit Product Owner approval. Steps 2 and 3 are one-time prerequisites done before Release 1; a later release re-checks them and repeats them only if a prerequisite changes. The prerequisite checklist, the acceptance-test status and the ordered AWS write steps are in [`docs/release/production-readiness-plan.md`](../../../docs/release/production-readiness-plan.md).

Production follows one ordered gate:

1. obtain explicit human approval for production prerequisites;
2. prepare the production KMS key, least-privilege execution role, and other non-application prerequisites without deploying application code or creating a live backend;
3. generate the public production key manifest;
4. add only public manifest material and sanitized prerequisite/policy-comparison evidence to the release branch;
5. run every required check from a clean checkout;
6. complete review and merge the final public source commit;
7. deploy the production application and backend from that exact commit (the first time for Release 1);
8. verify the deployed source identifier equals the approved commit;
9. execute only the safe production acceptance-test subset.

If Amplify requires an environment before an integration or execution role can be attached, the operator documents and performs only the minimum empty-environment operation. That operation must deploy no application code, create no live backend, and expose no application from an unapproved commit. Any requirement to do more blocks release until the Spec is amended.

## 13. Unresolved assumptions and ship blockers

These points must be verified during implementation. The Spec deliberately does not invent answers.

| ID | Assumption/question | Required resolution before dependent work |
|---|---|---|
| U-1 | Is the selected model available In-Region on demand in `eu-west-1`? *(Amended 2026-12-31, Task 7.M M4; the earlier `eu.*` profile question is superseded.)* | `GetFoundationModel` for `openai.gpt-oss-20b-1:0` in `eu-west-1`: lifecycle `ACTIVE`, `ON_DEMAND`, text in and out. Read in M2 on 2026-12-31; re-check before preview deployment, the release candidate and submission. No profile and no global routing. |
| U-2 | Does the selected model support effective Bedrock retention mode `none` for this account and API path? | Close only with the cumulative evidence of section 8.4 (a)–(g) for `openai.gpt-oss-20b-1:0`. A retention-required model is rejected. M3 provided the direct-path evidence. **Resolved for the application runtime path (2026-12-31) by M5-E** (`docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`). |
| U-3 | For cross-Region inference, which account/project/Region retention configuration controls destination processing? | **Superseded / not applicable (2026-12-31)** for the direct In-Region target: M5-E passed, and no Nova path is deployed. G0 (`docs/evidence/inference/task-7-4-live-validation-plan.md`) is historical and superseded / not applicable. The Support question stays as submitted, unread, and is not a dependency (`docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`). Do not claim provider zero retention before U-2 closes. |
| U-4 | Which request property supplied to Amplify Gen 3 server code is the trustworthy viewer IP for guest limiting, and can clients spoof it? | Validate against current Amplify docs and a deployed request. If no trustworthy source exists, stop and revise the guest-limit architecture before release. **Resolved (2026-12-30) for the current Amplify-hosted architecture:** `CloudFront-Viewer-Address`, normalized and HMAC-pseudonymized per section 7.2; revalidate on any architecture change. Evidence: `docs/evidence/preview/client-ip-source-decision.md`. |
| U-5 | Does Bedrock's CloudTrail event request ID reliably match the runtime response request ID for the selected API/model, and what is event latency? | Correlate the provider request ID with CloudTrail `requestID` in `eu-west-1`: `eventName` `Converse`, `awsRegion` `eu-west-1`, exact model ID, no profile; `inferenceRegion`, if present, `eu-west-1`. M3 correlated one direct call. **Resolved (2026-12-31) by M5-E** through the preview runtime identity: request ID, direct model, `eu-west-1` and runtime role matched, with `inferenceRegion` absent (`docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`). |
| U-6 | Does the Amplify Bedrock integration and custom full-mode role exactly permit the selected direct model and nothing else? | Inspect the integration (exact foundation-model ARN, no profile), confirm full mode is active, and inspect the custom role and KMS key policy after deployment (M5). Full mode has no limiting runtime session policy, so do not treat `SessionPolicy` as enforcement. |
| U-7 | Does KMS plus Bedrock plus database latency fit Amplify Gen 3 server execution limits under a cold backend? | Measure preview p95 and failure behavior. Keep non-streaming; do not release partial answers. **Resolved (2026-12-31) for the measured workload by Task 8.3:** on `5d3hxlyexp`, a first-after-deploy candidate took 3,002 ms, and twenty sequential warm requests had p95 861 ms and max 893 ms, all below the 60-second hosting-compute timeout, with every response receipt-or-nothing. Limits: client-observed round trips; one user, one prompt, 36 output tokens; no load test; a cold database is not claimed; the worst-case configured timeout budget exceeds 60 seconds (residual risk). Evidence: `docs/evidence/receipts/receipt-failure-and-latency-live.md`. |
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