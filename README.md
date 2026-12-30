# Sovereignty Receipt

Next.js and AWS Amplify Gen 3 scaffold for the Sovereignty Receipt hackathon MVP. The deployed preview is frontend-only. This branch also contains an undeployed local Auth/backend configuration (see below).

## Public preview

https://preview-ubad--sovereignty-receipt.amplify.app

The preview is public competition evidence for the scaffold only. It is not the final MVP and does not yet provide authentication, inference, signed receipts, persistence, or verification.

## Current scope

Tasks 2.1, 2.2, 3.1, and 3.2 are complete. The approved Next.js scaffold is deployed only to the built-in `preview` environment. The mandatory built-in `production` environment has no active deployment or published content.

The current frontend contains:

- public landing page;
- sign-in page (works only with a connected local or preview backend);
- receipts placeholder;
- public verifier placeholder;
- liveness-only `GET /api/health` route.

No cloud backend, Auth, database, RLS, Bedrock integration, KMS key, receipt logic, verification logic, rate limits, Git deployment connection, custom domain, or production deployment exists.

## Local email authentication (Task 4.1, incomplete)

**Deployment status:** the deployed preview remains frontend-only and has no backend. `amplify.jsonc` on this branch has an active `backend.auth` block that has never been deployed. Deploying this branch would create a preview backend, which requires explicit Product Owner approval.

The repository now contains email-and-password sign-in code with mandatory email verification, configured in `amplify.jsonc` and implemented on `/signin`. It exists only as local code. It is **not deployed**, and the deployed preview still shows no sign-in backend. Task 4.1 stays incomplete because the local Amplify backend needs Docker, which was unavailable, so email verification and two-user sign-in are not yet proven. Details and the open checks are in [`docs/evidence/auth/local-email-auth.md`](docs/evidence/auth/local-email-auth.md).

Email verification is link-based, which is the official Amplify behavior: sign-up sends a verification email, opening the link verifies the address without signing the user in, and the user then signs in with email and password. An unverified address cannot sign in. Open dependency risk: see [`docs/security/dependency-risk-acceptance.md`](docs/security/dependency-risk-acceptance.md).

Client-IP source selection (U-4) remains open, so no guest rate limiting exists.

## Prerequisites

- Node.js 24 or later
- npm 11 or later
- AWS CLI v2 `2.43.0` or later from the official installer; `2.43.0` is the first official changelog release that includes `amplifygen3`

## Local setup

```bash
npm ci --ignore-scripts
```

## Checks

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Run all checks together with:

```bash
npm run check
```

## Local development

```bash
npm run dev
```

The development server is optional and is not started by the validation workflow.

## Amplify configuration

The system AWS CLI `2.38.0` did not contain `amplifygen3`. An isolated, signature-verified official AWS CLI `2.44.10` was installed outside the repository without replacing the system CLI. See `docs/evidence/amplify-skill/aws-cli-update.md`.

`amplify.jsonc` was first generated with the official frontend-only local command (the Task 4.1 branch later re-ran `local init --type fullstack --skip-install`, which made the `backend` block active):

```bash
AWS_AMPLIFY_TELEMETRY=0 <ISOLATED_AWS> amplifygen3 local init \
  --app sovereignty-receipt \
  --type frontend-only \
  --skip-install \
  --output json
```

The command created no AWS resource. On `main` the generated backend block is commented out, and the required Next.js adapter is pinned in `package-lock.json`. No machine-local Amplify state was generated.

Amplify cloud builds install dependencies with `npm ci --ignore-scripts`. Lifecycle scripts are disabled because Amplify install/build steps receive the environment execution role's attached permissions. This narrows the build-time supply-chain boundary. A dependency that requires a lifecycle script must not be added silently: it needs explicit review, a documented reason, and a narrowly scoped alternative. The current application installs and builds successfully with lifecycle scripts disabled.

Do not run `aws amplifygen3 create` or `aws amplifygen3 deploy` without the approval required by the Feature Spec.
