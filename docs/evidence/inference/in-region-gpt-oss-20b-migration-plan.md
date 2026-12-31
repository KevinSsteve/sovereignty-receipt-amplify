# Migration plan: Nova 2 Lite cross-Region → gpt-oss-20b In-Region

- **Date:** 2026-12-31. All AWS documentation below was accessed on 2026-12-31.
- **Status:** plan with approved decisions D1–D8. Gates M0–M4 and M5-A to M5-E have **passed**, so **M5 is complete** (M5-E evidence: `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`). Task 7.M is complete.
- **Current status, by layer (after M5-E):**
  - **Source code on `main` (since PR #33):** targets the direct In-Region model `openai.gpt-oss-20b-1:0` in `eu-west-1`, policy `eu-in-region-v1`, receipt schema `2.0` for new receipts (`1.0` stays verifiable for history). Evidence: `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.
  - **Deployed preview:**
    - the runtime role policy has the M4 hash `5f286d71…7ece` (M5-B);
    - the only connected Bedrock integration is `sovereignty-receipt-bedrock-gpt-oss-preview` → `openai.gpt-oss-20b-1:0` (M5-C);
    - the active deployment `dmi0py8xdf` is a clean export of approved `main`, restored by M5-E5.
  - **Direct gpt-oss everywhere:** source, IAM, integration and the active deployment. M5-E corroborated the runtime identity with one synthetic call. No application inference route exists.
  - **Retired harness:** the temporary harness deployment `wlya0zeqf5` is permanently retired.
  - **G0 and U-3:** **superseded / not applicable** (D2 conditions met after M5-E). The AWS Support case is no longer a dependency and remains unread.
  - **Production:** untouched (M5-A to M5-E readbacks).
  - **AWS account:** the account retention mode is `none` since M3-R, re-read in M5-A. AWS activity of M1–M3 is recorded only in the evidence files named under "Gate status".
- **Original plan PR (M0, PR #30) scope and activity, historical:**
  - **It changed only** this document, the companion inventory `docs/evidence/inference/in-region-gpt-oss-impact-inventory.md`, and one new open task (7.M) in `.kiro/specs/sovereignty-receipt-mvp/tasks.md`.
  - **It did not change** runtime code, schema code, IAM templates, policies, packages, tests, the manifest, vectors, AWS resources, migrations, `requirements.md`, `design.md`, or the status of any existing task. Those changes came later, in M4.
  - **Its activity:** no AWS command (not even read-only), no API key, no Bedrock invocation, no retention or IAM change, no deployment, and no database connection. The AWS Support case was not read.
- **PR #29** was merged into `main` at `088a43e5c3fe0aa909eb6c55feb7d171f586f88c` (D8).
- **Gate status (2026-12-31):**

  | Gate | Status |
  | --- | --- |
  | M0 | `passed` (PR #30 merged) |
  | M1 | `passed` (dedicated account confirmed for Bedrock Runtime in `eu-west-1`; blast radius accepted) |
  | M2 | `passed` (sanitized read-only inventory and Pricing query) |
  | M3-R | `passed` (one `PutAccountDataRetention none`; readback: default `inherit`, account `none`) |
  | M3-C | `passed` (one synthetic direct Converse call; CloudTrail correlated) |
  | M3 | `passed` |
  | M4 | `passed` (local implementation merged in PR #33): source code, verifier and export foundations (the export product stays in Task 9.2); zero AWS activity; evidence `docs/evidence/inference/in-region-gpt-oss-m4-local.md` |
  | M5-A | `passed` (read-only preview baseline; zero writes); evidence `docs/evidence/inference/in-region-gpt-oss-m5a-readback.md` |
  | M5-B | `passed` (one `iam put-role-policy`; readback hash `5f286d71…7ece`; trust unchanged; no rollback); evidence `docs/evidence/security/in-region-gpt-oss-m5b-iam.md` |
  | M5-C | `passed` (one disconnect of the Nova integration, one connect of `sovereignty-receipt-bedrock-gpt-oss-preview`; readback matched; old integration kept; no rollback); evidence `docs/evidence/inference/in-region-gpt-oss-m5c-integration.md` |
  | M5-D | `passed` (one manual deploy from a clean export of `70a6322`; deployment `h9z04n79wy`; readbacks and HTTP checks passed; no rollback); evidence `docs/evidence/inference/in-region-gpt-oss-m5d-deploy.md` |
  | M5-E | `passed` (one accepted request, one Bedrock invocation, CloudTrail correlated on poll 2, cleanup restored approved `main` as `dmi0py8xdf`; harness deployment `wlya0zeqf5` retired; PR #39 closed unmerged); evidence `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md` |
  | M5 | `complete` |

  Evidence: `docs/evidence/inference/in-region-gpt-oss-m1-m2-preflight.md` (M1, M2), `docs/evidence/inference/in-region-gpt-oss-m3-evidence.md` (M3), `docs/evidence/inference/in-region-gpt-oss-m5a-readback.md` (M5-A), `docs/evidence/security/in-region-gpt-oss-m5b-iam.md` (M5-B), `docs/evidence/inference/in-region-gpt-oss-m5c-integration.md` (M5-C), `docs/evidence/inference/in-region-gpt-oss-m5d-deploy.md` (M5-D) and `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md` (M5-E). The AWS writes so far are the M3-R retention write, the M5-B role-policy write, the two M5-C integration writes, the M5-D deploy, and the M5-E writes (three temporary variable sets and unsets, the harness deploy and the restoration deploy). The only model invocations are the M3-C call and the one M5-E4 call.

## Target (approved decision)

| Item | Value |
| --- | --- |
| Provider | Amazon Bedrock |
| Endpoint | `bedrock-runtime` |
| API | `Converse` |
| Routing | In-Region |
| Region | `eu-west-1` |
| Model ID | `openai.gpt-oss-20b-1:0` |
| Streaming | none |
| Output cap | 512 tokens |
| Temperature | 0 (Converse maps `temperature` for this model; confirmed live in M3-C, D5) |
| Fallback, tools, system prompt | none |
| Retention target | effective mode exactly `none` |

## 1. Official documentation check (accessed 2026-12-31)

### Model card

Source: [gpt-oss-20b model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-oss-20b.html)

| Claim | Result | What the card states |
| --- | --- | --- |
| `bedrock-runtime` model ID `openai.gpt-oss-20b-1:0` | **Confirmed** | Programmatic access table: `bedrock-runtime` → `openai.gpt-oss-20b-1:0`, endpoint `https://bedrock-runtime.{region}.amazonaws.com` |
| In-Region in `eu-west-1` | **Confirmed** | Regional availability: `eu-west-1 (Ireland)` In-Region **Yes** |
| Converse supported | **Confirmed** | APIs on `bedrock-runtime`: Converse **Yes**, Invoke **Yes**, Chat Completions **Yes**; Messages and Responses **No** |
| Text input and output | **Confirmed** | Text **Yes** for input and output; audio, image, speech, video and embedding **No** |
| Lifecycle Active | **Confirmed** | "Model lifecycle: Active" |
| No published EOL | **Confirmed, with a caveat** | "Model EOL date: N/A". The card also states "EOL no sooner than: Aug 05, 2026" and "Legacy period: at least 6 months", under the lifecycle policy for models launched before Sept 7 2026. That earliest-EOL date has already passed (2026-12-31), so AWS may announce an EOL at any time. Any announcement is followed by at least a 6-month legacy period (see D7) |
| Reasoning on by default | **Confirmed** | "Reasoning: Supported, on by default (effort configurable: low, medium, high)". The card documents no "off" setting |
| Max output 16K | **Confirmed** | "Max output tokens: 16K". The MVP keeps 512 |
| `bedrock-mantle` available | **Confirmed** | Endpoint `bedrock-mantle` **Yes**, model ID `openai.gpt-oss-20b` (Responses and Chat Completions only) |
| No commercial Geo/Global profile | **Confirmed** | Geo inference ID only `us-gov.openai.gpt-oss-20b-1:0` (GovCloud). Global: "Not supported". In `eu-west-1`, Geo and Global are both **No** |

**Additional facts from the card that affect the plan:**
- **Bedrock features on `bedrock-runtime`:**
  - supported: response streaming, Guardrails, structured outputs;
  - not supported: intelligent prompt routing, abuse detection, prompt optimization, count tokens, knowledge base, model evaluation, prompt management, flows, agents, watermarking.

  The card does not define "Abuse detection — No". This plan records it as written and does not interpret it (see D6).
- **Service tiers:** Standard, Priority and Flex are supported. The MVP omits `service_tier`, which means Standard.

### Retention and abuse detection

Sources: [Data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) and [Abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html)

- **`none` stays mandatory.**
  - Effective mode = "first non-inherit value of (project → account → model default)".
  - The setting "applies only in the Region where you set it".
  - `bedrock-runtime` and `bedrock-mantle` "keep separate settings".
  - The G1 plan in `task-7-4-live-validation-plan.md` (default project `inherit` plus account `none`) still applies unchanged to the new model.
- **Blocking rule:** when the account or project mode in a Region is `none`, Bedrock refuses any call to a model that requires retention and returns an error. On `bedrock-runtime` that error is a `ValidationException`. Content rephrased from the linked AWS documentation.
- **gpt-oss-20b is outside classifier-flagged retention.** The [abuse-detection page](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html) says that, for OpenAI models, traffic flagged by classifiers is kept for up to 30 days for automated offline abuse detection. It lists `gpt-oss-20b` among the exceptions, together with gpt-oss-120b and the two GPT OSS Safeguard models. Content rephrased from the linked AWS documentation.

  So the model-specific 30-day retention described for other OpenAI models does not apply to gpt-oss-20b.
- **CSAM exception and AWS Service Terms stay disclosed.** The data-retention page qualifies `none` with "except as the AWS Service Terms describe for content that automated systems flag as potential CSAM". The abuse-detection CSAM section describes detection "in your image inputs or outputs". The model is text-only, but the product keeps the documented disclosure unchanged and makes no exception-free claim.
- **Per-model signal (new nuance).** The data-retention page states that "each model declares the modes that it supports through `allowed_modes`".
  - That signal can be read only on `bedrock-mantle` (`GET /v1/models/{model}`, with a Bedrock API key).
  - "The Amazon Bedrock control plane doesn't expose a per-model retention signal".
  - Nova 2 Lite has no `bedrock-mantle` support, which is why U-2 used cumulative evidence. gpt-oss-20b **does** support `bedrock-mantle`, so its `allowed_modes` is readable in principle. That read needs a Bedrock API key, which this phase forbids.
  - The page does not say explicitly whether the Mantle `allowed_modes` value governs `bedrock-runtime` Converse calls (see D3).
  - The page publishes no `allowed_modes` value for gpt-oss-20b.
- **In-Region removes the propagation question.** There is no inference profile and no destination Region, so the request is processed under the `eu-west-1` settings only. U-3 (whether destination-Region settings participate) no longer has a subject.
- **Not cryptographic proof.** Moving In-Region does not turn the receipt into proof of AWS's internal behavior. The receipt stays a signed application declaration (R15). The retention statement rests on AWS documentation and the G1 configuration read, not on the signature.

### Regional availability

Source: [Model support by Region](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html)

- The gpt-oss-20b table marks `eu-west-1 (Ireland)` as In-Region `bedrock-runtime` **supported**, In-Region `bedrock-mantle` **supported**, Geo **not supported** and Global **not supported**.
- The call uses only `eu-west-1`, with **no inference profile and no destination list**. The `modelId` is the bare foundation-model ID.

### Converse request mapping

Source: [OpenAI models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-parameters-openai.html)

- **Supported operations:** gpt-oss-20b supports InvokeModel, Converse, Chat Completions, batch inference and Guardrails.
- **Converse field mapping:**
  - `max_completion_tokens` → `inferenceConfig.maxTokens`;
  - `temperature` → `inferenceConfig.temperature`;
  - `top_p` → `topP`;
  - `stop` → `stopSequences`.

  So `temperature: 0` and `maxTokens: 512` map directly.
- **Other fields** go in `additionalModelRequestFields`. The MVP sends none (see D4).
- **Reasoning text:** the page states that with InvokeModel, reasoning in `<reasoning>` tags precedes the text. It does not describe the Converse response shape for reasoning (see D4).

## 2. Impact inventory

The full classified table is in `docs/evidence/inference/in-region-gpt-oss-impact-inventory.md`. In short:
- **Runtime code:** `lib/inference/policy.mjs`, `pipeline.mjs`, `lib/server/bedrock-inference.mjs` and `pre-invocation.ts`.
- **Signed schema:** `lib/schema/receipt.mjs`.
- **IAM:** `lib/security/execution-role-policy.mjs` and `infra/iam/*`.
- **Active Spec:** requirements, design and tasks; the Task 7.4 plan.
- **Tests and guards:** the policy, adapter, pipeline, IAM and schema tests.
- **Signed v1 fixtures:** kept unchanged.
- **No change required:** `migrations/`, the client override denylist.
- **PR #29:** its payload constants and their tests.

## 3. Approved decisions

### D1. Receipt schema v2 and policy ID

Receipt schema `2.0` is approved. Its `inference` block is:

```text
inference: {
  provider: "amazon-bedrock",
  routing_mode: "in-region",
  source_region: "eu-west-1",
  profile_id: null,
  model_id: "openai.gpt-oss-20b-1:0",
  requested_geography: "EU",
  provider_request_id: <validated provider request ID>
}
```

The new policy ID is **`eu-in-region-v1`**.

**Rules:**
- **v1 stays valid only for historical receipts and vectors.** After the migration, new receipts use v2 exclusively; the server never produces v1 again.
- **Chains may mix v1 and v2,** because the link uses `payload_hash`, `sequence` and `previous_receipt_hash`, which are identical in both versions.
- **No database migration is needed.** The row stores `canonical_payload` as text, with no schema-specific column.
- **The real v1 KMS vector is never changed or regenerated.**
- **The verifier and the export foundations support both versions.** `schema_version` selects the validator, and any other value is refused. M4 delivers these foundations (validators, raw parsers, canonicalization and the verifier); the authenticated list and export product stays in Task 9.2, which must use the generic parsers and test a mixed-version export.
- **Field meanings:**
  - `requested_geography` is the requested policy;
  - `routing_mode` and `source_region` describe the actual routing mechanism the application used;
  - `profile_id: null` states that there is no inference profile;
  - `application.region` stays the application's Region.
- **Claim limit:** the receipt does not prove AWS's internal behavior (R15).

**v2 validation (implemented in M4):**
- `routing_mode` is exactly `"in-region"`;
- `source_region` is exactly `"eu-west-1"`;
- `profile_id` is exactly `null`;
- `model_id` is exactly `"openai.gpt-oss-20b-1:0"`;
- `requested_geography` is exactly `"EU"`;
- `provider_request_id` must pass the shared `isProviderRequestId`;
- `policy.id` is exactly `"eu-in-region-v1"`;
- the `inference` object has exactly the seven keys above.

The canonical size bound is recomputed for v2.

### D2. G0 and U-3

- **Later status (2026-12-31):** the conditions below were met when M5-E passed, so G0 and U-3 are now **superseded / not applicable**. Evidence: `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`.
- **Nothing is superseded by this PR.** This PR does not mark G0 or U-3 superseded.
- **The plan alone changes nothing.** While the Nova profile is still implemented or connected, G0 stays `awaiting response`.
- **When they change:** G0 and U-3 become `not applicable / superseded by In-Region architecture` **only after M4 and M5 are both complete**. That requires:
  - the code migrated;
  - IAM migrated;
  - the Amplify integration migrated;
  - a preview readback confirming the direct In-Region model call;
  - no profile still active anywhere.
- **The Support case:** it is not read, polled or closed.
- **History:** all sanitized history is preserved.

### D3. U-2 without a Mantle API key

U-2 for gpt-oss-20b closes on cumulative evidence. **No Bedrock API key is created.** All of the following must hold together:

1. the direct model `openai.gpt-oss-20b-1:0`, with no profile;
2. the source Region `eu-west-1`;
3. a default project and account effective mode of exactly `none` (G1: project `default`/`active`/`inherit`, account `none`);
4. the model card and the abuse-detection documentation (section 1);
5. a successful real call under that `none` (M3-C, only after the M3-R readback);
6. the documented rule that a model incompatible with `none` would be blocked (`ValidationException` on `bedrock-runtime`);
7. model invocation logging absent (`loggingConfig` absent in `eu-west-1`).

`allowed_modes` through Mantle may be complementary evidence in future. It is not a requirement, no API key is created for it, and it is never used to govern a runtime call without explicit documentation that it applies to `bedrock-runtime`.

### D4. Reasoning

No request field or response shape is invented.

- **M3-C observes sanitized metadata only:**
  - content block types and block counts;
  - stop reason;
  - input and output token counts;
  - whether a text block is present.

  No reasoning or answer string appears in a log or in evidence.
- **Before M3-C**, the adapter stays fail-closed: any unknown block is `invalid_response`.
- **If AWS documents a stable `reasoningContent` block and M3-C observes it,** M4:
  - accepts only that exact documented and observed shape, strictly validated;
  - discards the reasoning in memory, and never returns, signs, persists or logs it;
  - forms the answer and the output hash only from the concatenated text blocks;
  - keeps any other block as `invalid_response`.
- **Reasoning effort:** `low` may be sent only after the field's name, type and semantics are confirmed in official documentation. Until then, no `additionalModelRequestFields` is sent.
- **Stop condition:** if no usable text answer fits within 512 tokens, the migration to this model stops and needs a new decision.

**M3-C observation (2026-12-31).** One response had two content blocks, `reasoningContent` then `text`. The text answer was non-empty (40 bytes), the stop reason was `end_turn`, and 85 of the 512 output tokens were used. See the M3 evidence.

**Official shape (accessed 2026-12-31).** Content rephrased from the linked AWS documentation:
- **[ContentBlock](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ContentBlock.html):** it is a union with one member per block. `reasoningContent` is one of those members, alongside `text`, the tool members, image, citations and others.
- **[ReasoningContentBlock](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ReasoningContentBlock.html):** it is also a union, with exactly one of two members:
  - `reasoningText`, the model's reasoning;
  - `redactedContent`, reasoning that the provider encrypted, returned as base64-encoded binary.
- **[ReasoningTextBlock](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ReasoningTextBlock.html):** it holds a required `text` string and an optional `signature` string. The signature is a token showing that the model produced the text.

**Parser decision for M4 (implemented in M4):**
- **Text blocks:** strict text blocks stay accepted exactly as today.
- **Reasoning blocks:** a content block is accepted as reasoning only if its single own key is `reasoningContent`. Inside it, exactly one union member is accepted:
  - **`reasoningText`:** a plain object with a required `text` string of Unicode scalars and an optional `signature` string, both bounded. They are read only to validate them in memory and then discarded at once.
  - **`redactedContent`:** binary as the SDK returns it (`Uint8Array`), bounded. It is validated and discarded.
- **Never used:** reasoning is never concatenated into the answer. It is never part of the output hash, the receipt, the logger, the database, an error or evidence.
- **The answer:** only text blocks form the answer. At least one text block is required, so a reasoning-only response is `invalid_response`. The text may be empty (D5).
- **Everything else refused:** any tool, image, citation, document or unknown block stays `invalid_response`, and so does any other `reasoningContent` member or extra key.
- **Bounds and memory:** at most 64 blocks in total. The raw response is released after parsing.

### D5. Output cap

- **Kept:** `maxTokens: 512`; `temperature: 0`, subject to confirmation in M3-C; `end_turn` and `max_tokens` accepted. The cap is not raised without a measurement and a new Spec decision.
- **Recorded risk:** reasoning may consume part of the cap. M3-C measures whether the answer is useful, the token counts and the latency.
- **Empty answers:** an empty answer stays technically valid, as Task 5.2 binds it: the adapter accepts it, and the receipt binds the empty string. But repeated empty or `max_tokens` results without a useful answer can reject the model at the product or release gate. That is an operational decision about the model's suitability, not a structural error of an individual request.

### D6. Abuse detection

The product uses only this claim:
- AWS documentation excludes `gpt-oss-20b` from the 30-day retention of classifier-flagged traffic that applies to the other OpenAI models;
- an effective retention mode of `none` stays mandatory;
- the CSAM exception and the AWS Service Terms stay disclosed.

The model card's "Abuse detection — No" line is not interpreted beyond its literal text. The product makes no cryptographic or exception-free guarantee.

### D7. Lifecycle

**Accepted as a candidate because:**
- its status is Active;
- its EOL date is N/A;
- it does not depend on Geo or Global routing;
- it is available In-Region in `eu-west-1`.

**Revalidation gates:** re-read the model card and status:
- in M2;
- before any preview deployment;
- before the release candidate;
- before submission.

**Stop condition:** if the model becomes Legacy, unavailable, or receives an EOL incompatible with the judging period, stop and choose another model. There is no automatic runtime fallback.

### D8. PR #29

- **Done:** PR #29 was reviewed, corrected and merged into `main` at `088a43e5c3fe0aa909eb6c55feb7d171f586f88c`, with its local v1/Nova implementation.
- **Now on `main`:** the persistence modules (`lib/server/receipt-store.mjs`, `authenticated-receipt.mjs`, `authenticated-receipt-payload.mjs`, `receipt-signing-key.mjs`, `lib/inference/provider-request-id.mjs`).
- **M4:** a dedicated M4 PR migrates the policy, the schema and the adapter, and adapts those modules to receipt v2. The store, the retry and the orchestrator are not reimplemented.

## 4. Retention scope (conditional decision)

- **Dedicated account:** if the AWS account is dedicated to the hackathon, the preferred target is the default project at `inherit` and the account mode `none` in `eu-west-1`.
- **Shared account:** if the account has any other Bedrock Runtime workload in `eu-west-1`, **stop before `PutAccountDataRetention`**. That setting is account-wide in the Region.
- **No named project:** no named project is created automatically. Bedrock Projects on `bedrock-runtime` are in preview, and using one would need further architecture, IAM and request changes (`projectIdentifier`).
- **Human decision first:** confirming that the account is dedicated is a mandatory human decision before M1.
- **No writes:** this PR authorizes no write.

## 5. Gates M0–M5 (normative for the migration)

Each gate needs the previous one to pass. Every AWS read, write, invocation or deployment needs its own explicit Product Owner authorization. None is granted by this plan.

### M0. Plan

**Passes when:**
- the plan PR is reviewed and merged;
- D1–D8 are recorded;
- the account-versus-project gate (section 4) is recorded;
- there was zero AWS activity.

### M1. Retention-scope decision

**Requires:**
- the Product Owner confirming whether the account is dedicated;
- a blast-radius review;
- a separate authorization for any write.

**Stop:** if the account is shared and no alternative architecture has been approved.

### M2. Read-only AWS preflight

With a separate authorization. No invocation and no write. Confirm:
- the model ID `openai.gpt-oss-20b-1:0` is available in `eu-west-1`;
- the current lifecycle status (D7);
- the default project (`get-project --project-identifier default`);
- the account retention mode;
- model invocation logging is absent in `eu-west-1`;
- price and quota;
- the Amplify Bedrock integration accepts a direct model ID with no profile.

### M3. Effective retention, then synthetic compatibility

M3 has two subgates in this order. **M3 passes only when M3-R and then M3-C both pass.** No model is ever invoked while the effective mode is `inherit` or anything other than `none`.

#### M3-R. Effective retention `none`

After M2:
- **No write needed:** if M2 already returned the default project at `inherit` and the account mode `none`, M3-R passes without a write.
- **Stop:** if the account mode is `inherit` or any value other than `none`, stop.
- **The write, only after all of these:**
  - human confirmation that the account is dedicated (M1, section 4);
  - a blast-radius review;
  - a separate explicit authorization.

  Only then may `PutAccountDataRetention` with mode `none` run in `eu-west-1`.
- **Readback after the write:**
  - default project `id` exactly `default`, `status` exactly `active`, `dataRetention.mode` exactly `inherit`;
  - account mode exactly `none`.
- **Any mismatch is a stop.** There is no retry and no corrective write.
- **No invocation before the readback:** no model call of any kind happens before this readback passes.
- **Scope of the write:** `PutAccountDataRetention` is account-wide in `eu-west-1`. It changes the effective mode for every Bedrock Runtime workload in that account and Region that does not set its own project mode. That is why the account must be dedicated.

#### M3-C. Synthetic compatibility call

Only after M3-R passes, with a separate authorization:
- **The call:** exactly one direct Converse call to `openai.gpt-oss-20b-1:0` in `eu-west-1`.
- **Constraints:**
  - a fixed synthetic prompt, with no user content;
  - no retry, no fallback and no application route.
- **Validate:**
  - the reasoning block metadata only, with no content (D4);
  - a text answer is present;
  - `temperature: 0` and `maxTokens: 512` are accepted;
  - the stop reason and the input and output token counts;
  - the latency;
  - CloudTrail (U-5): `requestID`, `awsRegion == "eu-west-1"`, the model ID, and that no profile was used.
- **Credentials:** the call uses credentials authorized only for this model-compatibility check. It does **not** yet prove the application's policy or runtime identity. The runtime IAM and the Amplify Bedrock integration are validated later, in M5.

### M4. Local implementation

One dedicated PR, with zero AWS activity:
- the normative Spec changes (R4, R5, R6.4, R14, AT-4 and the U table);
- the policy (`eu-in-region-v1`);
- the adapter (model ID and D4 handling);
- receipt schema v2 with v1 compatibility;
- the verifier and the export foundations (validators, raw parsers, canonicalization); the export product itself stays in Task 9.2;
- the IAM templates and generator: one foundation-model ARN in `eu-west-1`, with any profile, other model, other Region or streaming denied;
- guards, local v2 vectors and tests;
- adapting the code merged from PR #29.

### M5. Preview migration

**Precondition:** M5 assumes that effective `none` was already proven in M3-R. M5 does not configure retention. Every subgate starts by re-reading the retention state (default project `default`/`active`/`inherit`, account mode exactly `none`). **If the retention mode stopped being `none`, stop.**

M5 is split into subgates. **Each needs its own explicit authorization**, and none combines a policy change, an integration change and a deploy. Details, commands and rollbacks: `docs/evidence/inference/in-region-gpt-oss-m5a-readback.md`.

| Subgate | Scope | Rollback |
| --- | --- | --- |
| **M5-A** baseline readback | read-only; **passed**, zero writes | none needed |
| **M5-B** runtime role policy (**passed**) | render the M4 policy with preview values and check hash `5f286d71…7ece`; one `iam put-role-policy`; read back the exact hash | put back the Nova policy (`bdb7e6ac…5111`), rendered in memory from the pre-M4 templates |
| **M5-C** integration replacement (**passed**) | after re-reading the M4 IAM hash: disconnect the Nova integration from preview; connect `sovereignty-receipt-bedrock-gpt-oss-preview` with the exact foundation-model ARN in `eu-west-1`, preview only, no prefix; keep the old integration; read back target, model, Region and variable names | disconnect the new one and reconnect the old one |
| **M5-D** preview deploy (**passed**) | after re-reading retention, the IAM hash and the integration: one manual deploy from a clean checkout of the approved `main`; record the source commit; read back deployment, environment and variable names | roll the deployment back to `vn4doi1xxl`; a full rollback also needs the reverse M5-C and M5-B |
| **M5-E** runtime acceptance (**passed**; evidence `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`) | designed in `docs/evidence/inference/in-region-gpt-oss-m5e-plan.md` as gates M5-E0 to M5-E6, each AWS gate with its own authorization: a temporary never-merged preview harness calls the real adapter once, then the provider request ID is correlated with CloudTrail in memory; it validates the real runtime identity, the direct model (no profile), the discard of `reasoningContent`, and latency. It is the last migration gate before Task 8.2, and the AWS Support answer is not required for the direct In-Region path | restore an approved clean export of `main`, never the historical Nova deployment |

`integration edit` cannot change an integration's target, and two integrations connected to the same environment cannot pass the same variable names. That is why M5-C replaces the integration rather than editing it, and disconnects the old one first.

If any subgate fails, roll back to the last approved state with the reverse subgates.

**Only after M5 (all subgates). These conditions are now met (2026-12-31, M5-E):**
- G0 and U-3 become superseded / not applicable;
- the Nova architecture is considered retired (it is no longer deployed since M5-D);
- evidence and claims move to In-Region.

## 6. U-5 (revised for In-Region)

- **Correlation:** match the runtime provider request ID with the CloudTrail `requestID`.
- **Field checks:**
  - `eventName == "Converse"`;
  - `awsRegion == "eu-west-1"`;
  - the exact resource and model ID `openai.gpt-oss-20b-1:0`;
  - no inference profile.
- **`inferenceRegion`:** if `additionalEventData.inferenceRegion` is present, require `eu-west-1`. The In-Region claim does not depend on that field.
- **Latency:** record first-visible latency as an observed upper bound.
- **Sanitization:** no full event and no identity field enters the evidence. The Task 7.4 G6 sanitization rules apply.

## 7. Screenshots

- **Not committed:** screenshots supplied by the Product Owner are not committed, because they may contain account identifiers.
- **Not authoritative:** they are manual observation, not authoritative evidence.
- **Sources of record:** permanent facts come from official documentation and from future sanitized command outputs.
- **Excluded:** the voice-AI screenshot belongs to Part B and is excluded from this decision.
