# Amplify preview deployment evidence

- **Deployment started:** 2026-12-29T20:20:46.990Z
- **Deployment completed:** 2026-12-29T20:21:15.139Z
- **Application:** `sovereignty-receipt`
- **Region:** `eu-west-1`
- **AWS CLI:** `2.44.10`
- **Amplify Skill:** `aws-amplify` v3
- **Environment deployed:** `preview`
- **Public preview:** https://preview-ubad--sovereignty-receipt.amplify.app
- **Deployment ID:** `uqhtkajreu`
- **Status:** `SUCCEEDED`

## Scope and environment state

The official Amplify Gen 3 app workflow created the application and its mandatory built-in `preview` and `production` environments. Each environment has an Amplify-generated execution-role relationship and reports permission mode `SCOPED`.

The built-in environments have automatically reserved URLs. The Product Owner accepts the unprinted production reserved URL because production remains without an active deployment, published content, backend, integration, or application traffic.

| Environment | Permission mode | Generated role relationship | Active deployment | Backend |
|---|---|---|---|---|
| `preview` | `SCOPED` | Present | `uqhtkajreu`, `SUCCEEDED` | None |
| `production` | `SCOPED` | Present | None | None |

No execution role was manually created, changed, or given an additional policy.

## Amplify Basic evidence decision

Current [AWS Amplify pricing documentation](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html) states that Amplify subscribes an account to the free Basic plan by default and that paid overages are unavailable on Basic.

For this preview phase, the Product Owner accepts the following evidence:

- this was a newly created Amplify Gen 3 application in the connected account;
- neither app creation nor preview deployment requested or accepted a paid-plan upgrade;
- neither command requested or accepted overages;
- the current CLI/API inspection surfaces used here do not return the actual account plan or overage configuration.

This evidence must not be read as an API-returned plan value. **U-9 remains open.** Before production deployment and competition submission, the actual account plan must be confirmed through an authoritative AWS API, a sanitized human-confirmed Amplify console view, or another official account-level source.

## Source provenance

Complete accepted provenance tuple:

| Field | Value |
|---|---|
| Repository | `KevinSsteve/sovereignty-receipt-amplify` |
| Branch | `main` |
| Local commit before deploy | `4a2e2a5d574dc9c7150854da77a8308cdca7124a` |
| `origin/main` before deploy | `4a2e2a5d574dc9c7150854da77a8308cdca7124a` |
| Working tree before deploy | Clean |
| Local validation | `npm ci --ignore-scripts`, format, lint, type-check, and production build passed |
| Deployment command | Explicit `preview`, shown below |
| AWS deployment ID | `uqhtkajreu` |
| Source type | `SOURCE_CODE` |
| Source description | `SOURCE_CLI` |
| Build step | `SUCCEEDED` |
| Deploy step | `SUCCEEDED` |
| Working tree after deploy | Clean; no tracked or untracked files created |

AWS did not record or return the Git commit SHA for this manual CLI upload. The commit-to-deployment association is procedural operator evidence: the deploy command ran from the exact clean checkout recorded above. It is **not** an AWS-native cryptographic source-attestation claim. The same procedure must be repeated for production unless a stronger source-identity mechanism is adopted before release.

## Anonymous public route checks

No cookie, authentication header, or sensitive/customer content was used.

| Route | Result |
|---|---|
| `/` | HTTP 200; expected Sovereignty Receipt scaffold present |
| `/api/health` | HTTP 200; exact body `{"status":"ok"}` |
| `/signin` | HTTP 200; placeholder states that it collects no credentials |
| `/receipts` | HTTP 200; receipt storage/export is absent |
| `/verify` | HTTP 200; placeholder accepts and uploads no content |

Preview was publicly reachable without an access-control change. No client-IP spoofing, proxy-chain, or normalization tests were run; those belong to Task 3.3.

## Connected resources and excluded capabilities

Read-only inspection confirmed:

- app backend: none;
- applied backend configuration in both environments: none;
- Auth: none;
- database/Data API: none;
- Amplify integrations: zero;
- Bedrock integration or invocation: none;
- app-related KMS key: none;
- custom domain: none;
- Git repository connection or automatic deployment: none;
- production active deployment: none.

## AWS resources created by the authorized workflow

App creation created:

- one Amplify Gen 3 application;
- built-in `preview` and `production` environments;
- one Amplify-generated execution-role relationship for each environment;
- reserved built-in environment URLs.

Preview deployment created:

- one successful manual source deployment in `preview`;
- Amplify-managed build/hosting artifacts and preview routing for that deployment.

No backend, database branch, Auth resource, integration, custom domain, KMS resource, or production deployment was created.

## Commands executed

Account-specific identifiers and the unprinted production URL are intentionally omitted.

### Write commands

```text
<ISOLATED_AWS> amplifygen3 create \
  --name sovereignty-receipt \
  --role-permissions-mode scoped \
  --region eu-west-1 \
  --output json

AWS_AMPLIFY_TELEMETRY=0 <ISOLATED_AWS> amplifygen3 deploy \
  --app sovereignty-receipt \
  --env preview \
  --config amplify.jsonc \
  --region eu-west-1 \
  --output json
```

No other AWS write command was executed. In particular, no access-control, production deployment, backend, integration, domain, IAM, Bedrock, or KMS write occurred.

### Read-only AWS commands

```text
<ISOLATED_AWS> sts get-caller-identity --query Account --output text
<ISOLATED_AWS> amplifygen3 app list --region eu-west-1 --output json
<ISOLATED_AWS> amplifygen3 app get --app sovereignty-receipt --region eu-west-1 --output json
<ISOLATED_AWS> amplifygen3 env get --app sovereignty-receipt --env preview --region eu-west-1 --output json
<ISOLATED_AWS> amplifygen3 env get --app sovereignty-receipt --env production --region eu-west-1 --output json
<ISOLATED_AWS> amplifygen3 integration list --region eu-west-1 --output json
<ISOLATED_AWS> amplifygen3 domain list --app sovereignty-receipt --region eu-west-1 --output json
<ISOLATED_AWS> amplifygen3 deployment get --app sovereignty-receipt --env preview --id uqhtkajreu --region eu-west-1 --output json
```

The app/environment/deployment commands were repeated as needed before and after deployment to prove state transitions. Local CLI `help`, version, and Agent Toolkit metadata commands made no AWS service call.

## Open assumptions

- **U-2:** selected model retention modes are not established.
- **U-3:** provider retention behavior across geographic destination Regions is not established.
- **U-4:** trusted viewer-IP header remains unverified until Task 3.3.
- **U-6:** future Bedrock/KMS execution-role policy and independent IAM denial are not implemented or tested.
- **U-7:** Bedrock → KMS → database request latency is not measured.
- **U-9:** actual Amplify account plan/overage state is not returned by the inspected API and must be confirmed before production/submission.

Task 3.2 proves only the frontend-only public preview deployment. It does not prove the later MVP trust, retention, inference, signing, persistence, or verification controls.