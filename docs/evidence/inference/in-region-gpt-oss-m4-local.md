# Task 7.M M4: local implementation of the gpt-oss-20b In-Region target

- **Date:** 2026-12-31.
- **Status:** M4 local implementation complete. PR #33 was merged into `main` as merge commit `1529e6a010397e485c3ed693579f2c3e21c62b9d`. **M5 had not started at that point**, so the migration was not complete and Task 7.M stayed open. No deployment happened in M4.
- **Scope:** source code, Spec, IAM templates and tests only. For receipts, M4 delivers the **export foundations** (validators, raw parsers, canonicalization, verifier for v1 and v2), not the export product: the authenticated list and export stay in Task 9.2, which stays open, and export does not exist yet. The deployed preview (runtime role, Amplify Bedrock integration, variables) still uses the Nova 2 Lite EU profile until M5. M4 authorizes no deployment.
- **Zero AWS or database activity:** no AWS command (not even read-only), no Bedrock, KMS or CloudTrail call, no model invocation, no database query, no deployment, no IAM, Amplify, variable, secret, retention or logging change, no API key and no project. The AWS Support case was not read.
- **`/api/infer`** does not exist. No answer can reach a client.
- **Targets by layer:** the local source target is the direct In-Region model; the deployed preview target is the Nova profile until M5.
- **G0** stays `awaiting response` and keeps applying to the deployed Nova preview path until M5. U-2, U-3 and U-5 stay open globally.
- **Sources:** `in-region-gpt-oss-20b-migration-plan.md`, `in-region-gpt-oss-impact-inventory.md`, `in-region-gpt-oss-m3-evidence.md`.

## What changed

### Spec

`requirements.md` and `design.md` now name the direct In-Region model as the normative target (R4, R5, R6.4, R14, AT-4 and U-1, U-2, U-3, U-5, U-6), each with an "amended 2026-12-31, Task 7.M M4" note. U-3 is described as becoming not applicable only after M5. After the Product Owner review, R4.5 states the answer contract (at least one text block; empty text valid per D5), R12.3 states that the future export covers both schema versions through the strict parser, and design section 6.1 is titled for schema 2.0 (current) and 1.0 (historical). Historical evidence documents were not rewritten; the superseded ones carry a dated note at the top.

### Policy and pipeline (`lib/inference/policy.mjs`, `pipeline.mjs`)

| Field | Value |
| --- | --- |
| `policyId` | `eu-in-region-v1` |
| `routingMode` | `in-region` |
| `sourceRegion` | `eu-west-1` |
| `modelId` | `openai.gpt-oss-20b-1:0` |
| `profileId` | `null` |
| `processingRegions` | `["eu-west-1"]` |
| `requestedGeography` | `EU` |
| `maxOutputTokens` | 512 |
| streaming | `false` |

The pipeline hands the adapter exactly `{ modelId, sourceRegion, prompt, maxOutputTokens, stream: false }`. The request schema refuses override fields for model, profile, Region, owner, project and routing; the added names are `inferenceprofile`, `inferenceprofileid`, `sourceregion`, `project`, `projectid`, `projectidentifier`, `routing`, `routingmode`.

### Adapter (`lib/server/bedrock-inference.mjs`)

- **Request:** exactly `modelId`, one user message with one text block, `inferenceConfig { maxTokens: 512, temperature: 0 }`. No system prompt, tools, streaming, guardrail, fallback, `projectIdentifier`, `additionalModelRequestFields`, request metadata or service tier.
- **Response blocks:** only `{ text }` and `{ reasoningContent }`, at most 64 blocks. Any other block shape is `invalid_response`.
- **Reasoning:** the union is exactly `reasoningText` (`text` required, `signature` optional) or `redactedContent` (`Uint8Array`), never both. It is validated against `REASONING_LIMITS` (text 64 KiB, signature 16 Ki characters, redacted 64 KiB, total 128 KiB) and then discarded. Nothing from it reaches the answer, the receipt or the logs.
- **Answer (decision D5):** at least one text block is required, so a reasoning-only response is `invalid_response`, and so is any unknown block. The text may be empty: `{ text: "" }` with valid usage and stop reason is a success with answer `""`, alone or after reasoning blocks. The receipt layer keeps `minAnswerBytes: 0`, and the content binding covers the empty string. Repeated empty or `max_tokens` results without a useful answer can reject the model at the product or release gate; that is an operational suitability decision, not a structural error of one request.
- **Internal result:** unchanged, `{ answer, providerRequestId, inputTokens, outputTokens, stopReason }`.

### Receipt schema 2.0 (`lib/schema/receipt.mjs`, `lib/crypto/canonical-payload.mjs`)

- v2 payload: `schema_version "2.0"`; `inference { provider: "amazon-bedrock", routing_mode: "in-region", source_region: "eu-west-1", profile_id: null, model_id: "openai.gpt-oss-20b-1:0", requested_geography: "EU", provider_request_id }`; `policy { id: "eu-in-region-v1", decision: "allow" }`.
- **v1 is unchanged.** Every v1 export keeps its behavior; the v1 vectors, `public/keys/v1.json` and the real Task 6.2 KMS vector are byte-identical to `main`.
- New exports: `RECEIPT_V2`, `validateReceiptPayloadV2`, `validateReceiptEnvelopeV2`, `parseReceiptPayloadV2`, `parseReceiptEnvelopeV2`, and the version-dispatching `validateReceiptPayload`, `validateReceiptEnvelope`, `parseReceiptPayload`, `parseReceiptEnvelope` (exactly `"1.0"` or `"2.0"`; anything else is refused). Every raw `parse*` function goes through the one strict JSON scanner (duplicate keys, Unicode, size 32 KiB, depth 8, key limits) before validation; every in-memory `validate*` function takes an object and refuses accessors and inherited members. `parseReceiptPayloadV1` and the envelope parsers are unchanged. Canonical payload: `canonicalizeReceiptPayloadV2`, `canonicalizeReceiptPayload`, `prepareUnsignedReceiptV2` (refuses v1), `computeReceiptPayloadHash`.

| Consumer | Version |
| --- | --- |
| Verifier (`receipt-verifier.mjs`) | 1.0 and 2.0; a chain may cross from 1.0 to 2.0 |
| Signer (`kms-receipt-signer.mjs`) | 2.0 only |
| Active-key check (`receipt-signing-key.mjs`) | 2.0 only |
| Payload builder (`authenticated-receipt-payload.mjs`, `authenticated-receipt.mjs`) | 2.0 only |

**Export scope.** M4 delivers the export foundations only: the validators, the raw parsers, canonicalization and the verifier, for v1 and v2. Export does not exist yet (`app/receipts` and `app/verify` are placeholders), and M4 makes no claim that an export accepts v1/v2. The authenticated list and export belong to Task 9.2, which stays open. When it is implemented, Task 9.2 must parse each stored `canonical_payload` with `parseReceiptPayload` (a source guard checks that native `JSON.parse` appears only behind the strict scanner) and must test a mixed-version export.

**Persistence across versions.** The receipt service chains a new v2 receipt onto a stored v1 predecessor with no SQL or retry change: a test seeds the in-memory store with a real, locally signed v1 row, runs `create()`, and checks that the new receipt is v2 with sequence 2, `previous_receipt_hash` equal to the v1 hash, `verifyChainLink(v2, v1)` = `match`, one signature, one insert, no conflict, and no answer before the insert completes.

### IAM (`infra/iam/`, `lib/security/execution-role-policy.mjs`)

- One allow, `BedrockInvokeApprovedModelInRegion`, `bedrock:InvokeModel` on `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0`, with no condition and no wildcard.
- Denies: `DenyBedrockOutsideApprovedModel` (`NotResource`), `DenyAnyInferenceProfile` (any `bedrock:InferenceProfileArn` present), `DenyBedrockStreaming`, `DenyKmsSignOtherKeys`.
- New `infra/iam/bedrock-model.json` records the M2 read (provider OpenAI, `ACTIVE`, `ON_DEMAND`, TEXT in and out). `bedrock-profile.json` stays as a dated Nova record that no code reads. `<<ACCOUNT:BEDROCK_PROFILE_ARN>>` left the substitution allowlist.
- New checker codes `BEDROCK_INFERENCE_PROFILE` and `BEDROCK_UNEXPECTED_CONDITION`.
- New golden role hash `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece`. The Nova hash `bdb7e6ac…5111` stays deployed in preview until M5.

### Logger

`POLICY_IDS = ["eu-in-region-v1"]`.

## Tests

- **Suite:** 525 tests pass (488 on `main`). New or extended files:
  - `tests/receipt-schema-v2.test.mjs` (20 tests): v2 schema, v1 coexistence, unknown versions, raw payload parsers (v1, v2, duplicate keys, malformed JSON, Unicode, size, depth, unknown versions, raw versus in-memory paths) and the vector provenance;
  - `tests/in-region-target-guards.test.mjs` (9 source guards): every layer names the same model, Region, routing and policy, and native `JSON.parse` appears only behind the strict scanner;
  - `tests/bedrock-inference.test.mjs`: empty text answer valid alone or after reasoning, zero text blocks invalid, reasoning-only invalid, unknown block next to an empty answer invalid;
  - `tests/authenticated-receipt.test.mjs`: an empty answer is signed, verified and persisted, and its binding matches only the empty string; a v2 receipt chains onto a stored v1 predecessor;
  - the local v2 vectors `tests/vectors/p256/local-receipts-v2.json` with their generator (receipts `guest`, `first`, `second`, `legacy_first`, `crossing_second`).
- **Browser bench:** 17/17, 17/17 and 50/50 (40 verifier checks + 10 v2 checks).
- **Vector provenance:** the v2 vectors were produced by an **ephemeral** Web Crypto P-256 key pair. The **private key was generated non-exportable** and discarded; **only the public key was exported** (SPKI), for the synthetic manifest. The wording lives in the generator comment and the top-level `provenance` metadata string, which sits outside every payload and envelope; changing it did not regenerate the vectors, and all signed content is byte-identical to the earlier commit. A test checks the wording and that the file holds no private-key field. The v1 generator and v1 vector keep their older, shorter wording because they must stay byte-identical to `main`.

### Mutation testing (author-reported local run, not CI)

GitHub has no check runs for this branch. The table below is an **author-reported local run**, not an independent check. It is reproducible:

- **Runner:** `tests/mutation/m4-mutants.mjs` (not part of `npm test`). Run `node tests/mutation/m4-mutants.mjs [ID ...]` from the repository root; no network, AWS or database.
- **Method:** for each mutant the runner replaces an exact source snippet (the occurrence count must match), runs the full suite (`node --test tests/*.test.mjs`), restores the original bytes and checks their SHA-256. A mutant is killed when at least one test fails. The run exits non-zero if the baseline fails, a snippet is missing, a mutant survives or a restore mismatches.
- **Transcript:** `docs/evidence/inference/in-region-gpt-oss-m4-mutations.txt`, with the code commit, the runner's SHA-256 and the Node.js version.
- **Result:** baseline 525 tests, 0 failing; 31 of 31 mutants killed and restored.

| ID | Mutant | File | Failing tests | Result |
| --- | --- | --- | --- | --- |
| A1 | adapter calls the old Nova profile | `lib/server/bedrock-inference.mjs` | 16 | killed |
| A2 | reasoning text appended to the answer | `lib/server/bedrock-inference.mjs` | 3 | killed |
| A3 | unknown blocks accepted | `lib/server/bedrock-inference.mjs` | 5 | killed |
| A4 | both reasoning union members accepted | `lib/server/bedrock-inference.mjs` | 1 | killed |
| A5 | reasoning-only accepted (a reasoning block counts as a text block) | `lib/server/bedrock-inference.mjs` | 2 | killed |
| A6 | reasoning bound removed | `lib/server/bedrock-inference.mjs` | 1 | killed |
| A7 | additional model request fields sent | `lib/server/bedrock-inference.mjs` | 3 | killed |
| A8 | zero text blocks accepted (text-block check removed) | `lib/server/bedrock-inference.mjs` | 2 | killed |
| E1 | adapter refuses an empty answer (D5 broken) | `lib/server/bedrock-inference.mjs` | 2 | killed |
| E2 | receipt layer refuses an empty answer (D5 broken) | `lib/server/authenticated-receipt-payload.mjs` | 2 | killed |
| P1 | policy accepts a profile | `lib/inference/policy.mjs` | 1 | killed |
| P2 | policy accepts a second processing Region | `lib/inference/policy.mjs` | 2 | killed |
| P3 | integration config falls back to a profile | `lib/inference/policy.mjs` | 1 | killed |
| S1 | v2 accepts a non-null profile | `lib/schema/receipt.mjs` | 2 | killed |
| S2 | dispatch accepts an unknown version | `lib/schema/receipt.mjs` | 2 | killed |
| S3 | v2 accepts the old policy ID | `lib/schema/receipt.mjs` | 1 | killed |
| S4 | v2 accepts any model ID | `lib/schema/receipt.mjs` | 1 | killed |
| S5 | v2 provider request ID not validated | `lib/schema/receipt.mjs` | 1 | killed |
| S6 | generic raw payload parser reads v1 only | `lib/schema/receipt.mjs` | 2 | killed |
| S7 | v2 raw payload parser accepts v1 | `lib/schema/receipt.mjs` | 1 | killed |
| S8 | generic raw payload parser bypasses the strict JSON scanner | `lib/schema/receipt.mjs` | 3 | killed |
| K1 | signer signs v1 payloads | `lib/server/kms-receipt-signer.mjs` | 41 | killed |
| V1 | verifier reads v1 only | `lib/crypto/receipt-verifier.mjs` | 28 | killed |
| V2 | chain link refuses a predecessor of another schema version | `lib/crypto/receipt-verifier.mjs` | 2 | killed |
| I1 | IAM allows every model in the Region | `infra/iam/execution-role-policy.template.json` | 5 | killed |
| I2 | IAM streaming deny removed | `infra/iam/execution-role-policy.template.json` | 4 | killed |
| I3 | IAM profile deny removed | `infra/iam/execution-role-policy.template.json` | 5 | killed |
| I4 | IAM checker accepts conditions on the Bedrock grant | `lib/security/execution-role-policy.mjs` | 1 | killed |
| L1 | logger accepts the old policy ID | `lib/server/structured-log.mjs` | 2 | killed |
| O1 | project and routing overrides no longer refused | `lib/schema/inference-request.mjs` | 2 | killed |
| R1 | payload builder emits a profile | `lib/server/authenticated-receipt-payload.mjs` | 27 | killed |

The earlier "empty answer accepted" mutant was removed, because accepting an empty answer is now the intended D5 behavior. It is replaced by A5 (reasoning-only accepted) and A8 (zero text blocks accepted), and by E1 and E2, which break D5 in each layer. S2 first survived in the earlier M4 run (a v1 fallback for an unknown version was masked because v1 refuses v2-shaped payloads); an explicit unknown-version test now kills it.

## Choices made without explicit instruction

The M4 instruction arrived truncated in its receipt v2 section. These choices follow the migration plan and are listed for review:

1. **Reasoning bounds** (`REASONING_LIMITS` above) were chosen by the agent; the plan required bounds without numbers.
2. **No `additionalModelRequestFields` and no reasoning effort** setting, because AWS documents neither for this model's Converse path.
3. **`prepareUnsignedReceiptV2` refuses v1**, so no new v1 receipt can be signed; v1 is verify-only.
4. **The verifier accepts chains that cross from 1.0 to 2.0**, so an owner's existing v1 chain continues under v2.
5. **`bedrock-profile.json` is kept** as a dated record rather than deleted.
6. **The receipt schema imports `lib/inference/provider-request-id.mjs`**; the schema purity test allows that one import only.

An earlier M4 commit refused empty answers; the Product Owner review restored decision D5, as described under "Adapter".

## Not done here (M5)

The runtime role policy, the Amplify Bedrock integration, variables, the preview deployment, the runtime readback and live acceptance, each with its own authorization, after re-reading that the retention mode is still `none`.
