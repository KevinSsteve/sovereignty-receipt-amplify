# Authenticated receipt persistence: local implementation (Task 8.2, local phase)

> **Superseded in part (2026-12-31, Task 7.M M4):** the payload builder and the active-key check now produce and require receipt schema `2.0` (policy `eu-in-region-v1`). The schema `1.0` details below are the historical state; `1.0` receipts and vectors stay valid for verification only. See `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.

- **Date:** 2026-12-30.
- **Status:** the internal modules for the authenticated receipt-or-nothing flow are implemented and tested **locally with mocks only**. **Task 8.2 stays open.**
- **Still pending for Task 8.2:**
  - the real database run;
  - runtime composition with the environment, the KMS key ARN and the embedded manifest;
  - the permanent `POST /api/infer` route;
  - live concurrency.
- **G0 still blocks any live inference.** Its status is `awaiting response`, and it was not changed. Task 7.4 stays open.
- **Zero AWS or database activity:**
  - no AWS command, and no KMS, Bedrock or CloudTrail call;
  - no database connection or write;
  - no deployment;
  - no IAM, Amplify, variable, secret, retention or logging change.
  - The AWS Support case was not read.
- **Not implemented:** the guest receipt, `/api/infer` (not even behind a flag), an HTTP response, an admission refund, and logging.

## Files

| File | Role |
| --- | --- |
| `lib/inference/pipeline.mjs` | The internal success outcome now carries the validated prompt |
| `lib/server/authenticated-receipt-payload.mjs` | Strict source revalidation and the payload v1 builder |
| `lib/server/receipt-signing-key.mjs` | Active-key selection and post-signature verification |
| `lib/server/receipt-store.mjs` | The two fixed SQL statements over `public.receipts` |
| `lib/server/authenticated-receipt.mjs` | The receipt-or-nothing orchestrator with bounded conflict retry |
| `lib/inference/provider-request-id.mjs` | The single provider request ID contract, shared with the Bedrock adapter |
| `tests/authenticated-receipt-payload.test.mjs` | 11 tests: builder, source validation, active-key selection |
| `tests/receipt-store.test.mjs` | 16 tests: SQL, connection lifecycle, hostile result shapes, strict DER |
| `tests/authenticated-receipt.test.mjs` | 29 tests: orchestration, failures, simulated concurrency, the frozen envelope copy, the pipeline integration |
| `tests/provider-request-id.test.mjs` | 5 tests: the shared provider request ID contract |
| `tests/authenticated-receipt-guards.test.mjs` | 18 source guards |
| `tests/helpers/receipt-fixtures.mjs` | Synthetic key, manifest, mocked KMS and in-memory store |

Existing tests and guards were updated only where the new shape or the new store required it:
- the pipeline success keys and the exact prompt (`tests/pre-invocation-pipeline.test.mjs`, `tests/bedrock-inference.test.mjs`);
- the pinned success return (`tests/pre-invocation-guards.test.mjs`, `tests/bedrock-inference-guards.test.mjs`);
- the Task 7.2 SQL guards (`tests/usage-admission-guards.test.mjs`), which now allow exactly the store's two statements and its one `query` site and nothing else.

## Pipeline: the prompt in the internal outcome

The success outcome of `runPreInvocationPipeline` is now `{ ok: true, actor, prompt, result }`.

`prompt` is the exact string returned by the strict request parser. It exists so the content binding covers the exact prompt. It is:
- kept in server memory only;
- never logged and never serialized;
- absent from every failure outcome;
- unreachable from `app/`, because no app file imports the pipeline or the new modules (guarded).

`failureResponse` ignores a success outcome passed by mistake and returns the fixed `{"error":"SERVICE_UNAVAILABLE"}` (tested). The order of the stages and the Auth, admission, policy and Bedrock behavior did not change.

## Payload builder

`buildAuthenticatedReceiptPayload({ actor, prompt, result, applicationVersion, sequence, previousReceiptHash, keyId }, seams?)`:
- **On success:** returns `{ ok: true, value: { payload, ownerId, prompt, answer } }`.
- **On failure:** returns only `{ ok: false, category: "invalid_input" }`.
- **Seams (tests only):** `clock`, `generateReceiptId` and `randomBytes`.

**Validation.** Every object must be a plain object whose fields are exactly the expected own enumerable data properties. Getters never run, and any reflection or Proxy failure fails closed.
- `actor`: exactly `{ type: "authenticated", userId }`.
- `userId`: Unicode scalars, 1–512 UTF-8 bytes, used exactly as given (no trim, no normalization).
- `prompt`: Unicode scalars, 1–4,000 UTF-8 bytes.
- `result`: exactly `{ answer, providerRequestId, inputTokens, outputTokens, stopReason }`, the Bedrock adapter's typed value.
  - `answer`: Unicode scalars, 0–16 KiB.
  - `providerRequestId`: `isProviderRequestId` from `lib/inference/provider-request-id.mjs`, the same function the Bedrock adapter uses: `^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$`. That is 8–128 ASCII characters, the first alphanumeric, the rest alphanumerics or `.` `_` `:` `-`. No space, quote, backslash, slash, control character or non-ASCII. The receipt layer never widens the adapter's contract; one test runs both layers over the same accepted and refused values.
  - tokens: non-negative safe integers, with output at most 512.
  - `stopReason`: `end_turn` or `max_tokens`.
- `applicationVersion`: exactly 40 lowercase hex characters.
- `sequence`: a positive safe integer. Sequence 1 requires a null predecessor; a later sequence requires a strict 32-byte base64url predecessor.
- `keyId`: strict 32-byte base64url.

**Each build** generates:
- a new lowercase UUID v4;
- a UTC `issued_at` with milliseconds;
- a new 32-byte salt through `createContentBinding`.

The payload uses fixed server values:
- application `Sovereignty Receipt`, the injected version, Region `eu-west-1`;
- provider `amazon-bedrock`, profile `eu.amazon.nova-2-lite-v1:0`, model `amazon.nova-2-lite-v1:0`, geography `EU`;
- policy `eu-only-v1` / `allow`;
- signing `ECDSA_SHA_256` with the key ID;
- chain scope `user`.

The result passes through `validateReceiptPayloadV1`.

## Active-key selection and the ARN/fingerprint binding

`selectActiveSigningKey(manifest)` validates the injected manifest object with `validateKeyManifestV1`. It requires exactly one `active` key and refuses zero or several. That key's `key_id` configures the KMS signer through `createSigner(keyId)`. Retired keys stay in the validated manifest only so historical receipts keep verifying.

The manifest is never fetched over HTTP; the future composition passes the local `public/keys/v1.json`. The KMS key ARN stays injected separately into the signer. None of these modules reads the environment.

**Binding.** After every signature and before any insert, `verifySignedEnvelope(signerValue, key)`:
1. runs `validateReceiptEnvelopeV1` on the signer's value and keeps only the strict, deeply frozen copy;
2. runs `verifyReceipt(copy, validatedManifest)` and requires exactly `verified: true`, schema `valid`, payload hash `match`, key `found` and signature `valid`;
3. requires both key IDs of the copy to equal the active key ID;
4. returns that verified copy, or `null`.

The orchestrator uses **only** the returned copy for the row, the insert and the success result. The signer's own object is never read again. A test signer returns a valid but mutable envelope and changes its sequence, predecessor, hash, signature and key ID after validation: the row and the result stay bound to the frozen copy and still verify. A malformed signer envelope is `NO_RECEIPT` with no insert.

This is what ties the ARN the signer used to the manifest fingerprint. If the ARN points to any other key, the signature does not verify and nothing is inserted. The test signs with an unrelated key and with the retired key: both give `NO_RECEIPT` with zero inserts.

## Fixed SQL

`lib/server/receipt-store.mjs` exposes only `readLatest(ownerId)` and `insertComplete(row)`. There is no generic query method.

```sql
select sequence::text as sequence, payload_hash
 from public.receipts
 where owner_id = $1::text
 order by sequence desc
 limit 1
```

- Zero rows → `{ ok: true, value: null }`.
- One valid row → `{ ok: true, value: { sequence, payloadHash } }`. The sequence must be canonical decimal and a positive safe integer; the hash must be strict 32-byte base64url.
- Anything else, including any extra column, an accessor or a thrown error → `{ ok: false, category: "unavailable" }`.

```sql
insert into public.receipts
 (receipt_id, owner_id, sequence, previous_receipt_hash,
  canonical_payload, payload_hash, signature_der, key_id)
 values
 ($1::uuid, $2::text, $3::bigint, $4::text,
  $5::text, $6::text, $7::text, $8::text)
 on conflict (owner_id, sequence) do nothing
 returning receipt_id::text as receipt_id
```

- Exactly one row with the expected receipt ID → `inserted`.
- Zero rows → `conflict`.
- Anything else or any exception → `unavailable`. A `23505` unique-violation exception is also `unavailable`; it is never read as a conflict.
- Error text and SQL detail are never read.

The row is validated before any connection opens. It must have exactly the eight columns, a UUID v4, a valid owner, a consistent sequence and predecessor, a canonical payload of 1–4,096 bytes, and strict hashes and key ID.

**DER validation in the store.** `isStrictDerSignatureValue` (in `receipt-store.mjs`, called by `receiptRowParameters`) requires `signature_der` to be strict unpadded base64url of 1–80 bytes **and** to pass the existing strict P-256 parser `derBytesToP1363`. That parser checks exact tags, minimal lengths and integers, no trailing bytes and `1 <= r, s <= n - 1`, and requires byte-identical re-encoding.
- Parsing is validation only: the P1363 output is discarded, and the original base64url text is the insert parameter.
- High-S is accepted, never normalized. The real Task 6.2 KMS value (high-S) and a synthetic high-S value both pass, unchanged.
- Base64url that is not DER (`MEUCIQ`, random bytes, raw P1363), truncated or trailing-byte DER, wrong tags, non-minimal lengths or integers, and zero or out-of-range scalars fail before any connector or `client.query` call.

DER is therefore validated in three places: the KMS adapter's response parser (Task 8.1), `verifyReceipt` on the frozen copy, and the store before connecting.

The store has:
- no UPDATE, DELETE, TRUNCATE, DDL, advisory lock, Data API, transaction or pool;
- no retry of database errors.

## Connection

- The `@aws-amplifygen3/db-js` connector is created lazily on the first operation and reused.
- Each operation uses one new `pg.Client`, with `connectionTimeoutMillis: 5000`, `statement_timeout: 3000`, `query_timeout: 4000` and `application_name: "sovereignty-receipt-persistence"`.
- `client.end()` runs in `finally`. A failing `end()` never replaces a confirmed insert or conflict (tested).
- Nothing connects at import or build time, and no transaction is open while KMS signs.

## Row derivation

The row comes only from the envelope that was already signed and verified:
- `receipt_id`, `sequence` and `previous_receipt_hash` come from the payload;
- `owner_id` is the authoritative actor's `userId`;
- `canonical_payload` is from `canonicalizeReceiptPayloadV1`;
- `payload_hash` is the `receipt_hash`;
- `signature_der` and `key_id` come from the signature.

Before the insert, `deriveReceiptRow` checks again that:
- the envelope's canonical payload is byte-identical to the payload built in **this** attempt, so a stale envelope cannot be used;
- the chain scope is `user`;
- the sequence and predecessor equal this attempt's position;
- the recomputed canonical hash equals `receipt_hash`;
- the signature key ID equals the payload signing key ID;
- the row has exactly the eight approved columns.

**Prompt and answer in the row.** The guarantee is structural, and there is no text search:
- the payload schema is closed and has no field that can hold the prompt or the answer;
- the content binding stores only salted SHA-256 hashes of them;
- `deriveReceiptRow` does not receive the prompt or the answer at all, and builds every column from the verified envelope and the authoritative owner ID;
- no code assigns the prompt or the answer to any metadata field (guarded).

An earlier draft also refused a receipt when a long prompt or answer appeared verbatim in a row value. That check was removed. Equal values do not mean content flowed into metadata, and legitimate public values can be equal to user text: for example, a user may paste the public active key ID as the prompt.

Regression tests confirm that all of these still create a receipt:
- the active key ID used as the prompt;
- the active key ID used as the answer;
- a long prompt equal to fixed canonical payload text;
- a provider request ID equal to part of the prompt.

The same tests check that the canonical payload and the row hold only the approved fields, that two receipts differing only in prompt and answer differ only in the two content-binding hashes, and that the binding still verifies the exact texts and refuses any other.

## Orchestrator and retry bound

`createAuthenticatedReceiptService({ store, createSigner, manifest, applicationVersion, seams? })` returns a frozen `{ create }`.

`create({ actor, prompt, result })` takes exactly the fields of the pipeline's success outcome `{ ok: true, actor, prompt, result }`, with exact own enumerable keys and no adapter or rename in between. The old name `inferenceResult` is refused. An integration test takes the real `runPreInvocationPipeline` success outcome (verified session, admission, the real Bedrock adapter with a mocked client), passes `{ actor, prompt, result }` straight to `create`, and reaches `inserted`. The owner comes only from the Auth lookup, and the guest address source is never read.

It returns:
- `{ ok: true, value: { answer, envelope } }`, only after `inserted`;
- `{ ok: false, error }`, with one of three fixed codes:
  - `NO_RECEIPT`: a signer, configuration, manifest, verification or row-consistency failure;
  - `RECEIPT_PERSISTENCE_FAILED`: a read or insert failure, an invalid predecessor, sequence overflow, or exhausted conflicts;
  - `SERVICE_UNAVAILABLE`: malformed internal pipeline input.

**`MAX_RECEIPT_ATTEMPTS = 3`:** the first attempt plus at most two conflict retries. Each attempt:
1. reads the predecessor;
2. derives the position;
3. builds a fresh payload with a new receipt ID, `issued_at`, salt and hashes;
4. signs it;
5. verifies it against the manifest;
6. derives the row;
7. inserts it.

Only a confirmed `conflict` starts a new attempt, from the read, with nothing kept from the previous one. Every other failure stops at once.

No failure carries the answer, prompt, owner ID, an envelope, a row or a raw KMS or database error. The module creates no HTTP response, does not refund admission and never logs. These are internal results; the future route maps them to public responses.

## Simulated concurrency

These tests use the real KMS signer with a mocked client backed by a local P-256 key, the real `verifyReceipt`, and an in-memory store that enforces the real unique `(owner_id, sequence)` rule. A read barrier makes the concurrent callers see the same chain state deterministically.

- **Two calls:** both read an empty chain and both sign sequence 1. One inserts, and the other gets `conflict`, re-reads sequence 1, and rebuilds and re-signs sequence 2.
  - The final rows are sequences 1 and 2, linked by the predecessor hash, with different signatures and receipt IDs.
  - KMS signed 3 times, and the discarded sequence-1 signature was never stored.
  - Both returned envelopes are exactly the stored ones, and `verifyChainLink` gives `match`.
- **Three calls:** the final rows are 1, 2 and 3, continuous and linked, with 3 distinct signatures. KMS signed 6 times (1 + 2 + 3) for 3 conflicts.
- **Conflict on every attempt:** exactly 3 reads, 3 inserts and 3 distinct signed receipt IDs, then `RECEIPT_PERSISTENCE_FAILED` with no answer.
- **Failures also covered:**
  - sequence overflow and invalid predecessors stop before signing;
  - read unavailable or throwing stops before signing;
  - insert unavailable stops with exactly one insert;
  - signer failures and an envelope signed by the wrong key produce no insert;
  - a stale but genuinely valid envelope is refused;
  - hostile database shapes (in the store tests);
  - the connection always ends;
  - an `end()` failure after a confirmed insert still returns `inserted`;
  - the row never contains the prompt or the answer;
  - the answer appears only after `inserted`.

## Mutations

Each mutation was applied and run, and the file was restored and checked by SHA-256. All 19 were killed.

| Mutation | Failing tests |
| --- | --- |
| answer returned before the insert | 17 |
| `conflict` treated as success | 5 |
| stale envelope reused after a conflict | 5 |
| stale-envelope comparison removed | 2 |
| unbounded retries (100 attempts) | 2 |
| database error retried | 2 |
| owner accepted from a non-authoritative field | 2 |
| signature verification removed | 1 |
| wrong predecessor hash | 4 |
| sequence skips a number | 5 |
| SQL built by string interpolation | 3 |
| `app/api/infer/route.ts` created | 3 |
| provider request ID widened to printable ASCII | 2 |
| provider request ID accepts quote and backslash | 2 |
| substring content canary reintroduced | 4 |
| original signer envelope used after validation | 3 |
| `validateReceiptEnvelopeV1` removed | 2 |
| store accepts base64url that is not DER | 2 |
| external interface renamed back to `inferenceResult` | 26 |

## Validation

- `npm ci --ignore-scripts`, format check, lint (1 existing warning), typecheck and build: pass.
- Node tests: 488/488 (408 before Task 8.2 + 80 for this phase).
- Browser harnesses: Task 5.2 17/17, KMS vector 17/17, verifier 40/40.
- `git diff --check`: clean.
- Audit: unchanged, with 3 entries for the one documented advisory GHSA-q747-mqgr-4gh7.
- Identifier and secret scan: 0 hits.
- Browser bundle: no store, orchestrator, `pg`, db-js or KMS reference.

## Limitations

- **No real database:** the SQL text is pinned by tests and matches the migration's columns and unique constraint, but it was never executed against PostgreSQL. RLS and grants for the server role, `bigint`/`uuid` casts, and the real error surface remain to be proven in Task 8.2's live phase.
- **Simulated concurrency:** the in-memory store reproduces the unique rule and interleaving, not PostgreSQL isolation or latency.
- **Mocked KMS:** the adapter's real-KMS semantics rest on the separate Task 6.2 vector.
- **No composition:** nothing wires these modules to the environment, the KMS key ARN or the embedded manifest yet.
- **Content safety is structural:** it rests on the closed schema, row derivation from the envelope only, and source guards, not on any runtime text search.
