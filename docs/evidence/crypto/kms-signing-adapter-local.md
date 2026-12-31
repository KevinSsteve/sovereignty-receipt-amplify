# KMS receipt signing adapter: local implementation (Task 8.1)

> **Superseded in part (2026-12-31, Task 7.M M4):** the signer now prepares and validates receipt schema `2.0` only. The real Task 6.2 KMS vector below is schema `1.0`, unchanged, and still verifies. See `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.

- **Date:** 2026-12-30.
- **Status:** Task 8.1 is complete **for implementation**. The adapter was tested **only with mocked clients**. No new KMS signature was created, and the adapter was never invoked against AWS.
- **Live KMS semantics:** established separately by the existing real preview vector from Tasks 5.3 and 6.2 (see "Live evidence used" below). That vector was produced before this adapter existed.
- **Not implemented:** Task 8.2 (route composition with the environment and manifest, chain read and insert, conflict retry, persistence), the guest flow, and `POST /api/infer`. Task 8.2 stays open, and `/api/infer` does not exist.
- **Zero AWS or database activity:** no AWS command, no KMS, Bedrock or CloudTrail call, no database query, no deployment, and no IAM, Amplify, variable, secret, retention or logging change. The AWS Support case was not read.

## Files

| File | Role |
| --- | --- |
| `lib/server/kms-receipt-signer.mjs` | The adapter: configuration checks, input revalidation, the Sign request, response parsing, error categories, envelope construction |
| `tests/kms-receipt-signer.test.mjs` | 30 behavioral tests with a mocked KMS client backed by a local P-256 key |
| `tests/kms-receipt-signer-guards.test.mjs` | 13 source guards |
| `package.json`, `package-lock.json` | `@aws-sdk/client-kms` 3.1199.0 |

## Dependency

| Package | Version | Licence | Notes |
| --- | --- | --- | --- |
| `@aws-sdk/client-kms` | 3.1199.0 (exact pin) | Apache-2.0 | Official AWS SDK v3, the same release line as `@aws-sdk/client-bedrock-runtime`; Node `>=20.0.0` |

- **Install:** `npm install --save-exact --ignore-scripts`. The package has no `preinstall`, `install`, `postinstall` or `prepare` script; its scripts are only monorepo build and test scripts.
- **Lockfile:** the complete change is one new entry, `node_modules/@aws-sdk/client-kms`, plus the root dependency line. Its eight dependencies (`@aws-sdk/core`, `@aws-sdk/credential-provider-node`, `@aws-sdk/types`, `@smithy/core`, `@smithy/fetch-http-handler`, `@smithy/node-http-handler`, `@smithy/types`, `tslib`) were already present at compatible versions. No entry was removed or changed. `esbuild` is still the only lock entry with an install script.
- **Audit:** before and after are identical: 3 high entries (`@aws-amplifygen3/auth-js`, `@aws-amplifygen3/db-js`, `better-auth`), all for the one documented advisory GHSA-q747-mqgr-4gh7. No new finding.
- **One KMS library:** `@aws-sdk/client-kms` is the only dependency whose name contains `kms` (guarded).
- **Server-only:** imported only by `lib/server/kms-receipt-signer.mjs`, and no application file imports that adapter yet. After `next build`, `.next/static` and `.next/server` contain no `client-kms`, `SignCommand`, `KMSClient` or adapter reference (scanned, and guarded when build output exists).

## Adapter contract

```text
createKmsReceiptSigner({ keyArn, keyId, createClient?, timers? })
  -> frozen { sign }
sign({ payload, prompt, response })
  -> { ok: true, value: <strict, deeply frozen receipt envelope v1> }
   | { ok: false, category }
```

`createClient` and `timers` are test seams. The adapter never reads environment variables. `keyArn` and `keyId` are server-owned values that the caller injects; Task 8.2 composes them from the environment and the manifest.

**Configuration** (checked once; invalid configuration never throws, and every `sign` then returns `misconfigured` without creating a client):
- `keyArn` must be a KMS **key** ARN, at most 128 ASCII characters: `arn:aws:kms:eu-west-1:<12 digits>:key/<lowercase UUID>`. Aliases, multi-Region `mrk-` IDs, bare key IDs, other partitions, other services, other Regions and any extra character are refused. The key ARN is never returned or logged.
- `keyId` must be strict unpadded base64url of exactly 32 bytes (the public SPKI fingerprint).

**Input** (anything else returns `invalid_input` before any client or timer exists):
- a plain object (prototype `Object.prototype`) whose `Reflect.ownKeys` are exactly the string keys `payload`, `prompt` and `response`;
- each one an own **enumerable data** property, read once; getters are never run;
- any reflection failure, including a hostile or revoked Proxy, fails closed;
- `prompt` and `response` are strings.

**Preparation:** `prepareUnsignedReceipt({ payload, prompt, response })` revalidates payload v1, the content binding for the exact texts, JCS, Unicode scalars, the 4,096-byte limit and `payload_hash`. Any failure, or a thrown error, is `invalid_input`. Then `payload.signing.key_id` must equal the configured `keyId`, or the result is `invalid_input` with nothing sent.

**Size margin:** the largest schema-valid payload v1 (every bounded field at its maximum) is 1,957 canonical bytes, below the 4,096-byte RAW limit. A payload with an oversized field is refused by the schema before canonicalization, and the byte limit itself is covered by the Task 5.2 tests.

The prompt and response stay in the call's memory only. They are never returned, stored or logged.

## Exact Sign request

The adapter imports only `KMSClient` and `SignCommand`. The client is `new KMSClient({ region: "eu-west-1", maxAttempts: 1 })`. It is created lazily on the first call that reaches KMS and reused afterwards; nothing is created at import or build time, and a failed creation is not cached.

One call per `sign`, with no retry and no fallback:

```js
new SignCommand({
  KeyId: keyArn,                          // the configured key ARN
  Message: new Uint8Array(canonicalBytes), // a copy of the exact JCS canonical payload bytes
  MessageType: "RAW",
  SigningAlgorithm: "ECDSA_SHA_256",
})
```

- KMS applies SHA-256 itself. `payload_hash` is never the message, the canonical bytes are never pre-hashed, and `DIGEST` does not appear anywhere in application code.
- No `GetPublicKey`, `Verify`, `DescribeKey` or other KMS operation is used.

## Timeout

- A new `AbortController` per call and a 5,000 ms timer.
- The abort signal is the only extra `client.send` option.
- The timer is cleared in `finally` on success, error, timeout and invalid response.
- An abort, or a response that arrives after the abort fired, is `timeout`. There is no retry.

## Strict response

`parseSignOutput` is total: it never throws.
- It reads only `KeyId`, `SigningAlgorithm` and `Signature`, each through its own data descriptor. It never runs a getter, never enumerates the response, and never reads `$metadata` or any other field.
- `KeyId` must equal the configured key ARN, and `SigningAlgorithm` must be `ECDSA_SHA_256`.
- `Signature` must be a real `Uint8Array`, checked through the typed-array internal slot, so a fake object with the `Uint8Array` prototype or a Proxy is refused. The bytes are copied without running an iterator. The length must be 1–80 bytes (the schema bound).
- The DER must pass the existing strict P-256 parser (`derBytesToP1363`), which requires its internal re-encoding to be byte-identical. The parser is used **only for validation**: its P1363 output is discarded.
- Anything missing, mismatched, an accessor, inherited, malformed or non-canonical is `invalid_response`.

## DER preservation

- A valid **high-S** signature is accepted.
- There is no low-S normalization and no re-encoding.
- `signature.value` is the unpadded base64url of the original DER bytes, exactly as KMS returned them.
- Later mutation of the SDK's byte array cannot change the result.

## Envelope

On success, the adapter builds:
- `payload`: the validated payload returned by `prepareUnsignedReceipt`;
- `receipt_hash`: exactly `payload_hash`;
- `signature`: `{ algorithm: "ECDSA_SHA_256", encoding: "DER", value, key_id: keyId }`.

It passes the envelope through `validateReceiptEnvelopeV1` and returns only the strict, deeply frozen copy that the validator produces.

The result never contains the canonical text or bytes, the prompt, the response, the key ARN, raw KMS output, `$metadata`, P1363 bytes or an error object.

## Sanitized errors

Errors are mapped only by `error.name`. The read is guarded, so a throwing getter or a hostile Proxy gives `error`. Message, stack, cause, metadata, request IDs and response bodies are never read. Nothing in the adapter logs, and `sign` never throws: any unexpected failure is `error`.

| `error.name` | Category |
| --- | --- |
| `AccessDeniedException` | `access_denied` |
| `ThrottlingException`, `LimitExceededException` | `throttled` |
| `AbortError`, `TimeoutError`, `DependencyTimeoutException` | `timeout` |
| `KMSInternalException`, `ServiceUnavailableException` | `service_unavailable` |
| `DisabledException`, `KMSInvalidStateException`, `NotFoundException`, `InvalidKeyUsageException`, `ValidationException` | `misconfigured` |
| anything else | `error` |

The adapter also uses `invalid_input` and `invalid_response`. All eight categories are **internal only**.

## Receipt-or-nothing

The categories are never a public response. Task 8.2 will map every signing failure to `NO_RECEIPT`, and no answer is ever released without a signed receipt. `/api/infer` does not exist, and no application route imports the adapter.

## Tests

**Behavioral** (`tests/kms-receipt-signer.test.mjs`, 30 tests). The mocked client signs `command.input.Message` with a local P-256 key, as KMS does for `RAW` + `ECDSA_SHA_256`. The resulting envelopes therefore verify with `verifyReceipt` against a synthetic manifest built from that key.

The tests cover:
- the exact command, with a copy of the canonical bytes, never `payload_hash` or a digest;
- `RAW`, Region, `maxAttempts` and the 5,000 ms timeout;
- one send with no retry;
- the lazy, reused client, and a failed creation that is not cached;
- the timer cleared on every path;
- exact input, accessors, symbols, extra or non-enumerable fields and hostile or revoked Proxies, with no getter run;
- invalid payload, schema, content binding and oversized fields, with no client;
- the largest schema-valid payload signing below the limit;
- a key ID mismatch with no send;
- wrong or missing `KeyId`, algorithm or signature, and non-`Uint8Array`, fake typed-array and Proxy signatures;
- malformed and non-canonical DER;
- high-S accepted and preserved;
- the real Task 6.2 KMS DER passing the parser unchanged;
- a strict, deeply frozen envelope with `receipt_hash === payload_hash`;
- no raw SDK field, key ARN, account component, prompt, response or canonical text in the result;
- every error-name mapping, a throwing `name` getter, and a Proxy error from which only `name` is ever requested;
- a throwing timer;
- no console output and no network call.

All values are synthetic. The 12-digit account component is built at runtime and is not a real account.

**Source guards** (`tests/kms-receipt-signer-guards.test.mjs`, 13 tests). They fail if any of these happens:
- the KMS SDK or the adapter appears outside `lib/server/kms-receipt-signer.mjs`, in client code, or in the built browser bundle;
- a second KMS library is added;
- any command other than `SignCommand` is imported or used;
- there is more than one Sign or send site;
- `DIGEST` appears;
- any hashing is used for the message;
- `maxAttempts` differs from 1;
- the 5 s timer, the abort signal or the `finally` clear disappears;
- a retry or fallback is added;
- a client is created outside the lazy call site;
- the adapter reads the environment, logs, or reads an error's message, stack, cause or metadata;
- the parser reads any field other than the three;
- the DER is normalized, re-encoded or replaced;
- the success result is anything but the validated envelope, or the envelope carries the key ARN;
- `/api/infer` appears, or app code reaches the signer;
- Task 8.2 or Task 7.4 is marked complete.

**Mutations** (`tests/kms-receipt-signer*.test.mjs` and `tests/kms-vector.test.mjs`). Each mutation was applied, run, and the file restored and verified by SHA-256. All 19 were killed:

| Mutation | Failing tests |
| --- | --- |
| `RAW` → `DIGEST` | 3 |
| canonical bytes → `payload_hash` | 6 |
| canonical bytes pre-hashed with SHA-256 | 6 |
| wrong returned `KeyId` accepted | 3 |
| wrong algorithm accepted | 3 |
| DER normalized to low-S | 4 |
| DER re-encoded by the library | 2 |
| DER validation skipped | 2 |
| `maxAttempts: 3` | 2 |
| timeout removed | 3 |
| timer not cleared | 5 |
| prompt logged | 2 |
| raw SDK output exposed | 3 |
| `app/api/infer/route.ts` created | 1 |
| client created per call | 2 |
| key ID mismatch allowed | 1 |
| error message read | 2 |
| alias ARN accepted | 1 |
| input read through getters | 1 |

## Live evidence used (separate from the adapter)

The real preview vector `tests/vectors/kms/preview-kms-vector-v1.json` (Tasks 5.3 and 6.2, `docs/evidence/security/preview-kms-key-and-vector.md`) still passes in Node.js (`tests/kms-vector.test.mjs`) and in headless Chromium (17/17). It establishes three facts about the semantics the adapter relies on:
- a real KMS `RAW` + `ECDSA_SHA_256` signature over the exact canonical payload bytes verifies against the committed manifest `public/keys/v1.json`;
- KMS returned a **high-S** DER, which the strict parser accepts and which is stored unchanged;
- the manifest `key_id` is the SPKI fingerprint and matches the envelope's `key_id`.

**This adapter was not invoked live.** No new KMS signature exists. The vector is evidence about KMS behavior, not about this code. The live path through this adapter belongs to Tasks 8.2 and 8.3.

## Validation results

- `npm ci --ignore-scripts`, format check, lint (1 existing warning), typecheck and build: pass.
- Node tests: 408/408 (365 existing + 43 new).
- Browser harnesses: Task 5.2 17/17, KMS vector 17/17, verifier 40/40.
- `git diff --check`: clean.
- Audit: unchanged (above).
- Identifier and secret scan: 0 hits.
- Browser bundle scan: 0 KMS references.
- Mutations: 19/19 killed.
