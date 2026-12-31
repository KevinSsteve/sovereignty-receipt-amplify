# Migration plan: Nova 2 Lite cross-Region → gpt-oss-20b In-Region

- **Date:** 2026-12-31. All AWS documentation below was accessed on 2026-12-31.
- **Status: plan only. The migration has not started and is not complete.**
- **What this document does not change:** runtime code, schema code, IAM templates, policies, AWS resources, migrations, the Spec's requirements, or any task status.
- **Activity:** no AWS command (not even read-only), no API key, no Bedrock invocation, no retention or IAM change, no deployment, and no database connection. The AWS Support case was not read.
- **PR #29** (`build/authenticated-receipt-persistence`) is untouched. Its impact is listed in a separate section.
- **G0** stays `awaiting response`. This plan proposes retiring it on approval, but does not change its status.
- **Instruction note:** the instruction for this phase was cut off inside section 3 (the schema v2 block) in both deliveries. Sections 1 and 2 follow the instruction exactly. Section 3 starts from the `inference` block that was received. Everything after it is a proposal, listed under "Decisions for the Product Owner".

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
| Temperature | 0 (Converse supports `temperature` for this model, see D5) |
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
- **Blocking rule:** "If your data retention mode for an account or project in a Region is `none` and you invoke a model that requires retention, Amazon Bedrock blocks the request and returns an error". On `bedrock-runtime` that error is a `ValidationException`.
- **gpt-oss-20b is outside classifier-flagged retention.** The abuse-detection page states:

  > For all OpenAI models other than GPT OSS Safeguard 120B, GPT OSS Safeguard 20B, gpt-oss-120b, and gpt-oss-20b, classifier-flagged traffic will be retained for up to 30 days for automated offline abuse detection.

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

## 2. Impact inventory (on `main` at `0e049c4`)

Search terms:
- model and profile IDs: `eu.amazon.nova-2-lite-v1:0`, `amazon.nova-2-lite-v1:0`, `nova`;
- field names: `profileId`, `profile_id`, `destinationRegions`, `foundationModelId`, `requestedGeography`, `requested_geography`, `inferenceRegion`;
- IAM and routing: `bedrock:InferenceProfileArn`, `inference-profile`, `cross-Region`;
- Spec items: AT-4, U-1, U-2, U-3, U-5.

The search was case-insensitive and excluded `package-lock.json`. No file in `migrations/` matches.

| File | Terms (count) | Class | Change in the migration |
| --- | --- | --- | --- |
| `lib/inference/policy.mjs` | profile and model IDs, `profileId` 9, `foundationModelId` 4, `destinationRegions` 3, `requestedGeography` 3 | runtime code | Replace the profile policy with an In-Region policy: model ID, Region, no profile, no destinations. `isApprovedIntegrationConfig` compares the model ID instead of the profile ID |
| `lib/inference/pipeline.mjs` | `profileId` 3 | runtime code | `InferenceInput` field `profileId` → `modelId` |
| `lib/server/bedrock-inference.mjs` | profile ID, `profileId` 6 | runtime code | `modelId: "openai.gpt-oss-20b-1:0"`. The parser must handle reasoning blocks (D4) |
| `lib/server/pre-invocation.ts` | `profileId` 1 | runtime code | Type rename |
| `lib/schema/inference-request.mjs` | `profileid` 1 (override denylist) | runtime code | **No change required.** The client override denylist keeps refusing `profileId` |
| `lib/schema/receipt.mjs` | `profile_id` 5, `requested_geography` 3 | signed schema | Add v2 next to v1 (section 3). v1 validation stays unchanged |
| `lib/security/execution-role-policy.mjs` | `profile_id` 8, `InferenceProfileArn` 2 | IAM/template | New In-Region policy generator and checks (section 4) |
| `infra/iam/execution-role-policy.template.json` | `InferenceProfileArn` 2 | IAM/template | Replace the profile and destination statements (section 4) |
| `infra/iam/bedrock-profile.json` | profile and model IDs, `profile_id` | IAM/template (pinned source data) | Keep as a historical observation. Add a new pinned In-Region model record after a future read-only check |
| `README.md` | profile ID 1 | UI/README | Update the model and routing text, retention claim and CDN/TLS boundary |
| `.kiro/specs/sovereignty-receipt-mvp/requirements.md` | Nova, `cross-Region`, `InferenceProfileArn`, `inferenceRegion`, AT-4, U-2, U-3 | active Spec | R4, R5, R6.4, R14 and AT-4 need semantic changes (section 5). **Not changed here** |
| `.kiro/specs/sovereignty-receipt-mvp/design.md` | Nova, `cross-Region`, `inferenceRegion`, `profile_id`, AT-4, U-1, U-2, U-3, U-5 | active Spec | Design sections 6.1 (payload), 8.x (IAM, retention) and the U table. **Not changed here** |
| `.kiro/specs/sovereignty-receipt-mvp/tasks.md` | profile ID, Nova, `inferenceRegion`, AT-4, U-1, U-2, U-3, U-5 | active Spec | Tasks 1.1, 1.2, 6.x, 7.1, 7.4 and 8.x need rewording, and new migration tasks. **Not changed here** |
| `docs/evidence/inference/task-7-4-live-validation-plan.md` | Nova, `cross-Region`, `inferenceRegion` 8, U-2, U-3, U-5 | active plan | G0 and the destination checks in G2, G3 and G6 lose their subject. G1 stays. Needs a revised plan |
| `docs/evidence/inference/aws-support-question-cross-region-retention.md`, `aws-support-case-submission.md` | `cross-Region`, U-3 | active status | Mark as superseded by the architecture change after approval. The case is not read or changed |
| `docs/evidence/preflight/bedrock-profile.md`, `bedrock-retention-plan.md`, `amplify-runtime.md` | Nova, profile, U-1, U-2, U-3 | evidence (historical) | No change; it stays a dated record. A new preflight for gpt-oss-20b is needed |
| `docs/evidence/security/execution-role-policy-design.md`, `preview-runtime-policy.md`, `preview-kms-key-and-vector.md` | profile, `InferenceProfileArn`, AT-4 | evidence (historical) | No change. The preview runtime policy currently allows only the Nova profile and its destinations, so it must be replaced before any gpt-oss-20b call |
| `docs/evidence/inference/bedrock-adapter-local.md`, `pre-invocation-pipeline.md`, `docs/evidence/preview/deployment.md`, `docs/evidence/crypto/strict-schema-design.md` | profile, U-2, U-3, U-5 | evidence (historical) | No change |
| `tests/vectors/kms/preview-kms-vector-v1.json`, `preview-kms-vector-payload.template.json` | `profile_id` 7, `requested_geography` 7 | signed fixture (v1) | **Never changed.** The real KMS vector stays a v1 compatibility fixture |
| `tests/vectors/p256/local-receipts-v1.json`, `generate-local-vectors.mjs` | `profile_id`, `requested_geography` | signed fixture (v1) | Keep v1. Add v2 local vectors |
| `tests/browser/crypto-browser.mjs` | `profile_id`, `requested_geography` | test/guard | Add v2 cases. v1 cases stay |
| `tests/receipt-schema.test.mjs`, `jcs-content-hashing.test.mjs`, `kms-receipt-signer.test.mjs`, `kms-key-policy.test.mjs` | `profile_id`, `requested_geography` | test/guard | Add v2 cases. v1 cases stay |
| `tests/bedrock-inference.test.mjs`, `bedrock-inference-guards.test.mjs`, `pre-invocation-guards.test.mjs`, `pre-invocation-pipeline.test.mjs` | profile and model IDs, `profileId`, `destinationRegions`, `foundationModelId` | test/guard | Rewrite for the In-Region model and add guards that no `eu.`/`global.` profile remains |
| `tests/execution-role-policy.test.mjs` | profile, model, `InferenceProfileArn`, `profile_id` | test/guard | Rewrite for the In-Region IAM shape |
| `tests/inference-request.test.mjs` | `profileId`, `profile_id` (override cases) | test/guard | **No change required.** Overrides stay refused |
| `tests/usage-admission.test.mjs` | profile ID 1 | test/guard | Fixture value only; update with the policy |
| `tests/auth.test.mjs` | `u-1` 6 | no change required | False match: the synthetic user ID `"u-1"` |
| `migrations/*.sql` | none | database/migration | **No change required.** `canonical_payload` is `text`, and no column holds a profile, model or Region |

**Impact on PR #29 (not on `main`, not modified):** these files on `build/authenticated-receipt-persistence` hard-code the Nova profile and model through `RECEIPT_PAYLOAD_CONSTANTS` and its tests:
- `lib/server/authenticated-receipt-payload.mjs` (4 matches);
- `tests/authenticated-receipt-payload.test.mjs` (3 matches).

They change with schema v2 in a later PR. The store SQL, the orchestration, the retry bound and the signing path do not depend on the model.

## 3. Receipt schema v2 (plan)

In-Region has no inference profile. v2 states that explicitly with `profile_id: null` instead of inventing a value. The `inference` block as received:

```text
schema_version: "2.0"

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

**Validation rules (proposal, strict like v1):**
- `routing_mode` is exactly `"in-region"`.
- `source_region` is exactly `"eu-west-1"`.
- `profile_id` is exactly `null`. Any string, including one starting with `eu.`, refuses.
- `model_id` is exactly `"openai.gpt-oss-20b-1:0"`.
- `requested_geography` is exactly `"EU"`.
- `provider_request_id` must pass `isProviderRequestId`, the shared contract on PR #29.
- The `inference` object has exactly these seven own keys.

**Other v2 fields (proposal):** every other v1 field stays with the same rules:
- `receipt_id`, `issued_at`;
- `chain_scope`, `sequence`, `previous_receipt_hash`;
- `application` (`name`, `version`, `region`);
- `policy`, `usage`, `content_binding`, `signing`.

`application.region` stays, because it is the application's Region. `inference.source_region` is the inference Region the application declares. The receipt still never claims to prove where inference ran (R14.1, R15).

**Compatibility (proposal):**
- `validateReceiptEnvelopeV1` and `verifyReceipt` keep accepting v1 exactly as today. Existing receipts and the real Task 6.2 KMS vector stay verifiable and are never re-signed.
- A new validator dispatches on `schema_version` (`"1.0"` or `"2.0"`) and refuses anything else.
- New receipts are always v2 after the switch. The server never produces v1 again.
- Chains may mix versions: chaining uses `payload_hash`, `sequence` and `previous_receipt_hash`, which are identical in both versions. `verifyChainLink` must accept a v1 predecessor for a v2 receipt.
- The canonical size bound must be recomputed for v2. It shrinks, because `profile_id` is `null`.

**Database:** no migration is needed. The row stores `canonical_payload` as text, with no schema-specific column.

## 4. IAM plan (no change made)

The current template allows `bedrock:InvokeModel` on the Nova profile and on the six destination model ARNs, the latter only with `bedrock:InferenceProfileArn`. It also denies foundation models without that condition. In-Region needs the opposite shape:

| Statement (proposal) | Effect | Action | Resource / condition |
| --- | --- | --- | --- |
| `BedrockInvokeApprovedModelInRegion` | Allow | `bedrock:InvokeModel` | `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0` |
| `DenyBedrockOutsideApprovedModel` | Deny | `bedrock:InvokeModel*` | NotResource: that one ARN |
| `DenyAnyInferenceProfile` | Deny | `bedrock:InvokeModel*` | `*`, when `bedrock:InferenceProfileArn` is present (`Null: false`) |
| streaming deny | Deny | `bedrock:InvokeModelWithResponseStream` | `*` |

- Converse is authorized through `bedrock:InvokeModel`.
- The KMS, logging and Amplify statements do not change.
- The preview role, the production template and the normalized-hash procedure (R5.7) must be redone, each change with its own authorization.

## 5. Spec changes needed (proposed, not applied)

| Item | Today | Proposed |
| --- | --- | --- |
| R4.1–R4.4 | One `eu.*` profile; `GetInferenceProfile` destinations | One pinned In-Region model ID and Region. No profile is allowed. Any `eu.`, `global.` or other profile ID in configuration fails closed (503). Release requires a read-only model availability check in `eu-west-1` instead of `GetInferenceProfile` |
| R5.2–R5.5 | Profile plus destination ARNs with `InferenceProfileArn` | Exactly one foundation-model ARN in `eu-west-1`. Deny any profile, other model or Region |
| R6.4 | Nova cumulative evidence (U-2) | gpt-oss-20b: G1 effective `none`, plus either the Mantle `allowed_modes` read or the cumulative evidence (D3) |
| R14.1 | "exact `eu.*` inference profile" | The routing mode `in-region`, the source Region and the model ID; `profile_id: null` |
| R14.2 | CloudTrail `inferenceRegion` against destinations | CloudTrail `requestID` correlation in `eu-west-1`. `inferenceRegion` is not expected; if present it must be `eu-west-1` (to be confirmed live) |
| AT-4 | Global/non-EU profile override and direct call denied | Model, profile or Region override → 403. A direct call by the runtime identity to any other model, any profile or any other Region → access denied |
| U-1 | `eu.*` profile availability | gpt-oss-20b In-Region availability in `eu-west-1` |
| U-2 | Nova `none` compatibility | gpt-oss-20b `none` compatibility (D3) |
| U-3 | Cross-Region retention scope | **No subject under In-Region.** Propose closing it as not applicable on approval of the architecture change. The Support case stays open and unread |
| U-5 | CloudTrail ID correlation and latency | Unchanged in intent, for the new model |
| U-6 | Amplify Bedrock integration permits the profile | Re-check that the Amplify Bedrock integration can name a foundation model without a profile |

## 6. Future gates and authorizations (none granted here)

1. Product Owner approval of this plan and of decisions D1–D8.
2. A Spec change PR for R4, R5, R6.4, R14, AT-4 and the U table.
3. Code PRs, local and mocked only:
   - the policy and adapter;
   - receipt schema v2 with v1 compatibility, new vectors and verifier updates;
   - the IAM generator and template;
   - rebasing PR #29 onto v2.
4. **Read-only AWS (separate authorization):**
   - model availability of `openai.gpt-oss-20b-1:0` in `eu-west-1`;
   - G1 (default project and account mode);
   - G2 (invocation logging, now only in `eu-west-1`).
5. **Bedrock API key (separate authorization), only if D3 chooses it:** one Mantle `GET /v1/models/openai.gpt-oss-20b` read for `allowed_modes`, then delete the key.
6. **AWS writes (each separately authorized):**
   - the preview runtime role policy update;
   - the Amplify Bedrock integration change;
   - any account retention change (account-wide, needs a blast-radius review).
7. **Live (separately authorized):**
   - one real Converse call under effective `none`;
   - the AT-4 IAM denial;
   - U-5 CloudTrail correlation;
   - latency.

## 7. Decisions for the Product Owner

- **D1. Schema v2 shape and policy ID.** Approve the received `inference` block and the compatibility rules in section 3. Choose whether `policy.id` stays `eu-only-v1` or becomes a new ID (for example `eu-in-region-v1`), since the old ID's meaning included profile routing.
- **D2. G0 and the Support case.** On approval, mark G0 and U-3 as superseded by the architecture change, without reading or closing the case.
- **D3. How U-2 closes for gpt-oss-20b.** Two options:
  - **(a)** one Mantle `allowed_modes` read with a short-lived API key. The doc does not state that this value governs `bedrock-runtime`; the two endpoints keep separate settings, but `allowed_modes` is described as a property of the model.
  - **(b)** the existing cumulative evidence: G1 effective `none`, a successful real call under `none`, and the documented blocking rule.

  Option (a) adds a credential type to the project; option (b) adds none.
- **D4. Reasoning output.** Reasoning is on by default and the card documents no off switch. The Converse response shape for reasoning is not documented on the pages read. The current adapter refuses any non-text content block, so a reasoning block would make every response `invalid_response`. Options:
  - accept and discard `reasoningContent` blocks: never returned, bound, stored or logged; the answer is the text blocks only;
  - also set reasoning effort `low` through `additionalModelRequestFields`, so less of the 512-token cap goes to reasoning.

  Both need a live shape check.
- **D5. Output cap.** With reasoning on, 512 output tokens may often end in `max_tokens` with a short or empty answer. Keep 512 (the approved cap) and accept `max_tokens`, or revisit the cap after a measured run.
- **D6. Abuse-detection wording.** Disclose exactly what the docs say: gpt-oss-20b is excluded from the OpenAI classifier-flagged 30-day retention, and the CSAM exception and AWS Service Terms apply. Make no claim based on the card's "Abuse detection — No" line, whose meaning the card does not define.
- **D7. Lifecycle risk.** The "EOL no sooner than Aug 05, 2026" date has passed. Accept that an EOL announcement could start a legacy period of at least 6 months during or after the competition, and record a monitoring step.
- **D8. PR #29.** Merge PR #29 first and then migrate the payload constants to v2, or rebase it onto the v2 schema before merging.
