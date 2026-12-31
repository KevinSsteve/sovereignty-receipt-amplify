# gpt-oss-20b In-Region migration: M3 evidence (M3-R and M3-C)

- **Date:** 2026-12-31.
- **Plan:** `docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md`. Earlier gates: `docs/evidence/inference/in-region-gpt-oss-m1-m2-preflight.md`.

## Status

| Gate | Status |
| --- | --- |
| M0, M1, M2 | passed |
| M3-R | **passed** |
| M3-C | **passed** |
| **M3** | **passed** (M3-R, then M3-C) |
| M4, M5 | not started |

- **G0** stays `awaiting response` for the current Nova architecture (plan D2).
- **No application route was used.** The current runtime, IAM and Amplify integration are unchanged and still use the Nova profile.
- **Authorization scope:** the M3-C call was authorized under Task 7.M / M3-C. It did not execute Task 7.4, did not use the Nova path, and did not change the status of G0.

## M3-R: effective retention `none`

Each step was separately authorized by the Product Owner. The account was confirmed dedicated for Bedrock Runtime in `eu-west-1` (M1).

1. **Pre-write readback:**
   - the default project was `id` `default`, `status` `active`, `dataRetention.mode` `inherit`;
   - the account mode was `inherit`, with `updatedAt: null`.

   The precondition was met.
2. **Write:** exactly **one** `PutAccountDataRetention` call with mode `none` in `eu-west-1`.
   - The CLI ran with `AWS_MAX_ATTEMPTS=1`, so it could not retry automatically. There was **zero retry**.
   - The write response reported mode `none`.
3. **First readback**, about 3 seconds later:
   - the default project was `default` / `active` / `inherit`;
   - the account mode was `none`, with `updatedAt` on 2026-12-31.
4. **Effective mode:** by project → account → model default, the default project now resolves to an effective mode of **`none`**.
5. **Rollback:** not executed, because the gate passed on the first readback.

- **Scope:** the change is account-wide for Bedrock Runtime in `eu-west-1`. It applies to every workload that inherits the account mode, and models that require retention may now be refused. This blast radius was approved before the write.
- **Order:** no model invocation happened before the readback confirmed `none`.

## M3-C preconditions

All four were read again immediately before the call, and **all passed**.

| Check | Value |
| --- | --- |
| Default project | `default` / `active` / `inherit` |
| Account mode | `none` |
| Invocation logging | `loggingConfig` absent |
| Model | `openai.gpt-oss-20b-1:0`, lifecycle `ACTIVE`, inference type `ON_DEMAND`, `TEXT` input and output |

## M3-C request

| Item | Value |
| --- | --- |
| Calls | exactly **one** |
| API / endpoint | `Converse` / `bedrock-runtime` |
| Region | `eu-west-1` |
| Model | the direct model `openai.gpt-oss-20b-1:0`; no inference profile |
| Streaming | none |
| `inferenceConfig` | `maxTokens: 512`, `temperature: 0` |
| Client | `maxAttempts: 1`, 45-second `AbortController` timeout |
| Omitted | system prompt, tools, guardrail, fallback, retry, `projectIdentifier`, `additionalModelRequestFields`, request metadata, performance configuration and service tier |
| Prompt | a fixed synthetic prompt asking for one short confirmation sentence, with no personal, confidential, account, credential or user data. The full text is not reproduced here |

## M3-C response metadata (sample `m3c-sample-1`)

| Field | Value |
| --- | --- |
| Role | `assistant` |
| Content blocks | 2, in this order: 1. `reasoningContent`, 2. `text` |
| `reasoningContent` | present (1 block). Its value was never read, shown, hashed or saved |
| Text block | 40 UTF-8 bytes, not empty, valid Unicode scalars. Content omitted |
| Unknown blocks | 0 |
| Stop reason | `end_turn` |
| Tokens | 92 input, 85 output |
| Latency | 917 ms client elapsed; 680 ms reported by the service |
| Response compatibility | **pass** |

The call succeeded with `temperature: 0` and `maxTokens: 512`, so both were accepted.

**Not recorded:** the provider request ID, the prompt, the answer, the reasoning, any hash of content, and the raw SDK response.

## CloudTrail correlation (sample `m3c-sample-1`)

- **Polling:** Event History `lookup-events` in `eu-west-1` for `Converse`. One fixed window was used for every poll: from 2 minutes before to 2 minutes after the invocation start. Polls ran every 15 seconds, with at most 40 allowed.
- **Found** on poll 9 of 40.
- **`eventTime`:** the same second as the call.
- **`firstVisibleAfterMs`:** 142,454 ms. This is an observed upper bound with 15-second resolution, not a measured delivery latency.
- **Matches (all true):**
  - the provider request ID equals the CloudTrail `requestID` (compared in memory only);
  - `eventSource` is `bedrock.amazonaws.com`;
  - `eventName` is `Converse`;
  - `awsRegion` is `eu-west-1`;
  - `eventType` is `AwsApiCall`;
  - `managementEvent` is true;
  - the model ID is exactly `openai.gpt-oss-20b-1:0`;
  - no inference profile was used.
- **`additionalEventData.inferenceRegion`:** absent. The In-Region claim does not rely on it.
- **U-5 correlation for this direct call: pass.** The final application-level U-5 stays pending until M5, when the call is made by the application's runtime identity.

**Not recorded:** the request ID, the event ID, any identity, the source IP, any ARN, and the raw event.

## Cost

92 input tokens and 85 output tokens, at the M2 prices (USD 0.08 per 1M input tokens and USD 0.35 per 1M output tokens):
- input: 92 × 0.08 / 1M ≈ USD 0.0000074;
- output: 85 × 0.35 / 1M ≈ USD 0.0000298.

The total is about **USD 0.00004**, below the authorized limit of USD 0.001.

## Cleanup and activity

- **Calls:** one model invocation, 4 precondition reads and 9 CloudTrail polls.
- **Not done:** zero retry, zero streaming, and no other model or Region.
- **Cleanup:**
  - the timer was cleared and the client destroyed;
  - the temporary script (mode 0700, outside the repository) was removed;
  - no AWS output was written to disk;
  - the working tree stayed clean.
- **No other activity:**
  - no IAM, Amplify, integration, variable or secret change;
  - no deployment, no database access, no API key, no project;
  - the AWS Support case was not read;
  - no retention write other than the single authorized M3-R write.
