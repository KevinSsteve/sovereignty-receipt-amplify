# Sanitized scaffold prompt

The following prompt was applied after `aws-amplify` v3 was installed, verified, and loaded:

> Use the installed AWS Amplify v3 skill to guide Tasks 2.2 and 3.1 only for the Sovereignty Receipt MVP. Treat the repository as a new Amplify Gen 3 Next.js project. Create only a local public landing page, sign-in placeholder, `/receipts` placeholder, `/verify` placeholder, and liveness-only `/api/health` route. Add package metadata, a pinned npm lockfile, lint, formatting, type-check, build configuration, and the approved ignore rules. Determine from the loaded skill whether each Amplify command is local-only before running it. Use frontend-only local initialization with installation disabled if supported. Do not run `aws amplifygen3 create` or `aws amplifygen3 deploy`. Do not create or modify any AWS resource, backend, database, authentication, RLS, Bedrock integration, KMS key, IAM policy, receipt logic, verifier logic, rate limit, analytics, preview, or production configuration. Stop rather than inventing `amplify.jsonc` if the current local initialization command is unavailable.

## Skill guidance followed

- Selected Amplify Gen 3 because the repository had no Gen 1, Gen 2, or Gen 3 project marker.
- Selected a supported Next.js release newer than 16.2.
- Kept the project frontend-only.
- Used a local-only initialization attempt with `--skip-install` and Amplify telemetry disabled.
- Did not run any cloud creation or deployment command.
- Stopped the Amplify configuration step when the installed AWS CLI did not recognize `amplifygen3`.

## Local Amplify command recommended and attempted

```text
AWS_AMPLIFY_TELEMETRY=0 aws amplifygen3 local init --app sovereignty-receipt --skip-install --output json
```

Result:

```text
The system AWS CLI rejected amplifygen3 as an invalid command group. No AWS API call occurred and no Amplify file was written.
```

Work stopped at that boundary. After explicit Product Owner approval, a signature-verified isolated official CLI was installed and the same loaded skill re-read the new command help. The supported command added explicit `--type frontend-only` and then completed local initialization without cloud resources. See `aws-cli-update.md` and `local-commands.md`.

No cloud Amplify command was executed.