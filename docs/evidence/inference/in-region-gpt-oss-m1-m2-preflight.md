# gpt-oss-20b In-Region migration: M1 and M2 preflight evidence

- **Date:** 2026-12-31.
- **Plan:** `docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md` (gates M0–M5). Inventory: `docs/evidence/inference/in-region-gpt-oss-impact-inventory.md`.
- **Later change:** in M3-R the account mode changed from `inherit` to `none`. See `docs/evidence/inference/in-region-gpt-oss-m3-evidence.md`. The M2 state recorded below stays correct for the date it was read.

## Status

| Gate | Status | Basis |
| --- | --- | --- |
| M0 | **passed** | The plan was merged in PR #30 |
| M1 | **passed** | The Product Owner confirmed that the account is dedicated and accepted the blast radius (scope below) |
| M2 | **passed** | The sanitized read-only AWS inventory and one Pricing query (below) |
| M3-R | **not started**; blocked | The account mode is `inherit`. The write needed for `none` is not authorized |
| M3-C | **not started** | Requires M3-R |

- **Current account mode:** `inherit` in `eu-west-1`.
- **No AWS write was authorized or executed** in M1 or M2.
- **G0** stays `awaiting response` for the current Nova architecture (plan D2).

## Model

Read with `bedrock get-foundation-model`, with the output reduced to the fields below.

| Field | Value |
| --- | --- |
| Model ID | `openai.gpt-oss-20b-1:0` |
| Model name | `gpt-oss-20b` |
| Provider | `OpenAI` |
| Region | `eu-west-1` |
| Lifecycle | `ACTIVE` |
| Inference types | `ON_DEMAND` |
| Input / output | `TEXT` / `TEXT` |
| Response streaming | supported by the model, but **prohibited by the MVP** (non-streaming only) |

## Projects and retention

| Item | Value |
| --- | --- |
| Default project | `id` `default`, `status` `active`, `dataRetention.mode` `inherit` |
| Named projects | 0 active, from `list-projects` with full pagination |
| Archived projects | 0, from `list-projects --status-filter archived` |
| Retention modes observed on projects | `inherit` only |
| Account mode (`get-account-data-retention`) | `inherit`, `updatedAt: null` (never configured) |

- **M3-R needs a future write.** The effective mode is not yet `none`. M3-R needs a separately authorized `PutAccountDataRetention none` in `eu-west-1`, followed by the readback defined in the plan.
- **No invocation before `none`:** no model invocation may happen before effective `none` is proven by that readback.

## Invocation logging

- `loggingConfig` is absent (`null`), and every delivery flag (text, image, embedding, video, audio) is `null`.
- Model invocation logging is therefore considered **disabled** in `eu-west-1`.

## Quotas

These are the quotas for this model, filtered from the 788 Bedrock quotas returned:

| Quota | Value | Adjustable |
| --- | --- | --- |
| On-demand model inference requests per minute for OpenAI GPT OSS 20B | 100 | no |
| On-demand model inference tokens per minute for OpenAI GPT OSS 20B | 100,000,000 | no |

Batch inference quotas for the model were also observed. They are outside the MVP, which uses no batch inference. No quota increase was requested.

## Amplify integration

- **Count:** there is one integration, and it is Bedrock. Its public name is `sovereignty-receipt-bedrock-preview`, in Region `eu-west-1`.
- **Current target:** still the system inference profile `eu.amazon.nova-2-lite-v1:0`.
- **No others:** there are 0 other Bedrock integrations.
- **Direct-model support:** the local CLI help for `amplifygen3 integration connect bedrock` was read without sending any request. Its `--arn` option accepts a foundation-model ARN of the form `arn:aws:bedrock:REGION::foundation-model/MODEL_ID`, for a model available on demand in that Region.
- **No change yet:** the real integration changes only in M5, with its own authorization.

## CloudTrail inventory

- **Window:** 2026-10-02 to 2026-12-31.
- **Scope:** Region `eu-west-1`, management Event History, read with `lookup-events`. The events were parsed in memory and never shown or stored.

| Operation | Events | Successful | AccessDenied |
| --- | --- | --- | --- |
| `Converse` | 4 | 1 | 3 |
| `ConverseStream` | 1 | 0 | 1 |
| `InvokeModel` | 0 | 0 | 0 |
| `InvokeModelWithResponseStream` | 0 | 0 | 0 |

- **Day:** all five events were on 2026-12-30.
- **Identity:** all five were made by the public Sovereignty Receipt role `sovereignty-receipt-preview-execution`. There were 0 other identities.
- **Projects:** there were 0 events with a named project; all five used the default project.
- **Targets:**
  - the successful call targeted the approved Nova profile `eu.amazon.nova-2-lite-v1:0`;
  - the denied calls record no model field.
- **Matches the record:** the events match the documented Task 6.3 runtime-policy test (`docs/evidence/security/preview-runtime-policy.md`). That test made one allowed call with the approved profile, three Converse denials (global, other-EU, non-EU) and one streaming denial.
- **`other_workload_observed: false`.**

**Limitation:** Event History covers 90 days, management events only, and was read only in `eu-west-1`. It does not prove that no earlier activity happened, and says nothing about future use.

## M1 classification

- **From candidate to confirmed:** the inventory classification `candidate_dedicated` became `dedicated_for_M1` after the Product Owner's human confirmation.
- **Scope:** the confirmation covers **Amazon Bedrock Runtime in `eu-west-1`** only. Other AWS services are not covered by this classification.
- **Blast radius accepted:** an account-level `none` affects every Bedrock Runtime workload in that Region that inherits the account mode.
- **Reopening:** any future evidence of another workload reopens M1.

## Pricing

| Field | Value |
| --- | --- |
| Source | AWS Pricing `GetProducts`, one query, API endpoint `us-east-1` |
| Product Region | `eu-west-1` / `EU (Ireland)` |
| Model / provider | `gpt-oss-20b` / `OpenAI` |
| Feature | Standard On-demand Inference |
| Input | USD 0.00008 per 1K tokens = **USD 0.08 per 1M tokens** |
| Output | USD 0.00035 per 1K tokens = **USD 0.35 per 1M tokens** |
| Unit | `1K tokens` |
| Effective date | 2026-12-01 |
| Products returned | 6, with no further page |
| Discarded | 4 (Priority, Flex or Batch) |
| Accepted | exactly one Standard input price and one Standard output price |

- **One query:** no second query was made.
- **Omitted:** no SKU, offer term code or rate code is recorded.

## Bounded cost of a future M3-C call (estimate)

This is an estimate only; no call was made, and it authorizes nothing.

With the prompt bounded at 4,000 UTF-8 bytes and the output at 512 tokens, use the conservative bound of 4,000 input tokens:
- input: 4,000 × USD 0.08 / 1M = USD 0.00032;
- output: 512 × USD 0.35 / 1M ≈ USD 0.00018.

The total is about USD 0.0005, **less than USD 0.001** for one call.

## Privacy

None of the following was shown or recorded:
- an account ID or any ARN;
- a named project ID or name;
- an identity, request ID, event ID or source IP;
- a raw CloudTrail event or raw Pricing `PriceList`;
- credentials.

Every AWS response was reduced in memory by inline scripts. No temporary script file was created, and no AWS output was written to disk.

## Activity

- **Reads only:** M2 made only the authorized reads (model, projects, account retention, invocation logging, quotas, Amplify integrations, CloudTrail Event History in `eu-west-1`) and one Pricing `GetProducts` query.
- **Nothing else:** zero writes, zero model invocations, zero deployments and zero database operations. No API key was created.
- **Support:** the AWS Support case was not read.
