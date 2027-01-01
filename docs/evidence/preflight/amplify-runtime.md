# Amplify runtime preflight

> **Later status (2026-12-31):** U-7 was measured in Task 8.3 and is **resolved for the measured workload**. Over the full authenticated receipt-or-nothing path, a first-after-deploy candidate took 3,002 ms, and twenty sequential warm requests had p95 861 ms and max 893 ms, all below the 60-second hosting-compute timeout. These are client-observed round trips for one user, one fixed prompt and short outputs. Evidence and limits: [`../receipts/receipt-failure-and-latency-live.md`](../receipts/receipt-failure-and-latency-live.md). The body below is the unchanged 2026-12-29 preflight.

- **Reviewed:** 2026-12-29T19:18:11Z
- **Target Region:** `eu-west-1`
- **Scope:** Documentation and local runtime review only. No Amplify app, environment, integration, backend, role, variable, or deployment was created or changed.

## Documented facts

### Basic plan and overage behavior

Current [Amplify pricing documentation](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html) states:

- Basic costs USD $0/month.
- Overage is not available on Basic. Overage is off by default on paid plans and is billable only when enabled there.
- Basic allowances include 5 vCPU-hours and 400 GB-hours for builds/server compute, 1 million CDN requests, 100 GB data transfer, 100 BCU-hours per backend, up to 2 GB-months account database storage with 1 GB-month per branch, up to 25 apps, two environments per app, and two backends per account.
- If Basic compute or backend allowances are exhausted, the affected compute/backend pauses. If Basic CDN/data-transfer limits are exceeded, Amplify stops serving the site until reset or upgrade.
- Connected AWS services such as Bedrock and CloudWatch are billed separately from the Amplify plan.
- Basic does not provide custom firewall rate-limit rules, so the MVP's database counter is still required.
- Basic backends pause after seven days of inactivity.

No read-only CLI operation was found in the current documented `aws amplifygen3` command set that safely establishes this account's selected plan and overage state without an app. The actual account plan and competition compliance must be captured before release and again before submission. U-9 remains open.

### Node.js and framework runtime

[AWS's agent deployment guide](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.html) requires Node.js 24 or later and recommends the latest LTS release.

The local environment reports:

```text
node v24.24.0
```

This satisfies the documented minimum for later implementation, but no package or dependency was installed.

### Server and database limits

Current [Amplify quotas](https://docs.aws.amazon.com/amplify/latest/userguide/quotas-chapter.html) document:

| Limit | Value | MVP consequence |
|---|---:|---|
| Hosting-compute memory | 2,048 MB | Expected to be sufficient; verify under preview. |
| Hosting-compute invocation timeout | 60 seconds | Bedrock + KMS + database must complete within this limit without streaming a partial answer. |
| Middleware timeout | 10 seconds | Inference must run in a route handler/server function, not middleware. |
| Hosting-compute package | 512 MB | Keep dependencies small. |
| SSR request body | 6 MB | The 4,000-byte prompt limit is safely below this. |
| Build time | 1 hour | Build must stay below the Basic account's actual build quota. |
| Data API signed request body | 1 MiB | Receipt metadata is well below this. |
| Data API max response wait | 60 seconds | Database work must return before this boundary. |
| Data API `service_role` statement timeout | 120 seconds, but deployed backend can return 504 after 60 seconds | Counter and receipt transactions must be short. |
| Data API rows per read | 1,000 | Receipt export requires cursor pagination as designed. |

The limits are documented facts. End-to-end cold/warm latency is not known without preview calls; U-7 remains open.

### Execution roles and permission modes

[Amplify permissions documentation](https://docs.aws.amazon.com/amplify/latest/userguide/add-IAM-roles.html) states:

- Each environment has an execution role used during build and runtime.
- Amplify-created roles carry `PowerUserAccess`; the MVP must replace this with a custom least-privilege role.
- Scoped mode applies a runtime session policy limited to connected integrations, backend access, logging, and environment cache refresh.
- Full mode applies no runtime session policy and exposes everything allowed by the role.
- Build/install commands receive all permissions attached to the environment role even in scoped mode.
- A custom role must explicitly allow required backend connection/token operations.

Bedrock has a first-party integration, but KMS does not. The current design therefore expects full mode with a custom least-privilege role so server code can call KMS. This is a documented design implication, not a deployed fact. U-6 remains open until the preview role, integration, and effective permissions are inspected.

### Bedrock integration compatibility

The [Amplify Bedrock integration guide](https://docs.aws.amazon.com/amplify/latest/userguide/integrations-amazon-bedrock.html) explicitly supports pinning one system-defined cross-Region inference profile and grants invoke permissions over that profile and its destination models. Application inference profiles are not supported.

Therefore the recommended system profile `eu.amazon.nova-2-lite-v1:0` is the supported profile type. The integration must be pinned; the “all models” option is prohibited. Actual creation/connection is Task 6 and was not performed.

### Logs and retention

Current AWS documentation establishes:

- Runtime logs are automatically enabled for server components, cannot be disabled, are unsampled, and never expire by default.
- Runtime logs use CloudWatch log groups named under `/aws/amplifygen3/<app>/<environment>/runtime-logs.local`.
- Runtime retention is therefore set on the resulting CloudWatch Logs group with a retention policy. `PutRetentionPolicy` is a write operation and was not executed.
- Production access logs default to a 5% CloudWatch sample and one-week retention; preview access logs default off.
- Access-log sampling/retention can be configured through Amplify after the environment exists. No S3 delivery is enabled by default.

The release plan must set bounded runtime-log retention after the log group exists and verify it read-only. This requires future approved configuration and preview validation.

## Documented facts versus preview assumptions

| Item | Status |
|---|---|
| Basic plan behavior and allowances | Documented fact |
| Actual account is on Basic with no incompatible plan state | Open; verify before deployment/submission (U-9) |
| Node.js 24 minimum | Documented fact; local Node 24.24.0 present |
| 60-second hosting-compute limit | Documented fact |
| Bedrock + KMS + database fit within 60 seconds | Open; preview measurement required (U-7) |
| Custom role and full-mode semantics | Documented fact |
| Effective generated/attached permissions match the reviewed policy | Open; preview inspection required (U-6) |
| System-defined profile is supported by the Bedrock integration | Documented fact |
| Recommended profile can be connected and invoked in this account | Open until Task 6/7; no invocation performed |
| Runtime logs default to no expiry | Documented fact |
| Seven-day runtime retention is active | Open; future approved CloudWatch configuration required |

## Task and assumption status

- **Task 1.3:** complete as a documentation preflight. Required runtime, plan, permission-mode, integration, and log-retention behavior is recorded with preview gates separated.
- **U-6:** open; actual preview integration/role/effective policy is not available.
- **U-7:** open; actual end-to-end latency is not measured.
- **U-9:** open; actual account Basic-plan/no-overage state must be captured at release and submission.

## AWS commands executed

None. This evidence used public AWS documentation and the local `node --version` command only.

## Sources

- [Amplify pricing and spend limits](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html)
- [Amplify quotas](https://docs.aws.amazon.com/amplify/latest/userguide/quotas-chapter.html)
- [Deploy with AI coding agents](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.html)
- [Permissions for your app](https://docs.aws.amazon.com/amplify/latest/userguide/add-IAM-roles.html)
- [Amplify Bedrock integration](https://docs.aws.amazon.com/amplify/latest/userguide/integrations-amazon-bedrock.html)
- [Runtime logs](https://docs.aws.amazon.com/amplify/latest/userguide/monitoring-runtime-logs.html)
- [Access logs](https://docs.aws.amazon.com/amplify/latest/userguide/using-access-logs.html)
- [CloudWatch Logs retention policy](https://docs.aws.amazon.com/cli/latest/reference/logs/put-retention-policy.html)

External AWS documentation is paraphrased; source links are provided above.