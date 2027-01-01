# Authenticated `POST /api/infer`: local implementation (Task 8.2, route phase)

> **Later status (2026-12-31, fix validated):** a chain-order defect found in Task 8.3 reopened Task 8.2; the fix was deployed as `5d3hxlyexp` (`474a5d8035759fef35375624f7fb23d61f7201cf`) and validated live past sequence 10. **Task 8.2 closes again.** Evidence: [`receipt-failure-and-latency-live.md`](receipt-failure-and-latency-live.md).

> **Later status (2026-12-31):** the route was then deployed to preview as deployment `t6plmizzol` and passed live acceptance: one single live receipt run and one three-request concurrency run. **Task 8.2 now passes.** Evidence: [`authenticated-infer-route-live.md`](authenticated-infer-route-live.md). The body below is kept unchanged as the historical local-only record; its "Task 8.2 stays open" and "zero AWS activity" statements describe the local phase only.

- **Date:** 2026-12-31. Revised twice the same day after review:
  - PR #41 corrections: manifest key import, async readiness, KMS ARN and version limits, request-ID header, dependency logging, cookie and query wording;
  - final boundary validation: the strict runtime-success reader in the handler, the complete `importManifestKey` result, and the store and signer products.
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
| `lib/server/strict-data.mjs` | `readStrictData`: exact own enumerable data properties of a plain, non-Proxy object |
| `lib/inference/pipeline.mjs` | Adds `runAuthenticatedPreInvocationPipeline`, sharing the existing stages |
| `lib/server/structured-log.mjs` | `result` also accepts `NO_RECEIPT` and `RECEIPT_PERSISTENCE_FAILED`; `dependency` also accepts `bedrock`, `kms` and `database` |
| `tests/authenticated-pipeline.test.mjs` | 29 tests: both entry points and the awaited readiness check |
| `tests/receipt-runtime.test.mjs` | 106 tests: configuration, manifest key import and CryptoKey result, store and signer products, async lazy construction |
| `tests/infer-handler.test.mjs` | 92 tests: the full flow over fakes, the real receipt service and a mocked KMS client, and the strict success reader |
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

### The `importManifestKey` result

The runtime does not trust `ok: true` alone. It requires:
- exactly `{ ok, value }`: a plain, non-Proxy object with only these two own enumerable data properties (no symbols, extras or accessors);
- `ok === true`;
- `value` is a real Web Crypto `CryptoKey`. Its getters are brand-checked, so a plain look-alike object or `Object.create(CryptoKey.prototype)` is refused;
- `type === "public"`, `extractable === false`, algorithm exactly ECDSA with `namedCurve` P-256, and usages exactly `["verify"]`.

SPKI parsing and fingerprint calculation stay in the existing `importManifestKey`; they are not reimplemented. The positive test uses the real import of the committed manifest.

| Import result (tested) | Result |
| --- | --- |
| Real import of the committed manifest key | ready |
| `{ ok: true }`, `{ ok: true, value: null }`, `{ ok: true, value: undefined }` | not ready |
| Plain fake key object; fake with `CryptoKey.prototype` | not ready |
| P-384 key; extractable P-256 key; P-256 key with no usage; ECDH P-256 key; private key | not ready |
| Extra result field; accessor `value`; symbol field; Proxy result; `ok: false` | not ready |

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
- The runtime reports ready only after these steps, in this order (each pinned by a guard):
  1. environment shape validation;
  2. manifest structural validation;
  3. active-key selection;
  4. the fingerprint and P-256 import, with the complete result check above;
  5. `createStore()`, called once. The product must be exactly `{ readLatest, insertComplete }`, both functions;
  6. `createSigner({ keyArn, keyId })`, called once with the validated ARN and the active key ID. The product must be exactly `{ sign }`, a function;
  7. construction of the receipt service. Its product must be exactly `{ create }`, a function.
- **Store and signer products:** each must be a plain, non-Proxy object with only those own enumerable data properties. Missing, `null`, non-object, extra-field, symbol, accessor, non-function, Proxy and class-instance products, and throwing factories, all give the not-ready runtime. A bad store stops before the signer factory runs; a bad signer stops before the service is built.
- **No connection while validating:** the real store and signer create their database connector and KMS client lazily on first use, so validating the wrappers opens no connection and creates no client (tested with spies).
- **What the service gets:**
  - a fresh frozen store holding the validated `readLatest` and `insertComplete`;
  - a signer factory that returns the fresh frozen validated signer only for the exact active key ID. Any other requested ID gets `null`, an invalid candidate, so the service fails closed (tested directly);
  - the validated manifest copy and application version.
- Each valid factory (key import, store, signer, service) runs exactly once during the shared async initialization (tested with three concurrent `get()` calls).
- Building opens no database connection, creates no KMS client and signs nothing. Nothing runs at import time.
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
7. On a runtime success, the handler reads the result strictly (see below). Only that validated copy is serialized as 200 `{ answer, receipt, persisted: true }` and used for the logged `receiptId`. Anything malformed is 503 `SERVICE_UNAVAILABLE`. The handler then drops its content references and logs one line.

### Strict reading of the runtime result

`readConfirmedReceipt` returns a fresh frozen `{ answer, envelope }` or `null`:
- the result must be exactly `{ ok: true, value }`, and `value` exactly `{ answer, envelope }`. Both must be plain, non-Proxy objects with only those own enumerable data properties. Symbols, extras, missing fields, accessors (never run), arrays, class instances, Proxies (including revoked ones) and reflection failures are refused;
- `answer` must be well-formed Unicode within the receipt source bounds: 0 to 16 KiB of UTF-8. The empty answer is valid (decision D5);
- `envelope` must pass `validateReceiptEnvelopeV2`. Only the validator's strict, deeply frozen copy is used afterwards; the runtime's original envelope object is never serialized (tested with a Proxy that records every `[[Get]]`: none happens).

A runtime failure keeps its code only if it is exactly `{ ok: false, error }` with a known code. Anything else is `SERVICE_UNAVAILABLE`.

**Scope of this check:** it validates the shape of a trusted service result before serialization. It supplements, and does not replace, the receipt service's own post-signature verification against the manifest and its confirmed insert. The handler does not independently prove that the row was persisted; that rests on the service, which returns success only after the store reports `inserted`.

| Runtime result (tested) | Response |
| --- | --- |
| Strict v2 envelope and answer from the real service | 200 with the validated copy |
| The same with an empty answer, or exactly 16 KiB of UTF-8 | 200 |
| Malformed envelope, schema-v1 envelope, extra envelope or payload field | 503 `SERVICE_UNAVAILABLE` |
| Extra result or value field; missing value, answer or envelope; `ok: "true"` | 503 `SERVICE_UNAVAILABLE` |
| Accessor answer, envelope or value; symbol on the result or value | 503 `SERVICE_UNAVAILABLE` |
| Array, class-instance, Proxy or revoked-Proxy result or value | 503 `SERVICE_UNAVAILABLE` |
| Lone-surrogate, oversized or non-string answer | 503 `SERVICE_UNAVAILABLE` |
| Failure with an extra field or an accessor `error` | 503 `SERVICE_UNAVAILABLE` |

None of these 503 bodies contains `answer`, `receipt` or `persisted`.

### Cookies, headers and the query string

- The handler does not directly read cookie values or arbitrary headers, and it does not read the URL.
- The authoritative Auth adapter (`lib/auth/server.ts`, through `serverPreInvocationDeps`) **does** read the documented session cookies, to detect a session and to run the authoritative session lookup.
- The request view reads `Content-Type`, and its guest-source reader would read `CloudFront-Viewer-Address`; the authenticated entry point never calls that reader.
- Query parameters are ignored. They are never used as prompt, identity, policy, model, Region or configuration (tested with a canary query).

### Responses

- **Success (200):** exactly `{ "answer": "...", "receipt": { "payload": {...}, "receipt_hash": "...", "signature": {...} }, "persisted": true }`. The receipt is the handler's strict `validateReceiptEnvelopeV2` copy of the envelope that the receipt service verified and used to derive the inserted row.
- **Failure:** exactly `{ "error": "<CODE>", "request_id": "<uuid v4>" }`, and the same ID in the `X-Application-Request-Id` header. If no valid request ID can be generated, both the field and the header are omitted and the body is `{ "error": "SERVICE_UNAVAILABLE" }`.
- **Headers on every response:** `Content-Type: application/json`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, plus `Allow: POST` on 405. No provider request ID appears in any header.
- No streaming: each body is one `JSON.stringify` string.

| Outcome | Status | Code |
| --- | --- | --- |
| Pipeline failure | as in `PIPELINE_FAILURES` | the pipeline code |
| Receipt runtime not ready (configuration, manifest or key import) | 503 | `SERVICE_UNAVAILABLE` |
| Signing failure or verification mismatch (including a wrong but well-formed key ARN) | 503 | `NO_RECEIPT` |
| Store failure, unavailable insert, exhausted conflicts (at most 3 attempts) | 503 | `RECEIPT_PERSISTENCE_FAILED` |
| Composition failure, a malformed import result, store, signer or service product, a malformed or unknown runtime result, unexpected throw | 503 | `SERVICE_UNAVAILABLE` |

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

`tests/infer-route-guards.test.mjs` also pins:
- the `HEAD` export;
- the single `receiptRuntime.get()` inside the readiness callback;
- the seven readiness steps in their fixed order, with one `createStore()` and one `createSigner({ keyArn, keyId })`;
- the CryptoKey checks and the key-ID-bound signer factory;
- the strict success reader, and that only `confirmed` is serialized and logged;
- the all-zero-only version rule;
- the request-ID header;
- the dependency mapping.

`tests/authenticated-receipt-guards.test.mjs` now lets the handler import exactly one name, `RECEIPT_SOURCE_LIMITS` (the answer bounds), from the payload module, and nothing from the store, orchestrator or key selection.

## Validation

See the PR description for the command results on the final commit.

## Still pending for Task 8.2

- the live preflight comparing the KMS key's `GetPublicKey` fingerprint with the active manifest key;
- the comparison of `SOVEREIGNTY_APPLICATION_VERSION` with the reviewed head and the clean export commit;
- the preview variables `SOVEREIGNTY_KMS_KEY_ARN` and `SOVEREIGNTY_APPLICATION_VERSION`. Until both are set and well-formed, a deployed route answers 503 `SERVICE_UNAVAILABLE` to verified sessions, before admission and Bedrock;
- the real database run, a deployed run of the full path and live concurrency.

Each needs its own explicit authorization.
