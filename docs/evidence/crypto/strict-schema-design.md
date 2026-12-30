# Strict v1 request and receipt schemas (Task 5.1)

**Status: Task 5.1 is complete.**

- **Implemented:** strict inference-request parsing and override classification, the strict receipt payload v1 and envelope v1 validators, and their shared primitives.
- **Not implemented:** canonicalization (RFC 8785), content hashing, `receipt_hash` comparison, DER parsing and signature verification. These belong to Tasks 5.2 and 5.3.
- **No AWS or database activity:** no AWS command, database operation, deployment, real receipt or customer content was involved.

## Modules

| File | Purpose |
|---|---|
| `lib/schema/strict-json.mjs` | Bounded validating scanner, then native `JSON.parse` |
| `lib/schema/primitives.mjs` | Unicode-scalar checks, UTF-8 byte length, bounded strings, safe integers, strict base64url, UUID v4, RFC 3339 timestamps, exact-key object reads |
| `lib/schema/inference-request.mjs` | `parseInferenceRequest(raw)` |
| `lib/schema/receipt.mjs` | `parseReceiptPayloadV1`, `validateReceiptPayloadV1`, `parseReceiptEnvelopeV1`, `validateReceiptEnvelopeV1` |

Every module is pure:

- no network or file I/O, no logging, no environment access;
- no framework import, no `eval` or `Function`;
- imports only sibling modules (a test enforces this);
- uses the global `TextDecoder` only for UTF-8 byte input.

## Parser choice

**Decision: no new dependency.** A narrow, bounded validating scanner of our own runs over the whole text before native `JSON.parse`.

Native `JSON.parse` alone is insufficient because it:

- silently keeps the last duplicate key;
- accepts lone surrogate escapes;
- has no depth, key-count or key-length bound;
- turns oversized numbers into `Infinity` or rounded values.

Packages evaluated (npm metadata, read-only, 2026-12-30):

| Package | Version | Licence | Last publish | Dependencies | Why not chosen |
|---|---|---|---|---|---|
| `@humanwhocodes/momoa` | 3.3.16 | Apache-2.0 | 2026-12 | 0 | Maintained AST parser (239 KB unpacked). It does not reject duplicate keys or lone surrogates, so the same checks would still be needed on its AST, and it would add an AST layer to the server and browser bundles |
| `jsonc-parser` | 3.3.1 | MIT | 2026-07 | 0 | Lenient by design (comments, trailing commas). No duplicate rejection |
| `json-dup-key-validator` | 1.0.3 | MIT | 2022-06 | 1 | Unmaintained since 2022, and has a dependency |
| `secure-json-parse` | 4.1.1 | BSD-3-Clause | 2026-10 | 0 | Guards only `__proto__`/`constructor`; no duplicates, surrogates or bounds |
| `json-parse-even-better-errors` | 6.0.0 | MIT | 2026-09 | 0 | Better error messages only |
| `@streamparser/json` | 0.0.26 | MIT | 2026-08 | 0 | Pre-1.0 streaming tokenizer (490 KB); far more than needed |

None meets the requirements on its own, and each would still need the checks below. The scanner is about 300 lines, accepts only a strict subset of RFC 8259, and is covered by the tests listed below. Dependencies are unchanged: no install, no lifecycle script, no new audit finding, no bundle impact.

**Why two passes are safe.** The scanner accepts a strict subset of what `JSON.parse` accepts. `JSON.parse` therefore parses accepted text to the same value. It also defines `__proto__`, `constructor` and `prototype` as ordinary own data properties, so no prototype is modified. If `JSON.parse` ever threw on accepted text, the result would fail closed as `MALFORMED_JSON`.

## Bounds

| Bound | Inference request | Receipt payload or envelope |
|---|---|---|
| Raw JSON | 32 KiB (32,768 UTF-8 bytes) | 32 KiB |
| Nesting depth (top-level container = 1) | 8 | 8 |
| Object keys in the whole document | 64 | 64 |
| One key | 128 Unicode scalars | 128 Unicode scalars |
| Prompt | 1 to 4,000 UTF-8 bytes after decoding | — |
| Numbers | finite, safe integers | integers only (no fraction or exponent), safe range |

Field-specific limits:

- `profile_id` and `model_id`: 256 printable-ASCII characters; `provider_request_id`: 512;
- `signature.value`: at most 128 characters and 1 to 80 bytes;
- every 32-byte base64url value: exactly 43 characters.

The later canonical payload sent to KMS keeps its separate 4,096-byte limit (Task 5.2 and later).

**How the bounds are enforced:**

- **Size before decoding:** raw size is checked before anything else. For string input, a cheap UTF-16-length check comes first, then the exact UTF-8 length. For byte input, `byteLength` is checked before decoding.
- **Depth before descent:** depth is checked before descending, so deeply nested adversarial input such as 10,000 brackets is refused without deep recursion.
- **Escaped prompts fit:** a fully `\u`-escaped 4,000-byte prompt stays well under 32 KiB.

## Duplicate keys

Each object keeps a `Set` of its **decoded** keys, so the comparison happens after escape processing:

- `"a"` and `"\u0061"`, `"é"` and `"\u00e9"`, and an emoji and its surrogate-pair escape all collide;
- duplicates are rejected at every depth, including inside arrays;
- the same key in sibling objects is allowed;
- case matters (`"a"` and `"A"` are different keys).

Duplicate detection runs during the scan, before `JSON.parse` and before any schema step. It therefore takes precedence over every schema classification, including `POLICY_DENIED`.

## Unicode and I-JSON rules

**Enforced lexically, before parsing:**

- **String input:** the whole input must consist of Unicode scalars, so a raw lone surrogate is rejected.
- **Byte input:** must be valid UTF-8 (fatal decoder). A UTF-8 BOM is kept and then rejected as non-JSON.
- **Escaped surrogates:** a `\uD800`–`\uDBFF` escape must be followed by a `\uDC00`–`\uDFFF` escape. A lone low surrogate escape is rejected.
- **Escapes and control characters:** escapes are limited to `\" \\ \/ \b \f \n \r \t \uXXXX`, with exactly four hex digits. Unescaped U+0000–U+001F is rejected.
- **Numbers:** the strict RFC 8259 number grammar. Non-finite values (for example `1e400`) and integer lexemes outside the safe range are rejected. In receipts, a fraction or exponent is rejected (`1.0`, `2e0`).
- **Size, depth, key count and key length:** checked as described under "Bounds".
- **Syntax:** trailing data, comments, trailing commas, single quotes and bare words are rejected.

**Enforced after parsing (schema step):**

- exact keys at every level;
- types and literal values;
- formats such as UUID, timestamp and base64url;
- the chain invariants;
- safe non-negative integers (`-0`, floats, numeric strings and BigInt are rejected);
- prompt emptiness and its UTF-8 byte length;
- Unicode-scalar validity of values passed in memory (not from raw JSON).

No BigInt is produced or accepted. Unicode is never normalized: canonically equivalent prompts (`é` and `e` + U+0301) stay distinct.

## Inference request

The request must be exactly `{"prompt": <string>}`. Classification runs in this order:

1. Parser errors: `MALFORMED_JSON`, `DUPLICATE_KEY`, `INVALID_UNICODE`. A raw body over 32 KiB returns `PROMPT_TOO_LARGE`. Depth, key-count, key-length and unsafe-number limits return `INVALID_REQUEST`.
2. A non-object document (array, null, scalar) returns `INVALID_REQUEST`.
3. Any top-level **policy-override** key returns `POLICY_DENIED`. This wins over unknown keys, and over a fractional value.
4. Any other set of keys than exactly `prompt` returns `INVALID_REQUEST`.
5. A prompt that is not a string, or is empty, returns `INVALID_REQUEST`. One over 4,000 UTF-8 bytes returns `PROMPT_TOO_LARGE`.

**Override classification:**

- the key must be entirely ASCII;
- it is lowercased, and `_` and `-` are removed;
- the result is compared by exact set membership against `owner`, `ownerid`, `user`, `userid`, `role`, `model`, `modelid`, `profile`, `profileid`, `region`, `policy`, `policyid`, `provider`, `application`, `applicationid` and `keyid`.

There is no substring or fuzzy matching. `models`, `my_model` and `regions` are not overrides, and neither is a non-ASCII look-alike such as Cyrillic `о` in `model`. The prompt value is never inspected for these words.

The accepted prompt is the exact decoded string, with no trimming, normalization or line-ending change.

## Receipt payload v1 (design.md 6.1)

**Top level:** exactly `schema_version`, `receipt_id`, `issued_at`, `chain_scope`, `sequence`, `previous_receipt_hash`, `application`, `inference`, `policy`, `usage`, `content_binding` and `signing`.

| Field | Rule |
|---|---|
| `schema_version` | `"1.0"` |
| `receipt_id` | lowercase canonical UUID v4 (version nibble `4`, variant `8`–`b`) |
| `issued_at` | `YYYY-MM-DDTHH:MM:SS.mmmZ`, calendar-valid (leap years included), years 0001–9999, no `:60` |
| `chain_scope` `"none"` | `sequence` and `previous_receipt_hash` are `null` |
| `chain_scope` `"user"` | `sequence` is a positive safe integer. Sequence 1 has a `null` predecessor; a later sequence needs a 32-byte base64url predecessor hash |
| `application` | exactly `name = "Sovereignty Receipt"`, `version` (40 lowercase hex), `region = "eu-west-1"` |
| `inference` | exactly `provider = "amazon-bedrock"`, `profile_id` (printable ASCII starting with `eu.`, 4–256 characters), `model_id` (printable ASCII, 1–256), `requested_geography = "EU"`, `provider_request_id` (printable ASCII, 1–512). No `effective_region`. The exact model and profile are checked by later policy code |
| `policy` | exactly `id = "eu-only-v1"`, `decision = "allow"` |
| `usage` | exactly `input_tokens` and `output_tokens`, each a non-negative safe integer (not a float, string, `-0`, NaN or BigInt) |
| `content_binding` | exactly `algorithm = "SHA-256"`, `text_encoding = "UTF-8"`, and `salt`, `input_hash`, `output_hash` as strict 32-byte base64url |
| `signing` | exactly `algorithm = "ECDSA_SHA_256"` and `key_id` as strict 32-byte base64url |

Every missing or unknown field fails at every level. Tests add `prompt`, `response`, `answer`, `completion`, `content`, `email`, owner and user IDs, IP fields, `session`, `token`, `password` and `effective_region` at the top level and in every nested object; all of them fail.

## Receipt envelope v1

**Top level:** exactly `payload` (a valid payload v1), `receipt_hash` (strict 32-byte base64url) and `signature`.

**`signature`:** exactly these four fields:

- `algorithm = "ECDSA_SHA_256"`;
- `encoding = "DER"`;
- `value`: strict base64url, at most 128 characters, decoding to 1–80 bytes;
- `key_id`: strict 32-byte base64url, equal to `payload.signing.key_id`.

DER structure, the signature itself and the `receipt_hash` binding are **not** checked here.

## Strict base64url

One validator, `decodeStrictBase64Url`, applies these rules in order:

1. the value must be a non-empty string within the field's maximum encoded length, checked before decoding;
2. the length must not be ≡ 1 (mod 4);
3. only the alphabet `A-Z a-z 0-9 - _` is allowed, so there is no `=`, whitespace, `+` or `/`;
4. it is decoded;
5. the decoded length must fall within the field's bounds;
6. re-encoding must give the identical string, which rejects non-zero trailing bits.

The encoder is checked against Node's `base64url` for lengths 0–40.

## Result contract and defensive isolation

Results are `{ ok: true, value }` or `{ ok: false, error }`, and both are frozen. A failure has exactly two keys and carries one fixed category: no input echo, no field value, no parser message, no stack.

| Area | Categories |
|---|---|
| Request | `MALFORMED_JSON`, `DUPLICATE_KEY`, `INVALID_REQUEST`, `INVALID_UNICODE`, `PROMPT_TOO_LARGE`, `POLICY_DENIED` |
| Receipt | `MALFORMED_JSON`, `DUPLICATE_KEY`, `INVALID_UNICODE`, `RECEIPT_TOO_LARGE`, `INVALID_RECEIPT` |

Isolation works like this:

- **Plain objects only:** in-memory input must be plain objects (prototype `Object.prototype` or `null`) with string keys and data properties. Arrays, class instances, symbol keys and accessors are refused, and getters are never invoked.
- **Fresh frozen output:** each validated property is read once, and the result is a **new, deeply frozen** object built only from validated primitives, in schema order.
- **Input left alone:** the caller's input is never modified or frozen. Later mutation of the input cannot change the returned value (tested).

## Tests

There are 56 new tests in four files. The suite is 106 tests in total, and all pass.

- `tests/strict-json.test.mjs` (14):
  - valid nested JSON;
  - duplicates at the top level, nested, escaped-equivalent, surrogate-escaped and `__proto__`;
  - 33 malformed inputs, including a BOM, comments, trailing data and bad escapes;
  - every control character, both lone surrogates, mismatched surrogate pairs and valid pairs;
  - invalid UTF-8 byte input;
  - raw size in bytes rather than code units;
  - depth 8 accepted and 9 rejected (objects and arrays), plus 10,000-level adversarial input;
  - 64 versus 65 keys, including nested counts;
  - 128 versus 129 scalars per key, counting emoji as single scalars;
  - inert `__proto__`, `constructor` and `prototype`;
  - number rules;
  - error content;
  - the scanner's own rules, tested independently of `JSON.parse`.
- `tests/inference-request.test.mjs` (16):
  - ASCII and multibyte prompts;
  - exact 4,000-byte boundaries for 1-, 2-, 3- and 4-byte scalars;
  - a fully escaped 4,000-byte prompt within the 32 KiB raw limit;
  - empty prompts and wrong types;
  - whitespace and line-ending preservation;
  - NFC/NFD prompts staying distinct;
  - lone surrogates;
  - unknown keys and near misses;
  - 37 override variants;
  - prompt content not inspected;
  - duplicate precedence;
  - non-object documents;
  - limits;
  - no input echo;
  - no console output.
- `tests/receipt-schema.test.mjs` (20):
  - valid guest, first-user and later-user payloads, as objects, strings and bytes;
  - every missing field;
  - every extra and forbidden field at every level;
  - wrong literals;
  - UUID, timestamp and chain-invariant rules;
  - token and sequence integer rules (raw and in-memory `-0`, floats, unsafe values, BigInt);
  - ASCII and length bounds;
  - base64url fields;
  - arrays, null, class instances, accessors and symbols;
  - invalid Unicode;
  - mutation isolation;
  - envelope validity and isolation;
  - key-ID mismatch, hash, algorithm and encoding;
  - signature-value bounds and canonical form;
  - duplicate nested signature fields;
  - robustness;
  - no input echo and no logging;
  - module purity.
- `tests/schema-primitives.test.mjs` (6):
  - base64url round trips against the platform encoder;
  - every base64url rejection rule;
  - Unicode and UTF-8 length;
  - integers, UUIDs and timestamps;
  - `readExactObject`.

**Mutation check.** Nine rules were disabled one at a time, and each change made at least one test fail:

- duplicate detection;
- lone low surrogates;
- the depth limit;
- the control-character check (after the scanner-only test was added);
- canonical base64url;
- override detection;
- the envelope key-ID match;
- the sequence-1 predecessor rule;
- the calendar-day check.

## Choices recorded for review

- **Raw request over 32 KiB** maps to `PROMPT_TOO_LARGE`, because only a prompt can make a valid request that large. **Depth, key-count, key-length and unsafe-number** violations in a request map to `INVALID_REQUEST`.
- **An override key with an unsafe-integer value**, such as `{"model": 1e400}`, is refused by the scanner as `INVALID_REQUEST` before override classification runs. A fractional value still returns `POLICY_DENIED`.
- **`profile_id` must have at least one character after `eu.`.**
- **Receipt failure categories** were not specified. They are `MALFORMED_JSON`, `DUPLICATE_KEY`, `INVALID_UNICODE`, `RECEIPT_TOO_LARGE` and `INVALID_RECEIPT`.
- **Leap seconds (`:60`)** are rejected.
