# Task 14.2: production prerequisites (evidence)

**Date:** 2027-01-01 (UTC, about 18:55 to 19:20). **Authorization:** the Product Owner's approval of Task 14.1 ([`task-14-1-production-prerequisites-approval.md`](../../release/task-14-1-production-prerequisites-approval.md)), for P-1, P-3, P-4, P-5 (separate integration), P-6 (three variables) and P-14 only. **Source:** `main` at M51 `23491978b9fbb74ae61236f93d754e8ac2ff04fe` (clean `git archive` export). App `sovereignty-receipt`, environment `production`, `eu-west-1`.

**Not done, by design:** no deployment, no backend branch, no inference, no change to preview, no `rollback` or `promote`, nothing deleted. Every write ran once, with `AWS_MAX_ATTEMPTS=1`. No account ID, ARN, key UUID, secret value or email appears here.

## Result

| Item | State after Task 14.2 |
| --- | --- |
| Production execution role | `sovereignty-receipt-production-execution`, trust hash `52510448…8cb4`, one inline policy with permissions hash `5f286d71…7ece` |
| Production KMS key | `ECC_NIST_P256`, `SIGN_VERIFY`, enabled, key ID (fingerprint) `DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM`, created 2027-01-01T19:05:55.293Z |
| Production environment | `FULL` mode with the custom role, skew protection `DISABLED`, 0 deployments, no backend branch |
| Integration | `sovereignty-receipt-bedrock-gpt-oss-production`, connected to production only |
| Variables | five: `BEDROCK_MODEL_ID` and `BEDROCK_REGION` (from the integration), `SOVEREIGNTY_GUEST_HMAC_KEY` and `SOVEREIGNTY_KMS_KEY_ARN` (sensitive), `SOVEREIGNTY_SIGNING_KEY_ID` (plaintext) |
| Preview | unchanged |

## Steps

| Step | Command (no ARN, UUID or account ID) | Expected | Actual |
| --- | --- | --- | --- |
| B0 | `--help` for `iam create-role`, `iam put-role-policy`, `kms create-key`, `amplifygen3 env edit`, `integration connect bedrock`, `var set` | no AWS call; no confirmation flag needed | none of the six needed one |
| B1 | reads: `env get` (both), `branch list`, `var list`, `integration list/get`, `deployment list`, `iam get-role`, `kms list-keys/describe-key`, `bedrock get-*`, `app get` | production `SCOPED` on its Amplify role, 0 deployments, no branch, no variables, no connection, skew `ENABLED` 86400; preview `kre6hwdt6k` (26 deployments) with `FULL`, custom role, permissions `5f286d71…7ece`, trust `52510448…8cb4`, six variables, gpt-oss integration on preview only; role `NoSuchEntity`; exactly 1 customer key with final-policy hash `15946394…72fa`; model `ACTIVE`; project `default`/`active`/`inherit`, account mode `none`, no `loggingConfig` | all equal. Customer keys: 1 (the preview key, enabled, no violations). `app get`: backend `READY`, 0.3417 BCU-hours, last used 2027-01-01T17:15Z |
| B2 | private render in a mode-700 directory, outside the repository; `accessanalyzer validate-policy` ×3 | checker `[]`; published hash `91112718…0af6`; comparison with the preview final policy ok; trust hash `52510448…`; 0 findings | checker `[]`; hash `91112718a7a7326bc32bb9c39472caa962f5311acfc3c0088b326140cbd90af6`; comparison ok (only the runtime signer's Sid and Principal differ); trust `52510448…`; permissions (placeholder key) `5f286d71…7ece`; Access Analyzer 0 findings for the trust, permissions and key policies; key policy 2,683 bytes |
| B3 | `iam create-role --role-name sovereignty-receipt-production-execution --path / --assume-role-policy-document file://<private> --description "Sovereignty Receipt production execution role" --max-session-duration 3600 --tags Project=…,Environment=production` | created; trust hash `52510448…`; 0 inline, 0 managed, 0 instance profiles; no environment references it | created 2027-01-01T19:05:39Z, first attempt; trust hash `52510448…`; 0, 0, 0; the environment still used its Amplify role; no permissions boundary |
| B4 | `kms create-key --key-spec ECC_NIST_P256 --key-usage SIGN_VERIFY --origin AWS_KMS --no-multi-region --description "Sovereignty Receipt production receipt-signing key" --tags Project, Environment=production, Purpose=receipt-signing --policy file://<private>`, no lockout-bypass flag | created | created **2027-01-01T19:05:55.293Z**, first attempt |
| B5 | SDK `DescribeKey`, `GetKeyPolicy`, `ListGrants`, `ListAliases`, `ListResourceTags`, `ListKeys` | enabled, `ECDSA_SHA_256`, `CUSTOMER`, no deletion date; read-back checks `[]` and equals the rendering; 0 grants, 0 aliases; 2 customer keys; preview hash unchanged | as expected. Single-Region, origin `AWS_KMS`, tags `Environment=production`, `Project=sovereignty-receipt`, `Purpose=receipt-signing`. The preview key policy still checks `[]` against the preview templates, hash `15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa` |
| B6 | SDK `GetPublicKey`, then local checks | 91-byte canonical P-256 SPKI; fingerprint differs from `EhiCSZR9…BD4`; manifest valid; both keys import; each key selected by its own ID | as expected (details below) |
| B7 | `iam put-role-policy --policy-name sovereignty-receipt-production-execution-policy --policy-document file://<private>` after Access Analyzer | one inline policy; hash `5f286d71…7ece` after the approved substitutions; semantic diff not broader; production resources only | one inline policy, 0 managed; hash `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece`; read-back equals the rendering; checker `[]`; semantic comparison with preview ok, 0 violations; names the production key only (two KMS resources), no preview key, no `source-upload`, no `preview` string; Access Analyzer 0 findings |
| B8 | SDK `Sign` (`ECDSA_SHA_256`, raw fixed non-sensitive message) from the operator session | `AccessDeniedException` | **`AccessDeniedException`**, HTTP 400, 1 attempt |
| B9 | `env edit --env production --role-arn <role>`, then `env edit --env production --role-permissions-mode full` | `FULL` with the custom role, 0 deployments, no branch | as expected, each once |
| B10 | `integration connect bedrock --name sovereignty-receipt-bedrock-gpt-oss-production --arn arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0 --env production --app sovereignty-receipt` | connected to production only; preview integration unchanged; `BEDROCK_MODEL_ID` and `BEDROCK_REGION` in production | as expected. The preview integration stays on preview only. The Nova integration stays disconnected |
| B11 | `var set SOVEREIGNTY_GUEST_HMAC_KEY --secret --scope ALL` and `var set SOVEREIGNTY_KMS_KEY_ARN --secret --scope ALL` (values on standard input); `var set SOVEREIGNTY_SIGNING_KEY_ID <fingerprint> --scope ALL` | five variables; the ARN passes the runtime's `isApprovedKeyArn`; the HMAC key is 43-character strict base64url | as expected. The HMAC key was generated, set and dropped in one process and never printed or stored. The plaintext value equals the fingerprint |
| B12 | `env edit --env production --skew-protection disable` | `Web.SkewProtectionConfig` disabled | `{"Status": "DISABLED", "CookieMaxAgeSeconds": 86400}` |
| B13 | readbacks | see the next table | as expected |

## Public key material (B6)

- **Key ID (fingerprint):** `DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM` (base64url of SHA-256 of the SPKI DER). It differs from the preview key ID.
- **SPKI (DER, base64url, 91 bytes):** `MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDaBc2qEg9w4Z6EpBVWsESXzgejoDBKwcHw9s4o9zaltt8LTwUCnIqqzavmsNudXlpFoc9m1mSx1KalcNkVzl_w`
- **Prepared manifest entry (public; Task 14.3 adds it to `public/keys/v1.json`, and it is not committed here):**

```json
{
  "key_id": "DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM",
  "key_spec": "ECC_NIST_P256",
  "key_usage": "SIGN_VERIFY",
  "algorithm": "ECDSA_SHA_256",
  "spki_der": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDaBc2qEg9w4Z6EpBVWsESXzgejoDBKwcHw9s4o9zaltt8LTwUCnIqqzavmsNudXlpFoc9m1mSx1KalcNkVzl/w==",
  "status": "active",
  "valid_from": "2027-01-01T19:05:55.293Z"
}
```

- **Local two-key checks (in memory, against the current preview entry plus this one):**
  - `validateKeyManifestV1`: ok.
  - `importManifestKey`: ok for both key IDs.
  - `selectSigningKey`: selects each key by its own ID.
  - The SPKI re-exports byte for byte as canonical P-256. `GetPublicKey` reports `ECC_NIST_P256`, `SIGN_VERIFY`, `ECDSA_SHA_256`.

## Hashes

| Document | Hash |
| --- | --- |
| Production key policy (published, symbolic) | `91112718a7a7326bc32bb9c39472caa962f5311acfc3c0088b326140cbd90af6` |
| Production trust policy (normalized) | `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4` (equals preview) |
| Production permissions policy (normalized, approved substitutions) | `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece` (equals preview) |
| Preview key policy (final, published) | `15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa` (unchanged) |

## Final readback (B13)

- **Production:** `FULL` with the custom role, skew protection disabled, no active deployment, no applied backend config, no branch, five variables (names, types and scopes above), one integration connection (the production one).
- **Preview, unchanged from B1:** active deployment `kre6hwdt6k`, 26 deployments, `FULL` with its role, skew protection still `ENABLED` 86400, six variables, gpt-oss integration on preview only.
- **KMS:** two customer keys. Both policies check clean. The preview hash is unchanged. No grants and no aliases on the production key.
- **IAM:** both roles have one inline policy and no managed policy. Both show permissions `5f286d71…7ece` and trust `52510448…8cb4`.
- **`app get`:** backend `READY`, 0.3417 BCU-hours, last used 2027-01-01T17:15Z. Task 14.2 created no Amplify-billed resource.

## Notes

- The operator role is both the key administrator and the setup reader, as for the preview key. Root recovery statements are in the policy and were not used.
- A display fault in one helper garbled the scrubbed console echo of the second and third `var set` calls. No secret was printed: the HMAC value had been cleared from memory before that echo. The readback above confirms the three variables.
- The key ARN was held in memory only. Each step derived it again from `ListKeys`. The private render directory was removed at the end.
- **Cost:** the key costs about $1 a month plus $0.15 per 10,000 signs. Deleting it needs a policy change and a 7 to 30 day waiting period.
- **Next:** Task 14.3 adds the prepared manifest entry to `public/keys/v1.json`. Before Task 14.4, the Product Owner captures the Amplify plan and BCU reading (U-9).
