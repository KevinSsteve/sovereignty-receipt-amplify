# Preview KMS key, role and real vector (Tasks 6.2 and 5.3)

**Status: Task 6.2 and Task 5.3 are complete.** The preview KMS signing key, the unattached preview execution role and the real KMS verification vector were created and verified on **2026-12-30**. This was done under the Product Owner's explicit authorization and confirmation of root recovery access, root MFA, secure root-credential storage and the KMS cost.

**Task 6.3 is not started.**

- The role is **not attached to Amplify**.
- The preview environment still uses its Amplify-created role in `SCOPED` mode.
- No Bedrock integration exists, and nothing was deployed.
- Production is untouched.

Plan and policy design: `docs/evidence/security/preview-kms-key-policy-plan.md`. No key ID, key ARN, account ID, role ARN, request ID or CloudTrail identifier is recorded here or anywhere in the repository.

## Public material

| Path | Content |
|---|---|
| `public/keys/v1.json` | Public key manifest v1 with the preview key's SPKI and fingerprint |
| `tests/vectors/kms/preview-kms-vector-v1.json` | Real KMS envelope, canonical payload, KMS response checks, negative and equivalent variants |
| `tests/kms-vector.test.mjs` | Node.js tests for the real vector (9) |
| `tests/browser/kms-vector-browser.html`, `.mjs` | Chromium checks for the real vector (17) |

**Key fingerprint (`key_id`):** `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`. This is `base64url(SHA-256(SPKI DER))` of the 91-byte P-256 SPKI. It is derived from the public key and identifies the key only within the manifest.

`public/` is the Next.js static directory, so the next deployment will also serve the manifest at `/keys/v1.json`. No deployment was made here.

## Order executed

| # | Step | Result |
|---|---|---|
| 1 | Merge PR #16 (`feat: define preview KMS key policies`) | main `415263f1951fe09db050b52a495ead40c8e137b2` |
| 2 | Revalidate the source and the AWS baseline (read-only) | 215 tests; recorded hashes; 0 keys, 0 aliases, no target role; preview `SCOPED`; production without deployment or branch; 0 integrations |
| 3 | Render all documents privately (outside the repository, mode 700) and validate | model checks empty; reviewed hashes; Access Analyzer 0 findings for trust, permissions (placeholder key), bootstrap and final key policies |
| 4 | `iam create-role` | created at 10:25:41Z, with no permissions boundary required |
| 5 | Read the role back | trust hash `52510448…`; 0 managed, 0 inline, 0 instance profiles; referenced by neither environment |
| 6 | `kms create-key` with the bootstrap policy, from the key-administrator session, without the bypass flag | created on the **first attempt** at 10:26:35.493Z; no retry needed |
| 7 | Verify the key and the bootstrap read-back | see "Key properties"; read-back violations `[]`, equal to the reviewed bootstrap rendering |
| 8 | Render the role policy with the real key, then `iam put-role-policy` | permissions hash `bdb7e6ac…`, Access Analyzer 0 findings; read-back hash `bdb7e6ac…`; one inline policy |
| 9 | Setup reader: `DescribeKey`, `GetPublicKey` | see "Public key" |
| 10 | Build the fixed payload | 955 canonical bytes |
| 11 | Vector signer: `kms sign`, **one call** | see "KMS Sign response" |
| 12 | Verify the vector in Node.js and Chromium | all checks pass |
| 13 | Transition check, then `kms put-key-policy` with the final policy, without the bypass flag | read-back violations `[]`; exactly `TemporaryVectorSigner` removed |
| 14 | Operator `kms sign` on a fixed non-sensitive message | **`AccessDeniedException` on the first attempt** |
| 15 | Checks after the final policy (read-only) | see "After the final policy" |

## Key properties

| Property | Value |
|---|---|
| Region | `eu-west-1` |
| Key spec / usage | `ECC_NIST_P256` / `SIGN_VERIFY` |
| Signing algorithms | `ECDSA_SHA_256` |
| Origin | `AWS_KMS` (no custom key store, no imported material) |
| Multi-Region | no |
| Key manager / state | `CUSTOMER` / `Enabled`, no deletion date |
| Description | `Sovereignty Receipt preview receipt-signing key (non-production)` |
| Tags | `Project=sovereignty-receipt`, `Environment=preview`, `Purpose=receipt-signing` |
| Created | 2026-12-30T10:26:35.493Z (the manifest's `valid_from`) |
| Aliases / grants | 0 / 0 |
| Rotation | none (not supported for asymmetric keys) |
| Customer KMS keys in the account and Region | exactly 1 (this key) |

## Role status

- **Name:** `sovereignty-receipt-preview-execution`, path `/`. The ARN is not recorded.
- **Description:** `Sovereignty Receipt preview execution role (unattached until Task 6.3)`.
- **Session and tags:** one-hour maximum session; tags `Project=sovereignty-receipt`, `Environment=preview`; no permissions boundary.
- **Trust:** the Task 6.1 trust policy for `preview` (normalized hash `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4`).
- **Permissions:** one inline policy, `sovereignty-receipt-preview-execution-policy`, whose read-back hash is `bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111`.
  - It names the exact new key, the exact `source-upload` branch, the `eu.amazon.nova-2-lite-v1:0` profile and its six EU destination models.
  - It contains no production resource.
- No managed policy and no instance profile.
- **Not attached** to the preview or production environment.

## Key policies

| Phase | Normalized hash (principal-independent) | Read-back check |
|---|---|---|
| bootstrap (at creation) | `45b1e6044a593485bd5ad03dd41bc841603d5427de575c5e1a5c5fcec0ada80d` | violations `[]`; seven statements, including both root-recovery statements, the preview runtime signer and the temporary signer |
| final (current) | `15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa` | violations `[]`; six statements; `TemporaryVectorSigner` absent; the root-recovery statements, the runtime signer, the administrator and the setup reader are unchanged from the bootstrap read-back |

The operator role holds the key-administrator, setup-reader and (bootstrap only) vector-signer statements. Root recovery (`ArnEquals aws:PrincipalArn` = the account root) is present and was **not used**: root credentials were not tested or used.

### Policy tool fix during execution

The bootstrap-to-final check, run against the key policy KMS returned, failed before the final policy was applied. KMS returns condition keys in a different order (`BoolIfExists` before `ArnEquals` in `RootRecoveryPolicyUpdate`), and `checkKmsTransition` compared statements with `JSON.stringify`, which depends on key order.

- **What was done:** execution paused before `PutKeyPolicy`. The comparison now uses each statement's RFC 8785 (JCS) text, the same canonical form used for the hashes, so key order no longer matters.
- **Regression test:** a new test in `tests/kms-key-policy.test.mjs` reorders every object key. Reverting the fix makes it fail.
- **Result:** the corrected check then confirmed that exactly `TemporaryVectorSigner` is removed. The published hashes are unchanged.
- **Other comparisons:** the per-statement checks already compared key-sorted forms, and the execution-role comparison uses the canonical text.

## Public key

- `GetPublicKey` returned the key ARN of the created key, `ECC_NIST_P256`, `SIGN_VERIFY` and `SigningAlgorithms = [ECDSA_SHA_256]`.
- The 91-byte SPKI imports as a non-extractable P-256 verify-only key, and Web Crypto's re-export is byte-identical (the canonical check from Task 5.3).
- The fingerprint is `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`.
- The manifest entry passes `validateKeyManifestV1`: schema `1.0`, `active`, `valid_from` `2026-12-30T10:26:35.493Z`, strict standard Base64 SPKI. It contains no key ARN.

## Vector payload

`tests/vectors/kms/preview-kms-vector-payload.template.json` with only `signing.key_id` set to the fingerprint (tested).

- It is valid payload v1, and its canonical form is 955 bytes (limit 4,096).
- It contains no prompt, response, email, owner or user ID, IP address or real Bedrock identifier.
- `synthetic-kms-vector-not-production` appears three times.

## KMS Sign response

**Request:** one call with the key ARN, the exact canonical payload bytes, `MessageType=RAW` and `SigningAlgorithm=ECDSA_SHA_256`. There was no pre-hashing, no signature over `payload_hash`, and no `Verify` call.

**Response checks:**

| Check | Result |
|---|---|
| returned `KeyId` | equals the created key ARN |
| `SigningAlgorithm` | `ECDSA_SHA_256` |
| signature | 72-byte DER, accepted by the strict parser, which re-encodes it to identical bytes |
| high-S | **yes**: KMS returned a high-S signature, which confirms that the verifier must not normalize or reject high-S |

The committed DER is byte-identical to what KMS returned.

## Verification results

- **Node.js 24** (`tests/kms-vector.test.mjs`, 9 tests), all pass:
  - the manifest fingerprint, and a non-extractable verify-only import;
  - `verified: true` from an object, from text and from bytes;
  - canonical text and receipt hash reproduce;
  - an independent Web Crypto check that the signed message is the canonical bytes (not the receipt hash, a SHA-256 digest or `JSON.stringify`);
  - strict, preserved high-S DER;
  - the negative variants and the equivalent counterpart;
  - only `signing.key_id` changed from the template;
  - no private identifier in the public files.
- **Headless Chromium 151** (`tests/browser/kms-vector-browser.html`), served through the allow-listed harness: **17 of 17**.
  - The existing harnesses still pass: verifier 40 of 40, Task 5.2 17 of 17.
  - There were no page errors, console messages or external requests.

| Variant | Expected and observed (Node.js and Chromium) |
|---|---|
| valid | `verified: true`, schema valid, payload hash match, key found, signature valid |
| semantic payload change (`usage.output_tokens`, hash recomputed) | signature `invalid`, not verified |
| wrong `receipt_hash` | payload hash `mismatch`, not verified |
| wrong public key under the same `key_id` | key `fingerprint_mismatch`, signature `not_checked` |
| malformed DER (trailing byte) | signature `malformed` |
| changed but well-formed signature (`r + 1`) | signature `invalid` |
| high-S/low-S counterpart (`n − s`) | `verified: true`; stored DER differs from the KMS DER |

## After the final policy

- **Temporary signer:** the operator identity's `Sign` returned `AccessDeniedException` on the first attempt, so no propagation retry was needed.
- **Setup reader:** `GetPublicKey` still succeeds and returns the same SPKI as the manifest.
- **Grants and aliases:** `ListGrants` 0; aliases for the key 0; customer aliases in the account 0.
- **Role:** the inline policy hash is still `bdb7e6ac…`; it is still the only policy; the role is unattached.
- **Preview environment:** `SCOPED`, the same Amplify-created role, same `UpdatedAt` and active deployment.
- **Production:** `SCOPED`, the same Amplify-created role, no active deployment, no backend branch.
- **Integrations:** 0.

## AWS write operations executed

```text
2026-12-30T10:25:41Z  aws iam create-role --role-name sovereignty-receipt-preview-execution --path / --assume-role-policy-document file://<private> --description "..." --max-session-duration 3600 --tags Project, Environment
2026-12-30T10:26:34Z  aws kms create-key --key-spec ECC_NIST_P256 --key-usage SIGN_VERIFY --origin AWS_KMS --no-multi-region --description "..." --tags Project, Environment, Purpose --policy file://<private bootstrap>
2026-12-30T10:27:12Z  aws iam put-role-policy --role-name sovereignty-receipt-preview-execution --policy-name sovereignty-receipt-preview-execution-policy --policy-document file://<private>
2026-12-30T10:27:52Z  aws kms sign --key-id <key> --message fileb://<canonical payload> --message-type RAW --signing-algorithm ECDSA_SHA_256   (vector; succeeded)
2026-12-30T10:30:39Z  aws kms put-key-policy --key-id <key> --policy-name default --policy file://<private final>
2026-12-30T10:30:52Z  aws kms sign --key-id <key> --message fileb://<fixed non-sensitive text> --message-type RAW --signing-algorithm ECDSA_SHA_256   (denial check; AccessDeniedException)
```

**Not done:**

- no alias, grant, deletion schedule, key disable, lockout bypass or `Verify` call;
- no role attachment, permission-mode change, deployment or Bedrock connection;
- no production change, and no use of root.

Everything else was read-only: STS identity, IAM get/list, KMS describe/get/list, Amplify env/branch/integration reads and Access Analyzer `ValidatePolicy`.

## Cost

Accepted by the Product Owner: about **US$1.05/month** for the preview key. That is $1.00 per key-month, prorated hourly, plus $0.15 per 10,000 asymmetric requests, which are excluded from the free tier. Today's two `Sign` and two `GetPublicKey` calls cost well under $0.001. The key is billed until it is deleted, and deletion needs a reviewed policy change and a 7–30-day waiting period.

## Remaining Task 6.3 work

Task 6.3, which needs separate approval:

- attach the custom role to the preview environment and switch preview to `full` mode;
- connect the exact Bedrock profile integration;
- test the runtime denials (AT-4 IAM half) and the deployed policy hash;
- resolve the Task 6.1 open questions (Sign-In token resource, `DescribeLogGroups`, log retention, Bedrock integration in `full` mode).

Production still has no role and no key.
