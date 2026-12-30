# DER conversion, SPKI manifest and browser signature verification (Task 5.3, local portion)

**Status: the local portion of Task 5.3 is implemented. Task 5.3 remains incomplete** until fixed vectors produced by the real preview KMS key pass (see "KMS-vector completion gate").

- **No AWS activity:** no KMS key was created, no AWS command or KMS call was made, and nothing was deployed.
- **No database activity:** no database operation took place.
- **No vector comes from a production, preview or any KMS key.**

## Modules

| File | Purpose |
|---|---|
| `lib/crypto/der-signature.mjs` | `derSignatureToP1363` (base64url DER), `derBytesToP1363` |
| `lib/crypto/base64.mjs` | strict canonical standard Base64 (`decodeStrictBase64`, `encodeBase64`) for SPKI only |
| `lib/crypto/key-manifest.mjs` | `parseKeyManifestV1`, `validateKeyManifestV1`, `spkiFingerprint`, `importP256Spki`, `importManifestKey` |
| `lib/crypto/receipt-verifier.mjs` | `verifyReceipt`, `verifyChainLink`, `VERDICTS` |

All four modules work in browsers and in Node.js 24:

- they import only `@noble/curves/nist.js` and sibling or `lib/schema` modules (a test enforces this);
- they have no `node:` imports and do no I/O, logging, `fetch` or environment access;
- the verifier never fetches the manifest; callers pass it in.

## DER library

**Selected: `@noble/curves` `2.5.2`, pinned exactly.** It is MIT-licensed, audited, actively maintained and published 2026-12. Its only dependency is `@noble/hashes` `2.5.1` (MIT), which was already installed through `better-auth` and is deduplicated. So this PR adds **one** new package. Neither package has an install script. `npm audit` still reports exactly the two documented preview-only Better Auth findings.

**What its DER parser enforces** (`abstract/der.js`, reached through `p256.Signature.fromBytes(bytes, "der")`):

- **Structure:** an exact `SEQUENCE` (0x30) of two `INTEGER`s (0x02), with nothing left over at either level.
- **Lengths:** short-form or minimal long-form only. Indefinite lengths and over-long length fields are rejected.
- **Integers:** no negative integer and no unnecessary leading zero, with an integer-size bound checked before big-number conversion and an overall DER length bound.
- **Scalar range:** `1 <= r, s <= n - 1` for P-256, enforced by the `Signature` constructor.

Alternatives compared:

| Package | Why not |
|---|---|
| `asn1js` 4.1.0 (BSD-3) | A general BER/DER toolkit. Strict DER rules and the scalar range would have to be built on top by hand |
| `@peculiar/asn1-ecc` 3.3.0 | Schema layer over `asn1js`, with three packages and the same strictness gap |
| `ecdsa-sig-formatter` 1.0.11 | Unmaintained since 2022, depends on Node `Buffer`/`safe-buffer` |
| `elliptic` 6.6.1 | Seven dependencies, last release 2024-11 |
| `jsrsasign` 11.1.5 | An 890 KB monolith |

**Bundle impact:** `nist.js` also exports P-384, P-521 and protocol helpers. The ESM build is tree-shakable, and only `p256.Signature` is used. The browser check loads the modules unbundled through an import map.

## DER-to-P1363 boundary

`derSignatureToP1363(value)` does the following:

1. It decodes `signature.value` with the strict Task 5.1 base64url decoder (1–80 bytes, at most 128 characters).
2. It parses the bytes with `p256.Signature.fromBytes(..., "der")`.
3. It requires the parsed signature to re-encode to the **identical** DER bytes. This is a second strictness guard; the library already rejected every non-canonical form tested, so this guard alone is not mutation-detectable.
4. It returns a fresh 64-byte `r || s` (`toBytes("compact")`).

Any failure is `{ ok: false, error: "INVALID_SIGNATURE_ENCODING" }`. The conversion is used only for verification. The receipt keeps its original DER bytes, and nothing re-encodes DER into a stored envelope. Inputs are not mutated, and nothing is logged.

## High-S handling

ECDSA has two valid representations of every signature: `(r, s)` and `(r, n − s)`. KMS does not normalize `s`, so the verifier must not either.

- **No normalization:** the conversion keeps `s` exactly as encoded. No low-S normalization is done (the library normalizes only when *signing*, which this code never does). Valid high-S signatures are never rejected.
- **Both forms verify:** Web Crypto (Node.js 24 and Chromium 151) verifies both representations. The RFC 6979 `sample` vector (high-S) and its counterpart, and the local vectors and their counterparts, all verify.
- **Stored bytes stay distinct:** a receipt carrying either representation keeps its own DER bytes, and payload tampering fails both.

This is **ECDSA representation equivalence, not receipt identity**: two envelopes that differ only in signature representation are the same signed payload. Receipt identity is `receipt_id` together with the payload hash.

## Standard Base64 (SPKI)

`decodeStrictBase64` accepts only the alphabet `A-Z a-z 0-9 + /`, with a length that is a multiple of 4 and canonical `=` padding (1–2 characters, trailing only). It rejects:

- whitespace, base64url `-` and `_`, and PEM headers;
- inputs over the length bound (checked first);
- values whose decoded bytes fall outside the bounds, or that do not re-encode identically.

The encoder is checked against Node's `base64` for 1–40 bytes. It is separate from the base64url codec.

## Manifest v1

| Field | Rule |
|---|---|
| top level | exactly `schema_version = "1.0"` and `keys` |
| `keys` | an exact array of 1–32 entries (see "Exact `keys` array"); duplicate `key_id`s are rejected |
| `key_id` | strict 32-byte base64url |
| `key_spec` | `ECC_NIST_P256` |
| `key_usage` | `SIGN_VERIFY` |
| `algorithm` | `ECDSA_SHA_256` |
| `spki_der` | strict standard Base64, at most 344 characters and 1–256 bytes (P-256 is checked at import) |
| `status` | `active` or `retired`. A retired key still verifies historical receipts. There is no `revoked` value |
| `valid_from` | RFC 3339 UTC with milliseconds |

**Raw-JSON rules:** the Task 5.1 strict scanner applies, with these limits:

- 64 KiB maximum;
- depth 8;
- at most 256 object keys, which allows 32 entries of 7 fields;
- keys at most 128 Unicode scalars;
- integers only.

Duplicate JSON keys and invalid Unicode are rejected before parsing.

### Exact `keys` array

An in-memory manifest can carry array shapes that JSON never produces. `validateKeyManifestV1` accepts `keys` only if all of these hold:

- `Array.isArray(keys)` and its prototype is exactly `Array.prototype` (no subclass, no null prototype, no array-like object);
- its own keys (`Reflect.ownKeys`) are exactly `"0"` … `String(length - 1)` plus `"length"`, so the count is `length + 1`;
- every own key is a string; any symbol is rejected;
- every index name is canonical (`/^(0|[1-9][0-9]*)$/`) and below `length`;
- every index is a data property. Descriptors are read with `Object.getOwnPropertyDescriptor`, so an accessor is rejected **without its getter ever being invoked** (tested with a throwing getter).

This rejects extra string properties, symbols, accessors, sparse arrays (holes or an enlarged `length`), noncanonical numeric names and array subclasses. Entries are then read from their data descriptors, and the result is still a new, deeply frozen copy whose `keys` has own keys `["0", …, "length"]` only.

Manifest errors are `MALFORMED_JSON`, `DUPLICATE_KEY`, `INVALID_UNICODE`, `MANIFEST_TOO_LARGE` and `INVALID_MANIFEST`. The validated manifest is a new, deeply frozen copy.

## Fingerprint and import

`key_id = base64url(SHA-256(SPKI DER bytes))`, computed with Web Crypto.

`importManifestKey` runs these steps in order:

1. **Exact lookup** by `key_id`. There is no fallback to the first key, another active key, an embedded key or a fetched key.
2. **Decode** the SPKI.
3. **Fingerprint:** a mismatch is refused before any import.
4. **Import** with `importP256Spki`:
   1. import the supplied public SPKI as an **extractable temporary probe** key (`["verify"]`);
   2. export the probe as SPKI with Web Crypto's own encoder and require **byte-for-byte equality** with the supplied bytes;
   3. discard the probe (it is a local variable, never returned, stored or used to verify);
   4. import the final key: `spki`, `{ name: "ECDSA", namedCurve: "P-256" }`, `extractable: false`, `["verify"]`;
   5. check the final key's `type`, `extractable`, `namedCurve` and `usages`.

**SPKI probe exception.** The verifier otherwise imports keys only as non-extractable. The temporary extractable probe is a deliberate, bounded exception, accepted because:

- the SPKI is public key material, already published in the manifest, so exporting it reveals nothing;
- no private key is involved at any point; only public SPKI is ever imported;
- the re-export comparison detects noncanonical encodings and trailing bytes, using Web Crypto's own encoder instead of hand-written ASN.1. It was added after testing showed that **Node's Web Crypto accepts a P-256 SPKI followed by a trailing byte**;
- the key that is returned and used for verification is always the final non-extractable, verify-only key (tested).

The check is not weakened: any byte difference refuses the key with `INVALID_KEY`.

P-384, RSA, Ed25519, truncated, trailing-byte, invalid-point and garbage SPKI are all refused. Key errors are `UNKNOWN_KEY`, `FINGERPRINT_MISMATCH` and `INVALID_KEY`. Private keys are never imported, and the imported key cannot be exported (tested).

## Verification contract

`verifyReceipt(envelope, manifest)` accepts a raw envelope (string or UTF-8 bytes) or an in-memory envelope, plus a manifest object. It returns:

```text
{ verified, schema, payload_hash, key, signature }
schema:       valid | invalid
payload_hash: match | mismatch | not_checked
key:          found | unknown | fingerprint_mismatch | invalid_key | invalid_manifest | not_checked
signature:    valid | invalid | malformed | not_checked
verified:     true only if schema=valid, payload_hash=match, key=found, signature=valid
```

The steps run in this order:

1. strict envelope validation (Task 5.1);
2. canonicalization (Task 5.2);
3. payload-hash recomputation and comparison with `receipt_hash`;
4. manifest validation and exact key lookup;
5. the fingerprint check;
6. P-256 import;
7. DER to P1363;
8. `crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, p1363, canonicalPayloadBytes)`.

**The signed message is the exact canonical payload bytes.** Tests show that the same signature does *not* verify over `receipt_hash` text, `SHA-256(canonical bytes)` or `JSON.stringify(payload)`.

**Decision on a wrong `receipt_hash`:** the signature is still checked. The two verdicts concern different things: the stored hash field, and the signature over the canonical bytes. `verified` stays `false` unless both pass, so a wrong hash can never be shown as a verified receipt. A wrong hash with a valid signature shows `payload_hash: "mismatch"` with `signature: "valid"`.

**The verdicts are distinct:**

- a malformed receipt gives `schema: "invalid"`, distinct from `key: "unknown"`;
- an unknown key or fingerprint mismatch gives `signature: "not_checked"`, never `"invalid"`.

No library error, receipt content or input value is returned or logged, and inputs are not mutated (tested).

## Chain-link contract

`verifyChainLink(current, manifest, predecessor?)` returns `{ chain, claim: "single_supplied_link" }`. The manifest is required on every call, including guest and first receipts. The steps run in this order:

1. **Fully verify the current receipt** with the same path as `verifyReceipt` (schema, payload hash, manifest, exact key lookup, fingerprint, import, DER, signature).
2. If it is not `verified` → `current_invalid`. The result does not say which sub-check failed; call `verifyReceipt` for the separate verdicts.
3. `chain_scope: "none"` → `not_applicable`.
4. Sequence 1 → `first`.
5. No predecessor supplied → `not_supplied`.
6. Fully verify the predecessor with the same manifest.
7. The predecessor must have `chain_scope: "user"`.
8. The predecessor's sequence + 1 must equal the current sequence.
9. The predecessor's **recomputed** payload hash must equal the current `previous_receipt_hash`.
10. Steps 6–9 all pass → `match`; any failure → `mismatch`.

| `chain` | When |
|---|---|
| `current_invalid` | the current receipt does not fully verify (malformed, wrong `receipt_hash`, unknown key, fingerprint mismatch, invalid manifest or missing manifest, malformed DER, invalid signature) |
| `not_applicable` | verified guest receipt |
| `first` | verified user receipt with sequence 1 |
| `not_supplied` | verified later user receipt, no predecessor given |
| `match` | verified current receipt and a predecessor passing steps 6–9 |
| `mismatch` | verified current receipt and a supplied predecessor failing any of steps 6–9 |

This proves **one supplied link only**. It does **not** prove:

- a complete history;
- the absence of omitted receipts;
- common ownership (`owner_id` is not in the signed payload);
- any external transparency.

An unrelated but valid predecessor that has the right sequence and hash matches by definition. `match` is never returned for a current receipt that does not itself verify.

## Vector provenance

| Vectors | Source | Committed material |
|---|---|---|
| `tests/vectors/p256/rfc6979-a25.json` | RFC 6979 Appendix A.2.5 (P-256, SHA-256, messages `sample` and `test`) | public key point, messages, `r`, `s` only; the RFC's private key is not copied |
| `tests/vectors/p256/local-receipts-v1.json` | `tests/vectors/p256/generate-local-vectors.mjs`, run once on 2026-12-30 | manifest (SPKI, key ID), canonical payloads, envelopes with DER signatures and their counterpart representations |
| runtime-generated | the tests themselves | ephemeral P-256, P-384, RSA-1024 and Ed25519 keys created by Web Crypto during the test run, never stored |
| malformed DER and SPKI corpora | constructed in the tests | — |

**Local receipts:** the generator creates a **non-exportable** ephemeral Web Crypto P-256 key, signs three synthetic content-free payloads (guest, first, chained second) over their canonical bytes, and then discards the key. It is **TEST ONLY**, not a KMS key. Of the three, the guest receipt's signature is high-S and the other two are low-S. Each counterpart (`n − s`) is built with the library's `Signature` class.

**No private key is committed.** Public RFC vectors cover the DER and high-S behavior. The local vectors are needed because a receipt-specific signed message (canonical payload bytes) has no public standard vector.

## Tests

**Node.js 24** (`tests/der-signature-verifier.test.mjs`) has 25 tests. The suite is now **158 tests, all passing**. They cover:

- the RFC 6979 vectors;
- the high-S and low-S pair, with stored DER staying distinct and tampering failing both;
- valid integer boundaries (`1`, `n − 1`, sign byte only when required);
- 22 malformed-DER cases:
  - structure and length: empty, empty sequence, wrong tags, one or three integers, truncated, length too long or too short, trailing bytes outside or inside the sequence, long-form misuse, indefinite length;
  - integer values: zero `r` or `s`, negative `r` or `s`, unnecessary leading zero, empty integer, `r = n`, `s > n`, oversized integer;
- strict base64url DER input;
- strict standard Base64;
- manifest acceptance, isolation and rejection, including:
  - duplicate IDs, an empty list, version and extra/missing fields;
  - every field rule, `revoked`, and 33 keys;
  - duplicate JSON keys, 64 KiB, Unicode and malformed JSON;
- fingerprint mismatch and unknown key;
- P-384, RSA, Ed25519 and malformed SPKI refused, and non-extractable keys;
- valid receipts (object, string and bytes);
- key-order and whitespace invariance;
- semantic change;
- wrong `receipt_hash` giving separate verdicts;
- wrong signature, wrong key, unknown key, exact lookup with two keys, malformed DER, malformed receipt and invalid manifest;
- retired key;
- high-S counterparts;
- canonical bytes versus `payload_hash` as the signed message;
- purity (no mutation, console or network);
- every chain verdict and mismatch path:
  - `current_invalid` for a guest or first receipt with an invalid signature, a later receipt with a wrong `receipt_hash`, an unknown current key or malformed current DER, an invalid current receipt with a valid predecessor, a malformed receipt, an invalid manifest and a missing manifest; the result has only `chain` and `claim`;
  - `mismatch` for a valid current receipt with a predecessor that has an invalid signature, a tampered payload (hash mismatch), guest scope or the wrong sequence;
  - runtime-signed TEST receipts with valid signatures isolating the wrong-sequence and wrong-hash cases;
- the exact `keys` array: extra string property, symbol, accessor with a throwing getter (never invoked, on an extra name and on an index), sparse array, enlarged `length`, subclass, null prototype, array-like object, and a valid array;
- no completeness claim;
- module portability.

**Browser:** headless Chromium (`HeadlessChrome/151`) in a secure context, served by Playwright at `https://repo.test/` with an allow-list. Other requests are aborted.

- `tests/browser/verifier-browser.html` passed **40 of 40** checks: manifest parse, fingerprint, three receipts and their counterparts, tampering, separate verdicts, canonical-bytes message, RFC high/low-S, DER rejects, P-384/RSA/Ed25519/trailing-SPKI refused, non-extractable key, unknown key, duplicate IDs, the chain verdicts (including `current_invalid` for guest and first invalid signatures, wrong `receipt_hash`, unknown current key and malformed current DER, and `mismatch` for predecessor hash and sequence), and the exact `keys` array (extra property, accessor, sparse).
- The Task 5.2 harness still passes **17 of 17**.
- There were no page errors, console messages or external requests.

## Mutation checks

Every mutation was temporarily applied and restored before commit. Every required one made at least one test fail (number of failing tests in brackets).

| Mutation | Failing tests |
|---|---|
| verify over `payload_hash` instead of canonical bytes | 7 |
| skip the `receipt_hash` comparison | 2 |
| take the first manifest key instead of exact lookup | 2 |
| skip the SPKI fingerprint check | 2 |
| accept duplicate manifest key IDs | 1 |
| accept malformed DER | 2 |
| reject all high-S signatures | 5 |
| normalize S | 3 |
| skip predecessor signature verification | 1 |
| omit the sequence check | 1 |
| extra: skip the SPKI canonical re-export check | 1 |
| extra: skip the DER re-encode equality guard | 0 (redundant with the library's strict parser; kept as defense in depth) |
| bypass current-receipt verification in `verifyChainLink` (check only that an envelope parsed) | 2 |
| skip predecessor full verification (re-checked after the reorder) | 1 |
| accept a manifest `keys` array with extra properties (ignore non-index own keys and drop the count check) | 1 |
| allow accessor properties in `keys` (drop both data-descriptor checks) | 1 |

The exact-array rule has two overlapping layers: the own-key count and the per-key name check. Removing only one of them is masked by the other for extra properties, so the extra-property mutation removes both. Removing only the prototype check fails 1 test (subclass).

## KMS-vector completion gate

Task 5.3 is marked complete only after these steps, which need separate authorization (Task 6.2):

1. Create the authorized preview KMS `ECC_NIST_P256` `SIGN_VERIFY` key.
2. Obtain its public SPKI with `GetPublicKey`.
3. Sign fixed, non-sensitive canonical payload bytes with `MessageType=RAW` and `SigningAlgorithm=ECDSA_SHA_256`.
4. Commit **only public material**: the canonical test payload, the DER signature, the SPKI and its fingerprint.
5. Run the same Node and browser verification tests on them.
6. Add negative variants (tampered payload, wrong key, malformed DER, the high-S/low-S counterpart).
7. Then mark Task 5.3 and Task 6.2 complete together.

No key was created now.

**Dependency note.** PR #14 completes the Task 5.3 local implementation gate only. Task 6.2 creates the preview KMS key and completes the live-vector gate using the steps above, after which Tasks 5.3 and 6.2 are marked complete together. Task 6.2 therefore depends on this local gate, not on the Task 5.3 checkbox; this intentionally breaks the apparent cycle in which Task 5.3 needs KMS vectors and Task 6.2 needed a completed Task 5.3. No KMS action occurs in PR #14.

## Open questions

- **Compressed-point SPKI:** an SPKI with a compressed P-256 point is refused, because Web Crypto re-exports uncompressed. KMS `GetPublicKey` returns uncompressed SPKI, so this is expected to be harmless. Confirm it with the real preview key.
- **Engine quirk:** Node's Web Crypto accepted SPKI with trailing data. The canonical re-export check closes this gap. The browser test confirms the same refusal in Chromium.
- **Verdicts in the UI:** a receipt with a wrong `receipt_hash` but a valid signature shows mixed verdicts. The UI task must present this as "not verified" rather than as partly valid.
