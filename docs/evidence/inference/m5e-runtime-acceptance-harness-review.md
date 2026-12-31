# [TEMPORARY – DO NOT MERGE] M5-E1 runtime-acceptance harness: review plan

> **DO NOT MERGE.** This document lives only on the temporary branch `test/gpt-oss-m5e-runtime-acceptance`. The branch and its draft PR are never merged, and the branch is never a source for production.

## Status

- **Date:** 2026-12-31.
- **Gate:** M5-E1 (local temporary harness), implemented locally per the merged plan `docs/evidence/inference/in-region-gpt-oss-m5e-plan.md`.
- **No live gate has passed.** M5-E2 to M5-E6 have not started, and each needs its own explicit Product Owner authorization.
- **No AWS activity occurred:** no AWS command (read or write), no deployment, no Bedrock invocation, no CloudTrail or log read, no AWS Support activity, no IAM, integration, retention, variable, secret, KMS, database or production change. No diagnostic secret was generated for real use, printed or persisted.
- **Unchanged:** the permanent adapter `lib/server/bedrock-inference.mjs` is byte-identical to `main`. `/api/infer` does not exist. Production is untouched.

## Branch and commit

- **Branch:** `test/gpt-oss-m5e-runtime-acceptance`.
- **Base:** `main` at `081f8e0fa2be753de0ec59b80b3177f783703f89`, the squash merge of PR #38 (the M5-E plan).
- **Head:** the commit that adds this document; its SHA is recorded on the draft PR.

## Files

| File | Role |
| --- | --- |
| `app/api/diagnostics/gpt-oss-runtime/route.ts` | Thin route: `force-dynamic`, Node.js; exports `POST` and, returning the generic 404, `GET`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`; loads the runtime only by dynamic import; one per-instance invocation budget |
| `lib/diagnostics/gpt-oss-runtime/gate.mjs` | Pre-body gate, strict `{ nonce }` body gate, and the one shared expiry rule `isExpiryCurrentlyValid` |
| `lib/diagnostics/gpt-oss-runtime/handler.mjs` | Order of checks (including the post-body expiry recheck), integration check against `INFERENCE_POLICY`, timing, result checks, fixed responses |
| `lib/diagnostics/gpt-oss-runtime/runtime.mjs` | Builds the real `createBedrockInference` with the observed client and calls `invoke` once with the fixed prompt |
| `lib/diagnostics/gpt-oss-runtime/bedrock-client.mjs` | Observed client wrapping one real `BedrockRuntimeClient` (`eu-west-1`, `maxAttempts: 1`) |
| `lib/diagnostics/gpt-oss-runtime/block-metadata.mjs` | Top-level block key names only |
| `tests/m5e-gpt-oss-runtime-diagnostic.test.mjs` | Behaviour tests with injected fakes and a network tripwire |
| `tests/m5e-gpt-oss-runtime-guards.test.mjs` | Source guards |
| `tests/bedrock-inference-guards.test.mjs` | Temporary exemption: exactly the observed-client file may import the SDK, and only `BedrockRuntimeClient` |
| `tests/usage-admission-guards.test.mjs` | Temporary exemption: exactly two server imports (request-ID helper, permanent adapter), each from one file |
| this document | Branch-local review plan |

## Threat boundary

- **Reachability:** the only invoking request is `POST /api/diagnostics/gpt-oss-runtime`.
  - The route also exports `GET`, `PUT`, `PATCH`, `DELETE`, `HEAD` and `OPTIONS`. Every non-`POST` method that the deployed Next.js/CloudFront path supports and dispatches to the route returns the generic `{"error":"not_found"}` 404 with `Cache-Control: no-store`. For `HEAD`, the status and headers apply; no body need be delivered.
  - Methods rejected before route dispatch (for example `TRACE` or `CONNECT`) remain platform behavior. This harness makes no claim about them and adds no middleware for them.
  - M5-E3 may verify only safe, non-invoking method and refusal behavior.
  - Every refused request gets the same generic 404.
- **Pre-body gate order:** exact `POST` → `SOVEREIGNTY_M5E_DIAGNOSTIC_ENABLED` exactly `true` → `AMPLIFY_BACKEND_BRANCH_ARN` exactly the preview `source-upload` branch ARN of `sovereignty-receipt` in `eu-west-1` → expiry (`isExpiryCurrentlyValid`), **checked before the token** → token syntax (configured and presented) → constant-time comparison (SHA-256 then `timingSafeEqual`) → strict JSON content type.
- **Body gate:** at most 256 raw bytes, fatal UTF-8, strict JSON (no duplicate key, no trailing data), exactly `{ "nonce": "<16–64 of [A-Za-z0-9_-]>" }`.
- **Post-body expiry recheck:** after the body has been completely read and validated, the handler reads the clock again and calls `isExpiryCurrentlyValid` once more. This happens before the budget is consumed, the integration variables are checked, the application request ID is generated, the runtime loads, a client is created or anything is sent. A request that started before expiry and finished its body after it gets the same generic 404, and consumes nothing.
- **Expiry rule** (one function, used twice): the configured value is a strict UTC instant, the current server time is strictly before it, and it is at most two hours ahead of the current server time.
  - At and after the configured instant, every request is refused permanently; the same value never reactivates.
  - **What the code cannot prove:** when the value was configured. A mistakenly far-future value is refused at first, but would be accepted during its final two hours. The configured-at horizon is therefore an M5-E3 control, as below.
- **Token location:** the token is accepted only in the `x-sovereignty-diagnostic-token` header, never in the path, query, body, a cookie or another header.
- **No caller control:** the caller sets no prompt, model, Region, profile, token limit, temperature, streaming, system prompt, tools, fallback or retry.
- **Nonce:** strict, caller-supplied request syntax only. It is never stored, echoed or returned, and it is **not** globally consumed or deduplicated.
- **Environment:** the diagnostic reads only the three temporary variables, `AMPLIFY_BACKEND_BRANCH_ARN`, and `BEDROCK_MODEL_ID`/`BEDROCK_REGION` through the existing `integrationConfigFromEnv`. Those two must equal `INFERENCE_POLICY` exactly, and the check happens before any client or runtime load. (The AWS SDK resolves the runtime role's credentials itself; the diagnostic reads no credential.)
- **Lazy loading:** nothing AWS-related loads at build time, at route import or for a refusal. The runtime module, and with it the SDK and the adapter, loads only by dynamic import after the complete gate and the post-body recheck passed.
- **Isolation:** no logging; no Auth, usage admission, database, KMS, signing, receipt, persistence, `fetch`, CloudTrail or Support code; no permanent module imports the diagnostic.

## One-call boundary

**What the code guarantees:** one adapter invocation per accepted request, and at most one accepted invocation per server instance.
- **Per request:** at most one adapter `invoke` and at most one underlying `send`.
  - The runtime's `invokeOnce` refuses a second call.
  - The observed client throws on a second `send` before reaching the real client.
  - The real client has `maxAttempts: 1`.
  - There is no loop, retry, warm-up or fallback.
- **Per server instance:** the route holds one module-level invocation budget. A second accepted request on the same instance, concurrent or later, gets the fixed 503 with no runtime load and no send.
- **No second call on failure:** no reasoning block, an empty or invalid result, a timeout or any error ends the run with the fixed 503 and no second call.

**What the code does not guarantee:** the per-instance budget does **not** coordinate separate serverless instances. Separate instances and cold starts have separate module state, so two instances could each accept one invocation. This is a residual serverless limitation, intentionally accepted. It is not a distributed single-use lock, and the harness adds no database, lock service, AWS write or shared state.

**Deployment-wide "exactly one request" is an M5-E4 operational control,** based on:
- one fresh, high-entropy token, generated for M5-E3 and destroyed at M5-E5;
- one non-retrying execution helper that sends exactly one request;
- no concurrent caller;
- no warm-up request;
- an immediate transition to cleanup (M5-E5) after the correlation.

**M5-E4 check:** M5-E4 inspects the fixed CloudTrail window (±2 minutes around the invocation start). It stops as anomalous if it finds more than one `Converse` event for the preview runtime role `sovereignty-receipt-preview-execution` and the exact direct model `openai.gpt-oss-20b-1:0` in that window.

**Tests that show the boundary:**
- one shared budget with two concurrently started accepted calls: exactly one send, at most one runtime load and one client creation, one success (or post-gate failure) and one fixed 503, no retry;
- two independent budgets (two simulated instances): each allows one invocation, two sends in total. This test documents the residual boundary; it is not a passing deployment-wide lock.

## Real-adapter instrumentation

- **Adapter path:** the real `createBedrockInference` builds the `ConverseCommand` and parses the response. The diagnostic supplies only `createClient: () => observed.client`.
- **Wrapper:** the observed client forwards the exact command and abort options to one real `BedrockRuntimeClient`, then returns the exact raw response object.
- **Metadata:** before the handback, the wrapper derives only frozen top-level metadata from block **key names**: the total, the ordered kinds (`reasoningContent` or `text`), and the count of each. Any other shape yields no metadata.
- **Authority:** the permanent `parseConverseOutput` stays the authoritative validator, and it discards the reasoning.
- **Acceptance:** the diagnostic accepts the run only if all of these hold:
  - the adapter returned its normal success;
  - the result's own keys are exactly `answer`, `inputTokens`, `outputTokens`, `providerRequestId`, `stopReason`, with no reasoning field;
  - exactly one send happened;
  - the metadata shows at least one `reasoningContent` block, at least one `text` block and no other kind.
- **The answer value is never read.** The handler reads only the result's key names and the four non-answer values.

## Exact responses

**Success** (HTTP 200), with keys in this order:

```json
{
  "applicationRequestId": "<UUID v4>",
  "providerRequestId": "<validated provider request ID>",
  "invocationStartedAt": "<UTC ISO 8601>",
  "invocationEndedAt": "<UTC ISO 8601>",
  "durationMs": 0,
  "inputTokens": 0,
  "outputTokens": 0,
  "stopReason": "end_turn | max_tokens",
  "blocks": {
    "total": 0,
    "kinds": ["reasoningContent", "text"],
    "reasoningContent": 0,
    "text": 0
  }
}
```

- The numbers above are schema placeholders, not live values.
- `durationMs` is measured with a monotonic clock around the one `invoke`. The two timestamps are wall-clock UTC immediately before and after it.
- The response never contains the nonce, prompt, answer, reasoning, signatures, redacted bytes, raw SDK output, model output, an ARN, an account ID, a role identity or an environment value.

**Failure after the gate** (HTTP 503): exactly `{"error":"diagnostic_unavailable"}`, with no category, exception, message, stack, SDK metadata, provider request ID or content.

**Refusal** (HTTP 404): exactly `{"error":"not_found"}`.

All three carry the headers `Cache-Control: no-store`, `Content-Type: application/json` and `X-Content-Type-Options: nosniff`.

## Local test evidence

- **New tests:** 47 in total, all with injected fakes and synthetic values only.
  - **31 behaviour tests:**
    - every gate rule, body rule and token location;
    - the post-body expiry recheck: body finished after expiry, finished exactly at expiry, finished just before expiry;
    - clock progression: valid before expiry, refused at, after and never again after it;
    - the wrapper: identity of command, options and response, and one send;
    - metadata, and the end-to-end real adapter with a fake real client;
    - the success schema and every failure path;
    - the integration mismatch, the one-shot budget, concurrency with one shared budget, two independent budgets, and stored state;
    - every exported route method, through the route module itself.
  - **16 source guards,** including the gate and handler order, and the tripwire import order.
- **Tripwires cover module evaluation.** The behaviour test imports only Node built-ins statically. It installs the `fetch`, `http`, `https`, `net` and `tls` tripwires and the console capture **before** loading the AWS SDK, the permanent adapter, every diagnostic module and the route by dynamic `import()`. It records zero network calls and zero console output. A guard checks this import order.
- **Route import:** the test imports `route.ts` directly; Node 24 strips the TypeScript annotations natively, with no transpiler or added dependency. When the file is imported directly, Node may print a `MODULE_TYPELESS_PACKAGE_JSON` notice to stderr; it is not console output from the code, and none appeared in the `npm test` run. The route source guard and the built-server chunk inspection stay in place.
- **Full suite:** 572/572 (525 on `main` + 47). The two existing guard files carry narrow temporary exemptions, each pinned to the exact file and import.
- **Spot mutation runs (author-reported, local).** Each mutation was caught by at least one failing test, and each file was restored and SHA-256-checked.
  - **Initial run (M5-E1), 10 mutations:**
    - the token compared before the expiry;
    - the expiry horizon removed;
    - reasoning not required;
    - a second send allowed;
    - the nonce echoed;
    - the integration check skipped;
    - the budget removed;
    - unknown kinds accepted;
    - text copied into the metadata;
    - the enablement loosened.
  - **Hardening run, 6 mutations:**
    1. the post-body expiry recheck removed;
    2. the recheck moved after budget consumption;
    3. the request allowed at exact expiry;
    4. the per-instance budget removed;
    5. a second underlying send permitted;
    6. the tripwires installed after the diagnostic imports.

## Deployment variables (names only, for M5-E3)

| Name | Type | Scope |
| --- | --- | --- |
| `SOVEREIGNTY_M5E_DIAGNOSTIC_ENABLED` | plain | preview only |
| `SOVEREIGNTY_M5E_DIAGNOSTIC_TOKEN` | **sensitive** | preview only |
| `SOVEREIGNTY_M5E_DIAGNOSTIC_EXPIRES_AT` | plain | preview only |

No value is recorded anywhere. The token and the expiry are generated together only at M5-E3, held only in memory, and the token is destroyed at M5-E5.

## Future gates (each needs its own explicit authorization)

- **M5-E2:** read-only preflight with the exact pass conditions in the merged plan:
  - default project `default`/`active`/`inherit` and account `none`;
  - no `loggingConfig`, and the model `ACTIVE`;
  - the role and trust hashes, `FULL` mode, the exact integration and the variable names;
  - the active deployment, migrations and production.

  Any difference stops M5-E without correcting it.
- **M5-E3:** set only the three variables; one clean-export deploy of the reviewed harness commit to preview; no invocation, no CloudTrail. The M5-E3 execution helper must:
  - generate the expiry and the token together, in one local in-memory process;
  - set the expiry to about 60 minutes ahead, and never more than two hours;
  - validate the generated expiry against its own current UTC clock before any variable write, and stop before writing if the interval is invalid;
  - never print or persist the token;
  - record publicly only the derived expiry interval and a pass/fail boolean, never the token or unnecessary raw values.

  It may verify only safe, non-invoking method and refusal behavior.
- **M5-E4:** exactly one accepted request, one Bedrock invocation, no retry, no concurrent caller and no warm-up; bounded in-memory CloudTrail correlation (15 s initial wait, 15 s interval, at most 40 polls, fixed ±2 min window). Stop as anomalous if the window holds more than one `Converse` event for the preview runtime role and the exact direct model.
- **M5-E5:** unset the three variables; destroy the token; one clean-export deploy of the then-approved `main`; then confirm:
  - the diagnostic route returns 404, `/api/health` returns 200 with `{"status":"ok"}`, and `/api/infer` returns 404;
  - the gpt-oss role and integration are unchanged;
  - production is untouched.
- **M5-E6:** a normal sanitized evidence PR; close this draft PR unmerged.

## Cleanup target and retirement

- **Cleanup target:** a clean export of the approved `main` that still has no `/api/infer`. It is never the historical Nova deployment `vn4doi1xxl`, and Task 8.2 must not be merged before M5-E5.
- **Retired harness deployment:**
  - it may remain in Amplify history with its build-time variable snapshot;
  - it becomes inert at its configured expiry. M5-E3 configures an expiry no more than two hours ahead; the route rechecks that the expiry is currently in the future and within the two-hour horizon, and permanently refuses after that expiry. Its token is destroyed;
  - it must never be promoted, rolled back to or used as a rollback target;
  - it will be documented as permanently retired.

**DO NOT MERGE.**
