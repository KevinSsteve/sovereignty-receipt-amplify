# Pre-invocation request and policy pipeline (Task 7.1)

- **Date:** 2026-12-30.
- **Status: Task 7.1 is complete.** The AT-4 application half passes in **local deterministic tests**. No deployed application evidence exists yet.
- **AWS activity:** none. No deployment, variable, Bedrock, KMS, database, IAM, integration or permission-mode operation was run. Every adapter in the tests is a mock.

## Boundary

The pipeline is a **pure server module with injected adapters**. There is **no public route**: `app/api/infer` does not exist, and no file under `app/` imports the pipeline.

The route was deferred because that is the simpler boundary. (Update 2026-12-30: the permanent route belongs to Task 8, after signing and persistence, not Task 7.3.) With no route, nothing deployable can reach a model, and no placeholder adapter is needed.

| File | Role |
| --- | --- |
| `lib/http/bounded-body.mjs` | Bounded byte-stream reader and JSON content-type check |
| `lib/inference/policy.mjs` | Immutable server policy, policy validation, integration-config validation |
| `lib/inference/pipeline.mjs` | `runPreInvocationPipeline`, the fixed failure catalog, `failureResponse` |
| `lib/inference/request-boundary.mjs` | Narrow view of a web `Request`: method, `Content-Type`, body stream, and one header reader |
| `lib/auth/server.ts` | `createSessionAuthAdapter()`, which wraps the existing `getSessionCookies()` and `getAuthenticatedIdentity()` |

The pipeline never receives the `Request` object, the cookie jar or the header map.

## Pipeline order

No later stage runs when an earlier one fails.

| # | Stage | Failure |
| --- | --- | --- |
| 1 | Method `POST`, then `Content-Type` | 405 `METHOD_NOT_ALLOWED` (`Allow: POST`); 400 `INVALID_REQUEST`. The body is cancelled unread |
| 2 | Bounded raw-body read (32 KiB) | 400 `INVALID_REQUEST` |
| 3 | Strict Task 5.1 `parseInferenceRequest` | 400 `INVALID_REQUEST` |
| 4 | Policy-override classification (parser's `POLICY_DENIED`) | 403 `POLICY_DENIED` |
| 5 | Authoritative Auth classification | 401 `INVALID_SESSION` |
| 6 | Server policy object and integration configuration | 503 `POLICY_UNAVAILABLE` |
| 7 | Guest `CloudFront-Viewer-Address` presence (guests only) | 503 `GUEST_SOURCE_UNAVAILABLE` |
| 8 | Mandatory usage admission | 429 `RATE_LIMITED`, 503 `ADMISSION_UNAVAILABLE`, 503 `GUEST_SOURCE_UNAVAILABLE` |
| 9 | Inference adapter, only on `admitted` | 503 `INFERENCE_FAILED` |

Stage 5 calls Auth only for input that passed stages 1–4. Stage 8 runs only after request, policy, configuration and guest-source checks pass.

## Request and body bounds

- **Method:** exactly `POST`, case-sensitive.
- **Content type:** `application/json`, optionally with a single `charset=utf-8` parameter (case-insensitive, optionally quoted). Anything else is refused, including other charsets, extra parameters, `+json` types and values over 128 characters.
- **Body bound:** at most 32,768 raw bytes. Bytes are counted as chunks arrive. The stream is cancelled at the first chunk that would exceed the limit, so byte 32,769 is never kept.
- **No full buffering:** `request.text()`, `json()`, `arrayBuffer()`, `blob()` and `formData()` are never called.
- **Fail closed:** non-byte chunks, stream errors and a missing body fail closed.
- **Parsing:** the bytes go to `parseInferenceRequest`, which decodes UTF-8 fatally. It rejects malformed JSON, duplicate keys, lone surrogates, non-objects, unknown fields, an empty or non-string prompt, and a prompt over 4,000 UTF-8 bytes.
- **Override families (403):** `owner`, `owner_id`, `user`, `user_id`, `role`, `model`, `model_id`, `profile`, `profile_id`, `region`, `policy`, `policy_id`, `provider`, `application`, `application_id`, `key_id`. These match case-insensitively, ignoring `_` and `-`.

## Error and status contract

Every response body is exactly `{"error":"<CODE>"}`. Headers are `Content-Type: application/json`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, plus `Allow: POST` on 405.

| Status | Code |
| --- | --- |
| 400 | `INVALID_REQUEST` |
| 401 | `INVALID_SESSION` |
| 403 | `POLICY_DENIED` |
| 405 | `METHOD_NOT_ALLOWED` |
| 429 | `RATE_LIMITED` |
| 503 | `POLICY_UNAVAILABLE`, `GUEST_SOURCE_UNAVAILABLE`, `ADMISSION_UNAVAILABLE`, `INFERENCE_FAILED`, `SERVICE_UNAVAILABLE` |

- **What responses never contain:** parser detail, input, prompt, user ID, header, address, provider detail or exception text.
- **No thrown errors escape:** each adapter call is wrapped, and an outer catch maps anything unexpected to 503 `SERVICE_UNAVAILABLE`.
- **Unknown outcomes:** `failureResponse` maps any unrecognized outcome to that same 503.
- **Request ID:** responses carry no application request ID yet. The design's generated request ID comes with the structured logger in Task 7.3.

## Auth classification

| Session state | Result |
| --- | --- |
| No documented session cookie | Guest. No Auth lookup is made |
| Cookie present, lookup resolves to a verified user | Authenticated actor with an internal `userId` |
| Cookie present but invalid, expired, unverified, lookup error, or cookie check throws | 401 `INVALID_SESSION`. **Never downgraded to guest** |

The real adapter uses the existing boundary: documented session-cookie names (`isSessionCookieName`) and `createServerAuth(...).getUser()` through `resolveAuthenticatedUser`, which requires `emailVerified === true`.

- **Transient user ID:** `userId` stays in server memory inside the internal outcome. It is not sent to admission or inference, and it is never returned or logged.
- **No caller-supplied identity:** owner, user and role fields in the body are denied at stage 4, before Auth runs.

## Immutable policy

`INFERENCE_POLICY` is deeply frozen:

| Field | Value |
| --- | --- |
| `policyId` | `eu-only-v1` |
| `provider` | `amazon-bedrock` |
| `sourceRegion` | `eu-west-1` |
| `profileId` | `eu.amazon.nova-2-lite-v1:0` |
| `foundationModelId` | `amazon.nova-2-lite-v1:0` |
| `requestedGeography` | `EU` |
| `destinationRegions` | `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1`, `eu-west-3` |
| `maxOutputTokens` | 512 |
| `streaming` | `false` |

- **Validation:** `isApprovedPolicy` compares every field with an independent literal copy. It requires a frozen object and a frozen destination array, with exact keys and data properties (no accessors), and checks that `profileId` starts with `eu.` and equals `eu.` + `foundationModelId`.
- **Residency:** the `eu.` prefix is an additional check, not the residency proof. The destination set is pinned source data, and a test asserts it equals `infra/iam/bedrock-profile.json`.
- **Integration configuration:** `BEDROCK_MODEL_ID` must equal the profile ID, and `BEDROCK_REGION` must equal `eu-west-1`, with no trimming, case folding or prefix match. Only these two variables are read.
- **Failure:** absent or mismatched configuration returns 503 `POLICY_UNAVAILABLE`, with zero admission and zero inference calls.
- **No fallback:** there is no fallback profile, model or Region. The source contains no ARN or account identifier.

## Guest-source boundary

- **Header:** only `CloudFront-Viewer-Address` is read, through `readGuestSource()`. The request boundary can read only `content-type` and this header.
- **Structural check only:** the value must be a single string of 3–64 characters, from `[0-9A-Fa-f.:[\]]` only, containing `:`.
  - A comma is refused. `Headers.get` joins repeated lines with `, `, so a repeated header is always refused.
  - Whitespace, letters outside hex, and zone IDs are refused.
  - No IPv4 or IPv6 parsing or normalization happens here. That is Task 7.2.
- **Failure:** a missing, repeated or structurally malformed value returns 503 `GUEST_SOURCE_UNAVAILABLE` before admission.
- **Where the value goes:** it travels only to admission, as `cloudFrontViewerAddress`. It is never sent to inference, returned or stored.
- **No fallback:** `X-Forwarded-For`, `Forwarded`, `X-Real-IP` and `True-Client-IP` are never read.
- **Authenticated requests:** they do not need or read the header.

## Admission interface

`admission.admit(request)` receives one frozen object:

- authenticated: `{ actorType: "authenticated", scope: "deployment_day" }` (no user ID);
- guest: `{ actorType: "guest", cloudFrontViewerAddress: "<raw header value>" }` (no other header, no prompt).

| Result | Pipeline |
| --- | --- |
| `admitted` | Inference may run |
| `rate_limited` | 429 `RATE_LIMITED` |
| `invalid_guest_source` | 503 `GUEST_SOURCE_UNAVAILABLE` |
| `unavailable`, any other value, or a thrown error | 503 `ADMISSION_UNAVAILABLE` |

The inference call site is reachable only after the `admitted` check. Task 7.2 implements the database adapter.

## Inference interface

`inference.invoke(input)` receives one frozen object:

```text
{ profileId: "eu.amazon.nova-2-lite-v1:0", sourceRegion: "eu-west-1",
  prompt, maxOutputTokens: 512, stream: false }
```

- **Server-owned values:** every field except `prompt` comes from the approved policy object.
- **Not passed:** caller model, profile or Region; any fallback; owner or user fields; the guest address; cookies or tokens; the request object.
- **Errors:** a thrown adapter error returns 503 `INFERENCE_FAILED`.
- **Real adapter:** none exists in Task 7.1. The success outcome `{ ok: true, actor, result }` is internal only. *(Updated 2026-12-30 for Task 8.2: it is now `{ ok: true, actor, prompt, result }`, where `prompt` is the exact validated prompt kept in server memory for the content binding. It is still internal only, and failure outcomes still carry no prompt. See `docs/evidence/receipts/authenticated-persistence-local.md`.)*

## Zero-call guarantees

| Failing stage | Session check | Auth lookup | Config read | Admission | Inference |
| --- | --- | --- | --- | --- | --- |
| Method, content type, parse, override | 0 | 0 | 0 | 0 | 0 |
| Invalid session | 1 | 1 | 0 | 0 | 0 |
| Invalid policy object | 1 | 0 (guest) | 0 | 0 | 0 |
| Invalid integration config | 1 | 0 (guest) | 1 | 0 | 0 |
| Guest source missing | 1 | 0 | 1 | 0 | 0 |
| Rate limited / admission unavailable | 1 | 0 | 1 | 1 | 0 |
| Success | 1 | 0 or 1 | 1 | 1 | 1 |

## Tests

**`tests/pre-invocation-pipeline.test.mjs` (34 tests):**
- **Request:** non-POST methods, content types, a body of exactly 32 KiB accepted, byte 32,769 cancelling the stream (at chunk sizes 1, 1000, 32768 and 65536), an endless stream, bytes counted rather than characters, a missing body, non-byte chunks and stream errors.
- **Parser cases:** malformed and overlong UTF-8, a lone surrogate, duplicate key, wrong shape, empty prompt, prompts of 4,000 and 4,001 bytes, unknown fields, and all override families with several value types.
- **Ordering:** a stage-by-stage call-count table, unrecognized admission results, inference exactly once after admission, and the read position of the guest source.
- **Auth:** verified, absent, invalid, expired, unverified, missing verification, empty ID, lookup throws and cookie check throws. Body owner, user and role fields cannot change identity.
- **Guest source:** run with a real `Request` and a spying `Headers`. Covers missing, empty, duplicate header, comma list, whitespace, no port, letters, zone ID and too long. Also checks that the exact value reaches admission, that no XFF, `Forwarded`, `X-Real-IP` or `True-Client-IP` fallback exists, and that authenticated requests pass without the header.
- **Config:** exact config accepted. Rejected: global, other-EU, US, direct-model, case and whitespace variants, wrong Region, non-EU Region, absent or empty variables, and a throwing reader.
- **Policy:** immutability; the match with `bedrock-profile.json`; 20 altered policies, including the destination set, the output cap, streaming and an accessor-based copy.
- **Response and privacy:** fixed statuses, bodies and headers; no prompt, user ID, address or raw error in any failure; no throw on broken input; adapters receive only the expected fields; nothing is mutated.
- **Side effects:** zero console calls and zero `fetch` calls across the whole file.

**`tests/pre-invocation-guards.test.mjs` (12 source guards).** Each fails if:
- a Task 7.1 module imports a non-relative module, the AWS SDK or db-js, or contains a Bedrock or KMS call, a network API or `process.env`;
- any module logs;
- streaming appears;
- a model or profile literal other than the approved one appears, or the word "fallback";
- the inference input uses anything but `approved.*` and a fixed `stream: false`;
- inference is not gated by the single `admitted` check after the single admission call;
- any header other than `CloudFront-Viewer-Address` is used as a guest source;
- the guest address flows anywhere but the admission request;
- `app/api/infer` exists or `app/` imports the pipeline;
- Task 7.2, 7.3 or 7.4 is marked complete;
- a full-body read appears.

**Full suite:** 271 Node tests pass (225 existing plus 46 new). The browser harnesses are unchanged and pass.

## Mutations

Each mutation was applied temporarily, the full suite was run, and the source was restored. **All 13 were caught.**

| Mutation | Failing tests |
| --- | --- |
| Inference called before admission | 7 |
| Override mapped to 400 | 3 |
| Global profile accepted in integration config | 2 |
| Fallback model in the inference input | 2 |
| Invalid session downgraded to guest | 2 |
| `X-Forwarded-For` fallback in the request boundary | 2 |
| Integration-config validation removed | 3 |
| Policy validator accepts `streaming: true` | 2 |
| Inference `stream` taken from the policy | 2 |
| Body limit off by one | 1 |
| Content type prefix match (`application/json5`) | 1 |
| Unfrozen policy accepted | 2 |
| Unknown admission result admitted | 2 |

## AT-4 application half

**Passed in local deterministic tests.** A global, non-EU, model, Region or owner override in the body returns 403 `POLICY_DENIED` with zero Auth, configuration, admission and inference calls. A global, other-EU or wrong-Region server configuration returns 503 with zero admission and inference calls.

This is **local evidence only**. The IAM half passed in preview in Task 6.3 (`docs/evidence/security/preview-runtime-policy.md`). The deployed application half needs the permanent route (Task 8.2) and a preview run (ownership updated 2026-12-30; it was originally planned for Task 7.3).

## Remaining work

- **Task 7.2:** the database admission adapter, following the U-4 normalization contract (`docs/evidence/preview/client-ip-source-decision.md`): parse, normalize and HMAC the address; atomic guest-hour and deployment-day counters; AT-5.
- **Task 7.3:** the real non-streaming Bedrock adapter, the structured logger with application request IDs, and sanitized provider errors. (Update 2026-12-30: the permanent `POST /api/infer` route moved to Task 8, after signing and persistence.)
- **Task 7.4:** retention, CloudTrail correlation and preliminary admission + Bedrock latency (U-2, U-3, U-5), including the retention-mode release assertion in design section 7.1. (Update 2026-12-30: U-7 closes in Task 8.3 with the full Bedrock → KMS → persistence path.)
