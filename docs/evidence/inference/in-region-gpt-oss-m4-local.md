# Task 7.M M4: local implementation of the gpt-oss-20b In-Region target

- **Date:** 2026-12-31.
- **Status:** M4 local implementation complete, PR open. **M5 has not started**, so the migration is not complete and Task 7.M stays open.
- **Scope:** source code, Spec, IAM templates and tests only. The deployed preview (runtime role, Amplify Bedrock integration, variables) still uses the Nova 2 Lite EU profile until M5. M4 authorizes no deployment.
- **Zero AWS or database activity:** no AWS command (not even read-only), no Bedrock, KMS or CloudTrail call, no model invocation, no database query, no deployment, no IAM, Amplify, variable, secret, retention or logging change, no API key and no project. The AWS Support case was not read.
- **`/api/infer`** does not exist. No answer can reach a client.
- **G0** stays `awaiting response` and keeps applying to the Nova preview path until M5. U-2, U-3 and U-5 stay open globally.
- **Sources:** `in-region-gpt-oss-20b-migration-plan.md`, `in-region-gpt-oss-impact-inventory.md`, `in-region-gpt-oss-m3-evidence.md`.

## What changed

### Spec

`requirements.md` and `design.md` now name the direct In-Region model as the normative target (R4, R5, R6.4, R14, AT-4 and U-1, U-2, U-3, U-5, U-6), each with an "amended 2026-12-31, Task 7.M M4" note. U-3 is described as becoming not applicable only after M5. Historical evidence documents were not rewritten; the superseded ones carry a dated note at the top.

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
- **Answer:** at least one text block and a non-empty concatenation, otherwise `invalid_response`. This replaces the earlier rule that accepted an empty answer; the receipt layer matches it with `minAnswerBytes: 1`.
- **Internal result:** unchanged, `{ answer, providerRequestId, inputTokens, outputTokens, stopReason }`.

### Receipt schema 2.0 (`lib/schema/receipt.mjs`, `lib/crypto/canonical-payload.mjs`)

- v2 payload: `schema_version "2.0"`; `inference { provider: "amazon-bedrock", routing_mode: "in-region", source_region: "eu-west-1", profile_id: null, model_id: "openai.gpt-oss-20b-1:0", requested_geography: "EU", provider_request_id }`; `policy { id: "eu-in-region-v1", decision: "allow" }`.
- **v1 is unchanged.** Every v1 export keeps its behavior; the v1 vectors, `public/keys/v1.json` and the real Task 6.2 KMS vector are byte-identical to `main`.
- New exports: `RECEIPT_V2`, `validateReceiptPayloadV2`, `validateReceiptEnvelopeV2`, `parseReceiptEnvelopeV2`, and the version-dispatching `validateReceiptPayload`, `validateReceiptEnvelope`, `parseReceiptEnvelope` (exactly `"1.0"` or `"2.0"`; anything else is refused). Canonical payload: `canonicalizeReceiptPayloadV2`, `canonicalizeReceiptPayload`, `prepareUnsignedReceiptV2` (refuses v1), `computeReceiptPayloadHash`.

| Consumer | Version |
| --- | --- |
| Verifier (`receipt-verifier.mjs`) | 1.0 and 2.0; a chain may cross from 1.0 to 2.0 |
| Signer (`kms-receipt-signer.mjs`) | 2.0 only |
| Active-key check (`receipt-signing-key.mjs`) | 2.0 only |
| Payload builder (`authenticated-receipt-payload.mjs`, `authenticated-receipt.mjs`) | 2.0 only |

There is no receipt export code yet (`app/verify` and `app/receipts` are placeholders), so the verifier is the only reader to adapt.

### IAM (`infra/iam/`, `lib/security/execution-role-policy.mjs`)

- One allow, `BedrockInvokeApprovedModelInRegion`, `bedrock:InvokeModel` on `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0`, with no condition and no wildcard.
- Denies: `DenyBedrockOutsideApprovedModel` (`NotResource`), `DenyAnyInferenceProfile` (any `bedrock:InferenceProfileArn` present), `DenyBedrockStreaming`, `DenyKmsSignOtherKeys`.
- New `infra/iam/bedrock-model.json` records the M2 read (provider OpenAI, `ACTIVE`, `ON_DEMAND`, TEXT in and out). `bedrock-profile.json` stays as a dated Nova record that no code reads. `<<ACCOUNT:BEDROCK_PROFILE_ARN>>` left the substitution allowlist.
- New checker codes `BEDROCK_INFERENCE_PROFILE` and `BEDROCK_UNEXPECTED_CONDITION`.
- New golden role hash `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece`. The Nova hash `bdb7e6ac…5111` stays deployed in preview until M5.

### Logger

`POLICY_IDS = ["eu-in-region-v1"]`.

## Tests

- **Suite:** 514 tests pass (488 on `main`). New files: `tests/receipt-schema-v2.test.mjs` (13 tests), `tests/in-region-target-guards.test.mjs` (8 source guards tying every layer to the same model, Region, routing and policy), and the local v2 vectors `tests/vectors/p256/local-receipts-v2.json` with their generator (receipts `guest`, `first`, `second`, `legacy_first`, `crossing_second`).
- **Browser bench:** 17/17, 17/17 and 50/50 (40 verifier checks + 10 v2 checks).
- **Mutation testing:** 24 of 24 mutants killed, each against the full suite with the file restored and its SHA-256 checked.

| ID | Mutant | Failing tests |
| --- | --- | --- |
| A1 | adapter calls the old Nova profile | 16 |
| A2 | reasoning text appended to the answer | 3 |
| A3 | unknown blocks accepted | 4 |
| A4 | both reasoning union members accepted | 1 |
| A5 | empty answer accepted | 2 |
| A6 | reasoning bound removed | 1 |
| A7 | additional model request fields sent | 3 |
| P1 | policy accepts a profile | 1 |
| P2 | policy accepts a second processing Region | 2 |
| P3 | integration config falls back to a profile | 1 |
| S1 | v2 accepts a non-null profile | 2 |
| S2 | dispatch accepts an unknown version | 1 |
| S3 | v2 accepts the old policy ID | 1 |
| S4 | v2 accepts any model ID | 1 |
| S5 | v2 provider request ID not validated | 1 |
| K1 | signer signs v1 payloads | 39 |
| V1 | verifier reads v1 only | 25 |
| I1 | IAM allows every model in the Region | 5 |
| I2 | IAM streaming deny removed | 4 |
| I3 | IAM profile deny removed | 5 |
| I4 | IAM checker accepts conditions on the Bedrock grant | 1 |
| L1 | logger accepts the old policy ID | 2 |
| O1 | project and routing overrides no longer refused | 2 |
| R1 | payload builder emits a profile | 25 |

S2 first survived: a v1 fallback for an unknown version was masked because v1 refuses v2-shaped payloads. An explicit test now refuses a v1-shaped payload with `schema_version` `"3.0"`, `"1.1"`, `"2"`, `"1"`, `""`, `null`, `1` and `2` in every validator and in `verifyReceipt`.

## Choices made without explicit instruction

The M4 instruction arrived truncated in its receipt v2 section. These choices follow the migration plan and are listed for review:

1. **Empty answers are refused** in the adapter and the receipt layer (`minAnswerBytes: 1`), where v1 had accepted them.
2. **Reasoning bounds** (`REASONING_LIMITS` above) were chosen by the agent; the plan required bounds without numbers.
3. **No `additionalModelRequestFields` and no reasoning effort** setting, because AWS documents neither for this model's Converse path.
4. **`prepareUnsignedReceiptV2` refuses v1**, so no new v1 receipt can be signed; v1 is verify-only.
5. **The verifier accepts chains that cross from 1.0 to 2.0**, so an owner's existing v1 chain continues under v2.
6. **`bedrock-profile.json` is kept** as a dated record rather than deleted.
7. **The receipt schema imports `lib/inference/provider-request-id.mjs`**; the schema purity test allows that one import only.

## Not done here (M5)

The runtime role policy, the Amplify Bedrock integration, variables, the preview deployment, the runtime readback and live acceptance, each with its own authorization, after re-reading that the retention mode is still `none`.
