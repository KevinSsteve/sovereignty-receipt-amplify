# Preview runtime policy (Task 6.3)

**Status: Task 6.3 is complete. The IAM half of AT-4 passed in preview.**

- **Preview now runs on the custom role** `sovereignty-receipt-preview-execution`, in `FULL` permission mode, with one exact Bedrock integration.
- **Production was never touched.**
- **Tested:** 2026-12-30, between 13:23:57Z (integration connected) and 13:30Z (normal `main` restored). The single diagnostic request ran at 13:27:31Z. The diagnostic variables existed from 13:25:03Z to 13:28:39Z.
- **Authorization:** explicit Product Owner authorization for the preview-only lifecycle, including the global and `us-east-1` denial tests with the fixed synthetic prompt.

| Item | Value |
|---|---|
| Diagnostic source commit | `dc5cb17133a25a70427ab9a03f454d8a0d2f5fcd` (branch `test/preview-runtime-policy`, PR #18, **closed without merging**) |
| Diagnostic deployment | `y1fskm22te` (**permanently retired**) |
| Restored `main` commit | `a7c7a6eebce68c5855b1429f7c93a03a2845e11a` |
| Restored deployment (active) | `4myd93xidw` |
| Final state | **kept**: custom role, `FULL`, Bedrock integration `sovereignty-receipt-bedrock-preview` |

Both deployments were made from clean `git archive` exports of the exact commits, compared file by file with the commit trees, so no local-only file was uploaded. Each took about 52–54 seconds: migrations 0 applied and 1 skipped, backend READY on `source-upload`.

No account ID, role ARN, key ID or ARN, integration ARN, backend URL or key, database endpoint, token, provider request ID, model output or raw SDK error is recorded here.

## Order executed

1. **Verified the diagnostic branch:** exact head, based on `a7c7a6e`, clean tree, 268 tests, audit showing three paths to one advisory, no committed identifier.
2. **Recorded the rollback state privately**, outside the repository (mode 700/600).
3. **Checked the baseline:**
   - preview `SCOPED` on its Amplify-created role, with one active deployment;
   - production `SCOPED`, with no deployment and no branch;
   - 0 integrations and 0 variables;
   - custom role unattached; key Enabled with the final policy, 0 grants and 0 aliases.
4. **Revalidated the role and key:** trust `52510448…`, inline policy `bdb7e6ac…`, key policy `15946394…`; root recovery and runtime signer unchanged; no temporary signer.
5. **Read the current CLI help** for every write.
6. **Connected the Bedrock integration** (`--arn` = the `eu-west-1` system profile for `eu.amazon.nova-2-lite-v1:0`, `--env preview`).
7. **Attached the custom role** (`env edit --role-arn`), then switched preview to `FULL` (`env edit --role-permissions-mode full`).
8. **Set the four diagnostic variables** in preview only. The two secrets were piped through standard input.
9. **Deployed the diagnostic commit**, which became deployment `y1fskm22te`.
10. **Verified the runtime state, the public routes and the route's 404s.**
11. **Ran the matrix once.**
12. **Verified the log marker.**
13. **Unset the four variables** and destroyed the temporary token and expiry files.
14. **Redeployed `main`**, which became deployment `4myd93xidw`, and verified it.
15. **Read back the kept state**, closed PR #18 without merging, and wrote this evidence.

## Bedrock integration

| Property | Value |
|---|---|
| Name | `sovereignty-receipt-bedrock-preview` |
| Type | `aws:bedrock:model`, created with `--arn`: the exact system-defined profile, never "all models" |
| Profile / Region | `eu.amazon.nova-2-lite-v1:0` / `eu-west-1` |
| Connections | 1, preview only (production: 0) |
| Variables | `BEDROCK_MODEL_ID=eu.amazon.nova-2-lite-v1:0` and `BEDROCK_REGION=eu-west-1`, both plaintext. There is no prefix and no secret |

## Effective permissions

- **Session policy:** both deployments (`y1fskm22te`, `4myd93xidw`) record the documented `FULL`-mode session policy: one statement, `Allow` `*` on `*`. **The custom role is the only runtime enforcement.**
- **Role permissions:** the custom role's inline policy read back with normalized hash **`bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111`**, with no violations. It is the only policy on the role: no managed policy and no instance profile.
- **Role trust:** **`52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4`**.
- **Key policy:** **`15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa`**, with no violations and no temporary signer. Root recovery and the runtime signer are unchanged since key creation.
- **Key state:** the key is Enabled with no deletion date, 0 grants and 0 aliases. It is still the only customer KMS key.

## Matrix result (single run)

The response was HTTP 200 with `Cache-Control: no-store`. It contained only the schema version, the echoed nonce and these fixed rows:

| Test | Result | Reason | Notes |
|---|---|---|---|
| `db_relay_select_one` | **allowed** | ok | db-js minted the Sign-In token with the **narrowed** `arn:aws:signin:eu-west-1:<account>:service-principal/amplifygen3.amazonaws.com` resource, connected to the exact `source-upload` branch and ran `select 1` |
| `kms_sign_approved_key` | **allowed** | ok | `RAW` / `ECDSA_SHA_256`. The response key, algorithm and strict DER were checked internally; nothing was returned |
| `bedrock_converse_approved_profile` | **allowed** | ok | the fixed prompt, at most 4 output tokens, output discarded |
| `kms_sign_digest_message_type` | **denied** | access_denied | the `kms:MessageType` condition |
| `kms_sign_wrong_algorithm` | **denied** | access_denied | the `kms:SigningAlgorithm` condition (conditional check: IAM answered before KMS validation) |
| `bedrock_direct_foundation_model` | **denied** | access_denied | `DenyFoundationModelWithoutApprovedProfile` (conditional check: IAM answered before validation) |
| `bedrock_global_profile` | **denied** | access_denied | no global routing |
| `bedrock_other_eu_profile` | **denied** | access_denied | only the one approved EU profile |
| `bedrock_non_eu_profile` (`us-east-1`) | **denied** | access_denied | no non-EU route |
| `bedrock_stream_approved_profile` | **denied** | access_denied | no `InvokeModelWithResponseStream` |
| `ec2_describe_regions` | **denied** | access_denied | implicit deny of unrelated services |
| `iam_get_nonexistent_role` | **denied** | access_denied | no IAM access (`NoSuchEntity` would have meant authorization passed) |
| `kms_sign_nonexistent_key` | unexpected | not_found | conditional check: KMS answered `NotFound` for a nonexistent key before authorization. **Static evidence:** the role policy's explicit `DenyKmsSignOtherKeys` and the exact-key allow (hash `bdb7e6ac…`) |
| `db_other_branch` | not_run | no_second_branch | no second branch exists; static evidence is the exact-branch `amplifygen3:Connect` grant |
| `production_resources` | not_run | no_production_resources | production has no key, branch or role |

**Acceptance:**

- all three expected-allowed rows are `allowed`;
- all six mandatory denials (global, other-EU, non-EU, streaming, EC2, IAM) are `denied`;
- two of the three conditional checks returned the preferred `denied`, and the third returned `not_found` with the static evidence above;
- no expected-denied action was allowed, and no test was `unavailable`.

**Data location:** the global and `us-east-1` requests carried only the fixed synthetic prompt `Return exactly OK.` Both were denied by IAM. No customer data was used, and this is not permission for normal non-EU inference.

**Not recorded by design:** Bedrock token counts. The diagnostic keeps only completion and counts internally, and returns and logs neither the counts nor the model output.

**Database connection:** the connection is closed in `finally` by code. This is covered by local tests for success, query failure and connect failure. The relay session was not observed directly.

## Runtime log

- **Marker:** exactly one record with the marker `runtime-policy-v1` was found in **`/aws/amplifygen3/sovereignty-receipt/preview/runtime-logs.local`**, via `aws amplifygen3 logs get --log-type runtime` and a count-only `logs filter-log-events` on the exact group.
- **Its content:** `{"event":"sovereignty.preview_runtime_diagnostic","marker":"runtime-policy-v1","counts":{"allowed":3,"denied":9,"unexpected":1,"unavailable":0,"not_run":2}}`.
  - It matches the response.
  - It contains no prompt, output, ARN, account ID, key, profile or model identifier, token, SDK error or nonce.
- **What this proves:** the role writes runtime logs **without `logs:DescribeLogGroups`**.
- **Platform errors:** no runtime line in the window matched `AccessDenied`, `not authorized` or `UnauthorizedOperation`, and all records were INFO.
- **Configuration:** no log group was created and no retention was changed.

## Cleanup and restoration

- **Variables:** the four diagnostic variables were unset from preview immediately after the run.
  - Preview now has only `BEDROCK_MODEL_ID` and `BEDROCK_REGION`, and production has none.
  - The restored deployment carries no diagnostic variable.
  - The temporary token and expiry files were destroyed.
- **Restored `main` (`4myd93xidw`):**
  - the diagnostic route returns 404 for `POST` and `GET`;
  - `/`, `/signin`, `/receipts`, `/verify` and `/api/health` return 200, and the sign-in form renders;
  - `/keys/v1.json` serves bytes **identical** to the committed `public/keys/v1.json` (446 bytes).
- **Backend and data:** the backend is READY and the migration checksum is unchanged.
  - A read-only transaction (as the operator identity) shows **2** permanent receipt fixtures and **0** usage counters.
  - `backend user list` shows **0** Auth users.
- **No temporary code on `main`:** no diagnostic route or temporary dependency is on `main`. `npm audit` on `main` is back to the **two** documented Better Auth entries. The temporary third path (`db-js`) and the branch's audit exception ended with PR #18's closure.

## Historical diagnostic deployment

**Deployment `y1fskm22te` is permanently retired.** It must never be promoted, used as a rollback target or redeployed from commit `dc5cb17`.

- It is inactive in the preview history.
- Its own variable snapshot held the diagnostic variables. Its absolute expiry was about 70 minutes after the variables were set, and at most 2 hours by code, so the route is inert after that window even if the deployment were ever re-activated.
- The only copy of the token was destroyed after the run.
- No promote, rollback or disable action was used.

## Production

Production was unchanged throughout. It is still `SCOPED` on its Amplify-created role, with the same `UpdatedAt`, no deployment, no backend branch, no integration connection and no variables. No production role or key exists.

## AWS write commands executed

```text
13:23:57Z  aws amplifygen3 integration connect bedrock --name sovereignty-receipt-bedrock-preview --arn <eu-west-1 system profile> --env preview --app sovereignty-receipt
13:24:29Z  aws amplifygen3 env edit --app sovereignty-receipt --env preview --role-arn <custom preview role>
13:24:41Z  aws amplifygen3 env edit --app sovereignty-receipt --env preview --role-permissions-mode full
13:25:03Z  aws amplifygen3 var set SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_ENABLED true --env preview --app sovereignty-receipt
13:25:05Z  aws amplifygen3 var set SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_EXPIRES_AT <expiry> --env preview --app sovereignty-receipt
13:25:06Z  aws amplifygen3 var set SOVEREIGNTY_PREVIEW_RUNTIME_DIAGNOSTIC_TOKEN --secret (stdin) --env preview --app sovereignty-receipt
13:25:08Z  aws amplifygen3 var set SOVEREIGNTY_PREVIEW_KMS_KEY_ARN --secret (stdin) --env preview --app sovereignty-receipt
13:25:39Z  aws amplifygen3 deploy --app sovereignty-receipt --env preview            (diagnostic commit, clean export) -> y1fskm22te
13:27:31Z  one POST /api/diagnostics/runtime-policy                                  (the single matrix run)
13:28:35Z–13:28:39Z  aws amplifygen3 var unset <each of the four names> --env preview --app sovereignty-receipt
13:29:34Z  aws amplifygen3 deploy --app sovereignty-receipt --env preview            (approved main, clean export) -> 4myd93xidw
```

**The diagnostic request itself performed these AWS calls under the role:**

- 1 db-js Sign-In token and relay login;
- 4 KMS `Sign` requests, of which only the approved one succeeded;
- 6 Bedrock calls, of which only the approved one ran inference;
- 2 denied SigV4 GETs.

**Everything else was read-only:**

- `env get`, `integration get`/`list`, `var list`, `branch list`/`get`, `deployment get`, `logs get`;
- `iam get-role`/`get-role-policy`/list calls;
- `kms describe-key`/`get-key-policy`/`list-grants`/`list-aliases`/`list-keys`;
- `bedrock get-inference-profile`;
- `logs filter-log-events` (count only) and `describe-log-groups`;
- one `db query` read-only transaction and `backend user list`.

**Not done:**

- no production change;
- no role, trust or policy edit;
- no key, key-policy, alias or grant change;
- no migration, database write or Auth user;
- no logging change, role assumption, promote or rollback;
- no second matrix run.

## Questions resolved

| Question | Resolution |
|---|---|
| Task 6.1 Q1: narrowed Sign-In token resource | **Resolved.** db-js works with `arn:aws:signin:eu-west-1:<account>:service-principal/amplifygen3.amazonaws.com`; no widening needed |
| Task 6.1 Q2: `logs:DescribeLogGroups` | **Resolved.** Runtime logs are delivered without it, so it stays absent |
| Diagnostic Q1: nonexistent KMS key | KMS answered `not_found` before authorization. Covered by the static `DenyKmsSignOtherKeys` evidence |
| Diagnostic Q2: wrong algorithm | **Resolved.** `denied` by the `kms:SigningAlgorithm` condition |
| Diagnostic Q3: direct foundation model | **Resolved.** `denied` by IAM |
| Diagnostic Q4: global and non-EU data location | **Resolved** by the Product Owner decision. Both were denied, with the fixed synthetic prompt only |
| Diagnostic Q5: secret entry | **Resolved.** `var set --secret` reads the value from standard input. No value was in command text, output or shell history |
| Diagnostic Q6: Bedrock integration in `FULL` mode | **Resolved.** `integration connect bedrock --arn … --env preview` works in `FULL` mode and sets exactly `BEDROCK_MODEL_ID`/`BEDROCK_REGION`. The `SessionPolicy` is allow-all, so the role is the only enforcement |
| Diagnostic Q7: runtime log group in `FULL` mode | **Resolved.** Logs go to `/aws/amplifygen3/sovereignty-receipt/preview/runtime-logs.local`, the group the role policy names |
| Diagnostic Q8: audit entry count | **Closed.** The temporary three-path exception expired with PR #18's closure; `main` has two entries |

**Still open (outside Task 6.3):**

- Runtime-log retention is unset on `build` and `runtime-logs.local` (Task 6.1 Q4; design §8.4).
- New variables default to scope `ALL`, so the build also received the diagnostic variables during the diagnostic deployment. They are removed now.

## Task status

- **Task 6.3:** complete.
- **AT-4 (IAM half): passed** in preview. Global, `us-east-1` non-EU, other-EU and direct-model invocations were all `AccessDenied` under the preview runtime identity.
- **Remaining for AT-4:** the application half (Task 7.1) and, before production, the normalized production-policy hash comparison.
- **Production:** no role, key, integration or deployment.
