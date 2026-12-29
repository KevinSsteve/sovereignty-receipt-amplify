# European Bedrock profile preflight

- **Reviewed:** 2026-12-29T19:18:11Z
- **Source Region:** `eu-west-1`
- **Method:** Read-only Bedrock control-plane and public Pricing API calls. No model was invoked, configured, or subscribed.

## Recommendation

| Field | Recommendation |
|---|---|
| System inference profile ID | `eu.amazon.nova-2-lite-v1:0` |
| Foundation model ID | `amazon.nova-2-lite-v1:0` |
| Profile status | `ACTIVE` |
| Provider/model | Amazon Nova 2 Lite |
| Invocation API | Bedrock Runtime `Invoke` or `Converse` through the system profile |
| Source Region | `eu-west-1` |
| Destination Regions | `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1`, `eu-west-3` |

Every destination returned by `GetInferenceProfile` is an EU Region. The global profile was not selected.

## Why Nova 2 Lite

Nova 2 Lite is the best current MVP balance of quality, recency, capability, and bounded cost:

- The [official model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html) describes it as a cost-efficient model for automation, document processing, and customer-support workloads. It supports text input/output, optional reasoning, a 1M-token context window, Bedrock Runtime, Invoke, and Converse.
- The model is active and newer than Nova Micro and Nova Lite. The MVP needs only text, but stronger answer quality is more useful for the public demonstration than selecting the absolute cheapest legacy option.
- The public AWS Pricing API returned standard EU (Ireland) dimensions of USD 0.000374 per 1K input tokens and USD 0.003157 per 1K output tokens. Pricing can change and must be refreshed before submission.
- The model supports the Standard service tier. AWS describes it as cost-efficient; actual end-to-end latency under the MVP's Bedrock → KMS → database path remains U-7 and requires preview measurement.
- The Bedrock control plane does not expose the model's `allowed_modes`. Retention-mode compatibility therefore remains U-2 and is not a reason to make a provider-level retention claim now.

### Candidate comparison

| Candidate | Official positioning | Standard EU price per 1K input/output tokens | Destination set | Decision |
|---|---|---:|---|---|
| `eu.amazon.nova-micro-v1:0` | Fastest, text-only, optimized for speed and low cost | $0.000040 / $0.000160 | Four EU Regions | Cheapest and likely lowest latency, but older and less capable. Retain as fallback candidate only after a Spec decision. |
| `eu.amazon.nova-lite-v1:0` | Low-cost multimodal model | $0.000069 / $0.000276 | Four EU Regions | Lower cost, but older than Nova 2 Lite. |
| `eu.amazon.nova-2-lite-v1:0` | Cost-efficient multimodal model with optional reasoning | $0.000374 / $0.003157 | Six EU Regions | Recommended for quality/recency while remaining inexpensive under the 100-attempt daily cap. |
| `eu.anthropic.claude-haiku-4-5-20251001-v1:0` | Fast Anthropic profile candidate | Not queried in this preflight | Six EU Regions | Not recommended until model-specific retention modes and cost are established. |

The price comparison uses public Pricing API values for `eu-west-1`; it is evidence, not a price guarantee. No paid inference was performed, so latency and response quality were not benchmarked.

## Active `eu.*` system profiles available from `eu-west-1`

All 21 active EU-prefixed system profiles were inspected with `GetInferenceProfile`. None returned a non-EU destination.

Destination-set labels:

- **EU-4:** `eu-central-1`, `eu-north-1`, `eu-west-1`, `eu-west-3`
- **EU-6:** `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1`, `eu-west-3`

| Profile ID | Destination set | MVP suitability |
|---|---|---|
| `eu.amazon.nova-micro-v1:0` | EU-4 | Text generation candidate |
| `eu.amazon.nova-lite-v1:0` | EU-4 | Text generation candidate |
| `eu.mistral.pixtral-large-2502-v1:0` | EU-4 | Text/vision candidate |
| `eu.amazon.nova-pro-v1:0` | EU-4 | Higher-cost text generation candidate |
| `eu.twelvelabs.pegasus-1-2-v1:0` | EU-6 | Video-specific; reject for MVP |
| `eu.cohere.embed-v4:0` | EU-6 | Embedding-only; reject for MVP |
| `eu.twelvelabs.marengo-embed-3-0-v1:0` | EU-6 | Embedding-specific; reject for MVP |
| `eu.amazon.nova-2-lite-v1:0` | EU-6 | **Recommended** |
| `eu.anthropic.claude-opus-4-6-v1` | EU-6 | Unnecessary cost/capability for MVP |
| `eu.anthropic.claude-sonnet-4-6` | EU-6 | Candidate, retention/cost not established |
| `eu.anthropic.claude-opus-4-7` | EU-6 | Unnecessary cost/capability for MVP |
| `eu.anthropic.claude-opus-4-8` | EU-6 | Unnecessary cost/capability for MVP |
| `eu.anthropic.claude-sonnet-5` | EU-6 | Candidate, retention/cost not established |
| `eu.anthropic.claude-opus-5` | EU-6 | Unnecessary cost/capability for MVP |
| `eu.anthropic.claude-haiku-4-5-20251001-v1:0` | EU-6 | Candidate, retention/cost not established |
| `eu.anthropic.claude-sonnet-5-5` | EU-6 | Candidate, retention/cost not established |
| `eu.anthropic.claude-haiku-5-5` | EU-6 | Candidate, retention/cost not established |
| `eu.anthropic.claude-opus-5-5` | EU-6 | Unnecessary cost/capability for MVP |
| `eu.anthropic.claude-sonnet-4-5-20250929-v1:0` | EU-6 | Candidate, retention/cost not established |
| `eu.anthropic.claude-opus-4-5-20251101-v1:0` | EU-6 | Unnecessary cost/capability for MVP |
| `eu.anthropic.claude-fable-5-2` | EU-6 | Reject: current AWS retention documentation identifies Fable 5.2 as requiring review modes unless separately approved for ZDR |

## Task and assumption status

- **Task 1.1:** validation satisfied. The exact recommended profile/model and complete EU-only destination set are recorded.
- **U-1:** closed as of this evidence date. It must be refreshed if implementation occurs after AWS changes the active profile catalogue.
- **U-2/U-3:** not closed by this profile inspection. See `bedrock-retention-plan.md`.
- **U-7:** open. No model invocation or latency measurement was permitted in preflight.

## AWS commands executed

Every command below is read-only. Output was restricted to non-secret fields. `list-inference-profiles` was executed twice: first for direct review and again to feed the complete destination audit.

```text
aws --version
aws bedrock list-inference-profiles --region eu-west-1 --type-equals SYSTEM_DEFINED --max-results 1000 --query "inferenceProfileSummaries[?status=='ACTIVE' && starts_with(inferenceProfileId, 'eu.')].[inferenceProfileId,inferenceProfileName,status]" --output json
aws bedrock list-inference-profiles --region eu-west-1 --type-equals SYSTEM_DEFINED --max-results 1000 --query "inferenceProfileSummaries[?status=='ACTIVE' && starts_with(inferenceProfileId, 'eu.')].[inferenceProfileId,inferenceProfileName,status]" --output json
```

`GetInferenceProfile` was executed once for each of the 21 profile IDs in the table, using this exact read-only shape:

```text
aws bedrock get-inference-profile --region eu-west-1 --inference-profile-identifier <PROFILE_ID> --query '{profileId:inferenceProfileId,profileName:inferenceProfileName,status:status,models:models[].modelArn}' --output json
```

The `<PROFILE_ID>` values were, in execution order:

```text
eu.amazon.nova-micro-v1:0
eu.amazon.nova-lite-v1:0
eu.mistral.pixtral-large-2502-v1:0
eu.amazon.nova-pro-v1:0
eu.twelvelabs.pegasus-1-2-v1:0
eu.cohere.embed-v4:0
eu.twelvelabs.marengo-embed-3-0-v1:0
eu.amazon.nova-2-lite-v1:0
eu.anthropic.claude-opus-4-6-v1
eu.anthropic.claude-sonnet-4-6
eu.anthropic.claude-opus-4-7
eu.anthropic.claude-opus-4-8
eu.anthropic.claude-sonnet-5
eu.anthropic.claude-opus-5
eu.anthropic.claude-haiku-4-5-20251001-v1:0
eu.anthropic.claude-sonnet-5-5
eu.anthropic.claude-haiku-5-5
eu.anthropic.claude-opus-5-5
eu.anthropic.claude-sonnet-4-5-20250929-v1:0
eu.anthropic.claude-opus-4-5-20251101-v1:0
eu.anthropic.claude-fable-5-2
```

Additional read-only commands:

```text
aws bedrock get-inference-profile --region eu-west-1 --inference-profile-identifier eu.amazon.nova-2-lite-v1:0 --query '{profileId:inferenceProfileId,profileName:inferenceProfileName,status:status,models:models[].modelArn}' --output json
aws bedrock get-foundation-model --region eu-west-1 --model-identifier amazon.nova-2-lite-v1:0 --query '{modelId:modelDetails.modelId,modelName:modelDetails.modelName,providerName:modelDetails.providerName,inputModalities:modelDetails.inputModalities,outputModalities:modelDetails.outputModalities,responseStreamingSupported:modelDetails.responseStreamingSupported,inferenceTypesSupported:modelDetails.inferenceTypesSupported}' --output json
aws pricing describe-services --region us-east-1 --service-code AmazonBedrock --query 'Services[0].AttributeNames' --output json
aws pricing get-attribute-values --region us-east-1 --service-code AmazonBedrock --attribute-name model --max-results 100 --query "AttributeValues[?contains(Value, 'Nova 2')].Value" --output json
aws pricing get-products --region us-east-1 --service-code AmazonBedrock --filters Type=TERM_MATCH,Field=model,Value='Nova 2.0 Lite' Type=TERM_MATCH,Field=regionCode,Value=eu-west-1 --max-results 100 --output json
aws pricing get-attribute-values --region us-east-1 --service-code AmazonBedrock --attribute-name model --max-results 100 --query "AttributeValues[?contains(Value, 'Nova') || contains(Value, 'Haiku')].Value" --output json
aws pricing get-products --region us-east-1 --service-code AmazonBedrock --filters Type=TERM_MATCH,Field=model,Value='Nova Micro' Type=TERM_MATCH,Field=regionCode,Value=eu-west-1 --max-results 100 --output json
aws pricing get-products --region us-east-1 --service-code AmazonBedrock --filters Type=TERM_MATCH,Field=model,Value='Nova Lite' Type=TERM_MATCH,Field=regionCode,Value=eu-west-1 --max-results 100 --output json
```

The Pricing API responses were locally reduced to model, inference type, usage type, unit, and USD price. No identity or account field was retained.

External AWS documentation is paraphrased; source links are provided inline.