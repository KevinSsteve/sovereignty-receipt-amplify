# Authenticated `POST /api/infer`: local implementation (Task 8.2, route phase)

- **Date:** 2026-12-31. Revised the same day after review (PR #41 corrections: manifest key import, async readiness, KMS ARN and version limits, request-ID header, dependency logging, cookie and query wording).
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
| `lib/server/receipt-runtime.mjs` | Configuration validation, the static manifest import and key check, and the async lazy receipt runtime |
| `lib/server/lazy-value.mjs` | Adds `createAsyncLazyValue`: one shared initialization promise per instance |
| `lib/inference/pipeline.mjs` | Adds `runAuthenticatedPreInvocationPipeline`, sharing the existing stages |
| `lib/server/structured-log.mjs` | `result` also accepts `NO_RECEIPT` and `RECEIPT_PERSISTENCE_FAILED`; `dependency` also accepts `bedrock`, `kms` and `database` |
| `tests/authenticated-pipeline.test.mjs` | 29 tests: both entry points and the awaited readiness check |
| `tests/receipt-runtime.test.mjs` | 62 tests: configuration, manifest key import, async lazy construction |
| `tests/infer-handler.test.mjs` | 44 tests: the full flow over fakes, the real receipt service and a mocked KMS client |
| `tests/infer-route-guards.test.mjs` | 12 source guards |
| `tests/helpers/infer-fixtures.mjs` | Synthetic requests, fake pre-invocation dependencies, readiness spy |
| `tests/helpers/tripwires.mjs` | Network and console tripwires, imported first so they are installed before any module under test evaluates |

Existing guards were updated only where the route's existence required it (see "Guard changes").

## Pipeline entry points

- `runPreInvocationPipeline(request, deps)` is unchanged: same two arguments, same stages, and no cookie still means guest. Task 10.1 can route guests through it.
- `runAuthenticatedPreInvocationPipeline(request, deps, readiness)` runs the same internal `run` function with two differences:
  - at stage 5, a missing session cookie returns 401 `INVALID_SESSION`. The lookup, integration read, guest source, admission and inference are never reached;
  - a new stage 6a runs after parsing, Auth, policy and integration, and before admission and Bedrock. It calls `readiness.isReady()` with no arguments and **awaits** the result.
- **Readiness results:**
  - `true` or a promise resolving to exactly `true` passes;
  - a throw, a rejection, `false`, a promise resolving to any other value, or a malformed readiness object returns 503 `SERVICE_UNAVAILABLE` before admission;
  - admission does not start until the readiness promise has settled (tested with a gated promise).
- An invalid session is still 401 and is never downgraded.
- No new public error code was added.

## Runtime configuration (server-only)

| Variable | Accepted value | Refused |
| --- | --- | --- |
| `SOVEREIGNTY_KMS_KEY_ARN` | exactly what `isApprovedKeyArn` accepts: `arn:aws:kms:eu-west-1:<12 digits>:key/<lowercase UUID>` | missing, an alias, a bare key ID, another Region or partition, a multi-Region key, case or whitespace changes |
| `SOVEREIGNTY_APPLICATION_VERSION` | exactly 40 lowercase hex characters | missing, short or long, uppercase, whitespace, the all-zero sentinel, a package version, a branch, a deployment ID, a timestamp, a placeholder word |

- Only these two names are read, through property descriptors (a getter never runs). The tests prove that no other key is touched.
- There is no fallback to `AWS_COMMIT_ID`, `AWS_BRANCH`, `npm_package_version` or any other platform variable.
- Neither value is logged or returned. The ARN goes only into the KMS signer factory.
- A malformed value builds the not-ready runtime, so verified requests get 503 `SERVICE_UNAVAILABLE` before admission and Bedrock.

### Limitation: the KMS key ARN

The ARN check is a strict **shape** check. A syntactically valid ARN that names the wrong key cannot be proven wrong locally, because no KMS call happens before signing.

- With such an ARN, the runtime is ready, and the first request runs admission and Bedrock. The signature then fails the post-signature verification against the active manifest key, so the request gets 503 `NO_RECEIPT`. **No answer, no receipt and no row is released or stored**, but **admission and Bedrock have already happened** for that request.
- A future live preflight must, before any deployment, privately read the configured key's SPKI with `GetPublicKey` and compare its fingerprint with the active manifest `key_id`. That preflight is not part of this PR and needs its own authorization.

### Limitation: the application version

The version check is **SHA-shaped only**: 40 lowercase hex characters, refusing only the all-zero sentinel. Repeated-character values such as 40 × `a` are accepted, because they are valid in shape. Nothing here proves that the value is a Git commit, or the reviewed one.

- A future deployment must compare the value with the reviewed PR head and the clean export commit before writing the variable or deploying.
- Manual Amplify deployment has no AWS-native Git attestation: the AWS API exposes no Git SHA for a manual deploy (as recorded for M5-D), so this comparison rests on the operator's evidence, not on AWS.

## Key manifest

The manifest is `public/keys/v1.json`, imported statically on the server (`with { type: "json" }`) and never fetched over HTTP. Before anything is built, the runtime:
1. validates it with `selectActiveSigningKey` (the strict `validateKeyManifestV1`), requiring exactly one active key;
2. calls the existing `importManifestKey` on the **validated copy** and the active `key_id`. This requires that the `key_id` is the SPKI fingerprint, that the SPKI is canonical P-256, and that Web Crypto imports it;
3. passes the validated copy (deeply frozen) to the receipt service. Mutating the input object later has no effect (tested).

Any failure builds the not-ready runtime: no store, no signer, no service, and no admission or Bedrock call for any request.

| Manifest case (tested) | Result |
| --- | --- |
| The committed manifest | ready; `importManifestKey` called once with the frozen validated copy and the committed key ID |
| Fingerprint mismatch (valid-shaped `key_id`, unrelated to the SPKI) | not ready |
| Stale key ID (the previous key's fingerprint over a new key's SPKI) | not ready |
| Malformed SPKI bytes with a matching fingerprint | not ready |
| P-384 or Ed25519 SPKI with a matching fingerprint | not ready |
| Non-canonical P-256 SPKI (trailing byte) with a matching fingerprint | not ready |
| Import failure: a failure result, a rejection, a malformed or null result | not ready |
| Invalid manifest, no active key, two active keys | not ready; the key import is never reached |

## Composition and initialization order

- `serverReceiptRuntime` is one `createAsyncLazyValue` per server instance. Concurrent first requests share one initialization promise, and the factory runs once (tested with three concurrent requests). A rejected initialization is not cached.
- The first resolution reads the two variables, checks the manifest key, then builds:
  - the store (`createReceiptStore`);
  - the signer factory (`createKmsReceiptSigner`);
  - the service (`createAuthenticatedReceiptService`) with the validated manifest and application version.
- Building opens no database connection, creates no KMS client and signs nothing (tested with spies). Nothing runs at import time.
- The runtime is frozen and exposes only `isReady()` and `create(input)`.
- **The handler never calls `receiptRuntime.get()` at the start of a request.** It calls it exactly once, inside the no-argument readiness callback, which the pipeline runs after Auth, policy and integration. The handler keeps that exact resolved runtime and uses it for `create()`.
- These requests never initialize or even request the receipt runtime (tested): non-POST, invalid body, policy override, no cookie, invalid session, policy failure and integration failure.
- The route reuses `serverPreInvocationDeps` and `serverReceiptRuntime` by reference.

## Request flow

1. One application request ID (`createApplicationRequestId`, checked with `isApplicationRequestId`) and one monotonic start time (`performance.now()`).
2. `preInvocationRequestFrom(request)` gives the pipeline only the method, Content-Type, body and one guest-source reader.
3. `runAuthenticatedPreInvocationPipeline`. Its readiness callback resolves the receipt runtime and returns its readiness; it never exposes `create()`.
4. On a pipeline failure, the response has the mapped status, the code and the request ID, and one allowlisted line is logged.
5. On success, exactly `{ actor, prompt, result }` goes to the runtime that the readiness callback resolved.
6. On a receipt failure, the response is 503 with one fixed code and the request ID.
7. On a confirmed insert, the response is 200 with `{ answer, receipt, persisted: true }`. The handler then drops its content references and logs one line.

### Cookies, headers and the query string

- The handler does not directly read cookie values or arbitrary headers, and it does not read the URL.
- The authoritative Auth adapter (`lib/auth/server.ts`, through `serverPreInvocationDeps`) **does** read the documented session cookies, to detect a session and to run the authoritative session lookup.
- The request view reads `Content-Type`, and its guest-source reader would read `CloudFront-Viewer-Address`; the authenticated entry point never calls that reader.
- Query parameters are ignored. They are never used as prompt, identity, policy, model, Region or configuration (tested with a canary query).

### Responses

- **Success (200):** exactly `{ "answer": "...", "receipt": { "payload": {...}, "receipt_hash": "...", "signature": {...} }, "persisted": true }`. The receipt is the strict, verified, frozen envelope copy that the receipt service used to derive the row.
- **Failure:** exactly `{ "error": "<CODE>", "request_id": "<uuid v4>" }`, and the same ID in the `X-Application-Request-Id` header. If no valid request ID can be generated, both the field and the header are omitted and the body is `{ "error": "SERVICE_UNAVAILABLE" }`.
- **Headers on every response:** `Content-Type: application/json`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, plus `Allow: POST` on 405. No provider request ID appears in any header.
- No streaming: each body is one `JSON.stringify` string.

| Outcome | Status | Code |
| --- | --- | --- |
| Pipeline failure | as in `PIPELINE_FAILURES` | the pipeline code |
| Receipt runtime not ready (configuration, manifest or key import) | 503 | `SERVICE_UNAVAILABLE` |
| Signing failure or verification mismatch (including a wrong but well-formed key ARN) | 503 | `NO_RECEIPT` |
| Store failure, unavailable insert, exhausted conflicts (at most 3 attempts) | 503 | `RECEIPT_PERSISTENCE_FAILED` |
| Composition failure, malformed or unknown runtime result, unexpected throw | 503 | `SERVICE_UNAVAILABLE` |

### Methods

The route exports `POST`, `GET`, `HEAD`, `PUT`, `PATCH`, `DELETE` and `OPTIONS`, all through the same handler. Non-POST methods get 405 `METHOD_NOT_ALLOWED` with `Allow: POST`, the fixed headers and `X-Application-Request-Id`. For `HEAD`, the tests check the status and headers only; no delivered body is required.

### Logging

There is one line per request, through the existing allowlisted logger. It contains `event`, `requestId`, `route`, `result`, `durationMs` and `policyId`. Depending on the outcome, it also has `inputTokens` and `outputTokens` after inference, `receiptId` on success, and `dependency`:

| Result | `dependency` |
| --- | --- |
| `INFERENCE_FAILED` | `bedrock` |
| `ADMISSION_UNAVAILABLE` | `database` |
| `NO_RECEIPT` | `kms` |
| `RECEIPT_PERSISTENCE_FAILED` | `database` |
| `SERVICE_UNAVAILABLE` (readiness or other) and every other code | none |

The dependency category is never part of a public response (tested on every failure). The tests check every line against canaries for the prompt, answer, owner ID, account, ARN, application version, provider request ID, cookie, query string and raw error text.

## Gap-filling choices

The original Task 8.2 instruction was cut off after the success contract. These choices fill the remaining gaps from the design (section 4.2 and section 10). The review corrections above replace earlier choices 4 (readiness was synchronous-only), 5 (repeated-character versions were refused) and 7 (`HEAD` relied on `GET`).

1. **Failure body:** `{"error","request_id"}`. The design says failures "contain a generated application request ID". The success body stays exactly the given contract, with no request ID.
2. **Receipt failure codes:** `NO_RECEIPT` and `RECEIPT_PERSISTENCE_FAILED`, both 503, as in design section 10. Both were already stable codes in design section 4.2, so no new public code was added. The receipt service's own `SERVICE_UNAVAILABLE` maps to the existing 503 `SERVICE_UNAVAILABLE`.
3. **Logger allowlist:** `result` also accepts the two receipt codes.
4. **Query string:** ignored rather than refused, so the method-first order of the pipeline stages stays the same.
5. **Non-POST methods:** exported explicitly, so every 405 carries the fixed headers and the request ID instead of the framework default.
6. **Request ID failure:** if the generator fails or returns an invalid value, the response is 503 `SERVICE_UNAVAILABLE` without a request ID, and no pipeline stage runs.

## Guard changes

The existing guards asserted that `app/api/infer` does not exist. They now allow exactly `app/api/infer/route.ts` and keep every other restriction:
- `tests/authenticated-receipt-guards.test.mjs`: the route's exact four imports, and only the route imports the runtime. Only the runtime imports the receipt modules, outside those modules themselves.
- `tests/bedrock-inference-guards.test.mjs`: the route never names Bedrock, the pipeline or the answer.
- `tests/kms-receipt-signer-guards.test.mjs`: the runtime is the only module besides the adapter that imports the signer, and it never imports the SDK. The ARN occurrences in the runtime are pinned.
- `tests/pre-invocation-guards.test.mjs`: the handler uses only the authenticated entry point.
- `tests/usage-admission-guards.test.mjs`: the route imports no driver and does not rebuild `serverPreInvocationDeps`.
- `tests/in-region-target-guards.test.mjs`: the route now exists. Tasks 7.4 and 8.2 stay open.

`tests/infer-route-guards.test.mjs` also pins the `HEAD` export, the single `receiptRuntime.get()` inside the readiness callback, the `importManifestKey` call before the store and signer, the all-zero-only version rule, the request-ID header and the dependency mapping.

## Validation

See the PR description for the command results on the final commit.

## Still pending for Task 8.2

- the live preflight comparing the KMS key's `GetPublicKey` fingerprint with the active manifest key;
- the comparison of `SOVEREIGNTY_APPLICATION_VERSION` with the reviewed head and the clean export commit;
- the preview variables `SOVEREIGNTY_KMS_KEY_ARN` and `SOVEREIGNTY_APPLICATION_VERSION`. Until both are set and well-formed, a deployed route answers 503 `SERVICE_UNAVAILABLE` to verified sessions, before admission and Bedrock;
- the real database run, a deployed run of the full path and live concurrency.

Each needs its own explicit authorization.
