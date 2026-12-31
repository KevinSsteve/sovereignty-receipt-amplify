# Task 7.M M5-A: read-only preview baseline and rollout plan

> **Later update (2026-12-31):** M5-B ran after this readback and moved the preview role policy to the M4 target hash. See `docs/evidence/security/in-region-gpt-oss-m5b-iam.md`. The M5-A baseline below stays the correct historical record of the state before M5-B.

- **Date:** 2026-12-31.
- **Status:** M5-A **passed** (read-only baseline readback). M5-B, M5-C, M5-D and M5-E are **pending**; each needs its own explicit Product Owner authorization. Task 7.M stays open, and M5 is not complete.
- **Targets by layer:**
  - **Source code on `main`** (since PR #33): the direct In-Region model `openai.gpt-oss-20b-1:0` in `eu-west-1`, policy `eu-in-region-v1`, receipt schema `2.0`.
  - **Deployed preview:** still the Nova 2 Lite EU profile. G0 stays `awaiting response` and applies to this deployed Nova path until M5 completes.
  - **Production:** untouched.
- **Writes:** zero. M5-A used only `get`/`list`/`describe` calls, plus local CLI help that sends no request. There was no IAM, integration, variable, secret, permission-mode, retention or KMS change, no deploy, rollback or promote, no model invocation, no CloudTrail polling, no runtime or access log read, no database access, no KMS `Sign` and no AWS Support read.
- **Sanitization:** every AWS response was parsed and reduced in memory, and no raw output was persisted. This document holds no account ID, full ARN, principal ID, credential, KMS key ID or variable value.
- **`/api/infer`** does not exist; no application inference is exposed.

## Bedrock preconditions (`eu-west-1`)

| Check | Result |
| --- | --- |
| Account data-retention mode | `none`, last updated 2026-12-31 (the M3-R write) |
| Default project | `default` / `active` / `inherit`; it is the only project |
| Effective mode | `none` |
| `openai.gpt-oss-20b-1:0` | provider OpenAI; TEXT → TEXT; `ON_DEMAND`; lifecycle `ACTIVE` |
| Model availability | agreement `AVAILABLE`; authorization `AUTHORIZED`; entitlement `AVAILABLE`; Region `AVAILABLE` |
| Model invocation logging | no `loggingConfig` |

## Amplify app

- **No Git connection:** the app has no connected repository.
- **Deployments:** 17 in total, all in `preview`, all `SUCCEEDED`, all `ManualUploadSource`. Deployment stays manual: no merge triggers a deploy.

## Preview environment

| Item | Value |
| --- | --- |
| Environment | `preview` |
| Permission mode | `FULL` |
| Custom execution role | `sovereignty-receipt-preview-execution` |
| Active deployment | `vn4doi1xxl`, `SUCCEEDED` (its source is recorded in `docs/evidence/inference/preview-usage-admission.md`) |
| Backend branch | `source-upload` |
| Latest deployment | 2026-12-30T18:03Z; no deploy since |

## Bedrock integration

- **Exactly one integration:** `sovereignty-receipt-bedrock-preview`, type `aws:bedrock:model`.
- **Target:** `eu.amazon.nova-2-lite-v1:0` in `eu-west-1`.
- **Connections:** preview only. The deployed target therefore stays Nova.
- Its two variables mirror that configuration.

## Preview variables (names, type and scope only)

| Name | Type | Scope | Source |
| --- | --- | --- | --- |
| `BEDROCK_MODEL_ID` | PLAINTEXT | ALL | integration-provided |
| `BEDROCK_REGION` | PLAINTEXT | ALL | integration-provided |
| `SOVEREIGNTY_GUEST_HMAC_KEY` | SENSITIVE | ALL | set directly |

No variable value was read into this record.

## Production environment

- **Permission mode:** `SCOPED`, with the Amplify-created role.
- **Active deployment:** none.
- **Applied backend:** none.
- **Branches, variables and integrations:** zero of each.
- Production is untouched.

## IAM preview baseline

Normalized with the repository's `lib/security/policy-normalizer.mjs`, using the exact preview substitutions:

| Item | Result |
| --- | --- |
| Policies on the role | one inline policy; zero managed policies |
| Permissions boundary | none |
| Instance profile | none |
| Live permissions hash | `bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111` |
| Pre-M4 Nova policy, rendered locally | equal to the live hash |
| M4 target policy, rendered locally | `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece`; different from the live hash, as expected before M5-B |
| Trust hash | `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4`; equal to the template, unchanged |
| Live statement Sids | still the Nova set (`BedrockInvokeApprovedProfile`, `BedrockInvokeDestinationModelsViaProfile`, `DenyBedrockOutsideApprovedRoute`, `DenyFoundationModelWithoutApprovedProfile`, plus the unchanged backend, logging, cache and KMS statements) |

No policy document, account ID, role ARN or principal is recorded here.

## KMS (preview signing key)

- **State:** `Enabled`; `ECC_NIST_P256`; `SIGN_VERIFY`; `ECDSA_SHA_256`; single-Region; no deletion schedule.
- **Grants and aliases:** 0 grants and 0 aliases, matching the Task 6.2 record.
- **Key policy:** not read; it was outside the authorized reads.
- **M5:** the key needs no change.

## Local CLI findings (help only, no request)

- **`integration edit` cannot change the target.** The resource an integration points to cannot be changed; a different model needs a new integration.
- **Two integrations conflict on the same variable names.** Two integrations connected to the same environment cannot pass a variable with the same name. The Nova integration must therefore be disconnected from preview before the new one is connected without a prefix.
- **Disconnect timing:** after a disconnect, the app keeps the integration's variables until the environment is deployed again.
- **Rollback:** `amplifygen3 rollback` moves the environment to the newest successful deployment older than the active one, with no rebuild. Passing `--id` makes it act only if that deployment is still active. `deployment promote` selects a specific deployment.

## M5 subgates

Each subgate needs its own explicit authorization. No subgate combines a policy change, an integration change and a deploy. Every subgate starts by re-reading the retention state (default project `default`/`active`/`inherit`, account `none`) and stops if it changed.

### M5-A. Baseline readback

**Passed**, with zero writes. This document is its record.

### M5-B. Runtime role policy

1. Pre-read the retention state.
2. Render the M4 policy locally with the preview values, and check that its normalized hash is exactly `5f286d71…7ece`.
3. Make one `iam put-role-policy` call on the preview role (the same inline policy name).
4. Read the policy back and require exactly the normalized hash `5f286d71…7ece`, with the trust hash unchanged.
5. **Rollback:** put back the Nova policy, rendered in memory from the pre-M4 templates, and require the normalized hash `bdb7e6ac…5111` before and after the write.
6. No integration change and no deploy under the same authorization.

**Interim effect:** the deployed Nova build would be denied any Bedrock call under the M4 policy. No route invokes Bedrock, so nothing a user can reach changes.

### M5-C. Integration replacement

1. Pre-read the retention state and the IAM hash `5f286d71…7ece`.
2. Disconnect `sovereignty-receipt-bedrock-preview` from preview.
3. Connect a new Bedrock integration:
   - name `sovereignty-receipt-bedrock-gpt-oss-preview`;
   - the exact foundation-model ARN `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0` (it contains no account ID);
   - preview only;
   - no prefix.
4. Do not delete the old integration.
5. Read back the target, the model, the Region and the variable names. Expect `BEDROCK_MODEL_ID` and `BEDROCK_REGION`, with no value recorded.
6. **Rollback:** disconnect the new integration, then reconnect the old one.
7. No policy change and no deploy under the same authorization.

In `FULL` mode, the integration only supplies variables. Task 6.3 established that the runtime session policy is allow-all, so the role stays the only IAM enforcement.

### M5-D. Preview deploy

1. Pre-read the retention state, the IAM hash and the integration.
2. Make a clean checkout of the approved `main` commit.
3. Run one manual `amplifygen3 deploy --env preview`, and record the source commit.
4. Read back the deployment, the environment (`FULL`, custom role) and the variable names.
5. **Rollback:** roll the deployment back to `vn4doi1xxl`.
6. **Full rollback:** a complete rollback also needs the reverse M5-C (reconnect Nova) and the reverse M5-B (Nova policy), because `vn4doi1xxl` expects the Nova target.

### M5-E. Runtime acceptance

- **Still needs a design and an authorization.**
- `/api/infer` does not exist.
- Validating the runtime identity against the direct model will need either a reviewed temporary harness or the future permanent route (Task 8.2).
- This PR authorizes no harness and no invocation.

## Local hygiene

- Old raw AWS outputs kept outside the repository were removed under explicit Product Owner authorization.
- Only file metadata was used, and no content was read.
- No file needed by the repository or by a rollback was removed.
- The rollback inputs are regenerated from the repository's templates and read back in memory in the subgate that needs them.
