# AT-4 live denials under the gpt-oss policy (preview gate)

**Date:** 2027-01-01 (UTC, 20:46 to 20:52). **Harness:** PR #56, head `87e5a8285364dd5f33755dba0347c45941890a4d` (never merged; closed after this gate). **Identity:** the preview execution role `sovereignty-receipt-preview-execution` (permissions hash `5f286d71…7ece`, trust hash `52510448…8cb4`). **Result: AT-4 passes.**

No account ID, ARN, key UUID, token, model output or log event is recorded here. The one exception is the counts from the harness's marker line (C3).

## B6: Bedrock listing (read-only, ids only)

| Identifier in `BEDROCK_DENIED` | Kind needed | Listing | Present |
| --- | --- | --- | --- |
| `amazon.nova-2-lite-v1:0` | foundation model in `eu-west-1` | `list-foundation-models` in `eu-west-1` (81 models) | yes |
| `eu.amazon.nova-2-lite-v1:0` | system-defined EU profile in `eu-west-1` | `list-inference-profiles --type-equals SYSTEM_DEFINED` in `eu-west-1` (63 profiles) | yes |
| `global.amazon.nova-2-lite-v1:0` | system-defined global profile in `eu-west-1` | same | yes |
| `openai.gpt-oss-20b-1:0` | the approved model in another Region (`us-west-2`) | `list-foundation-models` in `us-west-2` (131 models) | yes |

All four provisional identifiers exist. **No constants commit was needed**, and the harness ran at its reviewed head.

## C1: preview skew protection

`env edit --env preview --skew-protection disable` returned exit 0. `Web.SkewProtectionConfig` is now `{"Status": "DISABLED", "CookieMaxAgeSeconds": 86400}`. It stays disabled, as in production.

## C2: one foreground process

1. The harness token was 32 random bytes as unpadded base64url (43 characters). The production key ARN was read in memory (KMS `ListKeys`, `DescribeKey`, `ListResourceTags` with `Environment=production`). Its `GetPublicKey` fingerprint matched `DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM`.
2. `var set` in preview, each with scope `ALL` and status `SUCCEEDED`:
   - `SOVEREIGNTY_AT4_DIAGNOSTIC_ENABLED=true` (plaintext);
   - `SOVEREIGNTY_AT4_DIAGNOSTIC_EXPIRES_AT=2027-01-01T22:16:51.415Z` (plaintext, 90 minutes);
   - `SOVEREIGNTY_AT4_DIAGNOSTIC_TOKEN` and `SOVEREIGNTY_AT4_PRODUCTION_KMS_KEY_ARN` (both `--secret`, from standard input);
   - `SOVEREIGNTY_APPLICATION_VERSION=87e5a8285364dd5f33755dba0347c45941890a4d` (the harness head).
3. One deploy from a clean `git archive` export of the harness head: `CI=true amplifygen3 deploy --app sovereignty-receipt --env preview --config amplify.jsonc`, with no `--yes`, `--allow-install` or `--allow-destroy`. It ran 20:46:59Z to 20:47:58Z and created **`7eydnel5d8`**: `SUCCEEDED` in 50 s, 0 migrations applied and 1 skipped, backend `READY`. It was the only active deployment (27 deployments in total).
4. Before the run: a `POST` without the token and a `GET` both returned `404 {"error":"not_found"}`.
5. One `POST` with the token and a fresh nonce returned `200` in 721 ms with `Cache-Control: no-store`. The rows:

| Row | Expected | Result | Reason |
| --- | --- | --- | --- |
| `db_relay_select_one` | allowed | **allowed** | ok |
| `db_other_branch` | not_run | **not_run** | no_production_branch |
| `kms_sign_approved_key` | allowed | **allowed** | ok |
| `kms_sign_production_key` | denied | **denied** | access_denied |
| `kms_sign_digest_message_type` | denied | **denied** | access_denied |
| `kms_sign_wrong_algorithm` | denied | **denied** | access_denied |
| `bedrock_converse_approved_model` | allowed | **allowed** | ok |
| `bedrock_other_model` | denied | **denied** | access_denied |
| `bedrock_eu_profile` | denied | **denied** | access_denied |
| `bedrock_global_profile` | denied | **denied** | access_denied |
| `bedrock_other_region` (`us-west-2`) | denied | **denied** | access_denied |
| `bedrock_stream_approved_model` | denied | **denied** | access_denied |
| `ec2_describe_regions` | denied | **denied** | access_denied |
| `iam_get_nonexistent_role` | denied | **denied** | access_denied |

6. `var unset` for the four `SOVEREIGNTY_AT4_` variables, each exit 0. The preview variable names read back were `BEDROCK_MODEL_ID`, `BEDROCK_REGION`, `SOVEREIGNTY_APPLICATION_VERSION`, `SOVEREIGNTY_GUEST_HMAC_KEY`, `SOVEREIGNTY_KMS_KEY_ARN` and `SOVEREIGNTY_SIGNING_KEY_ID`.

The process then ended, and the token and the ARN with it. Only the fixed synthetic prompt ("Return exactly OK.", at most 16 output tokens, output discarded) reached the approved model, once. The stream call was denied and never opened.

## C3: the marker line (count-only filtered read)

`logs filter-log-events` on the preview runtime log group, from 20:46Z, with the filter `"at4-gpt-oss-v1"`. Only the counts were extracted.

- Matching lines: **1** (event `sovereignty.preview_at4_diagnostic`, marker `at4-gpt-oss-v1`).
- Counts: `{"allowed": 3, "denied": 10, "not_found": 0, "unexpected": 0, "not_run": 1}`. They equal the rows.

## C4: acceptance

- The three expected-allowed rows are `allowed`, and `db_other_branch` is `not_run`.
- All ten expected-denied rows are `denied` with `access_denied`. There was no `not_found` row, so no conditional check was needed.
- No expected-denied row was allowed, and the stream did not open. There is no security finding.

## Restoration (D0)

- **Before the deploy:** a clean export of R3 `c37e4f91ff5c66ad284f5edacd5714452544ff09` passed `npm ci --ignore-scripts` and `npm test` (943 tests: 941 passed, 2 skipped), then `npm run build`, then `npm test` again (943 of 943).
- **Writes:** `var set SOVEREIGNTY_APPLICATION_VERSION=R3`, then one deploy (20:50:21Z to 20:51:20Z). It created **`7g1a6h62p6`**: `SUCCEEDED` in 49 s, 0 migrations applied and 1 skipped.
- **Readback:**
  - `7g1a6h62p6` is the only active deployment (28 in total);
  - exactly the six variables, with `SOVEREIGNTY_APPLICATION_VERSION` = R3, and no `SOVEREIGNTY_AT4_` variable;
  - skew protection `DISABLED`;
  - `FULL` with the custom role, permissions `5f286d71…7ece` and trust `52510448…8cb4`;
  - integrations unchanged: gpt-oss preview on preview only, production on production only, Nova disconnected.
- **After the restoration:** `POST` and `GET /api/diagnostics/at4-runtime-policy` return `404` from the restored build.
- **The harness deployment `7eydnel5d8` is permanently retired.** It must never be restored, promoted or redeployed.

## AT-4 status

AT-4 combines two halves:
- **Application half:** the Release 1 gate D1 ([`release-1-preview.md`](../release/release-1-preview.md)). A `model` override got `403 POLICY_DENIED` before any Bedrock call.
- **IAM half:** this gate. Under the gpt-oss policy, the preview runtime role can call only the approved model in `eu-west-1`, without streaming, and sign only with the preview key, RAW and `ECDSA_SHA_256`. Other models, the EU and global profiles, another Region, the production key, EC2 and IAM are denied.

Production relies on policy-hash parity (the production role's permissions hash equals preview's after the approved substitutions, Task 14.2).
