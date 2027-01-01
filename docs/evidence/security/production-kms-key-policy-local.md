# Production KMS key policy (Task 14.2, P-1): local evidence

**Status:** local only (2027-01-01). No AWS call of any kind and no production resource was created. The key is created later, under the Task 14.2 approval (`docs/release/task-14-1-production-prerequisites-approval.md`).

## Why

`lib/security/kms-key-policy.mjs` accepted only the preview key: `validateKmsParameters` required the runtime principal to be the preview role and refused any principal with a production marker, and `checkKmsKeyPolicy` flagged any production principal. The production key policy could therefore not be rendered or checked.

## What changed

- **New `infra/iam/kms-key-policy-production.template.json`:** the preview final template with exactly one statement changed. The runtime signer has the Sid `ProductionRuntimeSigner` and the placeholder `{{production_execution_role_principal}}`. It has no `TemporaryVectorSigner` and there is no bootstrap phase.
- **`lib/security/kms-key-policy.mjs`:** new production exports beside the preview ones.
  - `PRODUCTION_EXECUTION_ROLE_NAME` (`sovereignty-receipt-production-execution`) and the contract `PRODUCTION_KMS_PARAMETER_CONTRACT`, with exactly these keys: `account`, `region`, `key_admin_principal`, `setup_reader_principal`, `production_execution_role_principal`. The rules are the same as the preview ones.
  - `validateProductionKmsParameters`:
    - every principal is in the approved account;
    - no principal carries a preview marker, which mirrors the existing production-marker rule;
    - the runtime principal is exactly `arn:aws:iam::<account>:role/sovereignty-receipt-production-execution`;
    - the runtime role is never an operator principal;
    - there is no vector-signer parameter.
  - `renderProductionKmsKeyPolicy`, `symbolicProductionKmsPolicyHash`, `expectedProductionKmsStatements`, and `checkProductionKmsKeyPolicy`.
  - `compareProductionToPreviewFinal`, which renders both templates with category symbols and shows that they differ only in the runtime signer's Sid and Principal.
- The preview checker and the production checker now share one internal function, `checkKmsPolicyCore`. They differ only in configuration: the approved principals, the runtime signer's Sid and principal, the forbidden marker, and the expected statement set. The production checker keeps the whole violation catalog and adds `PREVIEW_PRINCIPAL`. A temporary vector signer is `TEMPORARY_SIGNER_IN_FINAL`, and any other signer is `UNEXPECTED_SIGNER`.
- **Unchanged:**
  - `kms-key-policy-bootstrap.template.json` and `kms-key-policy-final.template.json` are byte-identical (SHA-256 `6a6860df…d2ec` and `13fccadb…8459`).
  - The preview published hashes are unchanged: bootstrap `45b1e604…a80d` and final `15946394…72fa`.
  - All 22 tests of `tests/kms-key-policy.test.mjs` pass without edits.
  - `lib/security/execution-role-policy.mjs` is untouched. It already renders production, with parity tests.

## Production published hash

The template rendered with category symbols (no real principal), normalized (JCS) and SHA-256:

`91112718a7a7326bc32bb9c39472caa962f5311acfc3c0088b326140cbd90af6`

The template file's own SHA-256 is `c3cc8319cac89619229489f076850b62e238a307b4a6a7216755dbdd6b0c4d56`. Both are pinned in the tests.

## Production creation order (for Task 14.2)

The role policy names the key and the key policy names the role. Production needs no test vector, so the preview bootstrap phase is not needed:

1. The production execution role with its trust policy only (P-3).
2. The key, created directly with the production policy rendered from this template (P-1).
3. `GetPublicKey` and the SPKI fingerprint.
4. The role's permissions policy with the real key (P-3).

## Tests (`tests/kms-key-policy-production.test.mjs`, 11 tests)

- The preview templates and hashes did not move.
- The production policy renders with 0 violations, for distinct and for shared operators, with no placeholder left.
- The production hash is pinned, it holds no real principal, and it differs from the preview final hash.
- The production policy equals the preview final policy except the runtime signer's Sid and principal. A further difference in another statement or in the signer's body is caught.
- There is no vector signer and no bootstrap phase: the parameter does not exist, neither preview template renders as production, and a temporary signer in a production policy is a violation.
- The preview role, or any preview-marked principal, is refused.
- Each of these is refused:
  - a wrong production role name;
  - a role under a path;
  - another account;
  - a wildcard;
  - a user principal;
  - missing or extra keys.
- The runtime role cannot be an operator principal.
- The violation catalog still applies to a production policy.
- Key reordering on read-back does not matter.
- The module reads no environment and makes no network or AWS call.

## Mutations

7 of 7 killed. Each file was restored and checked by SHA-256.

| Mutation | Killed by |
| --- | --- |
| Accept the preview role: drop the exact runtime-name check | the wrong-name test |
| Accept the preview role: drop the name check and the marker check and allow a preview role name | the preview-role test |
| Drop the preview-marker check in the validator | the preview-role test |
| Drop the preview-marker violation in the checker | the preview-role test |
| Add a vector-signer statement to the production template | the render, comparison and reorder tests |
| Add `kms:ScheduleKeyDeletion` to the production administrator statement | the render, comparison and reorder tests |
| Make the runtime principal a wildcard | the render, hash and reorder tests |

## Not covered

- A real key, a real role and `GetKeyPolicy` on a live key. These belong to Task 14.2, with the same read-back check the preview key had.
