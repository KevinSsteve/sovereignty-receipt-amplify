# Task 7.4 live-validation plan (retention, logging, profile, CloudTrail)

> **Historical notice (2026-12-31):** this is the historical plan for the **Nova cross-Region** path. After Task 7.M M5-E (evidence `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`), **G0 and its Nova-specific gates are superseded / not applicable**: no Nova path is deployed, and the AWS Support case is not a dependency. **None of the Nova invocation steps below may be executed.** Task 7.4 stays open for a later direct In-Region measurement plan, and it does not block Task 8.2 under the current dependency graph. The body below is preserved as written and did not run.

- **Date:** 2026-12-30.
- **Status:** **plan only.** No AWS command was executed for this document, not even a read-only one. No deployment, Bedrock invocation, KMS or CloudTrail call, database operation, or IAM, Amplify, variable, secret or data-retention change happened.
- **Task 7.4 stays open.** U-2, U-3 and U-5 are open. U-7 belongs to Task 8.3.
- **G0 status:** `awaiting response`. The AWS Support question was submitted once on 2026-12-30; no substantive response has been received or evaluated. Submission record: `docs/evidence/inference/aws-support-case-submission.md`.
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
| F11 | `GetProject` takes a project ID or ARN and returns `id`, `status` (`active \| archived`) and `dataRetention.mode`. **The account's default project uses the ID `default`**; named projects have generated IDs starting with `proj_`. A project mode of `inherit` defers to the account setting or the model default | [GetProject](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_GetProject.html) |
| F12 | **The default project cannot be updated** (nor can archived projects) with `UpdateProject` | [UpdateProject](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_UpdateProject.html) |
| F13 | `GetModelInvocationLoggingConfiguration` returns an optional `loggingConfig`. Its delivery booleans are `textDataDeliveryEnabled`, `imageDataDeliveryEnabled`, `embeddingDataDeliveryEnabled`, `videoDataDeliveryEnabled` and `audioDataDeliveryEnabled`; it also carries the S3 and CloudWatch destination objects | [LoggingConfig](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_LoggingConfig.html) |

**Repository facts:**
- **R1:** the adapter sends no `projectIdentifier`. The Converse input is exactly `{ modelId, messages, inferenceConfig }`, and the test "one ConverseCommand with the exact profile…" in `tests/bedrock-inference.test.mjs` asserts it with `deepEqual`. So under F6 and F11, Task 7.4 invocations run in the project with ID `default` in `eu-west-1`.
- **R2:** the approved profile `eu.amazon.nova-2-lite-v1:0` is pinned in `infra/iam/bedrock-profile.json` with **six destination Regions in total, including the source Region**: `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1`, `eu-west-3`. In this document, "the six Regions" always means this set; `eu-west-1` is one of the six, never a seventh.
- **R3:** the last recorded `GetAccountDataRetention` in `eu-west-1` (preflight, 2026-12-29, `docs/evidence/preflight/bedrock-retention-plan.md`) returned `mode: "inherit"`. It is a dated observation, not current state. If it is still `inherit`, G1 stops (see below).

## Evidence not yet collected

- The default project's ID, status and retention mode, and the account retention mode, in `eu-west-1` (G1).
- The current model-invocation logging configuration in each of the six Regions (G2).
- A current `GetInferenceProfile` readback (G3).
- A real invocation result under effective `none` (G5).
- The CloudTrail `Converse` events with `inferenceRegion` for all six successful invocations (G6).
- Authoritative cross-Region retention behavior (G0). The Support question was submitted once on 2026-12-30 and is awaiting response; nothing has been received or evaluated.

## Prohibited inferences

The following never establish U-2 or U-3:
- The `eu.` prefix, the profile's destination list, or the model ID.
- A successful invocation **by itself**.
- CloudTrail `inferenceRegion`.
- Reading the retention settings in each of the six Regions.
- `inherit` being treated as equivalent to `none`.
- A claim that Nova 2 Lite "advertises `allowed_modes`". No such signal exists for it on `bedrock-runtime` (F1, F3).
- An AWS answer that merely responds to the U-3 questions. G0 passes on the content of the answer, not on its existence (see G0).

## U-2: accepted cumulative evidence (Nova 2 Lite)

U-2 closes only when **all six** of these hold together:

1. **(a) Default project:** the adapter sends no `projectIdentifier`, so it uses the project with ID `default` (R1, F6, F11).
2. **(b) Read both scopes:** G1 reads the default project with `GetProject` and the account mode with `GetAccountDataRetention`, both in `eu-west-1`.
3. **(c) Effective `none`:** the default project's `dataRetention.mode` is exactly `inherit` and the account mode is exactly `none`, so the resolved effective mode is exactly `none` (F5, F11).
4. **(d) Runtime-only model:** Nova 2 Lite is runtime-only, and the endpoint offers no per-model `allowed_modes` signal (F1, F3).
5. **(e) Real invocation:** G5 completes a real, successful invocation under that effective `none`.
6. **(f) Blocking rule:** a model incompatible with `none` would have been blocked (F7). Item (e) is therefore meaningful only together with (c).

**Not used:** no named Bedrock project, no `projectIdentifier` and no new permission. That would be an architecture change outside the MVP. The default project is never updated; AWS does not allow it (F12).

## U-3: why it stays blocked

The current documentation confirms the EU profile's geographic routing (F9, R2) and the CloudTrail `inferenceRegion` field. It does **not** state:
1. whether the account/default-project mode configured in `eu-west-1` governs processing in **every** Region of the profile;
2. whether account or project retention settings in the **destination** Regions are consulted;
3. whether the same `none` guarantee applies throughout the cross-Region processing.

U-3 closes only when G0 passes. The question is `docs/evidence/inference/aws-support-question-cross-region-retention.md`. It was submitted once on 2026-12-30 and is awaiting response; no substantive response has been received or evaluated (`docs/evidence/inference/aws-support-case-submission.md`).

**While U-3 is open:**
- Task 7.4 stays open.
- There is no provider-level zero-retention claim. The only approved claim is "the application does not persist prompts or responses".
- **No Task 7.4 live invocation may happen, even with a synthetic prompt.**

## Gates

Every gate needs explicit Product Owner authorization before it is executed. A gate is never started before the previous one passes.

### G0: U-3 authoritative evidence

**Status:** `awaiting response` (question submitted once on 2026-12-30, `docs/evidence/inference/aws-support-case-submission.md`). G0 has not passed.

**Source:** official AWS documentation, or an AWS Support answer, that addresses exactly `bedrock-runtime` + `Converse` + the system-defined EU profile `eu.amazon.nova-2-lite-v1:0` called from `eu-west-1`.

**Pass** only if the source **explicitly establishes all three** of the following:
1. the effective mode `none` of the source Region's default project/account governs all processing of the request in every destination Region of the profile;
2. no destination-Region setting weakens or replaces that `none`;
3. inputs and outputs are not retained in the source Region or in any destination Region, except for the already documented AWS Service Terms exception for content flagged as potential CSAM (F8).

**Stop** in every other case, including a complete answer that says or implies any of these:
- destination-Region settings are consulted;
- some destination can apply `default`, `aws_review`, `provider_data_share` or any other mode;
- there is additional retention beyond the documented CSAM exception;
- the behavior depends on a condition that has not been verified;

and also when the answer is missing, partial or ambiguous.

**On stop:** no deployment and no invocation. The plan needs a new architectural review before any further gate.

**Record:** the substance of the answer, the date, and the public document reference or a non-identifying case reference.

### G1: read-only effective-mode proof (`eu-west-1`)

**Reads** (sanitized queries under "Commands planned but not executed"):
- `aws bedrock get-project --region eu-west-1 --project-identifier default` (F11);
- `aws bedrock get-account-data-retention --region eu-west-1` (F4).

**Precondition:** the official AWS CLI **2.44.10**, installed in an isolated directory from the official AWS installer, because G1 uses a project operation (F10). Confirm locally that `aws --version` reports `aws-cli/2.44.10` and that `aws bedrock get-project help` exists before any read. **The CLI 2.38.0 used in the preflight must not be used for this gate**; it has no project operations. If the precondition fails, stop.

**Pass** only if all of these hold:
- project `id` is exactly `default`;
- project `status` is exactly `active`;
- project `dataRetention.mode` is exactly `inherit`;
- account `mode` is exactly `none`;
- therefore the resolved effective mode is `none` (F5).

**Stop** on any other value for the project or the account, including account `inherit` (R3), an error, or a missing field. Stopping requires a review.
- **Never** try to correct or update the project. The default project cannot be updated (F12).
- **Never** run `put-account-data-retention`. Any account-wide change needs a blast-radius analysis and its own separate authorization.

**Record:** only project `id`, `status` and `dataRetention.mode`, and account `mode` and `updatedAt`. No ARN, account ID or full response.

### G2: invocation logging absent in each of the six Regions

**Reads:** `aws bedrock get-model-invocation-logging-configuration` once in each of the six Regions: `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1`, `eu-west-3`.

**Pass** in each Region only if `loggingConfig` is absent or null.

**Stop** if any Region returns a `loggingConfig`, **even if every observed delivery boolean is `false`**. This preserves requirement 6.3 (logging disabled) and design section 8.4. Never delete or change the configuration.

**Record:** per Region, only whether `loggingConfig` is present and the five delivery booleans (F13). Never record a bucket, prefix, log-group name or role ARN.

### G3: profile revalidation

**Read:** `aws bedrock get-inference-profile --region eu-west-1 --inference-profile-identifier eu.amazon.nova-2-lite-v1:0`.

**Pass:** exactly the profile and the six approved Regions (R2). **Stop:** any difference.

### G4: temporary harness

Code on a temporary branch, never merged (requirements below). **Pass:** review approved; local tests and guards pass. **Stop:** any requirement missing.

### G5: bounded live run

Only after new explicit authorization. At most **1 cold + 5 warm** invocations, sequential, no burst. The allowlisted response fields are recorded.

**Stop:** any unexpected error or category, with no retry.

### G6: CloudTrail correlation of all six invocations (U-5)

Event History `lookup-events` in `eu-west-1`, run by the operator, with **no trail created** and no CloudTrail permission on the runtime role.

**Polling, exactly:**
- the first poll starts 15 seconds after the sixth invocation completes, then one `lookup-events` query every 15 seconds;
- at most 40 queries, so at most 10 minutes;
- every poll queries the same single bounded time window, fixed before the first poll: from 2 minutes before the first invocation-start timestamp to 2 minutes after the sixth invocation-start timestamp;
- no new model invocation and no inference retry during polling;
- stop early as soon as all six provider request IDs are found.

**Match, for each of the six successful provider request IDs:**
- exact equality with the CloudTrail `requestID`;
- `eventSource == "bedrock.amazonaws.com"`;
- `eventName == "Converse"`;
- `awsRegion == "eu-west-1"`;
- `eventType == "AwsApiCall"`;
- `managementEvent == true`;
- `additionalEventData.inferenceRegion` is one of the six Regions (R2).

**Record, for each call:**
- the application request ID;
- the provider request ID;
- the invocation-start timestamp;
- the CloudTrail `eventTime`;
- `firstObservedAt`, the UTC time of the first poll that returned the matching event;
- `firstVisibleAfterMs` = `firstObservedAt` − invocation start. It is an **observed upper bound with 15-second resolution**, which also includes the wait for the later invocations before polling starts. It is not a measured delivery latency;
- the source Region;
- the inference Region;
- the match boolean.

**Pass:** all six IDs are found within the 40 polls and every check matches. Only then does U-5 close.

**Stop / U-5 stays open:** any ID not found within 10 minutes, or any field mismatch. An `inferenceRegion` outside the six Regions is also a stop for the whole task and needs review.

**Sanitization:** the operator filters the events locally in memory and saves only the subset above. Never save the full event, `userIdentity`, account ID, access key, ARN, source IP, prompt or answer.

### G7: cleanup

Variables, redeploy, PR, deployment IDs. **Pass:** diagnostic route 404, PR closed unmerged, deployments retired, production untouched. **Stop:** any check fails → interruption procedure.

### G4 harness requirements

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

### G5 accounting

- Record preliminary admission + Bedrock latency. This does not close U-7.
- Each of the six runs is one authenticated-style admission against the deployment-day cap of 100, so it counts toward that day's budget.
- Never call production.

## Commands planned but not executed

All of these are **read-only** and use queries that return only the allowlisted fields. None was run for this document. All run with the isolated CLI 2.44.10 (G1 precondition).

```text
# G1 (eu-west-1)
aws bedrock get-project --region eu-west-1 --project-identifier default --query '{id:id,status:status,dataRetentionMode:dataRetention.mode}' --output json
aws bedrock get-account-data-retention --region eu-west-1 --query '{mode:mode,updatedAt:updatedAt}' --output json

# G2 (run once for each <region> in: eu-central-1 eu-north-1 eu-south-1 eu-south-2 eu-west-1 eu-west-3)
aws bedrock get-model-invocation-logging-configuration --region <region> --query '{loggingConfigPresent:loggingConfig != `null`,text:loggingConfig.textDataDeliveryEnabled,image:loggingConfig.imageDataDeliveryEnabled,embedding:loggingConfig.embeddingDataDeliveryEnabled,video:loggingConfig.videoDataDeliveryEnabled,audio:loggingConfig.audioDataDeliveryEnabled}' --output json

# G3
aws bedrock get-inference-profile --region eu-west-1 --inference-profile-identifier eu.amazon.nova-2-lite-v1:0 --query '{id:inferenceProfileId,status:status,type:type,destinations:models[].modelArn}' --output json

# G6 (one poll; at most 40 polls, 15 s apart, same fixed window every time)
aws cloudtrail lookup-events --region eu-west-1 --lookup-attributes AttributeKey=EventName,AttributeValue=Converse --start-time <window start> --end-time <window end> --query 'Events[].CloudTrailEvent' --output json
```

**G3 sanitization:** the destination model ARNs contain no account ID for foundation models, but only the Region and model ID of each destination are recorded.

**G6 sanitization:** the `lookup-events` output is piped directly into a local in-memory filter, never written to disk. The filter parses each `CloudTrailEvent`, keeps only events whose `requestID` is one of the six provider request IDs, and emits only `requestID`, `eventTime`, `eventSource`, `eventName`, `awsRegion`, `eventType`, `managementEvent` and `additionalEventData.inferenceRegion`.

## Possible writes (each needs its own separate authorization)

- **Harness deployment:** set the temporary preview diagnostic variables, deploy the harness commit, unset the variables, and redeploy `main`. This repeats the Task 7.2 pattern.
- **Not part of this plan, each with its own blast-radius review:**
  - `put-account-data-retention`, which is account-wide in `eu-west-1` and affects every Bedrock runtime workload in the account;
  - any change to model-invocation logging;
  - any Bedrock project creation or update (the default project cannot be updated, F12);
  - any IAM, role or integration change.
- **Never:** production changes, a CloudTrail trail, or CloudTrail permissions on the runtime role.

## Stop criteria

Stop at once, with no retry, if any of these happens:
- G0 does not pass on substance;
- G1 does not resolve to effective `none` through project `default` / `active` / `inherit` and account `none`, or the CLI precondition fails;
- G2 finds any `loggingConfig` in any of the six Regions;
- G3 shows any profile or destination difference;
- the harness misses a G4 requirement;
- a G5 call returns an unexpected error or category;
- G6 finds an `inferenceRegion` outside the six Regions;
- an approved limit would be exceeded;
- any step would touch production.

## Rollback

- **What to undo:** the only planned writes are the temporary diagnostic variables and the harness deployment. Rollback is: unset the diagnostic variables, redeploy approved `main` from a clean export, confirm the diagnostic route returns 404, and retire the harness deployment ID permanently.
- **Interrupted run:** unset the variables first, inspect the active deployment, and restore `main` before anything else.
- **Never touched:** no retention, project, logging, IAM or integration setting is written, so none needs rollback.

## Sanitized evidence (to record later)

**Record:**
- G1: project `id`, `status`, `dataRetention.mode`; account `mode` and `updatedAt`;
- G2: per Region, `loggingConfig` presence and the five delivery booleans;
- G3: the profile ID and the destination Regions and model IDs;
- G5: per invocation, application request ID, invocation-start timestamp, duration, token counts and stop reason;
- G6: the per-call correlation table defined in G6, the only place the provider request ID appears.

**Never record:** account IDs, ARNs, secrets, tokens, prompts, answers, raw SDK responses, full CloudTrail events, `userIdentity`, access keys, source IPs, or logging bucket, prefix, log-group or role names.

## Open questions

1. **U-3:** the cross-Region retention behavior (G0, `awaiting response`).
2. **G1:** whether the account mode in `eu-west-1` is still `inherit` (R3). If it is, the plan stops until the Product Owner decides on an account-wide change, which is outside this plan.
3. **U-5:** whether all six provider request IDs match CloudTrail `requestID` within the G6 window.
