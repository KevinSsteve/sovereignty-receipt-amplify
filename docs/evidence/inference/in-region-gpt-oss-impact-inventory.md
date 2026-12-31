# gpt-oss-20b In-Region migration: impact inventory

- **Date:** 2026-12-31. Companion to `docs/evidence/inference/in-region-gpt-oss-20b-migration-plan.md`.
- **Status:** inventory only. None of the listed files is changed by the plan PR except `.kiro/specs/sovereignty-receipt-mvp/tasks.md` (one new open task, 7.M).
- **Classes:** runtime code, signed schema, IAM/template, test/guard, evidence (historical), active Spec, UI/README, database/migration, no change required.

## Inventory (on `main` at `0e049c4`)

Search terms:
- model and profile IDs: `eu.amazon.nova-2-lite-v1:0`, `amazon.nova-2-lite-v1:0`, `nova`;
- field names: `profileId`, `profile_id`, `destinationRegions`, `foundationModelId`, `requestedGeography`, `requested_geography`, `inferenceRegion`;
- IAM and routing: `bedrock:InferenceProfileArn`, `inference-profile`, `cross-Region`;
- Spec items: AT-4, U-1, U-2, U-3, U-5.

The search was case-insensitive and excluded `package-lock.json`. No file in `migrations/` matches.

| File | Terms (count) | Class | Change in the migration |
| --- | --- | --- | --- |
| `lib/inference/policy.mjs` | profile and model IDs, `profileId` 9, `foundationModelId` 4, `destinationRegions` 3, `requestedGeography` 3 | runtime code | Replace the profile policy with an In-Region policy: model ID, Region, no profile, no destinations. `isApprovedIntegrationConfig` compares the model ID instead of the profile ID |
| `lib/inference/pipeline.mjs` | `profileId` 3 | runtime code | `InferenceInput` field `profileId` → `modelId` |
| `lib/server/bedrock-inference.mjs` | profile ID, `profileId` 6 | runtime code | `modelId: "openai.gpt-oss-20b-1:0"`. The parser must handle reasoning blocks (D4) |
| `lib/server/pre-invocation.ts` | `profileId` 1 | runtime code | Type rename |
| `lib/schema/inference-request.mjs` | `profileid` 1 (override denylist) | runtime code | **No change required.** The client override denylist keeps refusing `profileId` |
| `lib/schema/receipt.mjs` | `profile_id` 5, `requested_geography` 3 | signed schema | Add v2 next to v1 (section 3). v1 validation stays unchanged |
| `lib/security/execution-role-policy.mjs` | `profile_id` 8, `InferenceProfileArn` 2 | IAM/template | New In-Region policy generator and checks (section 4) |
| `infra/iam/execution-role-policy.template.json` | `InferenceProfileArn` 2 | IAM/template | Replace the profile and destination statements (section 4) |
| `infra/iam/bedrock-profile.json` | profile and model IDs, `profile_id` | IAM/template (pinned source data) | Keep as a historical observation. Add a new pinned In-Region model record after a future read-only check |
| `README.md` | profile ID 1 | UI/README | Update the model and routing text, retention claim and CDN/TLS boundary |
| `.kiro/specs/sovereignty-receipt-mvp/requirements.md` | Nova, `cross-Region`, `InferenceProfileArn`, `inferenceRegion`, AT-4, U-2, U-3 | active Spec | R4, R5, R6.4, R14 and AT-4 need semantic changes (section 5). **Not changed here** |
| `.kiro/specs/sovereignty-receipt-mvp/design.md` | Nova, `cross-Region`, `inferenceRegion`, `profile_id`, AT-4, U-1, U-2, U-3, U-5 | active Spec | Design sections 6.1 (payload), 8.x (IAM, retention) and the U table. **Not changed here** |
| `.kiro/specs/sovereignty-receipt-mvp/tasks.md` | profile ID, Nova, `inferenceRegion`, AT-4, U-1, U-2, U-3, U-5 | active Spec | Tasks 1.1, 1.2, 6.x, 7.1, 7.4 and 8.x need rewording, and new migration tasks. **Not changed here** |
| `docs/evidence/inference/task-7-4-live-validation-plan.md` | Nova, `cross-Region`, `inferenceRegion` 8, U-2, U-3, U-5 | active plan | Stays in force for the current Nova architecture. After M5, G0 and the destination checks in G2, G3 and G6 lose their subject; G1 and the logging check carry over to M2/M3 |
| `docs/evidence/inference/aws-support-question-cross-region-retention.md`, `aws-support-case-submission.md` | `cross-Region`, U-3 | active status | Unchanged until M4 and M5 are complete (plan D2); then marked superseded / not applicable. The case is not read, polled or closed |
| `docs/evidence/preflight/bedrock-profile.md`, `bedrock-retention-plan.md`, `amplify-runtime.md` | Nova, profile, U-1, U-2, U-3 | evidence (historical) | No change; it stays a dated record. A new preflight for gpt-oss-20b is needed |
| `docs/evidence/security/execution-role-policy-design.md`, `preview-runtime-policy.md`, `preview-kms-key-and-vector.md` | profile, `InferenceProfileArn`, AT-4 | evidence (historical) | No change. The preview runtime policy currently allows only the Nova profile and its destinations, so it must be replaced before any gpt-oss-20b call |
| `docs/evidence/inference/bedrock-adapter-local.md`, `pre-invocation-pipeline.md`, `docs/evidence/preview/deployment.md`, `docs/evidence/crypto/strict-schema-design.md` | profile, U-2, U-3, U-5 | evidence (historical) | No change |
| `tests/vectors/kms/preview-kms-vector-v1.json`, `preview-kms-vector-payload.template.json` | `profile_id` 7, `requested_geography` 7 | signed fixture (v1) | **Never changed.** The real KMS vector stays a v1 compatibility fixture |
| `tests/vectors/p256/local-receipts-v1.json`, `generate-local-vectors.mjs` | `profile_id`, `requested_geography` | signed fixture (v1) | Keep v1. Add v2 local vectors |
| `tests/browser/crypto-browser.mjs` | `profile_id`, `requested_geography` | test/guard | Add v2 cases. v1 cases stay |
| `tests/receipt-schema.test.mjs`, `jcs-content-hashing.test.mjs`, `kms-receipt-signer.test.mjs`, `kms-key-policy.test.mjs` | `profile_id`, `requested_geography` | test/guard | Add v2 cases. v1 cases stay |
| `tests/bedrock-inference.test.mjs`, `bedrock-inference-guards.test.mjs`, `pre-invocation-guards.test.mjs`, `pre-invocation-pipeline.test.mjs` | profile and model IDs, `profileId`, `destinationRegions`, `foundationModelId` | test/guard | Rewrite for the In-Region model and add guards that no `eu.`/`global.` profile remains |
| `tests/execution-role-policy.test.mjs` | profile, model, `InferenceProfileArn`, `profile_id` | test/guard | Rewrite for the In-Region IAM shape |
| `tests/inference-request.test.mjs` | `profileId`, `profile_id` (override cases) | test/guard | **No change required.** Overrides stay refused |
| `tests/usage-admission.test.mjs` | profile ID 1 | test/guard | Fixture value only; update with the policy |
| `tests/auth.test.mjs` | `u-1` 6 | no change required | False match: the synthetic user ID `"u-1"` |
| `migrations/*.sql` | none | database/migration | **No change required.** `canonical_payload` is `text`, and no column holds a profile, model or Region |

**Impact on PR #29 (not on `main`, not modified):** these files on `build/authenticated-receipt-persistence` hard-code the Nova profile and model through `RECEIPT_PAYLOAD_CONSTANTS` and its tests:
- `lib/server/authenticated-receipt-payload.mjs` (4 matches);
- `tests/authenticated-receipt-payload.test.mjs` (3 matches).

They change with schema v2 in the dedicated M4 PR, after PR #29 is reviewed and, if approved, merged (plan D8). The store SQL, the orchestration, the retry bound and the signing path do not depend on the model.
