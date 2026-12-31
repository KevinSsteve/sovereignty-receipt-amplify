# Execution-role policy design (Task 6.1)

> **Superseded in part (2026-12-31, Task 7.M M4):** the templates now allow `bedrock:InvokeModel` only on `arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0` and deny any inference profile, any other model and streaming. The Nova profile design and hashes below are historical; the deployed preview role keeps the Nova policy until M5. See `docs/evidence/inference/in-region-gpt-oss-m4-local.md`.

**Status: Task 6.1 is complete as a reviewed design.** One parameterized permissions template and one trust template render for `preview` and `production`, normalize to the same structure and SHA-256 hash, and pass the least-privilege checks and IAM Access Analyzer policy validation.

- **No AWS resource was created or changed.** No IAM role or policy was created, attached or edited. No KMS key, key policy, permission mode, Bedrock integration, environment setting or deployment was touched. Only the read-only commands under "AWS commands executed" ran.
- **No database operation** took place.
- **Task 6.2** (preview KMS key) and **Task 6.3** (attach the role, switch preview to `full` mode, test the runtime denials) still need explicit approval. Task 5.3 remains open until Task 6.2's real KMS vector gate passes.

## Files

| File | Purpose |
|---|---|
| `infra/iam/execution-role-policy.template.json` | Permissions template (named placeholders only) |
| `infra/iam/execution-role-trust.template.json` | Trust template (named placeholders only) |
| `infra/iam/bedrock-profile.json` | Approved profile and its EU destination Regions (public data, no account) |
| `infra/iam/substitution-allowlist.json` | The exact whole-string substitutions used by the comparison |
| `lib/security/policy-normalizer.mjs` | Generic strict IAM policy normalizer, comparator and hash |
| `lib/security/execution-role-policy.mjs` | Parameter contract, renderer, least-privilege checks and the preview/production comparison |
| `tests/policy-normalizer.test.mjs` | Normalizer tests (12) |
| `tests/execution-role-policy.test.mjs` | Rendering, prohibited-permission, trust and cross-environment tests (23) |

**Differences from the suggested layout:**

- The parameter contract is code (`PARAMETER_CONTRACT` and `validateParameters`) rather than a separate `parameters.schema.json`. One strict source avoids keeping a schema and a validator in sync.
- The KMS key policy is deferred to Task 6.2, because it names the real key and the role ARNs; its requirements are listed below.

## Inputs confirmed

| Input | Value or shape | Source |
|---|---|---|
| App Region | `eu-west-1` | `env get` (read-only) |
| Approved profile | `eu.amazon.nova-2-lite-v1:0`, `SYSTEM_DEFINED`, `ACTIVE` | `bedrock get-inference-profile` (read-only, 2026-12-30) |
| Profile ARN shape | `arn:aws:bedrock:eu-west-1:<account>:inference-profile/eu.amazon.nova-2-lite-v1:0` | the same call; [Bedrock service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html) (`inference-profile`) |
| Destination model ARNs | `arn:aws:bedrock:<r>::foundation-model/amazon.nova-2-lite-v1:0` for `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1`, `eu-west-3` | the same call; unchanged from `docs/evidence/preflight/bedrock-profile.md` |
| Environment ARN | `arn:aws:amplifygen3:eu-west-1:<account>:app/sovereignty-receipt/environment/<env>` | `env get` (read-only); [Amplify Gen 3 service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amplifygen3.html) (`Environment`) |
| Backend branch ARN | `<environment ARN>/branch/<branch>`; preview deploys run against `source-upload`, production only against `production` | `deployment get` and `env get` (read-only); Amplify `backend-environments` documentation |
| Trust principal | `amplifygen3.amazonaws.com`, `sts:AssumeRole`, `aws:SourceAccount` + `aws:SourceArn` | [Amplify permissions](https://docs.aws.amazon.com/amplify/latest/userguide/add-IAM-roles.html); the trust policy Amplify itself wrote on both current roles (`iam get-role`, read-only) |
| Current scoped session policy (preview deployment) | logs (`*`), cache revalidation on `environment/preview/deployment/*`, `amplifygen3:Connect` on `environment/preview/branch/*` with `aws:ResourceAccount`, `signin:CreateOAuth2Token` on `arn:aws:signin:*:*:service-principal/amplifygen3.amazonaws.com` | `deployment get --output json` → `SessionPolicy` (read-only, sanitized) |
| Database relay | `@aws-amplifygen3/db-js` gets an AWS Sign-In token with the role and the relay checks `amplifygen3:Connect` on the branch; deployed code reads the relay host from deployment variables | Amplify permissions page ("Permissions for an app with a backend"); Amplify ORM documentation |
| KMS Sign conditions | `kms:SigningAlgorithm`, `kms:MessageType`, `kms:KeySpec`, `kms:KeyUsage` are supported on `Sign` | [KMS service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_awskeymanagementservice.html) |
| Logging and cache in full mode | `logs:CreateLogStream`/`PutLogEvents` on the app's `build` group and the environment's `runtime-logs.local` group, `logs:CreateLogGroup` on both, `amplifygen3:StartCacheRevalidation`/`ResetCache` on the environment's deployments | Amplify custom-integration documentation (least-privilege role baseline); the observed session policy; existing log groups (`describe-log-groups`, read-only) |

The current preview and production roles are Amplify-created roles with `PowerUserAccess` and scoped mode. They are unchanged. Task 6.3 replaces them.

## Parameters

`validateParameters` accepts exactly these keys and rejects anything else:

| Parameter | Rule | Differs between environments |
|---|---|---|
| `account` | 12 digits | no (checked equal) |
| `region` | exactly `eu-west-1` | no |
| `app_name` | lowercase name | no (checked equal) |
| `environment` | `preview` or `production` | yes |
| `backend_branch` | exactly `source-upload` for preview, `production` for production | yes |
| `kms_key_id` | single-Region KMS key UUID (`mrk-` and aliases refused) | yes (checked distinct) |

Every other placeholder is derived from these and the Bedrock data: `environment_arn`, `backend_branch_arn`, `kms_key_arn`, `build_log_group_arn`, `runtime_log_group_arn`, `signin_service_principal_arn`, `bedrock_profile_arn` and the list `bedrock_destination_model_arns`.

**Rendering** parses the template strictly and replaces only `{{name}}` tokens whose name is a known derived value. An unknown name, a stray brace, a list placeholder inside a longer string, or a placeholder in an object key is an error. A list placeholder must be a whole array element and expands in place.

**The execution-role ARN** is not referenced by either template, so it is not a parameter. The Task 6.2 KMS key policy will reference it.

## Trust policy

```json
{
  "Sid": "AmplifyGen3ServiceForOneEnvironment",
  "Effect": "Allow",
  "Principal": { "Service": "amplifygen3.amazonaws.com" },
  "Action": "sts:AssumeRole",
  "Condition": {
    "StringEquals": { "aws:SourceAccount": "{{account}}" },
    "ArnEquals": { "aws:SourceArn": "{{environment_arn}}" }
  }
}
```

- `ArnEquals` on the exact environment ARN matches what Amplify writes on its own roles. The public documentation example uses `ArnLike` with `environment/*`; the exact form is narrower, so the preview role cannot be assumed for production and vice versa (tested).
- There is no wildcard, AWS, federated or account principal, no second action such as `sts:TagSession`, and no external ID, because the Amplify documentation requires none.

## Permissions

| Sid | Effect | Actions | Resource | Condition | Requirement |
|---|---|---|---|---|---|
| `BackendConnectExactBranch` | Allow | `amplifygen3:Connect` | the environment's exact backend branch | `aws:ResourceAccount` = account | db-js relay login (Amplify permissions page). Narrower than the documented `branch/*`, which the page allows ("replace `*` with the branch's name") |
| `BackendDatabaseToken` | Allow | `signin:CreateOAuth2Token` | `arn:aws:signin:eu-west-1:<account>:service-principal/amplifygen3.amazonaws.com` | — | the AWS Sign-In token the relay accepts. Narrower than the documented `*:*` form (see open question Q1) |
| `BedrockInvokeApprovedProfile` | Allow | `bedrock:InvokeModel` | the exact `eu.` profile ARN | — | invoke through the system profile (Bedrock cross-Region IAM guidance) |
| `BedrockInvokeDestinationModelsViaProfile` | Allow | `bedrock:InvokeModel` | the six exact destination model ARNs | `bedrock:InferenceProfileArn` = exact profile ARN | the same guidance: each destination model must be allowed, only through the profile |
| `KmsSignEnvironmentKey` | Allow | `kms:Sign` | the environment's exact key ARN | `kms:SigningAlgorithm` = `ECDSA_SHA_256`, `kms:MessageType` = `RAW`, `kms:KeySpec` = `ECC_NIST_P256`, `kms:KeyUsage` = `SIGN_VERIFY` | receipt signing (design §8.3) |
| `PushLogs` | Allow | `logs:CreateLogStream`, `logs:PutLogEvents` | `…/build:log-stream:*`, `…/<env>/runtime-logs.local:log-stream:*` | — | build and runtime logging (Amplify baseline) |
| `CreateLogGroups` | Allow | `logs:CreateLogGroup` | `…/build:*`, `…/<env>/runtime-logs.local:*` | — | the same baseline |
| `CacheRevalidationOwnEnvironment` | Allow | `amplifygen3:StartCacheRevalidation`, `amplifygen3:ResetCache` | `<environment ARN>/deployment/*` | — | framework-adapter cache revalidation (Amplify baseline, observed session policy) |
| `DenyBedrockOutsideApprovedRoute` | Deny | `bedrock:InvokeModel*` | NotResource: the profile and the six models | — | explicit boundary, see below |
| `DenyFoundationModelWithoutApprovedProfile` | Deny | `bedrock:InvokeModel*` | `arn:aws:bedrock:*::foundation-model/*` | `StringNotEquals bedrock:InferenceProfileArn` = profile | explicit boundary, see below |
| `DenyKmsSignOtherKeys` | Deny | `kms:Sign` | NotResource: the environment's key | — | explicit boundary, see below |

**Documented wildcards** (the only ones in Allow statements; any other wildcard fails the checks):

- `…:log-stream:*` and `…:*` on the two exact log groups. Stream names are per deployment, and these are the forms the Amplify baseline documents.
- `<environment ARN>/deployment/*`. Deployment IDs change on every deploy; the [Amplify Gen 3 service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amplifygen3.html) requires a `Deployment` resource for both cache actions.

**Shared build log group.** `/aws/amplifygen3/<app>/build` is app-wide, and its streams are named by deployment ID, so it cannot be split per environment. Each role can write (not read) build log streams of the other environment's deployments. This is accepted: it is write-only and holds no prompt, answer or secret.

**Deliberately omitted:**

| Action | Why it is absent |
|---|---|
| `amplifygen3:GetBranch`, `amplifygen3:ListBranches` | needed by the CLI `db` commands, not by deployed db-js, which reads the relay host from deployment variables |
| `logs:DescribeLogGroups` | present in the observed session policy but not in Amplify's custom-role baseline; it supports only `*`. See Q2 |
| `bedrock:GetInferenceProfile` | runtime does not need it; the profile and destinations are pinned server configuration, and Task 7.4 corroborates routing with CloudTrail |
| `bedrock:InvokeModelWithResponseStream` | the MVP is non-streaming; still covered by the Bedrock denies |
| `kms:GetPublicKey`, `kms:Verify`, `kms:DescribeKey` | the public key is a Task 6.2 setup step by a separate identity; verification happens in the browser |
| Every other action | implicit deny |

**Signing algorithm.** KMS supports `kms:SigningAlgorithm` and `kms:MessageType` as IAM conditions on `Sign`, so both are enforced by IAM. The application still validates the returned key ARN and algorithm (Task 8.1).

## Explicit deny, absence of allow, and conditions

| Control | Mechanism |
|---|---|
| Other Bedrock profiles (global, US, APAC or other EU profiles) and models | **explicit deny** (`DenyBedrockOutsideApprovedRoute`) and absence of allow |
| Direct foundation-model invocation without the approved profile | **explicit deny** (`DenyFoundationModelWithoutApprovedProfile`) and a **condition on the allow** |
| KMS `Sign` with any other key, including the other environment's | **explicit deny** (`DenyKmsSignOtherKeys`) and absence of allow |
| KMS signing algorithm, message type, key spec and usage | **condition on the allow** |
| Backend branch of the other environment | absence of allow (exact branch ARN) |
| IAM, STS, S3, Secrets Manager, DynamoDB, Lambda, EC2, ECR, Amplify app/environment/branch administration, access control, KMS administration, CloudWatch Logs read or administration | absence of allow (implicit deny) |
| Non-EU Regions | absence of allow. **No Region-wide deny is used**, because it could block the approved profile's cross-Region routing |

**Why the denies are safe for routing:**

- The NotResource list contains the profile and every destination model, so profile routing never matches the first deny.
- The second deny applies only to foundation-model resources requested without the approved profile. A missing `bedrock:InferenceProfileArn` key makes `StringNotEquals` true ([IAM condition operators](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_condition_operators.html)), so a direct call is denied.

**What the denies add:** they keep holding if a broader policy is later attached to the role by mistake, which an allow-only policy would not. They are tested statically here. The runtime denial test is Task 6.3 (AT-4).

## Prohibited permissions (tested)

`checkExecutionRolePolicy` and the tests fail if the rendered role:

- allows any action outside the nine reviewed actions;
- has a wildcard Allow action, a bare `*` resource, or any undocumented resource wildcard;
- uses `NotAction` or `NotResource` in an Allow;
- references `PowerUserAccess`, `AdministratorAccess` or any AWS managed policy;
- grants a foundation model without the exact profile condition;
- names a non-EU profile or Region;
- has a KMS or Connect condition other than the reviewed one;
- has any action's resource set differing from the reviewed set;
- lacks any of the three denies exactly as reviewed.

The tests inject 37 prohibited actions one at a time and expect each to be caught. They include `iam:*`, `iam:PassRole`, `sts:AssumeRole`, `kms:*`, `kms:CreateGrant`, `kms:PutKeyPolicy`, `kms:ScheduleKeyDeletion`, `kms:Decrypt`, `kms:GetPublicKey`, `s3:*`, `secretsmanager:ListSecrets`/`GetSecretValue`, `dynamodb:Query`, `lambda:UpdateFunctionCode`, `ec2:RunInstances`, `ecr:PutImage`, `amplifygen3:DeleteApp`/`DeleteEnvironment`/`DeleteBranch`/`CreateBranch`, an access-control action, `bedrock:*`, streaming, model customization, agents, and log reads, deletion and retention changes.

The cross-environment checks require all of these:

- the same account, Region and app in both environments;
- distinct KMS keys;
- preview contains no production marker (`/environment/production`, `/production/`, `branch/production`, the production key ID), and the reverse.

## Normalizer and hash

`normalizePolicy(text, { kind, substitutions, forbiddenMarkers })`:

1. **Strict JSON** with the Task 5.1 scanner: duplicate keys, invalid Unicode, trailing data and inputs over 10,240 bytes are rejected.
2. **Strict structure:**
   - only `Version` (`2012-10-17`) and `Statement` at the top level;
   - only `Sid`, `Effect`, `Action`/`NotAction`, `Resource`/`NotResource`, `Principal`/`NotPrincipal` and `Condition` in a statement;
   - unknown keys are rejected;
   - exactly one of `Action`/`NotAction`;
   - identity policies need exactly one of `Resource`/`NotResource` and no principal; trust policies need exactly one of `Principal`/`NotPrincipal` and no resource;
   - condition operators come from the IAM list, with optional `ForAllValues:`/`ForAnyValue:` and `IfExists`;
   - condition values must be strings (booleans and numbers are rejected, not coerced).
3. **Normalization:**
   - a singleton string becomes a one-element array;
   - unordered arrays are sorted;
   - duplicate values, duplicate statements and duplicate Sids are rejected;
   - statements are sorted by their own JCS text.
4. **`Sid` is kept** in the normalized statement, so renaming one changes the hash. Effect and every operator, key and value are kept.
5. **Substitution:** a string is replaced only if it equals an allowlisted value exactly; substrings are never replaced. Afterwards, any forbidden marker anywhere fails with `UNAPPROVED_ENVIRONMENT_VALUE`. The markers are the environment ARN segment, `/<env>/`, the branch, the KMS key ID and the account ID.
6. **Output:** RFC 8785 (JCS) text. The evidence hash is **lowercase hex SHA-256** of its UTF-8 bytes.

`comparePolicies` normalizes both documents and is equal only if the canonical texts and hashes are identical. Any broader action, resource, wildcard, principal, condition, statement or effect therefore fails.

### Substitution allowlist

| Symbol | Exact value | Differs |
|---|---|---|
| `<<ENV:ENVIRONMENT_ARN>>` | `{{environment_arn}}` | yes |
| `<<ENV:DEPLOYMENT_ARNS>>` | `{{environment_arn}}/deployment/*` | yes |
| `<<ENV:BACKEND_BRANCH_ARN>>` | `{{backend_branch_arn}}` | yes |
| `<<ENV:KMS_KEY_ARN>>` | `{{kms_key_arn}}` | yes |
| `<<ENV:RUNTIME_LOG_GROUP>>` | `{{runtime_log_group_arn}}:*` | yes |
| `<<ENV:RUNTIME_LOG_STREAMS>>` | `{{runtime_log_group_arn}}:log-stream:*` | yes |
| `<<ACCOUNT:ID>>` | `{{account}}` | no |
| `<<ACCOUNT:BEDROCK_PROFILE_ARN>>` | `{{bedrock_profile_arn}}` | no |
| `<<ACCOUNT:BUILD_LOG_GROUP>>` | `{{build_log_group_arn}}:*` | no |
| `<<ACCOUNT:BUILD_LOG_STREAMS>>` | `{{build_log_group_arn}}:log-stream:*` | no |
| `<<ACCOUNT:SIGNIN_SERVICE_PRINCIPAL_ARN>>` | `{{signin_service_principal_arn}}` | no |

**Why `ACCOUNT` symbols exist:** a hash over a document that still contains a 12-digit account ID can be reversed by brute force, so publishing it would disclose the account. With these symbols the hash is independent of the account and can be published. The account is validated separately: both environments must use the same one.

Everything else is fixed and must not differ: the Bedrock model family, profile and destination set, the action set, conditions, trust principal, wildcards and structure.

### Reviewed hashes

| Document | Normalized SHA-256 (hex) |
|---|---|
| Execution-role permissions | `bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111` |
| Execution-role trust | `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4` |

These hashes are the same for preview and production, for the synthetic test accounts, and for the private rendering with the real account (below). Task 6.3 normalizes the deployed role's policies with the same function and must reproduce them.

## Tests

- **Normalizer** (`tests/policy-normalizer.test.mjs`, 12 tests):
  - reordering invariance, singleton equivalence;
  - JCS output and an independent `node:crypto` hash check;
  - duplicate keys, malformed and oversize JSON;
  - unknown keys and operators, ambiguous structures;
  - duplicate values, statements and Sids;
  - Action/NotAction, Resource/NotResource and Principal/NotPrincipal distinction;
  - 13 hash-changing mutations;
  - exact-only substitution and leftover markers;
  - strict options and the comparator.
- **Policy model** (`tests/execution-role-policy.test.mjs`, 23 tests), using runtime-generated synthetic accounts and key IDs only:
  - preview and production hashes match each other and the reviewed hashes;
  - the hash is account-independent and contains no 12-digit number;
  - a different account fails;
  - reordering invariance;
  - a broadened action, a wildcard resource (5 cases), a removed condition (5 cases), a changed or non-EU profile, an extra destination model and a cross-environment KMS key all fail;
  - no cross-environment text appears in either rendering;
  - duplicate JSON keys and unknown fields fail;
  - NotAction, NotResource and NotPrincipal changes fail;
  - the exact action set is allowed and 37 prohibited actions and 2 managed policies are caught;
  - unconditional model invocation and each missing deny are caught;
  - 11 trust-policy broadenings are caught;
  - the preview and production trust policies are separate;
  - the parameter contract and named-placeholder rules hold;
  - templates contain no identifiers;
  - the allowlist is exactly the approved set;
  - the Bedrock data matches the preflight evidence.
- **Dependency-risk guard:** the existing phone/SMS/OTP content guard matched the fixed IAM element name `NotPrincipal` ("ot-P"). The guard now ignores exactly that token, and only in `lib/security/`. A new test proves that adjacent or longer matches, and the same token elsewhere, are still caught.

The full suite now has **194 Node tests, all passing**.

### Mutation checks

Each mutation was applied, the full suite was run, and the file was restored before commit.

| Mutation | Failing tests |
|---|---|
| wildcard Bedrock foundation-model resource in the template | 4 |
| extra IAM action (`iam:PassRole`) in the template | 4 |
| inference-profile condition removed from the template | 4 |
| cross-environment KMS key guards removed (`SHARED_KMS_KEY` check and the key-ID marker) | 1 |
| extra trust principal (`AWS` account root) | 5 |
| broadened `aws:SourceArn` (`ArnLike` on the whole app) | 5 |
| normalizer drops the `Condition` | 7 |
| normalizer treats `NotAction` as `Action` | 2 |

The two cross-environment KMS guards overlap, so the mutation removes both. Removing only one is masked by the other.

## Read-only AWS validation

The preview and production documents were rendered privately, outside the repository, with the real account and placeholder KMS key IDs, because the keys do not exist yet. They were validated with IAM Access Analyzer `ValidatePolicy`:

| Document | Policy type | Findings |
|---|---|---|
| preview permissions | `IDENTITY_POLICY` | 0 |
| production permissions | `IDENTITY_POLICY` | 0 |
| preview trust | `RESOURCE_POLICY` (`AWS::IAM::AssumeRolePolicyDocument`) | 0 |
| production trust | `RESOURCE_POLICY` (`AWS::IAM::AssumeRolePolicyDocument`) | 0 |

- The private renderings normalized to the reviewed hashes above.
- The rendered permissions policy is about 3,620 characters, under IAM's 6,144-character managed-policy and 10,240-character inline limits. The trust policy is 364 characters.
- Resource existence (the KMS key ARN) is not validated by `ValidatePolicy`; it remains for Task 6.2.
- No paid Access Analyzer custom policy check was run.

## KMS key policy (deferred to Task 6.2)

The key policy is written in Task 6.2, when the key and role ARNs exist. It must:

- grant the environment's execution role `kms:Sign` only, with the same algorithm and message-type conditions;
- grant the setup identity `kms:GetPublicKey` and `kms:DescribeKey` only;
- keep key administration with a named administrator identity, separate from the runtime role;
- grant no other environment's role, no browser or Data API role, and no `kms:CreateGrant` to the runtime role.

The IAM policy here only takes effect if the key policy lets IAM policies grant access, or names the role. Task 6.2 must choose one and document it.

## Build-role threat boundary

- `deploy.install` and `deploy.build` receive **all** permissions attached to the environment role, in either permission mode.
- `full` mode, which Task 6.3 needs because KMS has no first-party integration, removes the runtime session-policy restriction.
- The build can therefore reach the backend, Bedrock and KMS `Sign` under this role.
- **The KMS signing key is not isolated from the trusted build boundary.** A receipt is not a build-proven attestation.
- Controls that keep this boundary acceptable for the MVP:
  - production deployments come only from an approved public source commit;
  - dependency lifecycle scripts stay disabled (`npm ci --ignore-scripts`);
  - lockfile changes require review;
  - dependencies stay minimized and audited;
  - arbitrary build scripts are prohibited;
  - no pull request from an untrusted contributor is deployed with the privileged role without review.

The same boundary is stated in the design (threat model TB-6A and §8.1) and in the README.

## AWS commands executed

All of them are read-only. Output was reduced locally; account IDs, role names, URLs and keys were redacted before display, and nothing account-specific was committed.

```text
aws sts get-caller-identity
aws amplifygen3 deployment get --id <preview deployment> --app sovereignty-receipt --output json   (SessionPolicy, branch name)
aws amplifygen3 env get --app sovereignty-receipt -e preview --output json
aws amplifygen3 env get --app sovereignty-receipt -e production --output json
aws iam get-role --role-name <preview role>          (trust policy only)
aws iam get-role --role-name <production role>       (trust policy only)
aws iam list-attached-role-policies --role-name <each role>
aws iam list-role-policies --role-name <each role>
aws logs describe-log-groups --log-group-name-prefix /aws/amplifygen3/sovereignty-receipt
aws logs describe-log-groups --log-group-name-prefix /aws/amplify
aws logs describe-log-streams --log-group-name <build and preview runtime groups> --max-items 6   (names only)
aws bedrock get-inference-profile --region eu-west-1 --inference-profile-identifier eu.amazon.nova-2-lite-v1:0
aws accessanalyzer validate-policy (4 calls: 2 IDENTITY_POLICY, 2 RESOURCE_POLICY / AWS::IAM::AssumeRolePolicyDocument)
```

## Open questions

- **Q1. Sign-In token resource.** The template uses `arn:aws:signin:eu-west-1:<account>:service-principal/amplifygen3.amazonaws.com`, the narrowest form the service authorization reference allows. Amplify's public page and the observed session policy use `arn:aws:signin:*:*:service-principal/amplifygen3.amazonaws.com`. Task 6.3 must confirm that db-js gets a token under the narrow form. If it does not, widening to the documented form is a reviewed policy change with a new hash. The token alone grants nothing without `amplifygen3:Connect` on the exact branch.
- **Q2. `logs:DescribeLogGroups`.** Amplify's scoped session policy includes it, but its custom-role baseline does not. Task 6.3 must confirm that build and runtime logs arrive without it. If they do not, it can be added only as a documented `*`-resource list action (the action supports no resource-level permission).
- **Q3. Git-branch or pull-request deployments.** These would run against branches other than `source-upload`. They are not used, and the exact-branch grant makes them fail closed. Enabling them needs a policy change.
- **Q4. Runtime log retention.** The existing `build` and `runtime-logs.local` groups have no retention policy. Setting retention is an operator action outside the runtime role (design §8.4); it is not granted here.
- **Q5. Bedrock integration in `full` mode.** The design says to keep the exact-profile Bedrock integration for its variables. Task 6.3 must confirm the integration still connects and that `SessionPolicy` is the allow-all document, so that the role above is the only enforcement (U-6).

## Task status

- **Task 6.1:** complete (design reviewed; nothing deployed).
- **Task 5.3:** incomplete; its real KMS vector gate belongs to Task 6.2.
- **Task 6.2:** incomplete; needs explicit approval.
- **U-6:** still open until Task 6.3 inspects the attached role and effective permissions.
