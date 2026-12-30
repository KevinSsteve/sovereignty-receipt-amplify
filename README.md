# Sovereignty Receipt

Next.js and AWS Amplify Gen 3 app for the Sovereignty Receipt hackathon MVP.

## Public preview

https://preview-ubad--sovereignty-receipt.amplify.app

The preview is public competition evidence. It is not the final MVP. It provides verified email sign-in only; it does not yet provide inference, signed receipts, receipt storage, or verification.

## Current scope

Tasks 2.1, 2.2, 3.1, 3.2 and 4.1 are complete. The app and its Amplify-managed backend (Auth, PostgreSQL branch and Data API) are deployed only to the built-in `preview` environment. The mandatory built-in `production` environment has no active deployment, no backend branch and no published content.

The current app contains:

- public landing page;
- `/signin`: email-and-password sign-up, sign-in and sign-out with mandatory email verification;
- receipts placeholder;
- public verifier placeholder;
- liveness-only `GET /api/health` route.

No application database table, RLS policy, Bedrock integration, KMS key, receipt logic, verification logic, rate limits, Git deployment connection, custom domain, or production deployment exists.

## Email authentication (Task 4.1, complete in preview)

Email verification is link-based, which is the official Amplify behavior: sign-up sends a verification email, opening the link verifies the address without signing the user in, and the user then signs in with email and password. An unverified address cannot sign in, and every sign-in and sign-up failure shows a generic message. The server derives the signed-in user only from the Amplify `getUser()` lookup.

The preview evidence, including the verification-link and natural-expiry limits, is in [`docs/evidence/auth/preview-email-auth.md`](docs/evidence/auth/preview-email-auth.md). Earlier local work is in [`docs/evidence/auth/local-email-auth.md`](docs/evidence/auth/local-email-auth.md).

Open dependency risk, accepted for preview only and prohibited for production: [`docs/security/dependency-risk-acceptance.md`](docs/security/dependency-risk-acceptance.md).

Client-IP source selection (U-4) remains open, so no guest rate limiting exists.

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
