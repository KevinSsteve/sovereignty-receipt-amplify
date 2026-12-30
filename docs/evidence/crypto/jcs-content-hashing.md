# RFC 8785 canonicalization, content binding and payload hashing (Task 5.2)

**Status: Task 5.2 is complete.**

- **Implemented:** RFC 8785 (JCS) canonicalization of payload v1 with the 4,096-byte KMS limit, portable SHA-256, salted domain-separated content binding, the payload hash, a content-binding verification helper, and the unsigned-receipt preparation boundary.
- **Not implemented:** DER and SPKI conversion and browser signature verification (Task 5.3), and real AWS KMS signing with live response validation and signed-envelope construction (Task 8.1).
- **No AWS or database activity:** no AWS command, database operation, deployment, real receipt or customer content was involved. All test data is synthetic.

## Modules

| File | Purpose |
|---|---|
| `lib/crypto/sha256.mjs` | `sha256Bytes`, `sha256Base64Url`, `encodeUtf8Exact`, `concatBytes`, `bytesEqualConstantTime` |
| `lib/crypto/content-binding.mjs` | `createContentBinding`, `hashBoundText`, `verifyContentBinding`, `secureRandomBytes`, `domainPrefix` |
| `lib/crypto/canonical-payload.mjs` | `canonicalizeReceiptPayloadV1`, `canonicalizeWithinLimit`, `computePayloadHash`, `payloadHashFromCanonicalBytes`, `prepareUnsignedReceipt` |

All three modules are pure: no I/O, logging, environment access, `node:` imports or `.normalize()`. They import only `canonicalize` and sibling or `lib/schema` modules, and a test enforces this.

## JCS package selection

**Selected: `canonicalize` `5.1.0`, pinned exactly.**

| | `canonicalize` 5.1.0 (selected) | `json-canonicalize` 3.0.1 |
|---|---|---|
| Licence | Apache-2.0 | MIT |
| Author | Samuel Erdtman, a co-author of RFC 8785 | Riceball LEE |
| Last publish | 2026-09 | 2026-10 |
| Dependencies | 0 | 0 |
| Size | 36 KB unpacked (one 199-line ESM module plus a CLI) | 50 KB (CJS and ESM builds) |
| Install scripts | none | none |
| Lone surrogates | rejected (`String.prototype.isWellFormed`) | **not checked** |
| Scope | pure RFC 8785 | adds non-JCS include/exclude/circular options |
| Runtime | ESM `exports`, Node ≥ 22, works in browsers (no Node APIs) | CJS and ESM |

`canonicalize` is preferred because:

- it implements exactly RFC 8785 and nothing else;
- it refuses lone surrogates;
- its author co-wrote the RFC;
- it is a single small, readable ESM file with no dependencies;
- it uses an explicit stack rather than recursion.

Other packages were not considered JCS implementations:

- `@truestamp/canonify` 2.1.0 was last published in 2023-01.
- `json-stable-stringify` and `safe-stable-stringify` are general stable stringifiers, not RFC 8785 implementations; the first also has 5 dependencies.

**Installation and audit:**

- Installed with `npm install --save-exact --ignore-scripts canonicalize@5.1.0`.
- The lockfile records integrity `sha512-bab9…` and no `hasInstallScript`.
- Transitive dependencies: 0.
- The package's `bin` CLI is never invoked.
- `npm audit` still reports exactly the two documented preview-only Better Auth findings (GHSA-q747-mqgr-4gh7) and nothing new.

**Bundle impact:** one small ESM module, which the later `/verify` page and server code import. No polyfill is needed.

## Canonicalization contract

`canonicalizeReceiptPayloadV1(payload)`:

- **Validation first:** the input is re-validated with the Task 5.1 `validateReceiptPayloadV1`. Anything outside the v1 contract returns `{ ok: false, error: "INVALID_PAYLOAD" }`, including floats, unsafe integers, `-0`, BigInt, extra fields, accessors and an own `toJSON`.
- **What is canonicalized:** the **validated copy**, so caller-side properties such as `toJSON` cannot influence the output. Only the payload is canonicalized, never the envelope.
- **Success value:** `{ ok: true, value: { payload, text, bytes } }`, where `bytes` is a fresh `Uint8Array` of the exact UTF-8 encoding of `text`.
- **No changes to content:** strings are never normalized, trimmed or line-ending-converted, and arrays keep their order. The input is never mutated. Key order follows RFC 8785 (UTF-16 code units), and numbers follow ECMAScript Number serialization.
- **KMS limit:** `MAX_CANONICAL_PAYLOAD_BYTES = 4096` is checked on the canonical UTF-8 bytes. A larger payload returns `{ ok: false, error: "CANONICAL_PAYLOAD_TOO_LARGE" }` with no partial output, before any signing step. The limit applies only to canonical payload bytes, not to raw uploads or envelopes.
- **Limit behavior:** `canonicalizeWithinLimit` is tested at exactly 4,096 bytes (accepted) and 4,097 bytes (rejected), including with 2-byte scalars.
- **Valid payloads stay well under the limit:** the largest possible valid v1 payload (maximum field lengths and integers) canonicalizes well below 4,096 bytes, so the limit is a fail-safe for v1 rather than a reachable rejection.

## SHA-256

`globalThis.crypto.subtle.digest("SHA-256")` is used in both Node.js 24 and browsers, with no crypto dependency.

- **Input:** a `Uint8Array` only; anything else throws.
- **Text encoding:** text becomes bytes only through `encodeUtf8Exact`. It refuses non-scalar strings, because `TextEncoder` would otherwise silently replace a lone surrogate with U+FFFD.
- **Output:** raw 32-byte arrays, or strict unpadded base64url through the Task 5.1 encoder. There is no standard Base64, no padding and no hex in the receipt contract.
- **Browser constraint:** Web Crypto's `subtle` exists only in a **secure context** (HTTPS or `localhost`). The deployed app is HTTPS, and a plain-HTTP origin has no `crypto.subtle`. The first browser run from `http://` failed for this reason.

## Random salt

- **Default source:** `secureRandomBytes(32)` uses `globalThis.crypto.getRandomValues`, a CSPRNG in both Node.js and browsers. No Node-specific crypto is used.
- **Per receipt:** `createContentBinding` draws one fresh salt per call and uses the same salt for both input and output.
- **Test injection:** the source can be injected with `options.randomBytes`, for deterministic tests only.
- **Wrong output:** a provider that throws, or returns anything but a 32-byte `Uint8Array`, gives `RANDOM_SOURCE_FAILED`.
- **Own copy:** the salt is copied immediately, so the provider cannot change it afterwards.
- **Freshness checked:** 64 calls in Node and 16 in the browser produced all-distinct salts.

## Content binding

The domain prefixes are byte strings of ASCII labels, each followed by exactly one `0x00` byte:

```text
input:  "sovereignty-receipt:v1:input"  0x00   (29 bytes)
output: "sovereignty-receipt:v1:output" 0x00   (30 bytes)

input_hash  = SHA-256(input_prefix  || salt[32] || UTF8(prompt))
output_hash = SHA-256(output_prefix || salt[32] || UTF8(response))
```

**`createContentBinding({ prompt, response }, options?)`:**

- Prompt and response must be Unicode-scalar strings. An empty response is allowed; otherwise the result is `INVALID_TEXT`.
- The success value has exactly `algorithm: "SHA-256"`, `text_encoding: "UTF-8"`, `salt`, `input_hash` and `output_hash`, all base64url.
- **Neither text is returned, stored or logged.**

**`hashBoundText(kind, salt, text)`** is for deterministic vectors and verification. It returns `INVALID_SALT` for a salt that is not exactly 32 bytes.

**`verifyContentBinding(binding, { prompt?, response? })`** is the browser-safe helper for `/verify`.

- It validates the binding with the strict Task 5.1 base64url rules (exact keys and literals). A malformed binding returns `INVALID_CONTENT_BINDING`, and a non-scalar supplied text returns `INVALID_TEXT`.
- It recomputes only the supplied fields and returns `{ input, output }`, each `"match"`, `"mismatch"` or `"not_supplied"`, independently.
- Digests are compared with a fixed-length XOR accumulation, with no early exit.
- The result never contains supplied text. It makes no network call and logs nothing (both tested).
- **This verdict is separate from receipt signature validity** and must never affect it.

## Payload hash

The payload hash is `SHA-256(canonical payload bytes)`, as strict 43-character base64url.

- **`payloadHashFromCanonicalBytes(bytes)`** accepts only a `Uint8Array`. A string or an object throws, so an implicit `JSON.stringify` or string conversion cannot slip in.
- **`computePayloadHash(payload)`** validates, canonicalizes, then hashes. An envelope is refused as an invalid payload.

**Tests confirm:**

- key order and whitespace do not change the hash;
- semantic changes (sequence, timestamp, token count, predecessor) do;
- the `JSON.stringify` output differs from the canonical form;
- a second receipt's `previous_receipt_hash` carries the first receipt's payload hash.

The same value later becomes the envelope `receipt_hash` and the next receipt's `previous_receipt_hash`.

## Unsigned-receipt preparation boundary

**Chosen boundary:** `prepareUnsignedReceipt({ payload, prompt, response })` receives a payload v1 whose `content_binding` was already created with `createContentBinding` for these exact texts. The steps:

1. It validates and canonicalizes the payload.
2. It re-verifies the binding, and **both** verdicts must be `match`. Otherwise it returns `CONTENT_BINDING_MISMATCH`; a missing text also counts as a mismatch.
3. It returns only `payload`, `canonical_payload`, `canonical_payload_bytes` and `payload_hash`.

It never returns a prompt, response, private key, signature, fake signature, KMS response or envelope.

I kept creating the binding separate from preparing the receipt. The server will build the payload metadata (receipt ID, time, chain fields, usage) between those two steps, and it is cleaner to check the finished payload once than to make this helper construct payloads.

**What gets signed.** The later KMS signing call (Task 8.1) receives the **exact canonical payload bytes** (`canonical_payload_bytes`), with `MessageType=RAW` and `SigningAlgorithm=ECDSA_SHA_256`. KMS applies SHA-256 itself as part of that algorithm. So the application must **not** pass `payload_hash` as the RAW message, and must not hash the canonical bytes a second time before the RAW call. The signature authenticates the canonical payload bytes.

`payload_hash` is recorded separately: it is stored in the envelope as `receipt_hash` and becomes the next receipt's `previous_receipt_hash`, for chaining and integrity comparison. It is not the signed message.

## Official vectors and test coverage

**Vectors used:**

- **RFC 8785 reference test data** (`tests/vectors/jcs/`): `arrays`, `french`, `structures`, `unicode`, `values` and `weird`, copied unmodified with their Apache-2.0 licence from the RFC author's repository `cyberphone/json-canonicalization`. Each output is compared **byte for byte** with `outhex`, both directly and after the Task 5.1 strict scanner.
- **Number serialization:** 24 IEEE-754 vectors from the same repository's ES6 number test data, including ±0, subnormals, ±max, 2^53, 1e21 and 1e23 boundaries, and 1e-6/1e-7.
- **Independent SHA-256 vectors:** the empty string and `"abc"`, plus the content-binding, same-text and payload-hash vectors, all computed separately with Python `hashlib`. The canonical payload was computed with `json.dumps(sort_keys=True, separators=(",", ":"))`, which matches JCS for this ASCII-key, integer-only payload.

**Node.js 24 (`tests/jcs-content-hashing.test.mjs`): 27 tests.** The suite is now 133 tests, all passing. They cover:

- the RFC vectors and number vectors;
- key ordering (nested, UTF-16 order), array order, and invariance to whitespace and insertion order;
- no Unicode normalization; escaped and literal scalars giving the same output;
- safe-integer boundaries, and out-of-contract values being refused;
- the 4,096 and 4,097 boundaries, and the largest valid payload;
- no input mutation;
- SHA-256 known vectors and the encoding refusals;
- the exact domain bytes, and copy safety;
- the content-binding known vector;
- changing a word, whitespace, a line ending, or NFC versus NFD all change the hash;
- input/output domain separation;
- salt, text and random-source validation, the salt copy, and production RNG freshness;
- the payload-hash vector, key-order invariance and semantic sensitivity;
- the hash chain, and envelope independence;
- every verification-helper verdict combination, malformed bindings, no text echo, no network and no console output;
- constant-time comparison;
- the preparation boundary;
- module portability.

**Browser (headless Chromium, `HeadlessChrome/151`, secure context):** `tests/browser/crypto-browser.html` and `crypto-browser.mjs` load the real `lib/` modules and `canonicalize` through an import map.

- **How it was served:** Playwright served the repository at `https://repo.test/` with `page.route`, allowing only the harness, the vectors, `lib/crypto`, `lib/schema` and the `canonicalize` module, and aborting every other request.
- **Result:** 17 of 17 checks passed, covering the 6 RFC vectors, SHA-256, the binding vector, NFD versus NFC, fresh salts, canonical length, payload hash, whitespace invariance, the 4,096 and 4,097 limits, separate verdicts and preparation.
- **Clean run:** no page errors, no console messages and no external requests.

## Mutation checks

Each mutation was applied temporarily and restored before commit. Every one made at least one test fail (number of failing tests in brackets):

| Mutation | Failing tests |
|---|---|
| canonicalization replaced by `JSON.stringify` | 5 |
| input and output domain strings swapped | 6 |
| domain strings made equal | 6 |
| NUL separator removed | 6 |
| salt-length check removed in `createContentBinding` | 1 |
| salt-length check removed in `hashBoundText` | 1 |
| payload hash computed over an envelope-shaped object | 7 |
| canonical byte limit disabled (exact check, and both checks) | 1 each |
| Unicode NFC normalization added before encoding | 2 |
| CRLF normalized to LF before encoding | 5 |

## Task ownership

| Task | Scope |
|---|---|
| 5.2 (this PR) | Canonical payload bytes, content binding and `payload_hash` |
| 5.3 | Local DER/SPKI conversion and browser signature-verification behavior, using test vectors |
| 8.1 | Real AWS KMS signing of the canonical payload bytes (`RAW`, `ECDSA_SHA_256`) and live response validation |

## Open questions

- **Empty response text** is accepted for binding, because a model may return nothing. An empty prompt is already rejected at the request schema.
- **Secure context:** `/verify` must be served from a secure context (HTTPS or `localhost`) for Web Crypto hashing. This holds for Amplify-hosted URLs.
- **Comparison timing:** the comparison helper avoids early exit in JavaScript. A JIT engine gives no hard constant-time guarantee, and the compared values are public receipt hashes, so this is adequate here.
