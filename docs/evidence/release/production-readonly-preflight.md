# Production read-only preflight (Task 14.1)

**Date:** 2027-01-01. **Scope:** read-only AWS calls only (`get`, `list`, `describe`, and `iam get-role`), with `AWS_MAX_ATTEMPTS=1` and Region `eu-west-1`. No write, no deployment, no inference, no test user and no production action. The stop rule was: stop, with no further reads, if production showed any deployment, branch, variable or integration connection, or if the role already existed. It did not trigger.

**Sanitization:** no account ID, ARN, email address, user ID, token, cookie value or name of another app is recorded. The Amplify-created production role is named by its role name only.

## 1. Results

| # | Check (command) | Expected | Actual |
| --- | --- | --- | --- |
| B1 | `app get`: backend status, BCU-hours this month, Last used | record | Backend `READY`. **0.3417 BCU-hours** this month (of the 100 a month that Basic gives each backend). Last used 2027-01-01T17:15Z |
| B1 | `branch get --env preview --name source-upload`: that branch's share | record | The same 0.3417 BCU-hours: `source-upload` is the app's only branch, so it holds all of the usage. Capacity limit 1 BCU, backup retention 1 day |
| B2 | `env get --env production` | record | Permission mode `SCOPED`; role in use `Amplify-sovereignty-receip-production-role-d6845f7a` (the Amplify-created default role); `Web.SkewProtectionConfig` `{"Status": "ENABLED", "CookieMaxAgeSeconds": 86400}`; 0 deployments; no active deployment; no applied backend configuration |
| B2 | `var list --all --env production` (names only) | none | none |
| B2 | `branch list --env production` | none | none |
| B2 | `integration list`, with each integration's connected environments | preview only | `sovereignty-receipt-bedrock-gpt-oss-preview`: connected to `preview`. `sovereignty-receipt-bedrock-preview`: not connected. No production connection |
| B3 | `app list` (numbers only) | record | **1 app** in the account in `eu-west-1`; it has a backend; **1 backend branch** in total |
| B4 | Quotas: local CLI help for a read-only quota or plan command | record | None. `aws amplifygen3` has no quota, plan or usage command (the command list is access-control, app, backend, branch, cache, create, db, deploy, deployment, domain, env, integration, local, logs, logs-config, migration, network, rollback, telemetry, templates, var). `app get` and `env get` return no plan field |
| B4 | Service Quotas `list-services`, then `list-service-quotas` for the `amplifygen3` service code | record | Readable. Applied values: **Max backends per account 5**, **Max branches per account 20**, **Max concurrent deployments per account 3**, Max environments per app 2, Max apps per account 25, Max auth emails per account per day: not listed. These differ from the documented Basic limits (10 branches, 1 concurrent deployment, one backend per app, see section 2), and they do not show the account's plan |
| B5 | `iam get-role --role-name sovereignty-receipt-production-execution` | `NoSuchEntity` | `NoSuchEntity`. The role does not exist |
| B6 | `bedrock get-foundation-model` for `openai.gpt-oss-20b-1:0` in `eu-west-1` (U-1) | `ACTIVE`, on demand, text in and out | Lifecycle `ACTIVE`; inference types `ON_DEMAND`; input `TEXT`; output `TEXT`; authorization `AUTHORIZED`; entitlement, Region and agreement all `AVAILABLE` |
| B7 | Bedrock retention (P-7): default project, account mode, invocation `loggingConfig` | `default`/`active`/`inherit`; `none`; none | `default`/`active`/`inherit`; account mode `none`; no `loggingConfig` |
| B8 | Branch headroom: branches in use plus 1 (the `production` branch that the first production deploy creates) | fits the quota | 1 in use + 1 = **2**, against 20 (Service Quotas) or 10 (documented Basic limit). It fits under both |

## 2. Reading of the quota numbers

- The documentation read on 2027-01-01 (https://docs.aws.amazon.com/amplify/latest/userguide/quotas-chapter.html) lists, for the Basic plan, "Max backends per app: 1", a branch limit of up to 10 on Basic, and 1 concurrent deployment per account.
- Service Quotas shows 5 backends, 20 branches and 3 concurrent deployments as applied values for this account. The documentation also says that new accounts can start with reduced quotas. The two sources do not agree, and Service Quotas does not show the plan.
- The headroom holds under the lower of the two: 2 branches against at most 10.
- The plan itself is shown only in the Amplify console (U-9). The Product Owner captures it there.

## 3. Read operations

Roughly 30 read calls, all of the verbs above, on these services: `amplifygen3`, `service-quotas`, `iam` (one `get-role`, which returned `NoSuchEntity`) and `bedrock`. No write was made.
