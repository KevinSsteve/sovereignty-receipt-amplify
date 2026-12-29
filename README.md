# Sovereignty Receipt

Local-only Next.js and AWS Amplify Gen 3 scaffold for the Sovereignty Receipt hackathon MVP.

## Current scope

This branch completes Tasks 2.1 and 2.2 and contains partial local work toward Task 3.1. Task 3.1 remains incomplete because the installed AWS CLI does not expose `aws amplifygen3` and therefore could not generate `amplify.jsonc` through the approved local workflow.

The partial Next.js shell contains:

- public landing page;
- sign-in placeholder;
- receipts placeholder;
- public verifier placeholder;
- liveness-only `GET /api/health` route.

Authentication, databases, RLS, Bedrock, KMS, receipt generation, verification logic, rate limits, IAM, preview deployment, and production deployment are not implemented.

## Prerequisites

- Node.js 24 or later
- npm 11 or later
- an AWS CLI release that successfully exposes `aws amplifygen3` (verify with `aws amplifygen3 help` before continuing Task 3.1)

## Local setup

```bash
npm ci
```

## Checks

```bash
npm run format:check
npm run lint
npm run typecheck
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

## Amplify configuration status

The installed skill identified this as an Amplify Gen 3 project and recommended the frontend-only local command:

```bash
AWS_AMPLIFY_TELEMETRY=0 aws amplifygen3 local init --app sovereignty-receipt --skip-install
```

The installed AWS CLI rejected `amplifygen3` as an unknown command group, so no `amplify.jsonc` or local Amplify state was generated. Task 3.1 remains incomplete until the CLI prerequisite is resolved with explicit approval.

Do not run `aws amplifygen3 create` or `aws amplifygen3 deploy` without the approval required by the Feature Spec.
