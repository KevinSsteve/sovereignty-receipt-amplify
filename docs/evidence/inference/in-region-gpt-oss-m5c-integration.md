# Task 7.M M5-C: preview Bedrock integration replaced with the In-Region model

> **Later update (2026-12-31):** M5-D ran after M5-C and deployed the In-Region source to preview as deployment `h9z04n79wy`. See `docs/evidence/inference/in-region-gpt-oss-m5d-deploy.md`. The M5-C record below, including its intermediate-effect section, stays the correct historical record of the state right after M5-C.

## Status

- **Date:** 2026-12-31.
- **M5-C passed.** It made exactly two writes: one disconnect of the Nova integration and one connect of the gpt-oss integration. Both readbacks matched, and no rollback was needed.
- **Next:** M5-D (preview deploy). M5-E (runtime acceptance) is pending. Each needs its own authorization. Task 7.M stays open, and M5 is not complete.
- **Scope:** app `sovereignty-receipt`, environment `preview`, Region `eu-west-1`.
- **Sanitization:** this document holds no account ID, account-bearing ARN, principal, credential, secret or variable value. The only ARN shown is the public foundation-model ARN, which has no account component. Integration, role and variable names are public repository names.

## Preconditions

The preconditions ran twice: once in a read-only dry run with no write, and again in the real run immediately before the first write. Both runs read the same values.

| Check | Value |
| --- | --- |
| Default project | `default` / `active` / `inherit` |
| Account data-retention mode | `none` |
| Model invocation logging | no `loggingConfig` |
| IAM permissions normalized hash | `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece` (M4 target, since M5-B) |
| Trust normalized hash | `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4` |
| Preview environment | `FULL` mode, custom role `sovereignty-receipt-preview-execution` |
| Integrations connected to preview | exactly one, `sovereignty-receipt-bedrock-preview` → `eu.amazon.nova-2-lite-v1:0` in `eu-west-1` |
| `sovereignty-receipt-bedrock-gpt-oss-preview` | did not exist |
| Active preview deployment | `vn4doi1xxl` |
| Deployments | 17, all in `preview` |
| Production | `SCOPED`; no active deployment; no backend; 0 integrations; 0 variables |

## Disconnect (one write)

- **Command:** `amplifygen3 integration disconnect --name sovereignty-receipt-bedrock-preview --env preview --app sovereignty-receipt`.
- **Settings:** `AWS_MAX_ATTEMPTS=1`, no manual retry, and `CI=true` so the CLI could not prompt.
- **Result:** exit 0, no error.

**Readback after the disconnect:**
- the Nova integration still exists, with target `eu.amazon.nova-2-lite-v1:0` / `eu-west-1`, connected to 0 environments;
- no integration is connected to preview;
- the preview's configured integration variables were gone, and only `SOVEREIGNTY_GUEST_HMAC_KEY` remained;
- the IAM and trust hashes, the active deployment and production were unchanged.

## Connect (one write)

- **Command:** `amplifygen3 integration connect bedrock --name sovereignty-receipt-bedrock-gpt-oss-preview --arn arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0 --env preview --app sovereignty-receipt`.
- **Settings:** no prefix, `AWS_MAX_ATTEMPTS=1`, no manual retry, `CI=true`.
- **Result:** exit 0, no error.

## Readback after the connect

All 11 checks passed:

| Check | Result |
| --- | --- |
| New integration exists | yes, type `aws:bedrock:model` |
| New integration target | foundation model `openai.gpt-oss-20b-1:0`, Region `eu-west-1`, no inference profile |
| New integration connections | `preview` only |
| New integration variable names | `BEDROCK_MODEL_ID`, `BEDROCK_REGION` |
| Old integration | still exists, target `eu.amazon.nova-2-lite-v1:0`, connected to 0 environments |
| Integrations connected to preview | exactly one, the new one |
| Preview variables | as listed below |
| IAM permissions and trust hashes | unchanged (`5f286d71…7ece`, `52510448…8cb4`) |
| Preview mode and role | `FULL`, `sovereignty-receipt-preview-execution` |
| Active deployment | still `vn4doi1xxl`; still 17 deployments, no new one |
| Production | `SCOPED`; no deployment; no backend; 0 integrations; 0 variables |

**Preview variables after M5-C** (names, types and scopes only; no value was read or recorded):

| Name | Type | Scope | Source |
| --- | --- | --- | --- |
| `BEDROCK_MODEL_ID` | PLAINTEXT | ALL | `sovereignty-receipt-bedrock-gpt-oss-preview` |
| `BEDROCK_REGION` | PLAINTEXT | ALL | `sovereignty-receipt-bedrock-gpt-oss-preview` |
| `SOVEREIGNTY_GUEST_HMAC_KEY` | SENSITIVE | ALL | set directly (unchanged) |

## Rollback

- **Not executed.** No integration was deleted.
- **Reversing M5-C later** needs its own authorization: disconnect `sovereignty-receipt-bedrock-gpt-oss-preview` from preview, then reconnect the preserved `sovereignty-receipt-bedrock-preview`, then read back.

## Intermediate effect (after M5-C, before M5-D)

- **Already on gpt-oss:** the source code on `main`, the preview role policy (M5-B) and the preview integration (M5-C).
- **Still Nova:** the active deployment `vn4doi1xxl`, the old Nova build. The app receives the new integration variables only at the next deploy (M5-D).
- **Old build:** any Bedrock call from it would be incompatible with the role and would fail closed.
- **No route:** `/api/infer` does not exist, so no user reaches Bedrock.
- **Production:** untouched.

## Privacy and cleanup

- No temporary file held account data, an account-bearing ARN or a variable value; data moved only through pipes and memory.
- No raw AWS output was persisted.
- The external helper scripts hold no data and are not part of this evidence.
- The repository stayed clean on `main` throughout the operation.

## Activity

- **Reads:** two sequences of precondition reads (dry run and real run), and readbacks after the disconnect and after the connect.
- **Writes:** one `integration disconnect` and one `integration connect bedrock`.
- **Zero:** integration deletions; IAM, policy, trust or boundary changes; variable or secret set or unset beyond what the integration supplies; permission-mode changes; deploys, deployment rollbacks or promotes; model invocations; retention, KMS, database or CloudTrail activity; AWS Support reads; production changes.

## Next subgate

M5-D (preview deploy) is next. Its approved plan is in `docs/evidence/inference/in-region-gpt-oss-m5a-readback.md`. It starts by re-reading retention, the IAM hash and this integration state.
