# Task 7.4 live-validation plan (retention, logging, profile, CloudTrail)

- **Date:** 2026-12-30.
- **Status:** **plan only.** No AWS command was executed for this document, not even a read-only one. No deployment, Bedrock invocation, KMS or CloudTrail call, database operation, or IAM, Amplify, variable, secret or data-retention change happened.
- **Task 7.4 stays open.** U-2, U-3 and U-5 are open. U-7 belongs to Task 8.3.
- **Sources:** current official AWS documentation (linked below) and this repository only.

## Documented facts (official AWS documentation)

| # | Fact | Source |
| --- | --- | --- |
| F1 | Nova 2 Lite supports the `bedrock-runtime` endpoint and **not** the `bedrock-mantle` endpoint. It supports the Converse and Invoke APIs | [Nova 2 Lite model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html) |
| F2 | Data retention is enforced for the InvokeModel and Converse APIs on `bedrock-runtime`. It is configured per Region, at account or project level. The two endpoints keep separate settings | [Data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| F3 | For `bedrock-runtime`, the control plane exposes the account mode (`GetAccountDataRetention`) and a project's mode (`GetProject`). The documentation states that **the control plane doesn't expose a per-model retention signal**. Per-model `allowed_modes` is shown only on the `bedrock-mantle` models interface, which Nova 2 Lite does not support (F1) | [Data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html), [GetAccountDataRetention](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_GetAccountDataRetention.html) |
| F4 | `GetAccountDataRetention` returns `mode` (`default \| none \| aws_review \| provider_data_share \| inherit`) and `updatedAt` | [GetAccountDataRetention](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_GetAccountDataRetention.html) |
| F5 | Effective mode = the first non-`inherit` value of project → account → model default. A Region that was never configured stays at `inherit` and falls back to each model's default | [Data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| F6 | Each account has a default project in each Region. A request that names no project runs in the default project. A project uses the account's mode until one is set on it. For Converse, the project is named only by `projectIdentifier` in the request body; Converse ignores the `X-Amzn-Bedrock-ProjectIdentifier` header | [Projects](https://docs.aws.amazon.com/bedrock/latest/userguide/projects.html) |
| F7 | When the account or project mode in a Region is `none` and a model that requires retention is invoked, Bedrock blocks the request and returns an error. On `bedrock-runtime` this is a `ValidationException` | [Data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| F8 | Under `none`, Bedrock does not write inputs or outputs to durable storage or share them with the provider, except as the AWS Service Terms describe for content that automated systems flag as potential CSAM | [Data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| F9 | CloudTrail logs every cross-Region inference request in the source Region. `additionalEventData.inferenceRegion` identifies where the request was processed | [Cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html) |
| F10 | Project operations on `bedrock-runtime` are in preview and need AWS CLI 2.42.0 or later | [Projects](https://docs.aws.amazon.com/bedrock/latest/userguide/projects.html) |

**Repository facts:**
- **R1:** the adapter sends no `projectIdentifier`. The Converse input is exactly `{ modelId, messages, inferenceConfig }`, and the test "one ConverseCommand with the exact profile…" in `tests/bedrock-inference.test.mjs` asserts it with `deepEqual`. So under F6, Task 7.4 invocations run in the **default project** of `eu-west-1`.
- **R2:** the approved profile `eu.amazon.nova-2-lite-v1:0` and its six destination Regions are pinned in `infra/iam/bedrock-profile.json`.
- **R3:** the last recorded `GetAccountDataRetention` in `eu-west-1` (preflight, 2026-12-29, `docs/evidence/preflight/bedrock-retention-plan.md`) returned `mode: "inherit"`. It is a dated observation, not current state. If it is still `inherit`, G1 stops (see below).

## Evidence not yet collected

- The current account retention mode in `eu-west-1` (G1).
- The current model-invocation logging configuration in `eu-west-1` and the six destination Regions (G2).
- A current `GetInferenceProfile` readback (G3).
- A real invocation result under `none` (G5).
- The CloudTrail `Converse` event with `inferenceRegion` for that request (G6).
- Authoritative cross-Region retention behavior (G0). Nothing exists yet.

## Prohibited inferences

The following never establish U-2 or U-3:
- The `eu.` prefix, the profile's destination list, or the model ID.
- A successful invocation **by itself**.
- CloudTrail `inferenceRegion`.
- Reading the retention settings in each of the six destination Regions.
- `inherit` being treated as equivalent to `none`.
- A claim that Nova 2 Lite "advertises `allowed_modes`". No such signal exists for it on `bedrock-runtime` (F1, F3).

## U-2: accepted cumulative evidence (Nova 2 Lite)

U-2 closes only when **all six** of these hold together:

1. **(a) Default project:** the adapter sends no `projectIdentifier`, so it uses the default project (R1, F6).
2. **(b) Read the mode:** G1 reads the account retention mode of `eu-west-1`.
3. **(c) Exactly `none`:** the effective mode for the default project is exactly `none`. The default project carries no own mode, so the account mode applies (F5, F6).
4. **(d) Runtime-only model:** Nova 2 Lite is runtime-only, and the endpoint offers no per-model `allowed_modes` signal (F1, F3).
5. **(e) Real invocation:** G5 completes a real, successful invocation under `none`.
6. **(f) Blocking rule:** a model incompatible with `none` would have been blocked (F7). Item (e) is therefore meaningful only together with (c).

**Not used:** no Bedrock project, no `projectIdentifier` and no new permission. That would be an architecture change outside the MVP.

## U-3: why it stays blocked

The current documentation confirms the EU profile's geographic routing (F9, R2) and the CloudTrail `inferenceRegion` field. It does **not** state:
1. whether the account/default-project mode configured in `eu-west-1` governs processing in **every** destination Region of the profile;
2. whether account or project retention settings in the **destination** Regions are consulted;
3. whether the same `none` guarantee applies throughout the cross-Region processing.

U-3 closes only with explicit official documentation, or an AWS Support answer, that addresses exactly `bedrock-runtime` + `Converse` + a system-defined EU inference profile. The prepared question is `docs/evidence/inference/aws-support-question-cross-region-retention.md`, which has not been sent.

**While U-3 is open:**
- Task 7.4 stays open.
- There is no provider-level zero-retention claim. The only approved claim is "the application does not persist prompts or responses".
- **No Task 7.4 live invocation may happen, even with a synthetic prompt.**

## Gates

Every gate needs explicit Product Owner authorization before it is executed. A gate is never started before the previous one passes.

| Gate | What | Pass condition | Stop condition |
| --- | --- | --- | --- |
| **G0** U-3 authoritative evidence | Official documentation, or an AWS Support answer, covering `bedrock-runtime` + `Converse` + the system-defined EU profile | Explicit answer to all three U-3 questions, with a public reference or a Support case reference | Missing, partial or ambiguous answer → **no deployment and no invocation** |
| **G1** Read-only retention inspection | `aws bedrock get-account-data-retention --region eu-west-1` (default-project and account resolution, F5/F6) | `mode` is exactly `none` | Any other value, including `inherit` (R3) → stop. **Never** run `put-account-data-retention`: any account-wide change needs a blast-radius analysis and its own separate authorization |
| **G2** Invocation logging | `aws bedrock get-model-invocation-logging-configuration` in `eu-west-1` and each of `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-3` | No configuration can capture text, input or output | Any configuration that could capture content → stop. Never delete or change it automatically |
| **G3** Profile revalidation | `aws bedrock get-inference-profile --region eu-west-1 --inference-profile-identifier eu.amazon.nova-2-lite-v1:0` | Exactly the profile and the six approved destination Regions (R2) | Any difference → stop |
| **G4** Temporary harness | Code on a temporary branch, never merged (see below) | Review approved; local tests and guards pass | Any requirement below missing → stop |
| **G5** Bounded live run | Only after new explicit authorization | At most **1 cold + 5 warm** invocations, sequential, no burst; the response fields recorded | Any unexpected error or category → stop, with no retry |
| **G6** CloudTrail (U-5) | Event History `lookup-events` in `eu-west-1`, with **no trail created** | Exact `requestID` match, with `eventSource`, `eventName`, source Region and `additionalEventData.inferenceRegion` all present and the destination in the approved list | Not found within the bounded polling window, or a destination outside the list → U-5 stays open |
| **G7** Cleanup | Variables, redeploy, PR, deployment IDs | Diagnostic route 404, PR closed unmerged, deployments retired, production untouched | Any check fails → interruption procedure |

**G4 harness requirements:**
- a temporary branch that is never merged; preview only;
- the token only in a request header, never in the path or query string;
- an absolute expiry of at most two hours;
- one request performs at most one invocation;
- a synthetic, fixed prompt defined on the server, with no caller content;
- `Cache-Control: no-store`;
- never returns the prompt or the answer, and never returns a raw SDK response;
- the provider request ID appears only in the authorized response, never in the logger, database, cache or any storage;
- no fallback, retry, streaming, KMS or receipt.

The allowlisted response contains only:
- the application request ID;
- the provider request ID;
- the invocation-start UTC timestamp;
- `durationMs`, `inputTokens` and `outputTokens`;
- `stopReason` on success, or the fixed category on failure.

**G5 accounting:**
- Record preliminary admission + Bedrock latency. This does not close U-7.
- Each of the six runs is one authenticated-style admission against the deployment-day cap of 100, so it counts toward that day's budget.
- Never call production.

**G6 procedure:**
- **Search:** filter on `EventName=Converse` in a bounded time window around the returned invocation-start timestamp. Then filter the event's inner JSON for the exact `requestID` returned by the harness.
- **Polling:** bounded and read-only, such as a few attempts over a limited period, because event delivery has latency.
- **Permissions:** the operator's identity runs the queries. **No CloudTrail permission is added to the runtime role.**
- **Before recording:** confirm the sanitized event contains no prompt and no answer.

## Commands planned but not executed

All of these are **read-only**. None was run for this document.

```text
# G1
aws bedrock get-account-data-retention --region eu-west-1
# G2 (one per Region)
aws bedrock get-model-invocation-logging-configuration --region eu-west-1
aws bedrock get-model-invocation-logging-configuration --region eu-central-1
aws bedrock get-model-invocation-logging-configuration --region eu-north-1
aws bedrock get-model-invocation-logging-configuration --region eu-south-1
aws bedrock get-model-invocation-logging-configuration --region eu-south-2
aws bedrock get-model-invocation-logging-configuration --region eu-west-3
# G3
aws bedrock get-inference-profile --region eu-west-1 --inference-profile-identifier eu.amazon.nova-2-lite-v1:0
# G6
aws cloudtrail lookup-events --region eu-west-1 --lookup-attributes AttributeKey=EventName,AttributeValue=Converse --start-time <window start> --end-time <window end>
```

**CLI precondition:** confirm the local CLI version supports these operations. Projects need CLI 2.42.0 or later (F10), but the plan uses no project operation. The preflight CLI was 2.38.0, and `get-account-data-retention` worked with it.

## Possible writes (each needs its own separate authorization)

- **Harness deployment:** set the temporary preview diagnostic variables, deploy the harness commit, unset the variables, and redeploy `main`. This repeats the Task 7.2 pattern.
- **Not part of this plan, each with its own blast-radius review:**
  - `put-account-data-retention`, which is account-wide in `eu-west-1` and affects every Bedrock runtime workload in the account;
  - any change to model-invocation logging;
  - any Bedrock project creation;
  - any IAM, role or integration change.
- **Never:** production changes, a CloudTrail trail, or CloudTrail permissions on the runtime role.

## Stop criteria

Stop at once, with no retry, if any of these happens:
- G0 is not met;
- G1 is not exactly `none`;
- G2 finds any content-capturing logging;
- G3 shows any profile or destination difference;
- the harness misses a G4 requirement;
- a G5 call returns an unexpected error or category;
- an approved limit would be exceeded;
- any step would touch production.

## Rollback

- **What to undo:** the only planned writes are the temporary diagnostic variables and the harness deployment. Rollback is: unset the diagnostic variables, redeploy approved `main` from a clean export, confirm the diagnostic route returns 404, and retire the harness deployment ID permanently.
- **Interrupted run:** unset the variables first, inspect the active deployment, and restore `main` before anything else.
- **Never touched:** no retention, logging, IAM or integration setting is written, so none needs rollback.

## Sanitized evidence (to record later)

**Record:**
- retention `mode` and the `updatedAt` category;
- per-Region logging booleans;
- the profile ID and destination list;
- per-invocation application request ID, invocation-start timestamp, duration, token counts and stop reason;
- the provider request ID, only in the correlation table;
- for CloudTrail: `eventSource`, `eventName`, source Region, `inferenceRegion` and a match boolean.

**Never record:** account IDs, ARNs, secrets, tokens, prompts, answers, raw SDK responses or full CloudTrail events.

## Open questions

1. **U-3:** the cross-Region retention behavior (G0).
2. **G1:** whether the account mode in `eu-west-1` is still `inherit` (R3). If it is, the plan stops until the Product Owner decides on an account-wide change, which is outside this plan.
