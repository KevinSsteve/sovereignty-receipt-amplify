# Task 7.M M5-E: runtime acceptance plan (direct In-Region gpt-oss)

> **Later status (2026-12-31):** M5-E3, M5-E4 and M5-E5 **passed** in one authorized run, and cleanup restored a clean export of approved `main` (deployment `dmi0py8xdf`). The temporary harness PR #39 was closed unmerged, and M5-E6 is the evidence PR that adds `docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md`. The plan below is the historical pre-execution design, kept as written; its "not executed" statements describe the state when it was merged.

## Status and boundary

- **Date:** 2026-12-31.
- **Status:** plan only, **not executed**.
- **Prior gate:** M5-D passed. The preview runs deployment `h9z04n79wy`, built from `70a6322`, and its evidence was merged to `main` at `edc0aada94531cb1cf8fc4690573c9419e8be16f`.
- **Open:** M5-E, M5 and Task 7.M.
- **No AWS activity** occurred while creating this plan.
- **Scope:** preview only. Production remains untouched.
- **Route:** `/api/infer` remains absent.
- **Not in M5-E:**
  - Task 8.2;
  - signing, persistence, receipts, KMS and database work;
  - usage admission, Auth and a permanent inference route.
- **Not closed by M5-E:** U-7 and Task 8.3.
- **Temporary harness:** its branch and PR must never be merged.
- **AWS Support case:** remains unread and administratively untouched. M5-E does not wait for an answer, because the deployed target is the direct In-Region gpt-oss model, not the historical Nova cross-Region path that the question asked about.

## Objective

Through the deployed preview runtime identity, M5-E must prove:

1. The application runtime can invoke the direct model `openai.gpt-oss-20b-1:0` in `eu-west-1`.
2. No inference profile and no fallback is used.
3. The deployed integration variables exactly match the immutable policy (`INFERENCE_POLICY`).
4. The real `createBedrockInference` adapter builds and sends the request.
5. The existing strict parser accepts a real response containing `reasoningContent` and discards the reasoning.
6. Only text contributes to the internal answer.
7. The harness never returns, logs, hashes, caches or persists the answer or the reasoning.
8. The provider request ID correlates with one matching CloudTrail `Converse` event under `sovereignty-receipt-preview-execution`.
9. That event identifies the direct foundation model and `eu-west-1`.
10. Invocation latency and the first-visible CloudTrail timing are recorded.

## Temporary harness architecture

### Branch and PR

- **Branch:** `test/gpt-oss-m5e-runtime-acceptance`.
- **PR:**
  - a draft with `DO NOT MERGE` in its title;
  - based on the then-current approved `main`;
  - containing only the temporary diagnostic route, diagnostic modules, tests, guards and its branch-local review plan;
  - open only for review and execution, then closed unmerged after cleanup;
  - never a source for production.

### Route and gate

The diagnostic route is `POST /api/diagnostics/gpt-oss-runtime`. Every other method, and every rejected request, returns the same generic `Cache-Control: no-store` 404.

The gate reuses the established temporary-harness security pattern (Tasks 3.3, 6.3 and 7.2):

- **Method and environment:**
  - exactly `POST`;
  - the exact preview `AMPLIFY_BACKEND_BRANCH_ARN` shape for this app, Region (`eu-west-1`), environment (`preview`) and branch (`source-upload`);
  - an explicit enablement variable.
- **Token and expiry:**
  - a dedicated random token, supplied only in the `x-sovereignty-diagnostic-token` header and compared in constant time;
  - a strict absolute UTC expiry, checked **before** the token, and configured no more than two hours ahead.
- **Body:**
  - a strict JSON content type and a bounded raw body;
  - fatal UTF-8 decoding and strict JSON parsing;
  - the body is exactly `{ "nonce": "<bounded value>" }`.
- **Nothing caller-controlled:** no prompt, model, Region, token limit, temperature, profile, tools, system prompt, retry or fallback.
- **Runtime:** `dynamic = "force-dynamic"`, the Node.js runtime, and no logging.

### Temporary variables (preview only)

Exactly three:

| Name | Type |
| --- | --- |
| `SOVEREIGNTY_M5E_DIAGNOSTIC_ENABLED` | plain |
| `SOVEREIGNTY_M5E_DIAGNOSTIC_TOKEN` | **sensitive** |
| `SOVEREIGNTY_M5E_DIAGNOSTIC_EXPIRES_AT` | plain |

No temporary variable value may be printed, committed, logged or persisted.

**Retained snapshot:** the historical harness deployment may keep its build-time variable snapshot. Therefore:
- the code-enforced expiry is mandatory, and at most two hours;
- destroying the token after cleanup is mandatory;
- the retired deployment must never be promoted, restored or used as a rollback target.

## Real-adapter instrumentation design

**The permanent Bedrock adapter is not modified for M5-E.** The wrapper below is temporary, branch-only observability.

The temporary diagnostic:

1. **Configuration:** reads `BEDROCK_MODEL_ID` and `BEDROCK_REGION` and strictly validates them against `INFERENCE_POLICY`, through the existing `integrationConfigFromEnv`.
2. **Adapter:** constructs the real adapter with `createBedrockInference`.
3. **Client seam:** uses the adapter's existing `createClient` injection seam to supply a wrapper around a real `BedrockRuntimeClient` configured with Region `eu-west-1` and `maxAttempts: 1`.
4. **Forwarding:** forwards the adapter-created `ConverseCommand` and its abort options unchanged.
5. **One send:** makes exactly one underlying `send` call for one accepted diagnostic request.
6. **Metadata:** after the real client returns, and before the unchanged response goes back to the adapter, derives only frozen block metadata in memory:
   - the total content-block count;
   - the ordered top-level block kinds;
   - the `reasoningContent` count;
   - the `text` count.
7. **Never copied, returned, logged, hashed or persisted:** reasoning text, reasoning signatures, redacted reasoning bytes, answer text, raw content blocks and the raw SDK response.
8. **Handback:** returns the raw SDK response unchanged to `createBedrockInference`.
9. **Parsing:** lets the existing strict parser perform the actual block validation and reasoning discard.
10. **Success requires:**
    - the adapter returns its normal typed success;
    - at least one valid `reasoningContent` block and at least one text block were observed;
    - every observed block is either `reasoningContent` or `text`;
    - the adapter result has exactly its approved fields (`answer`, `providerRequestId`, `inputTokens`, `outputTokens`, `stopReason`) and no reasoning field.
11. **No reasoning block:** if the one live response contains no reasoning block, the run stops without retry and M5-E stays open.

The following stay the real adapter's behavior, unchanged:
- request construction;
- strict response parsing, including reasoning validation and discard;
- the timeout;
- non-streaming;
- the direct model and Region;
- the maximum token count (512) and temperature (0);
- no system prompt, no tools and no fallback;
- one SDK attempt.

## Fixed invocation

The server-owned synthetic prompt is fixed in temporary source, harmless, and contains no user or application content:

`What is 17 + 25? Reply with only the number.`

- **Calls:** exactly one accepted HTTP request, and at most one Bedrock call from that request.
- **No repetition:** no HTTP retry, no SDK retry, no warm-up call and no fallback. There is no second call if the result is empty, invalid, lacks reasoning, times out or fails.
- **No other systems:** no KMS, signing, database operation, receipt, persistence, usage admission or Auth operation.

## Allowlisted response

**On success,** the route returns one fixed JSON object with only:
- the application request ID and the provider request ID;
- the invocation-start and invocation-end UTC timestamps, and the duration in milliseconds;
- the input- and output-token counts;
- the stop reason;
- the block metadata (count and top-level kinds) described above.

**Never returned:**
- the nonce and the prompt;
- the answer, the reasoning, reasoning signatures, redacted reasoning bytes and any model output;
- raw SDK metadata;
- ARNs, account IDs, principals, role identity and environment values.

**Headers:** `Cache-Control: no-store`, `Content-Type: application/json`, `X-Content-Type-Options: nosniff`.

**On failure,** the response is fixed and content-free: no exception, error message, stack, SDK metadata, provider request ID, prompt, answer, reasoning, environment value, ARN, account identifier or principal identifier. Any failure ends the run with no retry.

## CloudTrail correlation

The future authorized execution helper keeps the successful diagnostic response and the CloudTrail results in process memory only.

**Polling.** After the one invocation:
- wait 15 seconds before the first poll;
- poll `lookup-events` in `eu-west-1`, querying only `Converse`;
- use one fixed time window, from two minutes before to two minutes after the invocation start;
- poll every 15 seconds, at most 40 times, and stop as soon as the exact provider request ID is found;
- on the poll that first finds the request ID, require exactly one matching event in that poll result; if that result contains several events with the same request ID, stop as anomalous;
- never invoke the model again during polling;
- never write a raw CloudTrail event to disk.

The evidence does not claim that the event is globally unique across all present or future CloudTrail records, and it does not claim that later duplicate delivery is impossible.

**Compared in memory:**

| Field | Required value |
| --- | --- |
| `requestID` | exactly the provider request ID |
| `eventSource` | `bedrock.amazonaws.com` |
| `eventName` | `Converse` |
| `awsRegion` | `eu-west-1` |
| `eventType` | `AwsApiCall` |
| `managementEvent` | `true` |
| Resource / model | the direct foundation model `openai.gpt-oss-20b-1:0`, not an inference profile |
| `additionalEventData.inferenceRegion` | `eu-west-1`, if present |
| Session issuer | the runtime role `sovereignty-receipt-preview-execution` |

**Timing metrics.** The invocation duration and the CloudTrail visibility time are separate metrics:

| Metric | Definition |
| --- | --- |
| Invocation duration (`durationMs`) | from the diagnostic response: invocation end minus invocation start, measured around the one Bedrock call |
| `firstObservedAt` | the UTC time when the first poll that returns the matching event completes |
| `firstVisibleAfterMs` | `firstObservedAt − invocationStart` |

`firstVisibleAfterMs` is an observed upper bound with 15-second polling resolution. It includes the initial 15-second wait and the polling schedule. It is not the service invocation duration, and it is not an exact CloudTrail delivery-latency measurement.

**Never printed or persisted:** account IDs, principal IDs, access-key IDs, role ARNs, session names, source IPs, user agents, raw request parameters and full CloudTrail events.

**Public evidence omits** the exact application and provider request IDs. It may record only:
- exact-match booleans and the runtime-role-match boolean;
- the model ID, the source Region and the inference Region;
- the event type and name;
- the invocation duration, the input- and output-token counts and the stop reason;
- the block counts and kinds;
- `firstVisibleAfterMs`, the observed upper bound defined above.

## Explicit authorization gates

Every AWS gate stays blocked until its own explicit Product Owner authorization.

### M5-E0: plan

- **Done when:** this documentation PR is reviewed and merged.
- **Excludes:** AWS activity, harness implementation and any route.

### M5-E1: temporary harness (local)

- **When:** begins immediately after M5-E0 is merged. It is the next local task and needs no further architecture-planning PR.
- **Work:** implement the harness locally, open the draft `DO NOT MERGE` PR, and run the local tests and guards.
- **Excludes:** AWS activity.

### M5-E2: read-only preflight

After explicit authorization, re-read, with these exact pass conditions:
- **default project:** `id` exactly `default`, `status` exactly `active`, `dataRetention.mode` exactly `inherit`;
- **account data-retention mode:** exactly `none`, so the effective runtime retention is exactly `none`;
- **model invocation logging:** `GetModelInvocationLoggingConfiguration` in `eu-west-1` returns no `loggingConfig`;
- **model lifecycle/status:** exactly `ACTIVE`;
- the role permissions hash and trust hash;
- `FULL` mode and the exact connected integration;
- environment variable names only;
- the active deployment;
- migrations and drift;
- that production is untouched.

Any other value, a missing field, an error or a present logging configuration stops M5-E. M5-E never attempts to correct it: it makes no retention, project or logging write.

Variable values, secrets, logs and the Support case are not read.

### M5-E3: harness deployment

After separate explicit authorization:
- set only the three temporary diagnostic variables;
- deploy exactly one clean export of the reviewed temporary harness commit to preview.

**Excludes:** any model invocation, any CloudTrail read and any production change.

### M5-E4: one invocation and bounded correlation

After separate explicit authorization:
- make exactly one accepted diagnostic request, which permits exactly one Bedrock invocation, with no retry;
- run the bounded in-memory CloudTrail polling above;
- make no further model call;
- stop on any unexpected result.

### M5-E5: cleanup

After separate explicit authorization:
- unset the three temporary diagnostic variables and destroy the token;
- deploy exactly one clean export of the then-approved `main`;
- verify that the diagnostic route returns 404, `/api/health` returns 200 with its approved body `{"status":"ok"}`, and `/api/infer` still returns 404;
- confirm that the direct gpt-oss role and integration remain active;
- confirm that production is untouched.

**The restore target is approved `main`, never the historical Nova deployment.**

### M5-E6: sanitized evidence

Only after successful cleanup:
- create a normal documentation evidence PR recording the sanitized M5-E results;
- close the temporary harness PR unmerged;
- keep any evidence needed for review;
- expose no exact request IDs, account identifiers, principals, secrets, raw events, prompt, answer or reasoning.

## Stop and rollback rules

**Stop with no retry if any of these happens:**
- any preflight value differs;
- effective retention is not exactly `none`;
- any invocation logging configuration is present in `eu-west-1`;
- the model status is not active;
- the role, trust, integration, variable-name, migration or deployment readback differs;
- the harness review is not approved;
- the route gate fails, or the adapter fails;
- no reasoning block is observed, or an unexpected block appears;
- CloudTrail correlation fails or times out;
- the runtime role, model or Region differs, or an inference profile appears;
- production would be touched;
- an approved count would be exceeded.

**After an interruption or during cleanup,** restore an approved clean export of `main`. Never roll back to the historical Nova deployment. The old Nova integration stays disconnected.

**The retired harness deployment:**
- remains in Amplify history if the platform cannot delete it;
- must never be promoted, rolled back to or used as a rollback target;
- becomes inert through its absolute expiry, and its token is destroyed;
- is documented as permanently retired.

## Acceptance and resulting status

**M5-E passes only after M5-E5 cleanup succeeds.** Only then may the M5-E6 evidence PR:
- mark M5 complete and Task 7.M complete;
- close U-2 for the application runtime path;
- close U-5 for runtime request-ID correlation;
- mark U-3 and G0 superseded / not applicable;
- state that no Nova path is deployed.

The unread AWS Support case stays administratively untouched unless separately authorized.

**M5-E must not mark complete:** Task 7.4, Task 8.2, Task 8.3, U-7 or the complete MVP.

## Fast-track handoff to Task 8

This execution order lets work move to Task 8 without another planning cycle:

1. **Already done:**
   - **Task 8.1 is complete** for its documented scope: the KMS signer (`lib/server/kms-receipt-signer.mjs`), tested with mocked clients.
   - **Task 8.2's internal modules already exist** locally, tested with mocks: the authenticated receipt payload, the receipt composition (the receipt-or-nothing orchestrator), active-key selection, the receipt store and the bounded conflict retry. They are recorded under Task 8.2's progress, and Task 8.2 stays open.
2. **M5-E is the only remaining migration gate** before permanent runtime composition.
3. **Do not wait for the AWS Support case.** Its Nova cross-Region question is no longer a dependency for the direct In-Region architecture.
4. **Do not merge or deploy Task 8.2 before M5-E cleanup.** The M5-E restoration target must stay a `main` where `/api/infer` is absent, and M5-E5 must verify that `/api/infer` returns 404. Merging Task 8.2 earlier would invalidate that clean restoration condition.
5. **Start Task 8.2 local implementation immediately** after the M5-E6 evidence PR is reviewed and merged.
6. **No planning-only PR between M5-E6 and Task 8.2,** unless an actual unresolved architectural contradiction is found.
7. **Task 7.4 does not block Task 8.2** under the declared dependency graph (8.2 depends on 4.3 and 8.1). Adapt Task 7.4 from its historical Nova plan to the direct In-Region path after M5-E, and do not let that documentation adaptation delay Task 8.2 local work.
8. **Task 8.2 must implement:**
   - the permanent authenticated `POST /api/infer`;
   - one module-level runtime dependency composition;
   - authoritative session handling and mandatory usage admission;
   - direct Bedrock invocation;
   - receipt schema `2.0`, KMS signing and active-key verification;
   - exact predecessor lookup and required database persistence;
   - at most three total attempts, retrying only on a confirmed sequence conflict;
   - no answer or receipt before commit, so receipt-or-nothing behavior.
9. **Task 8.2 starts local and mocked only.** Any preview deployment, real model invocation, KMS signature, database write, live concurrency test, CloudTrail read or production action still needs separate explicit authorization.
10. **After Task 8.2 local review and merge:** use separate gates for the preview deployment and for live database and runtime acceptance. Then proceed to Task 8.3 for failure injection, concurrency and the full Bedrock → KMS → database latency.
11. **U-7 closes in Task 8.3,** only after measured preview behavior of the complete receipt-or-nothing path.
12. **Production stays blocked until** Tasks 8.2 and 8.3 pass, the Better Auth advisory has an accepted fixed official path, and all remaining release and submission gates pass.

**Working rule.** Local, reversible work proceeds autonomously after each reviewed merge. These remain hard authorization gates:
- AWS writes and deployments;
- model invocations and KMS operations;
- permanent database writes;
- CloudTrail and log reads;
- Support reads or replies;
- secrets and production;
- destructive operations;
- PR merges.
