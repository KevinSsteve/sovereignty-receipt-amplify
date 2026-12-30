# Preview KMS key and role plan (Task 6.2, design only)

> **Execution status (added after execution):** this plan was executed on 2026-12-30 under the Product Owner's explicit authorization. Tasks 5.3 and 6.2 completed successfully.
>
> - The final key policy is active, and the temporary signer no longer has `Sign`.
> - The custom preview role remains unattached to Amplify. Task 6.3 has not started.
> - During execution, the transition check needed a key-order fix before the final policy was applied. The reviewed policies and hashes did not change. See [Policy tool fix during execution](preview-kms-key-and-vector.md#policy-tool-fix-during-execution).
>
> The authoritative execution evidence is `docs/evidence/security/preview-kms-key-and-vector.md`. The rest of this document is the reviewed pre-execution plan and describes the state at review time.

**Status at review time: design only. Task 6.2 was not executed and remained incomplete pending explicit authorization.**

- **Nothing was created, attached or changed.** No IAM role, IAM policy, KMS key, key policy, alias or grant was created or changed. Nothing was signed, and Amplify was not modified or deployed.
- **Read-only checks:**
  - KMS has 0 customer keys in `eu-west-1`.
  - The role `sovereignty-receipt-preview-execution` does not exist.
  - Both Amplify environments still use their Amplify-created roles in `scoped` mode.
- Only the read-only commands under "AWS commands executed" ran. No real account ID, role ARN or key identifier is committed.
- **Task 5.3** stays incomplete until the real KMS vector gate below passes. Tasks 5.3 and 6.2 are then marked complete together.

## Files

| File | Purpose |
|---|---|
| `infra/iam/kms-key-policy-bootstrap.template.json` | Key policy applied at key creation (named placeholders only) |
| `infra/iam/kms-key-policy-final.template.json` | Key policy after the vector: the bootstrap policy without `TemporaryVectorSigner` |
| `lib/security/kms-key-policy.mjs` | Principal parameter contract, rendering, published hash, checks, transition check |
| `lib/security/policy-normalizer.mjs` | Gains the `resource` kind (every statement has a principal and a resource) |
| `tests/kms-key-policy.test.mjs` | 22 tests |
| `tests/vectors/kms/preview-kms-vector-payload.template.json` | The fixed, non-production vector payload (its `key_id` is filled from the real SPKI fingerprint in Task 6.2) |

## Role and key dependency

The key policy must name the preview execution role, and the role's permissions policy must name the key. KMS also requires every key-policy principal to exist when the policy is set. The approved order for the later, authorized execution is:

1. Create the custom preview execution role `sovereignty-receipt-preview-execution` with the reviewed Task 6.1 trust policy and **no** permissions policy.
2. Read the new role ARN privately. Wait until KMS can see the new principal (IAM is eventually consistent). Retry `CreateKey` with backoff only on `MalformedPolicyDocumentException` naming an unknown principal.
3. Render the bootstrap key policy with the key administrator, setup reader, temporary vector signer and the exact preview execution role.
4. Create the KMS key with that bootstrap policy, from a session of the **key administrator** principal. KMS's lockout safety check requires the caller to be able to call `PutKeyPolicy` afterwards. **Never pass `--bypass-policy-lockout-safety-check`.**
5. Read the key ARN privately.
6. Render the Task 6.1 execution-role policy with the real key ID.
   - Normalize it and require the reviewed hash `bdb7e6ac…5111`.
   - Validate it with Access Analyzer (0 findings).
   - Attach it as the role's one inline policy and read it back.
7. Generate and verify the fixed KMS vector (below).
8. Replace the bootstrap key policy with the final key policy.
9. Verify the setup/vector identity can no longer call `Sign`.
10. Leave the role unattached to Amplify until Task 6.3.

Until Task 6.3 the role is inert: only `amplifygen3.amazonaws.com` can assume it, and only for the preview environment. **Production receives no role and no key in Task 6.2.**

## Principals

| Parameter | Rule |
|---|---|
| `account` | 12 digits; every principal must be in this account |
| `region` | exactly `eu-west-1` |
| `key_admin_principal` | IAM role ARN (`arn:aws:iam::<account>:role/...`) |
| `setup_reader_principal` | IAM role ARN |
| `vector_signer_principal` | IAM role ARN |
| `preview_execution_role_principal` | exactly `arn:aws:iam::<account>:role/sovereignty-receipt-preview-execution` |

`validateKmsParameters` refuses the following:

- extra or missing keys;
- STS assumed-role session ARNs, IAM users, `root` or account principals, and wildcards;
- a principal in another account, or one containing `production`;
- any other Region;
- a runtime role ARN with a path or another name;
- a runtime role equal to any operator principal.

**One operator role fills all three operator categories.** That is the only approved operator identity. The permissions stay in separate statements, so removing `TemporaryVectorSigner` removes its `Sign` without touching administration or public-key reading (tested).

**Read-only check of that role** (its ARN was resolved privately and never printed):

- It is an IAM role ARN, not an STS session ARN, in the approved account.
- Its path is `/` and it has no permissions boundary.
- Its trust principal is an AWS service, so it is assumed by the platform rather than a human identity.
- Its attached managed policies are `IAMFullAccess` and `PowerUserAccess`.
- The IAM policy simulator allows every later action: `kms:CreateKey`, `kms:TagResource`, `kms:PutKeyPolicy`, `kms:GetKeyPolicy`, `kms:ListGrants`, `kms:GetPublicKey`, `kms:Sign`, `iam:CreateRole`, `iam:PutRolePolicy`, `iam:GetRole`, `iam:GetRolePolicy`, `iam:PassRole` and `access-analyzer:ValidatePolicy`.
- On this key, the key policy, not IAM, decides KMS access.
- The simulator does not evaluate organization SCPs (open question Q4).

**No general account delegation.** The key policy names principals exactly. Its only account-root statements are the root-only recovery statements below, and they are not account delegation. IAM policies therefore cannot grant access to this key: the operator role's `PowerUserAccess` gives it no `Sign` once the temporary statement is removed.

## Root recovery path (Product Owner decision, resolves Q1)

**Why the sandbox operator role alone is not durable enough.** The only operator role is assumed by an AWS service (the sandbox platform), not by a person. If it were deleted or its trust changed, a key policy that names only that role would leave the key without any administrator. Recovery would then need AWS Support. A second, human-controlled recovery path is required.

**Mechanism.** Two statements, identical in the bootstrap and final policies:

| Sid | Principal | Actions | Condition |
|---|---|---|---|
| `RootRecoveryAdministration` | `arn:aws:iam::<account>:root` | `DescribeKey`, `GetKeyPolicy`, `ListGrants`, `ListResourceTags`, `EnableKey`, `DisableKey`, `TagResource`, `UntagResource`, `CancelKeyDeletion` | `ArnEquals aws:PrincipalArn = arn:aws:iam::<account>:root` |
| `RootRecoveryPolicyUpdate` | `arn:aws:iam::<account>:root` | `PutKeyPolicy` | `ArnEquals aws:PrincipalArn = arn:aws:iam::<account>:root` and `BoolIfExists kms:BypassPolicyLockoutSafetyCheck = false` |

- The root ARN is **derived** by the renderer from the validated 12-digit `account` parameter (`accountRootArn`). It is not a caller-controlled parameter, and no real account ID is committed.
- **Root may not:**
  - use the key: no `Sign`, `Verify`, `GetPublicKey`, `Decrypt`, `Encrypt` or data-key actions;
  - create or manage grants, or manage aliases;
  - call `ScheduleKeyDeletion`, replicate the key, change its primary Region, or import key material;
  - use `kms:*` or the lockout bypass.

**Why ordinary account roles cannot use it** (official documentation, checked 2026-12-30):

- In a key policy, the account principal `arn:aws:iam::<account>:root` "gives the AWS account permission to use IAM policies to delegate the permissions specified in the key policy" ([KMS key policy elements](https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-overview.html)). Without a condition, this statement would let any IAM role whose IAM policy allows `kms:PutKeyPolicy` take over the key.
- `aws:PrincipalArn` "is included in the request context for all signed requests":
  - for an IAM role (including its sessions), it is the role ARN, "not the ARN of the user that assumed the role";
  - for the AWS account root user, it is `arn:aws:iam::<account>:root`.
- The IAM reference states that specifying the root ARN as the `aws:PrincipalArn` value "limits permissions only for the root user of the AWS account", which "is different from specifying the root user ARN in the principal element of a resource-based policy, which delegates authority to the AWS account" ([AWS global condition context keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html#condition-keys-principalarn)).
- The key's data type is ARN, and AWS recommends ARN operators, so `ArnEquals` is used.
- KMS "supports all global condition keys" in key policies and gives `aws:PrincipalArn` as its example ([KMS global condition keys](https://docs.aws.amazon.com/kms/latest/developerguide/conditions-aws.html)).
- A request from the operator role, the preview execution role or any other IAM role therefore carries its own role ARN. It fails the exact condition and gets nothing from these statements. Only requests signed with the root user's own credentials match.
- IAM Access Analyzer `ValidatePolicy` accepts the structure with 0 findings (below).

**Checks** (`checkKmsKeyPolicy`): a `:root` principal is accepted only in a statement whose Sid is one of the two reviewed root-recovery Sids, whose principal is exactly the derived root ARN, and whose condition is exactly the one above. Everything else is `ACCOUNT_ROOT_DELEGATION` or `ROOT_CONDITION_MISMATCH`:

- no condition, another or wildcard `aws:PrincipalArn`, `ArnLike`, `IfExists`, a removed lockout refusal;
- another account's root, an extra root statement under another Sid, a general account-delegation statement.

Root key use is `ROOT_HAS_KEY_USE`. Root grants, aliases, deletion scheduling and `kms:*` are `ROOT_PROHIBITED_ACTION`. A missing root statement is `ROOT_RECOVERY_MISSING`. A bare 12-digit account principal is always rejected.

**Emergency only.** The named key administrator stays the normal operator for inspection, the bootstrap-to-final transition and non-destructive management. Its statements and actions are unchanged. Root is used only if the named administrator is lost. Root credentials are never used for vector signing, and neither administrator path can `Sign`.

**Lockout trade-off, revised.** Losing the named administrator role no longer loses the key. The root user can still inspect the key, read and replace its policy (with the lockout check enforced), disable or re-enable it, and cancel a pending deletion. Losing **both** the named role and root access would still require AWS Support.

## Key-policy statements

**`"Resource": "*"` in a KMS key policy means "the KMS key this policy is attached to"** ([KMS key policy elements](https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-overview.html)). It is accepted only by the KMS key-policy checks. The execution-role identity policy still requires the exact key ARN and rejects `*` (tested).

| Sid | Principal | Actions | Condition | Bootstrap | Final |
|---|---|---|---|---|---|
| `KeyAdministration` | key admin | `DescribeKey`, `GetKeyPolicy`, `ListGrants`, `ListResourceTags`, `EnableKey`, `DisableKey`, `TagResource`, `UntagResource`, `CancelKeyDeletion` | — | yes | yes |
| `KeyPolicyUpdateWithLockoutSafetyCheck` | key admin | `PutKeyPolicy` | `BoolIfExists kms:BypassPolicyLockoutSafetyCheck = false` | yes | yes |
| `SetupPublicKeyRead` | setup reader | `GetPublicKey`, `DescribeKey` | — | yes | yes |
| `TemporaryVectorSigner` | vector signer | `Sign` | `kms:SigningAlgorithm=ECDSA_SHA_256`, `kms:MessageType=RAW`, `kms:KeySpec=ECC_NIST_P256`, `kms:KeyUsage=SIGN_VERIFY` | **yes** | **no** |
| `PreviewRuntimeSigner` | preview execution role | `Sign` | the same four conditions | yes | yes |
| `RootRecoveryAdministration` | account root (derived) | the same nine actions as `KeyAdministration` | `ArnEquals aws:PrincipalArn` = root | yes | yes |
| `RootRecoveryPolicyUpdate` | account root (derived) | `PutKeyPolicy` | `ArnEquals aws:PrincipalArn` = root, `BoolIfExists kms:BypassPolicyLockoutSafetyCheck = false` | yes | yes |

**Administrator action rationale:**

| Action | Decision | Reason |
|---|---|---|
| `DescribeKey`, `GetKeyPolicy`, `ListResourceTags` | included | inspect the key, its policy and tags (post-update verification) |
| `ListGrants` | included | verify that no grant exists |
| `PutKeyPolicy` | included, separate statement | the bootstrap-to-final transition; required by the lockout safety check; the condition refuses the bypass flag |
| `EnableKey`, `DisableKey` | included | reversible emergency stop and recovery |
| `TagResource`, `UntagResource` | included | non-secret project/environment tags. No policy uses tag conditions, so tags cannot grant access |
| `CancelKeyDeletion` | included | non-destructive recovery if a future reviewed policy schedules deletion |
| `ScheduleKeyDeletion` | **excluded** | destructive. Deletion needs separate approval and a reviewed `PutKeyPolicy` first |
| `Sign`, `Verify`, `Decrypt`, `Encrypt`, data-key actions, `GetPublicKey` | **excluded** | no key use by the administrator |
| `CreateGrant`, `RetireGrant`, `RevokeGrant`, `CreateAlias`, `UpdateAlias`, `kms:*` | **excluded** | no grants, no alias, no wildcard |

`PutKeyPolicy` is inherently powerful, because the administrator could write a broader policy. Any such change is a reviewed policy change, and Task 6.2 verifies the final policy by reading it back.

**Setup reader:** `GetPublicKey` and `DescribeKey` only.

**Temporary vector signer:** `Sign` only, with all four conditions, and in the bootstrap policy only.

**Runtime role:** `Sign` only, with all four conditions. It has no `GetPublicKey`, `Verify`, `Decrypt`, `Encrypt`, `GenerateDataKey`, grant, policy or deletion permission. The Task 6.1 identity policy repeats the same `Sign` grant and conditions, and denies `Sign` on any other key.

## Normalization and hashes

`normalizePolicy` gains a third kind, `resource`. Each statement needs exactly one of `Principal`/`NotPrincipal` and exactly one of `Resource`/`NotResource`. The other rules are unchanged: strict JSON with duplicate-key rejection, unknown-key rejection, every condition preserved, JCS output, SHA-256 hex.

`checkKmsKeyPolicy(text, params, phase)` compares a rendered or read-back policy with the exact expected statements for its phase. It reports, among others:

- `WILDCARD_PRINCIPAL`, `ACCOUNT_ROOT_DELEGATION`, `STS_SESSION_PRINCIPAL`, `IAM_USER_PRINCIPAL`, `NON_IAM_PRINCIPAL`, `PRODUCTION_PRINCIPAL`, `ACCOUNT_MISMATCH`, `UNAPPROVED_PRINCIPAL`;
- `KMS_WILDCARD_ACTION`, `PROHIBITED_GRANT`, `NON_KMS_ACTION`;
- `ADMIN_HAS_KEY_USE`, `SETUP_HAS_CRYPTO`, `RUNTIME_EXTRA_ACTION`, `RUNTIME_SIGN_CONDITION_MISMATCH`, `UNEXPECTED_SIGNER`;
- `TEMPORARY_SIGNER_IN_FINAL`, `TEMPORARY_SIGNER_MISSING`;
- `RESOURCE_NOT_THIS_KEY`, `UNEXPECTED_EFFECT`, `NOT_PRINCIPAL`/`NOT_ACTION`/`NOT_RESOURCE`;
- the catch-all `STATEMENT_SET_MISMATCH`.

`checkKmsTransition(bootstrap, final)` requires the final policy to be the bootstrap policy with exactly `TemporaryVectorSigner` removed and nothing added or changed.

**Published hashes.** Each phase's template is rendered with category symbols instead of ARNs, so the hash reveals no principal and no account ID. The symbols are `<<KMS:KEY_ADMIN_PRINCIPAL>>`, `<<KMS:SETUP_READER_PRINCIPAL>>`, `<<KMS:VECTOR_SIGNER_PRINCIPAL>>`, `<<KMS:PREVIEW_EXECUTION_ROLE_PRINCIPAL>>` and, for root recovery, `<<KMS:ACCOUNT_ROOT_PRINCIPAL>>`. The hashes changed when root recovery was added; the earlier `954f9e82…`/`6a72123d…` values are superseded.

| Policy | Normalized SHA-256 (hex) |
|---|---|
| bootstrap key policy | `45b1e6044a593485bd5ad03dd41bc841603d5427de575c5e1a5c5fcec0ada80d` |
| final key policy | `15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa` |
| execution-role permissions (Task 6.1) | `bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111` |
| execution-role trust (Task 6.1) | `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4` |

The bootstrap and final hashes differ by design. In Task 6.2, the policy read back with `GetKeyPolicy` must give an empty violation list against the real principals and the expected phase.

## Preview role creation plan (later, authorized)

- **Name:** `sovereignty-receipt-preview-execution` (`<app>-<environment>-execution`), path `/`. The parameter contract enforces this name.
- **Trust:** the Task 6.1 trust template rendered for `preview` (hash `52510448…`).
- **Permissions:**
  - no `PowerUserAccess` or any managed policy;
  - no permissions policy until the key exists;
  - no instance profile;
  - no permissions boundary unless an organization rule requires one (Q4);
  - the default one-hour maximum session.
- **Tags:** `Project=sovereignty-receipt` and `Environment=preview`, both non-secret. Description: "Sovereignty Receipt preview execution role (not attached until Task 6.3)".
- **After the key exists:** render the Task 6.1 permissions policy with the real `kms_key_id`, normalize it, require hash `bdb7e6ac…`, validate it with Access Analyzer, and attach it with `put-role-policy` as the inline policy `sovereignty-receipt-preview-execution-policy`. Read it back with `get-role-policy` and require the same hash.
- **No attachment to Amplify** until Task 6.3.

**Inline vs. customer-managed: inline.** The policy belongs to exactly one role and names one environment's branch, key and log group. An inline policy cannot be attached to another role by mistake and is deleted with its role. No operational requirement calls for a shared managed policy: production gets its own rendering and role later. A managed policy would add versioning and attachment state without benefit here.

## KMS key properties (later, authorized)

```text
aws kms create-key --region eu-west-1 \
  --key-spec ECC_NIST_P256 --key-usage SIGN_VERIFY --origin AWS_KMS --no-multi-region \
  --description "Sovereignty Receipt preview receipt-signing key (non-production)" \
  --tags TagKey=Project,TagValue=sovereignty-receipt TagKey=Environment,TagValue=preview TagKey=Purpose,TagValue=receipt-signing \
  --policy file://<private rendered bootstrap policy>
```

- **Key:** `ECC_NIST_P256`, `SIGN_VERIFY`, `eu-west-1`, single-Region, origin `AWS_KMS`. No custom key store, no imported material, no replica.
- **No alias:** the manifest and the runtime configuration use the key ARN and the SPKI fingerprint.
- **Rotation:** neither automatic nor on-demand rotation is supported for asymmetric keys ([KMS key rotation](https://docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html)), so no rotation call is made. Rotation is manual: a new key and a new manifest entry, while the retired key still verifies old receipts.

### Cost

Checked on 2026-12-30 with the public AWS Pricing API (`awskms`, `eu-west-1`) and the [KMS pricing page](https://aws.amazon.com/kms/pricing/).

| Item | Price | Estimate |
|---|---|---|
| Customer managed key | $1.00 per key-month, prorated hourly | about $1.00/month while the key exists |
| `Sign` and `GetPublicKey` on an asymmetric key (not RSA 2048) | $0.15 per 10,000 requests, **excluded from the free tier** | the vector gate (a few calls) is under $0.001; at the 100-attempt daily cap, about 3,100 signatures/month ≈ $0.05/month |
| Management requests (`DescribeKey`, `GetKeyPolicy`, `PutKeyPolicy`, `ListGrants`) | $0.03 per 10,000 (free tier 20,000/month across Regions) | negligible |

- **The key is not free:** expect about **$1.05/month** for the preview key.
- **Deletion:** a key scheduled for deletion is not charged, but the waiting period is 7–30 days. Deletion also first needs a reviewed policy change that adds `ScheduleKeyDeletion`.

## Fixed KMS vector procedure (later, authorized)

The receipt payload contains `signing.key_id`, the SPKI fingerprint, so the public key is read **before** the payload is signed:

1. **Setup reader:** `GetPublicKey` on the key ARN.
   - Require `KeySpec=ECC_NIST_P256`, `KeyUsage=SIGN_VERIFY` and `SigningAlgorithms` containing `ECDSA_SHA_256`.
   - Require the returned `KeyId` to equal the created key ARN.
   - Import the SPKI with `importP256Spki`, which applies the canonical re-export check (Task 5.3).
2. **Fingerprint:** `key_id = spkiFingerprint(SPKI)`.
3. **Manifest entry v1:** that `key_id`, the SPKI as strict Base64, `ECC_NIST_P256`, `SIGN_VERIFY`, `ECDSA_SHA_256`, `status: active`, and `valid_from` set to the key creation time (UTC, milliseconds). Validate it with `validateKeyManifestV1`.
4. **Payload:** take `tests/vectors/kms/preview-kms-vector-payload.template.json` and set only `signing.key_id`.
   - Validate it with `validateReceiptPayloadV1`.
   - Canonicalize it with Task 5.2. The bytes must be at most 4,096; they are 955 bytes with a 43-character key ID (tested).
5. **Vector signer:** `kms sign --key-id <key ARN> --message fileb://<canonical bytes> --message-type RAW --signing-algorithm ECDSA_SHA_256`.
6. **Validate the response:** `KeyId` equals the key ARN, `SigningAlgorithm` is `ECDSA_SHA_256`, and the signature passes the strict DER parser (`derBytesToP1363`). Store the DER bytes **unchanged** as base64url.
7. **Envelope:** the payload, `receipt_hash = computePayloadHash(payload)`, and the DER signature, validated with the Task 5.1 envelope schema.
8. **Verify:** `verifyReceipt` with the manifest returns `verified: true` in Node.js and in headless Chromium, using the existing allow-listed harness.
9. **Negative variants**, all public:

   | Variant | Expected verdict |
   |---|---|
   | changed semantic payload (`usage.output_tokens`) | signature invalid |
   | changed `receipt_hash` | `payload_hash` mismatch, not verified |
   | wrong public key (runtime-generated SPKI under the same `key_id`) | fingerprint mismatch |
   | malformed DER (truncated, trailing byte) | signature malformed |
   | changed signature (one `r` byte flipped, still valid DER) | signature invalid |
   | high-S/low-S counterpart (`n − s`) | verifies; stored DER bytes stay distinct |

10. **Commit only public material:** the synthetic payload, its canonical text, the SPKI, the fingerprint, the manifest entry, the DER signature and the negative vectors, as `tests/vectors/kms/preview-kms-vector-v1.json`, with Node and browser tests.

**Never commit:** the key ARN or key ID, the account ID, any role ARN, console URLs, request IDs or CloudTrail context, credentials, tokens or private material. The payload is marked `synthetic-kms-vector-not-production`. It contains no prompt, response, email, owner ID, IP address or real Bedrock identifier (tested).

## Bootstrap-to-final transition

| | Before the vector (bootstrap) | After the vector (final) |
|---|---|---|
| Temporary signer `Sign` | yes | **no** |
| Preview runtime role `Sign` | yes | yes |
| Setup reader `GetPublicKey`/`DescribeKey` | yes | yes |
| Administrator | reviewed management actions only | unchanged |
| Root recovery (`RootRecoveryAdministration`, `RootRecoveryPolicyUpdate`) | present | present, byte-identical |

**Steps after the vector:**

1. `put-key-policy --policy-name default --policy file://<private rendered final policy>`, without the bypass flag.
2. `get-key-policy`: `checkKmsKeyPolicy(readBack, params, "final")` must be empty, and `checkKmsTransition(bootstrapReadBack, finalReadBack)` must report exactly `TemporaryVectorSigner` removed. No root-recovery statement may be added, removed or changed.
3. **Denied `Sign` check:** the setup/vector identity calls `Sign` on a fixed non-sensitive message and must get `AccessDeniedException`.
   - Key-policy changes are eventually consistent, so retry with bounded backoff (at most 10 attempts, 30 seconds apart).
   - If `Sign` still succeeds after that, follow the failure plan.
4. `GetPublicKey` by the setup reader still succeeds.
5. `list-grants` returns 0 grants, and `list-aliases --key-id` returns 0 aliases.
6. `get-role-policy` on the preview role still normalizes to `bdb7e6ac…` and names the exact key.

The runtime role's own `Sign` cannot be called in Task 6.2, because only Amplify can assume it. It is exercised in Task 6.3. `CreateGrant` is never used.

## Failure and recovery

**No destructive cleanup is ever automatic.**

- **Role created, key creation fails:** leave the role unattached and without permissions. Do not delete it automatically; report it for a separate cleanup approval.
- **Key created, vector fails:** do not schedule deletion, disable the key or broaden any policy. Preserve the sanitized evidence and report.
- **Bootstrap policy update fails** (including a lockout-check refusal): do not attach the role to Amplify and do not proceed to Task 6.3. Retry only after inspecting the current key policy with `get-key-policy`. Never use the lockout-bypass flag without approval.
- **Final-policy transition fails:** the preview role stays unattached. Stop, leave Task 6.2 incomplete, and report that the temporary signer still has `Sign`.

## Tests

`tests/kms-key-policy.test.mjs` has 22 tests. The 22nd test was added during execution: it reorders every object key, as KMS does on read-back, and checks that the bootstrap-to-final transition check still passes. The other 21 cover:

- valid bootstrap and final policies, for a shared operator role and for three distinct roles;
- stable, principal-independent and different phase hashes;
- the exact one-statement transition, with three failing transitions;
- a shared admin/setup/vector role keeping `GetPublicKey` and `PutKeyPolicy` but losing `Sign` in the final policy;
- a temporary signer left in the final policy, or missing from the bootstrap policy;
- 16 invalid parameter sets;
- rejected principals: wrong account, STS session, IAM user, wildcard (both forms), service principal, production role, account-root and bare-account delegation (both phases);
- admin with `Sign`, `kms:*`, `GetPublicKey`, `ScheduleKeyDeletion` or `CreateGrant`;
- setup with `Sign`, `Verify` or `PutKeyPolicy`;
- runtime with `GetPublicKey`, `Decrypt`, `CreateGrant` or `kms:*`, and a non-KMS action or `Sign` in another statement;
- each of the four runtime `Sign` conditions required; `DIGEST` refused; vector-signer and lockout conditions required;
- extra statement, `Deny` effect, `NotPrincipal`, `NotAction`, non-key resource;
- malformed and duplicate-key JSON, reordering invariance;
- the resource-policy structure Access Analyzer expects: KMS character set and 32 KiB size, and `identity` vs `resource` kinds;
- `Resource: "*"` accepted in key policies but still rejected in the execution role;
- the exact administrator action set;
- placeholders only in the templates;
- the fixed vector payload: valid, at most 4,096 canonical bytes, non-production and content-free;
- **root recovery:**
  - accepted exactly, with the root ARN derived from the account and no root parameter accepted;
  - only the root ARN matches the root-only condition, while the operator role, runtime role, another role, an IAM user and another account's root do not (a model of the documented semantics);
  - 21 rejected variants in both phases: no condition, another or wildcard `PrincipalArn`, `ArnLike` (wildcard and exact), `IfExists`, a removed lockout refusal, root `Sign`, `GetPublicKey`, `Decrypt`, `CreateGrant`, `ScheduleKeyDeletion`, `CreateAlias`, `kms:*`, an extra policy-update action, another account's root, an IAM user, a production principal, a wildcard principal, general account delegation, and a root statement under an unreviewed Sid;
  - each root statement missing from either phase is rejected;
  - root recovery is identical in both phases, and removing or changing it during the transition fails;
  - the named administrator, setup reader and runtime signer are unchanged.

**Full suite: 215 Node tests, all passing.** The existing normalizer test that used `"resource"` as an example of an invalid kind now uses `"bucket"`.

### Mutation checks

Each mutation was applied to `infra/iam/kms-key-policy-final.template.json`, the full suite was run, and the file was restored before commit.

| Mutation | Failing tests |
|---|---|
| temporary `Sign` statement left in the final policy | 8 |
| runtime `Sign` condition removed | 6 |
| wildcard principal (`AWS: "*"`) | 7 |
| account-root delegation statement | 8 |
| administrator given `kms:*` | 7 |
| setup identity given `Sign` | 7 |
| runtime role given `GetPublicKey` | 5 |
| runtime role replaced with a production role | 7 |
| root `aws:PrincipalArn` condition removed | 9 |
| root `aws:PrincipalArn` replaced with `arn:aws:iam::*:root` | 9 |
| root given `Sign` | 10 |
| root given `ScheduleKeyDeletion` | 9 |
| account-wide delegation statement added | 8 |
| root recovery removed from the final policy | 10 |
| one root action removed in the final policy only | 7 |

## Read-only AWS validation

- **Rendering:** the bootstrap and final policies were rendered privately, outside the repository, with the real account. The privately resolved operator role filled the three operator categories, the planned `sovereignty-receipt-preview-execution` ARN filled the runtime category (the role does not exist yet), and the derived account-root ARN filled root recovery.
- **Model checks:** both renderings have an empty violation list, and the transition removes exactly `TemporaryVectorSigner`.
- **Access Analyzer `ValidatePolicy`** (`RESOURCE_POLICY`): **0 findings** for both policies, including the root-recovery statements. There is no error, security warning, warning or suggestion. Its service-specific resource-type option does not list `AWS::KMS::Key`, so this is the generic resource-policy validation. KMS's own validation, including the principal-existence and lockout checks, happens at `CreateKey` and `PutKeyPolicy` in Task 6.2.
- **Sizes:** bootstrap 3,141 bytes (2,125 minified), final 2,677 bytes (1,810 minified), both well under KMS's 32,768-byte limit.

## AWS commands executed

All of them are read-only. Account IDs, ARNs and names were redacted before display.

```text
aws amplifygen3 env get --app sovereignty-receipt -e preview|production --output json
aws iam list-attached-role-policies / list-role-policies --role-name <each Amplify role>
aws kms list-keys; aws kms list-aliases
aws iam list-roles (count only); aws iam list-policies --scope Local (dates and counts only)
aws amplifygen3 integration list
aws accessanalyzer validate-policy (Task 6.1 renderings: 4 calls; KMS policies: 2 RESOURCE_POLICY calls; 2 refused calls with AWS::KMS::Key)
aws iam get-role --role-name <operator role>; list-attached-role-policies; list-role-policies
aws iam simulate-principal-policy --policy-source-arn <operator role> --action-names (14 actions)
aws pricing get-products --service-code awskms --filters regionCode=eu-west-1
aws organizations describe-organization (feature set only)
aws iam get-role --role-name sovereignty-receipt-preview-execution   (confirms it does not exist)
```

## Open questions

- **Q1. Durable key administrator — resolved.** The Product Owner chose the root-only recovery path above. The sandbox operator role stays the named administrator for normal work.
- **Q7. Organization-managed root sessions.** In an AWS Organizations member account, a management-account `AssumeRoot` session acts as this account's root user. The documentation lists `aws:AssumedRoot` as a separate session key, but it does not say whether the session's `aws:PrincipalArn` is the root ARN. If it is, such a session can also use the recovery path. That is consistent with "root-equivalent recovery", but it is noted rather than assumed.
- **Q2. Lockout condition.** `KeyPolicyUpdateWithLockoutSafetyCheck` uses `BoolIfExists kms:BypassPolicyLockoutSafetyCheck = false`. A normal `CreateKey` sets no bypass flag, so the safety check should see `PutKeyPolicy` as allowed. If `CreateKey` refuses the policy, stop under the failure plan and review; do not bypass.
- **Q3. Access Analyzer coverage.** There is no KMS-specific resource type for `ValidatePolicy`. KMS validates principal existence and lockout at creation.
- **Q4. Organization rules.** The account is in an AWS Organization with all features enabled. The IAM simulator does not evaluate SCPs, and SCPs were not listed. An SCP could still refuse `kms:CreateKey`, `iam:CreateRole` or `iam:PutRolePolicy`, or require a permissions boundary. Task 6.2 must stop if it does.
- **Q5. Deletion path.** `ScheduleKeyDeletion` is deliberately absent. Deleting the preview key later needs an approved policy change first, then a 7–30-day waiting period. The key costs about $1/month until it is pending deletion.
- **Q6. Separate vector identity.** One operator role signs the vector. A dedicated vector-signer role would make removing `Sign` independent of the administrator role, but would add an identity that has to exist before key creation. That is not needed while the statements stay separate.

## Execution gate

**No key may be created** until the Product Owner explicitly confirms, outside this repository and without recording any credential detail, that:

1. root account recovery access exists for this account;
2. root MFA is enabled;
3. root credentials are stored securely.

This confirmation is in addition to the explicit approval of Task 6.2 itself and the answers to Q2 and Q4.

## Task status

- **Task 6.2:** incomplete. This is a plan; execution needs explicit authorization.
- **Task 5.3:** incomplete; it completes together with Task 6.2's real KMS vector gate.
- **Task 6.1:** complete (unchanged).
