# Bedrock adapter, structured logger and request ID (Task 7.3, local)

> **Superseded in part (2026-12-31, Task 7.M M4):** the adapter now targets the direct In-Region model `openai.gpt-oss-20b-1:0` in `eu-west-1` (no inference profile), parses and discards `reasoningContent` blocks, and refuses a response with no text block. An empty text answer stays valid, as described below (decision D5). The Nova EU profile described below is the historical Task 7.3 state; the deployed preview still uses it until M5. See `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.

- **Date:** 2026-12-30.
- **Status:** Task 7.3 is complete for implementation. Everything was tested locally with mocked Bedrock clients only.
- **Not done here:** live invocation, retention mode and CloudTrail correlation belong to the **Task 7.4** live-validation gate, which also records preliminary admission + Bedrock latency. Full-path latency and the closure of U-7 belong to **Task 8.3**.
- **AWS activity:** none. No deployment, Bedrock invocation, KMS call, database query, variable, IAM, role, mode or integration change.
- **No public route:** `/api/infer` does not exist, so no model output can reach a client.

## Dependency

| Package | Version | Licence | Notes |
| --- | --- | --- | --- |
| `@aws-sdk/client-bedrock-runtime` | 3.1199.0 (exact pin) | Apache-2.0 | Official AWS SDK v3, the latest release, Node `>=20` |

- **Install:** with `--ignore-scripts`. It adds 4 lock packages, all Apache-2.0 with no install script. The rest of its tree (the credential providers and Smithy core) was already present through `@aws-amplifygen3/auth-js`.
- **Audit:** unchanged: 3 entries for the one documented advisory GHSA-q747-mqgr-4gh7. No new distinct high or critical finding.
- **Server-only:** imported only by `lib/server/bedrock-inference.mjs`, and absent from the browser bundle. No second Bedrock library exists.

## Files

| File | Role |
| --- | --- |
| `lib/server/bedrock-inference.mjs` | The adapter: input revalidation, the Converse request, response parsing, error categories |
| `lib/server/structured-log.mjs` | The one allowlisted logger |
| `lib/server/request-id.mjs` | Application request IDs |
| `lib/server/lazy-value.mjs` | One lazily created value per server instance |
| `lib/server/pre-invocation.ts` | Adds `serverPreInvocationDeps`, the composition with the real Bedrock adapter |
| `lib/inference/pipeline.mjs` | Typed inference contract and fixed failure categories |

## Adapter contract

`createBedrockInference().invoke(input)` implements the Task 7.1 inference interface.

**Input revalidation:** the input is revalidated even though the pipeline already checked it.
- It must be a plain object (prototype `Object.prototype`). `Reflect.ownKeys` must return exactly the five string keys `profileId`, `sourceRegion`, `prompt`, `maxOutputTokens` and `stream`. A symbol or any extra key, enumerable or not, refuses the input.
- Each expected field must be an own **enumerable** data property: a non-enumerable expected field, or an accessor, refuses. Getters are never run, and each value is read once.
- Any reflection failure, including a hostile or revoked Proxy, returns `null` rather than throwing.
- The values must be exactly `eu.amazon.nova-2-lite-v1:0`, `eu-west-1`, a Unicode-scalar prompt of 1–4,000 UTF-8 bytes, `512` and `false`.
- Anything else returns `invalid_input` before any client is created.

**Request** (exactly; no system prompt, tools, guardrail, request metadata or additional fields):

```text
ConverseCommand {
  modelId: "eu.amazon.nova-2-lite-v1:0",
  messages: [{ role: "user", content: [{ text: <exact prompt> }] }],
  inferenceConfig: { maxTokens: 512, temperature: 0 }
}
```

**Client:** `BedrockRuntimeClient({ region: "eu-west-1", maxAttempts: 1 })`.
- It is created lazily on the first `invoke`, then reused.
- A failed creation is not cached.
- No streaming command, and no other command, is imported.

## Timeout and attempts

- **One SDK attempt:** `maxAttempts: 1`, with no application retry and no fallback model, profile or Region.
- **Timer:** one `AbortController` per invocation, with a **45 s** timer, below the Amplify 60 s compute limit. The timer is cleared in `finally` on every path.
- **Timeout result:** a timeout, or any error after the abort fires, maps to `timeout`.
- **Throttling:** not retried. It maps to `throttled`.

## Response validation

Success requires every one of these:

- **Request ID:** `$metadata.requestId` is a printable identifier of 8–128 characters (`[A-Za-z0-9][A-Za-z0-9._:-]*`). *(Since Task 8.2 this check is the shared `isProviderRequestId` in `lib/inference/provider-request-id.mjs`, `^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$`, which the receipt layer also uses unchanged.)*
- **Message:** `output.message` exists, and `role` is exactly `assistant`. A missing role is refused.
- **Content:** a non-empty array of at most 64 blocks.
  - Each block's own keys (`Reflect.ownKeys`) are exactly the one string key `text`, which must be an own **enumerable** data property. Inherited `text`, a non-enumerable `text`, an accessor (whose getter is never run), and any symbol or extra key, enumerable or not, all refuse the response.
  - The text is read once, and that value must be a Unicode-scalar string.
  - A tool-use, image, reasoning or other block refuses the whole response, and so does any reflection failure.
- **Answer size:** bytes are added up block by block, and a block is refused **before** it is appended if the total would exceed **16 KiB** of UTF-8.
- **Tokens:** `usage.inputTokens` and `usage.outputTokens` must pass the shared `isNonNegativeSafeInteger` primitive, which also refuses `-0`, and `outputTokens` is at most 512.
- **Stop reason:** `end_turn` or `max_tokens`. Every other reason is refused: `tool_use`, `stop_sequence` (no stop sequences are configured), `guardrail_intervened`, `content_filtered`, the malformed-output reasons and `model_context_window_exceeded`.

Any failure returns `invalid_response`. The parser is total: any hostile reflection or access on the response, such as a revoked Proxy or a throwing getter, also returns `invalid_response`, and the caught exception is never read, logged or returned.

- **Text blocks:** several text blocks are concatenated in order, with nothing inserted. The model text is never trimmed, normalized or otherwise changed.
- **Empty answer:** an empty answer (`""`) is accepted when the structure is otherwise valid, which matches Task 5.2, where an empty response is a valid binding input. At least one text block is still required.

**Internal result** (deeply frozen):

```text
{ ok: true, value: { answer, providerRequestId, inputTokens, outputTokens, stopReason } }
```

No raw SDK metadata is returned: no `$metadata`, `metrics`, `trace`, `additionalModelResponseFields` or `totalTokens`.

## Errors

The adapter returns `{ ok: false, category }` and never throws. The category comes **only from the error's `name`**; the message, stack, cause, metadata and request ID of an error are never read. If reading `name` itself throws (a hostile getter or Proxy), the category is `error`, the call still returns the typed failure, and the timer is still cleared.

| Category | From |
| --- | --- |
| `access_denied` | `AccessDeniedException` |
| `throttled` | `ThrottlingException`, `ServiceQuotaExceededException` |
| `timeout` | the abort timer, `AbortError`, `TimeoutError`, `ModelTimeoutException` |
| `service_unavailable` | `ServiceUnavailableException`, `InternalServerException`, `ModelNotReadyException` |
| `misconfigured` | `ValidationException`, `ResourceNotFoundException` |
| `invalid_response` | response validation failure |
| `invalid_input` | input revalidation failure |
| `error` | anything else, including network errors and client creation failure |

**Pipeline mapping:** the pipeline now requires a typed `{ ok: true, value }`. Anything else, or a thrown error, is the public `503 {"error":"INFERENCE_FAILED"}`. The internal outcome keeps the category only when it is one of these fixed values, so it can be logged; the response body never contains it. The adapter does not log.

## Structured logger

`createLogger({ sink, clock }).log(fields)` writes **one JSON line**.

**How it reads input:** it reads only the allowlisted names, through property descriptors, so it never enumerates the input and never invokes a getter. A value that fails its check is omitted, and logging never throws.

**Allowlist** (the only fields ever written, in this order, after a generated `timestamp`):

| Field | Allowed value |
| --- | --- |
| `event` | `inference.request` |
| `requestId` | lowercase UUID v4 |
| `route` | `/api/infer` |
| `result` | `OK` or a pipeline error code |
| `durationMs` | integer 0–600,000 |
| `inputTokens`, `outputTokens` | integer 0–1,000,000 |
| `policyId` | `eu-only-v1` |
| `receiptId` | lowercase UUID v4 |
| `dependency` | an inference failure category, or `admission_unavailable` |

**Never written,** even when present in the input: prompt, answer, email, user or owner ID, IP or header, HMAC or pseudonym, cookie, token, authorization, session, backend URL or key, model response, provider error message, SDK object, stack, provider request ID, and any other field.

**Sink:** the default sink is `console.info(line)`, which is the only `console` use in `app/` and `lib/`.

## Application request ID

`createApplicationRequestId()` returns `crypto.randomUUID()` only when it is a lowercase UUID v4, and `null` otherwise, including when the generator throws. The caller fails closed on `null`.

- **No input:** it takes no input, apart from a generator seam used by tests.
- **Not an identifier:** it is neither an AWS request ID nor a user identifier, so it is safe for future error responses and logs.
- **No route:** it isn't wired to a route yet.

## Composition and singleton

`lib/server/pre-invocation.ts` exports `serverPreInvocationDeps`, which is `createLazyValue(() => createPreInvocationDeps(createBedrockInference()))`.

- **Nothing at import:** importing it does no work.
- **One build per instance:** the first `get()` builds the dependencies once per server instance. Later requests reuse them: the admission adapter and its db-js connector, and the Bedrock adapter and its client, which is created on the first call.
- **No stored content:** no prompt, answer or request cache is stored in module state.
- **Future route:** the future route must call `serverPreInvocationDeps.get()` and never rebuild per request. A guard enforces the lazy-value form.

## Receipt-or-nothing boundary

- **No public answer:** Task 7.3 exposes no answer. The pipeline's internal success outcome `{ ok, actor, result }` *(now `{ ok, actor, prompt, result }`, Task 8.2)* goes to Task 8 signing and persistence.
- **Order:** no public success response may exist before a signed receipt, and the required persistence, succeed.
- **No route:** `/api/infer` is absent, and no unsigned-answer endpoint exists.
- **Guard:** it fails if any `app/` file references the adapter, the composition, the pipeline, `lib/server`, `lib/inference`, `answer` or `providerRequestId`.

## Tests

**`tests/bedrock-inference.test.mjs` (36 tests):**
- **Request and client:** the exact command, profile, Region, prompt, cap and temperature; no tool, system or guardrail fields; one send; a 45 s timer that is always cleared; a real client configured with `eu-west-1` and `maxAttempts` 1; the client created lazily once; one controller per call.
- **Input:** 19 refused cases, including accessor input.
- **Parsing:** single and multiple text blocks (untouched text); an empty answer; the role; 29 invalid response shapes; stop reasons; no raw metadata in the result.
- **Errors:** 17 error inputs, including real SDK exception classes, with no leakage, no retry, and message and stack never read; the timeout abort; client creation failure.
- **Logger:** the exact allowlist; prohibited and unknown fields; no getter invocation; Proxy reads limited to allowlisted names; invalid values omitted; sink, clock and hostile-input failures; the default sink.
- **Request ID:** 1,000 unique v4 values; the injected source; invalid generators.
- **Pipeline with the real adapter:** success after admission; no Bedrock call without admission; fixed 503 categories; malformed typed results.
- **Lazy value:** semantics, including failures that are not cached.
- **Strictness regressions (added after review):**
  - input with an extra symbol or non-enumerable key;
  - input Proxies whose `ownKeys`, `getOwnPropertyDescriptor` or `getPrototypeOf` throws;
  - input getters never run;
  - inherited, accessor (getter never called), non-enumerable `text`, symbol-extra, non-enumerable-extra and hostile-Proxy text blocks;
  - a non-enumerable expected input field, for each of the five fields;
  - revoked Proxies for the output, message, content block, metadata and usage, plus a throwing output getter: all `invalid_response`. Through the adapter, a revoked block gives `invalid_response` and a wholly revoked output gives the typed `error` (promise resolution reads its `then`), with the timer cleared in both cases;
  - the per-block byte limit;
  - a missing role;
  - `-0` token counts;
  - an error whose `name` getter throws, giving `{ ok: false, category: "error" }` with the timer cleared.
- **Side effects:** no console output or network.

**`tests/bedrock-inference-guards.test.mjs` (9 source guards).** Each fails if:
- the SDK appears outside the adapter or in client code;
- any streaming or other invocation command appears;
- another profile, model or Region appears, a fallback or retry appears, or `maxAttempts` differs from 1;
- the timer is missing or not cleared;
- the adapter logs or reads an error's message, stack or metadata;
- the result contains raw metadata;
- `console` appears anywhere except the logger sink;
- the logger enumerates its input or allowlists a prohibited name;
- `app/` can expose the answer, or `/api/infer` exists;
- Task 7.4 is checked.

**Updated existing tests:**
- **Mocks:** the Task 7.1 and Task 7.2 inference mocks now return the typed `{ ok: true, value }` shape.
- **Composition guard:** it allows the one lazy value instead of forbidding a model adapter.
- **Completion guards:** they now require Tasks 7.2 and 7.3 complete with evidence, and Task 7.4 open.

**Mutations:** each was applied temporarily, the relevant tests were run, and the source was restored and hash-checked.

| Mutation | Result |
| --- | --- |
| Foundation model instead of profile | caught (3) |
| Streaming command | caught (2) |
| `maxTokens` 1024 | caught (3) |
| Timeout removed | caught (2): the timeout test now has its own 5 s limit, so this fails instead of hanging |
| `maxAttempts` 3 | caught (3) |
| Prompt logged | caught (3) |
| Output logged | caught (3) |
| Raw SDK error returned | caught (5) |
| Tool block skipped instead of refused | caught (2) |
| Token validation skipped | caught (1) |
| Answer exposed in an `app/api/infer` route | caught (4) |
| Dependencies rebuilt per request | caught (1) |
| Bedrock client created per call | caught (1) |
| Inherited or accessor `text` accepted (review) | caught (2) |
| Throwing `name` allowed to escape (review) | caught (1) |

One weaker variant of "accept tool block" survived. It changed only the `text` type check, and the separate Unicode-string check still refused the block, so the behavior did not change. The realistic variant above, which skips tool blocks, is caught.

**Full suite:** 365 Node tests pass. Browser harnesses: 17/17, 17/17, 40/40.

## Status

| Item | Status |
| --- | --- |
| Task 7.3 | **Complete (implementation)** |
| Task 7.4 | Not started. Plan and gates G0–G7: `docs/evidence/inference/task-7-4-live-validation-plan.md`. It can close **U-2** (cumulative evidence only), **U-3** (only with G0 authoritative AWS documentation or a Support answer; no deployment or invocation before G0) and **U-5** (the provider request ID plus invocation-start timestamp for the CloudTrail `inferenceRegion` correlation). It also records preliminary cold/warm admission + Bedrock latency, but **does not close U-7**. It runs only through a temporary, token- and expiry-gated preview harness on a branch that is never merged. The harness sends a fixed server-side synthetic prompt, and returns an allowlisted `no-store` diagnostic response with no prompt and no answer. **Any Task 7.4 deployment or live execution still requires explicit Product Owner authorization.** |
| U-7 | Open. It closes in **Task 8.3**, which measures the full authenticated receipt-or-nothing path (Bedrock → KMS → required database persistence) |
| `/api/infer` | Absent. The permanent public route belongs to Task 8, after signing and persistence |
