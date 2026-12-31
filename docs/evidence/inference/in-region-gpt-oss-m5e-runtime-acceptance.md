# Task 7.M M5-E: runtime acceptance of the direct In-Region gpt-oss path

## How to read this record

Each statement is one of these kinds:

| Kind | Meaning |
| --- | --- |
| **Observed** | a value read from AWS or GitHub, or measured, during the run |
| **Derived** | a boolean computed in memory from observed values (for example a hash match) |
| **Limitation** | an operational boundary of the method, stated so the evidence is not over-read |
| **Historical** | a fact from an earlier gate, cited for context |
| **Omitted** | a value deliberately not recorded (exact request IDs, the token, the expiry timestamp, account identifiers, principals, ARNs with an account component, raw policies, raw CloudTrail events, the prompt's answer, reasoning) |

## Status

- **Date:** 2026-12-31.
- **Gates:**
  - **M5-E3 passed, M5-E4 passed and M5-E5 passed.** Cleanup completed.
  - **M5-E passes, so M5 passes.** Task 7.M is eligible to be marked complete in this evidence PR (M5-E6).
- **Preview after cleanup** (observed):
  - the active deployment is `dmi0py8xdf`, a clean export of approved `main`;
  - the harness deployment `wlya0zeqf5` is permanently retired;
  - no temporary diagnostic variable remains in the active preview configuration (the historical harness snapshot is covered under "Token handling: local and AWS").
- **Unchanged:** production remained untouched, and `/api/infer` remains absent.
- **Temporary harness PR:** PR #39 was closed unmerged; its source branch `test/gpt-oss-m5e-runtime-acceptance` remains as a historical record only.
- **Plan:** `docs/evidence/inference/in-region-gpt-oss-m5e-plan.md`, merged in PR #38.

## Reviewed source (M5-E1)

- **Approved `main` before execution:** `081f8e0fa2be753de0ec59b80b3177f783703f89`.
- **Temporary harness head:** `007828714f5bf7bfe4decbb2bf60ff25a766c432`, on PR #39, a draft marked `DO NOT MERGE`. It changed 11 files and is now closed unmerged.
- **Permanent code unchanged** (derived): the temporary branch left the permanent source and configuration byte-identical to `main`. That covers the Bedrock adapter, `lib/server`, `lib/inference`, `lib/schema`, `lib/http`, the packages, the Amplify and Next configuration, `infra/` and the migrations.
- **Local validation of the clean harness export** (observed):
  - 572/572 tests; format, typecheck and build passed;
  - lint had only the one pre-existing warning;
  - `npm audit` showed the same three pre-existing high findings (GHSA-q747-mqgr-4gh7);
  - browser benches 17/17, 17/17, 50/50;
  - the build listed `/api/diagnostics/gpt-oss-runtime`, and `/api/infer` was absent.
- **Not merged:** no harness source was merged to `main`, and none is reproduced here.

## M5-E2 read-only preflight

- **Runs:** it ran once as M5-E2, and again immediately before the first M5-E3 write. Both passed (observed and derived).

| Check | Result |
| --- | --- |
| Default project | `default` / `active` / `inherit` |
| Account and effective retention | `none` / `none` |
| Model invocation logging | no `loggingConfig` in `eu-west-1` |
| Model | `openai.gpt-oss-20b-1:0`, `ACTIVE`, TEXT → TEXT, direct on-demand |
| Permissions normalized hash | `5f286d712f10090992649d17763835c80f038956c483dc8167545720e9ef7ece` (match) |
| Trust normalized hash | `52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4` (match) |
| Preview | `FULL`, role `sovereignty-receipt-preview-execution` |
| Integrations | `sovereignty-receipt-bedrock-gpt-oss-preview` connected (direct model, `eu-west-1`, no profile); `sovereignty-receipt-bedrock-preview` retained and disconnected |
| Preview variables | `BEDROCK_MODEL_ID` and `BEDROCK_REGION` (PLAINTEXT / ALL, from the integration), `SOVEREIGNTY_GUEST_HMAC_KEY` (SENSITIVE / ALL); no values read |
| Active deployment before testing | `h9z04n79wy` (M5-D), 18 deployments |
| Backend and migrations | `READY`; 1 applied, 0 pending, no drift |
| Production | `SCOPED`, untouched |

**Migration checksum caveat** (limitation): the service reported only applied, pending and drift. The checksum `63438ed3e7c1cd12eadef3694fb84491f8312c541c044a65177ff1541adba83e` is the SHA-256 of the migration file in the byte-identical clean export, which equals the previously recorded checksum. The service did not return a checksum.

## M5-E3 harness deployment

- **Token and expiry** (derived): the token came from 32 random bytes, and its syntax passed. The expiry interval was 3,594 seconds, within the 50–60-minute rule and under the two-hour horizon.
  - Omitted: the token and the raw expiry.
  - **Handling:** the token and expiry were generated in one local process. No value was persisted locally or recorded here. The token was supplied through stdin to the sensitive preview variable and once in the accepted request header.
  - **Residual artefact:** AWS therefore held the token temporarily as a sensitive variable, and the historical harness deployment may retain its build-time snapshot. The expiry and permanent-retirement controls bound that residual artefact (see "AWS handling" below).
- **Variable writes:** exactly three, read back by name, type and scope only.
  - `SOVEREIGNTY_M5E_DIAGNOSTIC_TOKEN`: SENSITIVE / ALL;
  - `SOVEREIGNTY_M5E_DIAGNOSTIC_EXPIRES_AT`: PLAINTEXT / ALL;
  - `SOVEREIGNTY_M5E_DIAGNOSTIC_ENABLED`: PLAINTEXT / ALL, set last.
- **Harness deployment `wlya0zeqf5`** (observed):

  | Item | Value |
  | --- | --- |
  | Time | 2026-12-31 15:31:03Z – 15:31:50Z |
  | Source type | `SOURCE_CODE` |
  | Clean-export source | `007828714f5bf7bfe4decbb2bf60ff25a766c432` |
  | Build, Migration, Deploy | `SUCCEEDED` |
  | Migration step | 0 applied; the existing migration skipped |
  | Total deployments | 19 |

- **Provenance limitation:** the AWS deployment API gives no Git-native SHA attestation for a manual deploy. Provenance rests on the clean `git archive` export, checked byte-identical to the commit tree before upload.
- **Readback after the deploy:** retention, logging, model, IAM and trust hashes, `FULL` mode and role, integrations, the six variable names, deployment count, backend, migrations and production all passed.
- **Safe checks** (observed): non-invoking, no token sent.
  - the diagnostic route returned the harness's generic JSON 404 with `no-store`, for both `GET` and `POST`;
  - `/api/health` returned 200 with `{"status":"ok"}`;
  - `POST /api/infer` returned 404.
- **Model invocations before M5-E4:** zero.

## M5-E4 live acceptance

### The one invocation

- **Calls:** exactly one accepted HTTP request and exactly one Bedrock invocation. No retry, no accepted warm-up and no fallback.
- **Response** (observed): HTTP 200, with `no-store`, JSON and `nosniff`. The fixed schema check passed, including exact keys, valid IDs, timestamps and no leaked content.

| Metric | Value |
| --- | --- |
| Client round trip | 634 ms |
| Adapter-measured `durationMs` | 497 |
| Input / output tokens | 81 / 48 |
| Stop reason | `end_turn` |
| Content blocks | total 2, ordered kinds `reasoningContent`, `text`; reasoning 1, text 1 |

- **Real adapter path:**
  - the real permanent adapter `createBedrockInference` built the request;
  - its existing strict parser accepted the live response, which contained a `reasoningContent` block;
  - the reasoning was validated and discarded;
  - no answer or reasoning appeared in the diagnostic response.
- **Omitted:** the exact application and provider request IDs.

### CloudTrail correlation

- **Method:** Event History `lookup-events` in `eu-west-1`, for `Converse` only, over one fixed window from two minutes before to two minutes after the invocation start. Polls were 15 seconds apart, with at most 40 allowed. Everything was compared in memory.
- **Found on poll 2 of 40.**
- **`firstVisibleAfterMs`: 32,315.** This is an observed upper bound with 15-second polling resolution, not an exact delivery latency.

| Check (derived) | Result |
| --- | --- |
| Exact `requestID` match | true |
| `eventSource` `bedrock.amazonaws.com` | true |
| `eventName` `Converse` | true |
| `eventType` `AwsApiCall` | true |
| `managementEvent` | true |
| Direct model `openai.gpt-oss-20b-1:0` | true |
| No inference profile | true |
| Runtime role `sovereignty-receipt-preview-execution` | true |
| `awsRegion` | `eu-west-1` |
| `additionalEventData.inferenceRegion` | absent; accepted, because the plan required `eu-west-1` only if the field is present |
| Exactly one event with that request ID | true |
| Exactly one runtime-role, direct-model `Converse` event in the fixed window | true |
| Result page not truncated | true |

**Omitted:** request IDs, role ARN, account ID, principal, session name, access key, source IP, user agent, request parameters and the raw event.

### One-call boundary (limitation)

- **Code:** the code enforced one invocation per accepted request and at most one per server instance. Separate serverless instances were not coordinated.
- **Operational control:** deployment-wide exactly-one behavior rested on one fresh token, one non-retrying helper, no concurrent caller, no accepted warm-up and immediate cleanup.
- **Observed:** CloudTrail showed exactly one runtime-role, direct-model `Converse` event in the fixed window.
- This is evidence for this run, not a distributed-lock guarantee.

## M5-E5 cleanup

- **Token and nonce:** the active diagnostic variables were removed, and the local token and nonce references ended with the foreground process.
  - Mutable bytes were zeroed where possible; immutable language string copies ended with the process (limitation).
  - No secret was persisted locally or committed.
  - The historical deployment may retain its build-time variable snapshot, but its route is permanently inert after the absolute expiry, and the deployment is permanently retired.
- **Variables:** exactly three diagnostic-variable unsets. The configured preview variables returned to the original three names, types and scopes.
- **Restoration deployment `dmi0py8xdf`** (observed):

  | Item | Value |
  | --- | --- |
  | Time | 2026-12-31 15:33:04Z – 15:33:53Z |
  | Clean-export source | `081f8e0fa2be753de0ec59b80b3177f783703f89` (approved `main`) |
  | Build, Migration, Deploy | `SUCCEEDED` |
  | Migration step | 0 applied; the existing migration skipped |
  | Total deployments | 20 |

- **HTTP checks after restoration** (observed):
  - the diagnostic route returned 404 for `GET` and for `POST` without a token. This is the normal Next.js 404, because the route no longer exists; its cache header is not claimed to be `no-store`;
  - `/api/health` returned 200 with `{"status":"ok"}`;
  - `/api/infer` returned 404.
- **Readback** (derived): IAM and trust hashes, integrations, retention, logging, backend and migrations were unchanged, and production remained untouched.

**`wlya0zeqf5` is permanently retired.** It must never be promoted, restored or used as a rollback target. Its variables are gone from the active preview configuration, and its absolute expiry was about one hour after generation.

### Token handling: local and AWS

**Local handling:**
- the token was generated and held locally in one foreground process;
- it was not written to local disk, repository files, shell history, command arguments, process environment, status output, chat or evidence;
- it was supplied to the variable CLI through stdin, and once in the accepted request header;
- local mutable token bytes were zeroed where possible; immutable language string copies ended with the process.

**AWS handling:**
- AWS necessarily stored the token temporarily as the sensitive preview variable `SOVEREIGNTY_M5E_DIAGNOSTIC_TOKEN`;
- the active preview variable was removed during M5-E5, and the active preview configuration contains no M5-E diagnostic variable;
- the platform may retain the build-time variable snapshot in the historical harness deployment `wlya0zeqf5`, which cannot be deleted through the reviewed interface;
- that deployment is permanently retired. Its absolute-expiry gate makes the route permanently inert after the configured expiry, even if the historical deployment were mistakenly reactivated;
- this record does not claim that AWS erased every historical copy. No token value is recorded in the evidence.

## Activity and privacy

- **Writes:**
  - three temporary variable sets and three unsets;
  - one harness deployment and one restoration deployment.
- **Calls:** one accepted request, one Bedrock invocation and two CloudTrail polls.
- **Read-only calls in the combined run:** 12 Bedrock, 6 IAM, 39 Amplify Gen 3 and 2 CloudTrail.
- **Not done:**
  - no build or runtime logs were read, and no AWS Support case was read;
  - no IAM, integration, retention, project, logging, KMS, database, migration or production change.
- **Data:**
  - no raw output or secret was persisted locally, in the repository or in the public evidence. AWS temporarily stored the sensitive variable, and the historical-deployment snapshot limitation is disclosed above;
  - the clean exports and the code-only helpers were removed;
  - the repository was clean after execution.

## Resulting status

- **Gates:** M5-E passed, M5 passed, and Task 7.M is complete.
- **Assumptions closed:**
  - **U-2:** closed for the application runtime path. The cumulative evidence is design section 8.4 (a)–(g): M3 for the direct path, plus this preview runtime call under effective `none` with logging absent.
  - **U-5:** closed for runtime request-ID correlation.
- **Superseded:**
  - **U-3:** superseded / not applicable, because the deployed architecture is direct In-Region.
  - **G0:** superseded / not applicable, because no Nova cross-Region path is deployed.
  - The historical AWS Support case remains unread and is not a dependency.
- **Tasks still open:**
  - **Task 7.4:** open; its Nova-specific plan is historical.
  - **Task 8.1:** stays complete for the KMS-signer scope.
  - **Task 8.2:** open, and now the immediate next implementation task.
  - **Task 8.3 and U-7:** open.
- **Production:** still blocked. The Better Auth advisory remains a production blocker.
