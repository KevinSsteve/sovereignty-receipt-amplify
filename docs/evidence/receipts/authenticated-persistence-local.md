# Authenticated receipt persistence: local implementation (Task 8.2, local phase)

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
| `tests/authenticated-receipt-payload.test.mjs` | 11 tests: builder, source validation, active-key selection |
| `tests/receipt-store.test.mjs` | 14 tests: SQL, connection lifecycle, hostile result shapes |
| `tests/authenticated-receipt.test.mjs` | 22 tests: orchestration, failures and simulated concurrency |
| `tests/authenticated-receipt-guards.test.mjs` | 13 source guards |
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

`buildAuthenticatedReceiptPayload({ actor, prompt, inferenceResult, applicationVersion, sequence, previousReceiptHash, keyId }, seams?)`:
- **On success:** returns `{ ok: true, value: { payload, ownerId, prompt, answer } }`.
- **On failure:** returns only `{ ok: false, category: "invalid_input" }`.
- **Seams (tests only):** `clock`, `generateReceiptId` and `randomBytes`.

**Validation.** Every object must be a plain object whose fields are exactly the expected own enumerable data properties. Getters never run, and any reflection or Proxy failure fails closed.
- `actor`: exactly `{ type: "authenticated", userId }`.
- `userId`: Unicode scalars, 1–512 UTF-8 bytes, used exactly as given (no trim, no normalization).
- `prompt`: Unicode scalars, 1–4,000 UTF-8 bytes.
- `inferenceResult`: exactly `{ answer, providerRequestId, inputTokens, outputTokens, stopReason }`.
  - `answer`: Unicode scalars, 0–16 KiB.
  - `providerRequestId`: printable ASCII without spaces, 8–128 characters.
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

**Binding.** After every signature and before any insert, `verifySignedEnvelope` runs `verifyReceipt(envelope, validatedManifest)`. It requires exactly `verified: true`, schema `valid`, payload hash `match`, key `found` and signature `valid`, and both key IDs must equal the active key ID.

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

The row is validated before any connection opens. It must have exactly the eight columns, a UUID v4, a valid owner, a consistent sequence and predecessor, a canonical payload of 1–4,096 bytes, strict hashes and key ID, and a strict DER value.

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

**Prompt and answer in the row.** The primary guarantee is structural: the strict payload schema has no field that can hold the prompt or the answer. As a defense-in-depth canary, a prompt or answer of at least 32 characters that appears verbatim in any row value refuses the receipt (`NO_RECEIPT`).

Shorter texts are not searched, because they can coincide with fixed field text such as `user`; a 4-character prompt `user` is tested to still succeed. The tests also assert that the canary prompt and answer never appear in a stored row.

## Orchestrator and retry bound

`createAuthenticatedReceiptService({ store, createSigner, manifest, applicationVersion, seams? })` returns a frozen `{ create }`. `create({ actor, prompt, inferenceResult })` returns:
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

Each mutation was applied and run, and the file was restored and checked by SHA-256. All 12 were killed.

| Mutation | Failing tests |
| --- | --- |
| answer returned before the insert | 11 |
| `conflict` treated as success | 5 |
| stale envelope reused after a conflict | 4 |
| stale-envelope comparison removed | 2 |
| unbounded retries (100 attempts) | 2 |
| database error retried | 2 |
| owner accepted from a non-authoritative field | 1 |
| signature verification removed | 3 |
| wrong predecessor hash | 4 |
| sequence skips a number | 5 |
| SQL built by string interpolation | 3 |
| `app/api/infer/route.ts` created | 3 |

## Validation

- `npm ci --ignore-scripts`, format check, lint (1 existing warning), typecheck and build: pass.
- Node tests: 469/469 (408 before + 1 pipeline test + 60 new).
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
- **Content canary:** the substring check covers texts of at least 32 characters only. The structural schema guarantee covers every length.
