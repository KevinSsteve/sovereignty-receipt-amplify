# Task 7.M M5-B: preview runtime role policy migrated to the In-Region model

> **Later update (2026-12-31):** M5-C ran after M5-B and replaced the preview Bedrock integration with the gpt-oss model. See `docs/evidence/inference/in-region-gpt-oss-m5c-integration.md`. The M5-B record below, including its intermediate-effect section, stays the correct historical record of the state right after M5-B.

## Status

- **Date:** 2026-12-31.
- **M5-B passed.** Exactly one IAM policy write was made, and its readback matched the M4 target hash. No rollback was needed.
- **Pending:** M5-C, M5-D and M5-E, each with its own authorization. Task 7.M stays open, and M5 is not complete.
- **Sanitization:** this document holds no account ID, ARN, principal, KMS key ID or policy JSON. The role and inline policy names are public repository names.

## Preconditions

The preconditions ran twice: once in a read-only dry run with local checks only (no Access Analyzer call, no write), and again in the real run immediately before the write. Both runs read the same values.

| Check | Value |
| --- | --- |
| Default project | `default` / `active` / `inherit`; it is the only project |
| Account data-retention mode | `none` |
| Model invocation logging | no `loggingConfig` |
| Inline policies on `sovereignty-receipt-preview-execution` | exactly one, `sovereignty-receipt-preview-execution-policy` |
| Managed policies | 0 |
| Permissions boundary | none |
| Trust policy normalized hash | `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4` |
| Permissions normalized hash before the write | `bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111` (the Nova policy) |

## Render and validation

- **Source:** `main` at `83893213d2209e75f422100cbb6094120648a05d`, clean, using the committed `infra/iam/execution-role-policy.template.json` and `infra/iam/bedrock-model.json`. The preview values were held in memory only.
- **Target permissions hash (normalized):** `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece`.
- **Rendered trust:** `52510448…8cb4`, equal to the live trust.
- **Rendered Nova rollback policy** (pre-M4 templates): `bdb7e6ac…5111`, equal to the historical hash and to the live policy before the write.
- **Local validators:** `checkExecutionRolePolicy` found 0 violations, and so did `checkTrustPolicy`.
- **IAM Access Analyzer:** one `validate-policy` call with type `IDENTITY_POLICY`, the document passed through stdin. It returned 0 findings: 0 errors, 0 security warnings, 0 warnings and 0 suggestions.

## Write

- **Exactly one** `iam put-role-policy`, on role `sovereignty-receipt-preview-execution` with inline policy name `sovereignty-receipt-preview-execution-policy`.
- `AWS_MAX_ATTEMPTS=1`; zero retries.
- The document was passed only in memory, through stdin.
- **Result:** exit 0, no error.

## Readback

The first readback matched, so readbacks 2 and 3 were not needed:

| Check | Value |
| --- | --- |
| Permissions normalized hash | `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece` (exact) |
| Trust normalized hash | `52510448…8cb4`, unchanged |
| Inline policies | one, same name |
| Managed policies | 0 |
| Permissions boundary | none |

## Rollback

- **Not executed.**
- The Nova rollback policy existed only in memory during the operation and was discarded after the success.
- **Expected rollback hash:** `bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111`.
- **Reversing M5-B later** needs its own authorization. It must regenerate the Nova policy from the pre-M4 templates in Git and confirm that hash before the write.

## Intermediate effect (after M5-B, before M5-C and M5-D)

- **Bedrock:** by the policy's statements, the preview role allows Bedrock invocation only on the direct In-Region model `openai.gpt-oss-20b-1:0` in `eu-west-1`. It denies any inference profile (Nova included), streaming and any other model. These denials follow from the reviewed policy and Access Analyzer; they were not exercised live in M5-B.
- **Integration and deployment:** both still Nova (`sovereignty-receipt-bedrock-preview`, deployment `vn4doi1xxl`). A Bedrock call from the old deployment would fail closed.
- **No application inference route:** `/api/infer` does not exist, so no user reaches that path.
- **Unchanged statements:** the seven non-Bedrock statements are identical in the Nova and M4 templates, so they did not change. They are `BackendConnectExactBranch`, `BackendDatabaseToken`, `CacheRevalidationOwnEnvironment`, `CreateLogGroups`, `PushLogs`, `KmsSignEnvironmentKey` and `DenyKmsSignOtherKeys`. Backend access, logs, cache, the database token and KMS `Sign` are therefore unchanged.
- **Production:** untouched.

## Privacy and cleanup

- No temporary file held a policy document, account data or an ARN; documents moved only through pipes and memory.
- No raw AWS output was persisted.
- The rollback policy was discarded after the success.
- The external helper scripts hold no data and are not part of this evidence.
- The repository stayed clean on `main` throughout the operation.

## Activity

- Two sequences of precondition reads (dry run and real run).
- One IAM Access Analyzer `validate-policy` call (read-only).
- One IAM write (`put-role-policy`).
- One IAM policy readback, plus the post-write role and trust reads.
- **Zero:** integration, variable, secret or permission-mode changes; deploys, rollbacks or promotes; model invocations; CloudTrail reads; database access; KMS `Sign` calls; AWS Support reads; production changes.

## Next subgate

M5-C (integration replacement) is next. Its approved plan is in `docs/evidence/inference/in-region-gpt-oss-m5a-readback.md` and starts by requiring the M4 role hash above.
