# Authenticated `POST /api/infer`: local implementation (Task 8.2, route phase)

- **Date:** 2026-12-31.
- **Status:** the permanent `POST /api/infer` route, its runtime composition and the authenticated-only pipeline entry point are implemented and tested **locally with mocks only**. **Task 8.2 stays open.**
- **The route is authenticated-only until Task 10.1.** A request without a session cookie gets the existing 401 `INVALID_SESSION`. Guest inference and guest receipts are not enabled.
- **Zero AWS or database activity:**
  - no AWS command, and no KMS, Bedrock or CloudTrail call;
  - no database connection or write;
  - no new KMS signature;
  - no deployment, and no IAM, Amplify, variable, secret, retention or logging change.
- **Not implemented here:** guest inference and guest receipts (Task 10.1), the Task 8.3 failure proofs and latency, export and UI (Task 9), and any fault-injection route.
- **No dependency was added or changed.** `public/keys/v1.json` was not modified.

## Files

| File | Role |
| --- | --- |
| `app/api/infer/route.ts` | The thin route: `dynamic = "force-dynamic"`, `runtime = "nodejs"`, one module-level handler |
| `lib/server/infer-handler.mjs` | The request flow: request ID, duration, pipeline, receipt runtime, fixed responses, one log line |
| `lib/server/receipt-runtime.mjs` | Configuration validation, the static manifest import and the lazy receipt runtime |
| `lib/inference/pipeline.mjs` | Adds `runAuthenticatedPreInvocationPipeline`, sharing the existing stages |
| `lib/server/structured-log.mjs` | The `result` allowlist also accepts `NO_RECEIPT` and `RECEIPT_PERSISTENCE_FAILED` |
| `tests/authenticated-pipeline.test.mjs` | 23 tests: both entry points and the readiness check |
| `tests/receipt-runtime.test.mjs` | 48 tests: configuration, manifest, lazy construction |
| `tests/infer-handler.test.mjs` | 31 tests: the full flow over fakes, the real receipt service and a mocked KMS client |
| `tests/infer-route-guards.test.mjs` | 13 source guards |
| `tests/helpers/infer-fixtures.mjs` | Synthetic requests, fake pre-invocation dependencies, readiness spy |

Existing guards were updated only where the route's existence required it (see "Guard changes").

## Pipeline entry points

- `runPreInvocationPipeline(request, deps)` is unchanged: same two arguments, same stages, and no cookie still means guest. Task 10.1 can route guests through it.
- `runAuthenticatedPreInvocationPipeline(request, deps, readiness)` runs the same internal `run` function with two differences:
  - at stage 5, a missing session cookie returns 401 `INVALID_SESSION`. The lookup, integration read, guest source, admission and inference are never reached;
  - a new stage 6a runs after parsing, Auth, policy and integration, and before admission and Bedrock. It calls `readiness.isReady()` with no arguments. Only a synchronous `true` passes. A throw, a promise, any other value or a malformed readiness object returns 503 `SERVICE_UNAVAILABLE`.
- An invalid session is still 401 and is never downgraded.
- No new public error code was added.

## Runtime configuration (server-only)

| Variable | Accepted value | Refused |
| --- | --- | --- |
| `SOVEREIGNTY_KMS_KEY_ARN` | exactly what `isApprovedKeyArn` accepts: `arn:aws:kms:eu-west-1:<12 digits>:key/<lowercase UUID>` | missing, an alias, a bare key ID, another Region or partition, a multi-Region key, case or whitespace changes |
| `SOVEREIGNTY_APPLICATION_VERSION` | exactly 40 lowercase hex characters, not one repeated character | missing, short or long, uppercase, whitespace, all-zero, a package version, a branch, a deployment ID, a timestamp, a placeholder |

- Only these two names are read, through property descriptors (a getter never runs). The tests prove that no other key is touched.
- There is no fallback to `AWS_COMMIT_ID`, `AWS_BRANCH`, `npm_package_version` or any other platform variable.
- Neither value is logged or returned. The ARN goes only into the KMS signer factory.
- The manifest is `public/keys/v1.json`, imported statically on the server (`with { type: "json" }`) and never fetched over HTTP. `selectActiveSigningKey` validates it and requires exactly one active key. Its `key_id` configures the signer.
- If either value or the manifest is invalid, the runtime is built "not ready": it builds no store, signer or service, `isReady()` is `false`, and every verified request gets 503 `SERVICE_UNAVAILABLE` before admission and Bedrock.

## Composition

- `serverReceiptRuntime` is one `createLazyValue` per server instance. The first `get()` reads the two variables and the manifest, then builds:
  - the store (`createReceiptStore`);
  - the signer factory (`createKmsReceiptSigner`);
  - the service (`createAuthenticatedReceiptService`) with the validated application version.
- Building opens no database connection, creates no KMS client and signs nothing (tested with spies). Nothing runs at import time.
- The runtime is frozen and exposes only `isReady()` and `create(input)`.
- The route reuses `serverPreInvocationDeps` and `serverReceiptRuntime` by reference. The handler calls each `get()` once per request, and the values are built once per instance (tested over three requests).

## Request flow

1. One application request ID (`createApplicationRequestId`) and one monotonic start time (`performance.now()`).
2. `preInvocationRequestFrom(request)`. The handler never reads the URL, the query string, cookies or any other header.
3. `runAuthenticatedPreInvocationPipeline`. The only readiness object it receives is `{ isReady: () => runtime.isReady() === true }`, so it never sees `create()`.
4. On a pipeline failure, the response has the mapped status, the code and the request ID, and one allowlisted line is logged.
5. On success, exactly `{ actor, prompt, result }` goes to `runtime.create`.
6. On a receipt failure, the response is 503 with one fixed code and the request ID.
7. On a confirmed insert, the response is 200 with `{ answer, receipt, persisted: true }`. The handler then drops its content references and logs one line.

### Responses

- **Success (200):** exactly `{ "answer": "...", "receipt": { "payload": {...}, "receipt_hash": "...", "signature": {...} }, "persisted": true }`. The receipt is the strict, verified, frozen envelope copy that the receipt service used to derive the row.
- **Failure:** exactly `{ "error": "<CODE>", "request_id": "<uuid v4>" }`. If no valid request ID can be generated, the body is `{ "error": "SERVICE_UNAVAILABLE" }`.
- **Headers on every response:** `Content-Type: application/json`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, plus `Allow: POST` on 405.
- No streaming: each body is one `JSON.stringify` string.

| Outcome | Status | Code |
| --- | --- | --- |
| Pipeline failure | as in `PIPELINE_FAILURES` | the pipeline code |
| Receipt runtime not ready | 503 | `SERVICE_UNAVAILABLE` |
| Signing failure or verification mismatch | 503 | `NO_RECEIPT` |
| Store failure, unavailable insert, exhausted conflicts | 503 | `RECEIPT_PERSISTENCE_FAILED` |
| Composition failure, malformed or unknown runtime result, unexpected throw | 503 | `SERVICE_UNAVAILABLE` |

### Methods

The route exports `POST`, `GET`, `PUT`, `PATCH`, `DELETE` and `OPTIONS`, all through the same handler. Non-POST methods get 405 `METHOD_NOT_ALLOWED` with `Allow: POST` and the request ID. Next.js answers `HEAD` through `GET`.

### Logging

There is one line per request, through the existing allowlisted logger. It contains `event`, `requestId`, `route`, `result`, `durationMs` and `policyId`. Depending on the outcome, it also has:
- `inputTokens` and `outputTokens` after inference;
- `receiptId` on success;
- `dependency` for a fixed inference category or `admission_unavailable`.

The tests check every line against canaries for the prompt, answer, owner ID, account, ARN, application version, provider request ID, cookie, query string and raw error text.

## Gap-filling choices

The Task 8.2 instruction was cut off after the success contract. These choices fill the remaining gaps from the design (section 4.2 and section 10):

1. **Failure body:** `{"error","request_id"}`. The design says failures "contain a generated application request ID". `request_id` is snake_case, like the receipt fields. The success body stays exactly the given contract, with no request ID.
2. **Receipt failure codes:** `NO_RECEIPT` and `RECEIPT_PERSISTENCE_FAILED`, both 503, as in design section 10. Both were already stable codes in design section 4.2, so no new public code was added. The receipt service's own `SERVICE_UNAVAILABLE` maps to the existing 503 `SERVICE_UNAVAILABLE`.
3. **Logger allowlist:** `result` also accepts the two receipt codes, so receipt failures can be logged. No field was added.
4. **Readiness contract:** a frozen object with one method `isReady()`, called with no arguments. Only a synchronous `true` means ready, so a promise counts as malformed.
5. **Placeholder versions:** besides all-zero, any value of one repeated character is refused. A real commit SHA is never one repeated character.
6. **Query string:** never read, rather than refused. Refusing it would change the method-first order of the pipeline stages.
7. **Non-POST methods:** exported explicitly, so the 405 response also carries the fixed headers and the request ID instead of the framework default.
8. **Request ID failure:** if the generator fails, the response is 503 `SERVICE_UNAVAILABLE` without a request ID. No pipeline stage runs.

## Guard changes

The existing guards asserted that `app/api/infer` does not exist. They now allow exactly `app/api/infer/route.ts` and keep every other restriction:
- `tests/authenticated-receipt-guards.test.mjs`: the route's exact four imports, and only the route imports the runtime. Only the runtime imports the receipt modules, outside those modules themselves.
- `tests/bedrock-inference-guards.test.mjs`: the route never names Bedrock, the pipeline or the answer.
- `tests/kms-receipt-signer-guards.test.mjs`: the runtime is the only module besides the adapter that imports the signer, and it never imports the SDK. The ARN occurrences in the runtime are pinned.
- `tests/pre-invocation-guards.test.mjs`: the handler uses only the authenticated entry point.
- `tests/usage-admission-guards.test.mjs`: the route imports no driver and does not rebuild `serverPreInvocationDeps`.
- `tests/in-region-target-guards.test.mjs`: the route now exists. Tasks 7.4 and 8.2 stay open.

## Validation

See the PR description for the command results on the final commit.

## Still pending for Task 8.2

- the real database run;
- the preview variables `SOVEREIGNTY_KMS_KEY_ARN` and `SOVEREIGNTY_APPLICATION_VERSION`. Until both are set, a deployed route answers 503 `SERVICE_UNAVAILABLE` to verified sessions, before admission and Bedrock;
- a live deployed run of the full path and live concurrency.

Each needs its own explicit authorization.
