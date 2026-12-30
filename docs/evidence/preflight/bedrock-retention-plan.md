# Bedrock retention evidence plan

- **Reviewed:** 2026-12-29T19:18:11Z
- **Region queried:** `eu-west-1`
- **Selected candidate:** `eu.amazon.nova-2-lite-v1:0`
- **Scope:** Read-only configuration inspection and evidence planning. No retention or logging setting was changed, no Support case was opened, and no model was invoked. *(Historical, 2026-12-29. The U-3 Support question was later submitted once on 2026-12-30 and is awaiting response; see `docs/evidence/inference/aws-support-case-submission.md`.)*

## Current read-only findings

### Account-level Bedrock Runtime retention

`GetAccountDataRetention` returned:

```json
{
  "mode": "inherit",
  "updatedAt": null
}
```

This means the account has no explicit Bedrock Runtime retention decision in `eu-west-1`; effective behavior falls through to a more specific project setting, if one is used, and otherwise to the model default. It does **not** prove provider-level zero retention.

### Project-level retention

The installed AWS CLI is `2.38.0`. Its Bedrock command model does not include `list-projects`, although current AWS CLI documentation describes that read-only operation in newer CLI releases. The attempted command failed locally with `invalid choice` before a service response. No project identifier, project name, ARN, account ID, or project configuration was retrieved. *(2026-12-30: the Task 7.4 G1 project read must use the isolated official CLI 2.44.10, never this 2.38.0 installation.)*

No project is selected for the MVP yet because no application or preview resource exists. After preview exists, evidence must identify whether the Bedrock call uses the default project or a named project and then read that project's `dataRetention.mode` through the current supported SDK/CLI. No dependency upgrade is permitted in this preflight.

### Model allowed modes

AWS documents that each model exposes `data_retention.allowed_modes` through the Bedrock Mantle model interface. AWS also states that the Bedrock control plane does not expose this per-model signal. This preflight did not use a Mantle API key, expose credentials, or call that endpoint.

The selected Nova 2 Lite model card and active inference profile do not establish `allowed_modes`. *(2026-12-30: no such signal exists for Nova 2 Lite on `bedrock-runtime`, so this is not what keeps U-2 open; see "Task and assumption status" below.)*

### Model invocation logging

Read-only logging queries returned no logging configuration and no enabled delivery flags:

```text
loggingConfig exists: false
text/image/embedding/video delivery flags: null
```

This establishes that no account-level Bedrock model invocation logging configuration was returned for `eu-west-1` at the review time. It does not replace the release-time canary search and configuration recheck.

## Required evidence after preview exists

> **Superseded (2026-12-30):** step 3 below, retrieving Nova 2 Lite `allowed_modes`, is not possible. Nova 2 Lite supports `bedrock-runtime` only, not `bedrock-mantle`, and the `bedrock-runtime` control plane exposes no per-model retention signal. U-2 now closes on the cumulative evidence in design section 8.4, and U-3 on the G0 evidence. See `docs/evidence/inference/task-7-4-live-validation-plan.md`. The 2026-12-29 observations above are unchanged.

To close U-2:

1. identify the exact runtime project scope used by the preview;
2. read its project retention mode without changing it;
3. ~~retrieve Nova 2 Lite's authoritative `allowed_modes` through the currently supported AWS interface;~~ (superseded: not possible, see the note above);
4. establish the effective mode from project → account → model default;
5. verify that the model is available under `none` only after explicit approval for any required configuration change or paid invocation;
6. recheck that model invocation logging remains absent/disabled.

To close U-3:

1. obtain authoritative AWS documentation or AWS Support confirmation explaining how a source-Region Bedrock Runtime retention setting applies when an `eu.*` profile routes to each destination Region;
2. name every destination from `bedrock-profile.md` in that evidence;
3. confirm where any abuse-detection retention would occur and how the configured mode governs it;
4. do not infer cross-Region behavior from a successful call alone.

Opening an AWS Support case requires separate Product Owner approval and was skipped. *(Historical, 2026-12-29. Submitted later, on 2026-12-30, after explicit approval; awaiting response, see `docs/evidence/inference/aws-support-case-submission.md`.)*

## Claim boundary

The MVP application claim remains:

> The application does not persist prompts or responses.

That claim is enforced by the application/database/logging design and AT-7. It is distinct from provider handling.

Until U-2 and U-3 are closed, the project must not claim:

- provider-level zero retention;
- exception-free non-retention;
- that `inherit` is equivalent to `none`;
- that an active profile proves retention compatibility;
- that EU routing independently proves retention behavior.

The receipt remains a signed application declaration, not hardware attestation or independent proof of AWS configuration.

## Task and assumption status

- **Task 1.2:** complete as an evidence-planning task. Current account configuration, unavailable project/model signals, and post-preview evidence are documented.
- **U-2:** open (status updated 2026-12-30). What is missing is the G1 proof of effective `none` (default project `default` / `active` / `inherit` and account mode exactly `none` in `eu-west-1`) and the future successful invocation under that mode (G5). The cumulative evidence is defined in design section 8.4.
- **U-3:** open. It closes only when Task 7.4 gate G0 passes on substance: authoritative evidence that effective `none` governs all processing in all six profile Regions (the source Region included), with no retention beyond the documented CSAM exception.
- **Current plan:** `docs/evidence/inference/task-7-4-live-validation-plan.md`.

## AWS commands executed

All successful operations were read-only and queried only non-secret fields.

```text
aws bedrock get-account-data-retention --region eu-west-1 --query '{mode:mode,updatedAt:updatedAt}' --output json
aws bedrock get-model-invocation-logging-configuration --region eu-west-1 --query '{textDataDeliveryEnabled:loggingConfig.textDataDeliveryEnabled,imageDataDeliveryEnabled:loggingConfig.imageDataDeliveryEnabled,embeddingDataDeliveryEnabled:loggingConfig.embeddingDataDeliveryEnabled,videoDataDeliveryEnabled:loggingConfig.videoDataDeliveryEnabled}' --output json
aws bedrock get-model-invocation-logging-configuration --region eu-west-1 --query 'loggingConfig != `null`' --output text
```

The following intended read-only command was attempted but the installed CLI rejected the operation name locally; no service-side read occurred:

```text
aws bedrock list-projects --region eu-west-1 --status-filter active --max-items 100 --query '{activeProjectCount:length(projectSummaries),retentionModes:projectSummaries[].dataRetention.mode}' --output json
```

## Sources

- [Bedrock data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html)
- [GetAccountDataRetention API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_GetAccountDataRetention.html)
- [Bedrock abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html)
- [Geographic cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html)
- [Nova 2 Lite model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html)

External AWS documentation is paraphrased; source links are provided above.