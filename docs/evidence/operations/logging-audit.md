# Task 11.2: bounded logs and an audit of every logging path

**Date:** 2027-01-01 (UTC). **Result: Task 11.2 passes.** Every log group of the app has a bounded retention, and no logging path carries prompt or answer content. Production runtime log retention (P-9) follows after Task 14.4, once that log group exists.

## E1: retention set (CloudWatch, one write each)

| Log group (`/aws/amplifygen3/sovereignty-receipt/…`) | Before | After |
| --- | --- | --- |
| `preview/runtime-logs.local` | never expires | **7 days** |
| `build` | never expires | **30 days** |

`logs put-retention-policy` returned exit 0 for both. The `build` group also holds production builds. 30 days keeps the first production deployment's build log through the submission.

## E2: readback

| Log group | Retention | Stored bytes |
| --- | --- | --- |
| `build` | 30 days | 90,449 |
| `preview/database-logs` | 7 days | 7,986 |
| `preview/runtime-logs.local` | 7 days | 33,238 |
| `production/access-logs` | 7 days | 0 |
| `production/database-logs` | 7 days | 0 |

Every group has a retention. `logs-config` is unchanged:
- **preview:** access logs not configured, firewall logs not configured, database logs to CloudWatch Logs enabled, no S3;
- **production:** access logs to CloudWatch Logs enabled at 5 % sampling, S3 disabled; firewall logs not configured; database logs to CloudWatch Logs enabled, no S3.

The production runtime log group does not exist yet. P-9 bounds it after Task 14.4.

## Audit of logging paths

| Path | What it can contain | Content class | Where, and retention |
| --- | --- | --- | --- |
| Application logger `lib/server/structured-log.mjs`, `/api/infer` | One line per request, with only the allowlisted fields: `event`, `requestId` (random UUID), `route`, `result` (fixed code), `durationMs`, `inputTokens`, `outputTokens`, `policyId`, `receiptId` (UUID), `dependency` (fixed category). The input is never enumerated, and values are checked per field | Metadata; no prompt, answer, user ID, email, IP, cookie or token | Runtime log, 7 days (preview) |
| Application logger, `/api/health` | At most one line per failed probe: `event: health.check`, `route`, `result: SERVICE_UNAVAILABLE`, `dependency: database`. Nothing on success | Metadata | Runtime log, 7 days |
| Other `console` use in `app/` and `lib/` | None. The logger's default sink (`console.info` of the sanitized line) is the only use, and a guard pins that | — | — |
| Temporary harness marker (PR #56, never merged) | One line with a marker and result counts | Counts only | Runtime log, 7 days. The harness deployment is retired |
| Next.js server error output | An uncaught server error prints its error and stack. The routes catch their dependency failures and return fixed codes, and the error objects carry no request body | Possible stack traces; no request content | Runtime log, 7 days |
| Amplify runtime log | The two lines above, plus platform start and stop lines | Metadata | 7 days (preview); production after 14.4 (P-9) |
| Amplify access log | One JSON line per sampled request, for web requests (pages, assets, `/api/*`) and backend calls (`/auth`, `/rest`). Every line has `client_ip`, `user_agent`, `referer`, `method`, `path`, `query_string`, `host`, `status_code`, `request_bytes`, `response_bytes` and timings. Web lines add `client_country` and the edge and cache fields. Backend lines add `auth_method`, `auth_role`, `auth_result`, `auth_event`, `auth_user_id`, `auth_email_outcome` and `rows_returned`. There is no request or response body ([source](https://docs.aws.amazon.com/amplify/latest/userguide/using-access-logs.html)) | Personal metadata (IP address, user agent, referer, country, and on backend lines the user ID, the auth event and the email outcome); no prompt or answer | Off in preview. Production: 5 % sampling, 7 days (the AWS default and design 9.2) |
| Amplify database log | Errors with their statement; statements and lock waits of 1 second or longer; schema changes; migrations. Lines carry `user_name`, `application_name` and `session_id` ([source](https://docs.aws.amazon.com/amplify/latest/userguide/monitoring-database-logs.html)). The application's statements are fixed and parameterized, and content never enters SQL. Whether bind values appear on a failed or slow statement depends on platform PostgreSQL settings that the app cannot read. If they do, they can include the receipt row values (owner ID, the canonical payload with salted hashes, the signature) or the guest HMAC pseudonym, never prompt or answer text | Metadata, possibly a user ID or a guest pseudonym; no prompt or answer | 7 days in both environments |
| Amplify build log | Install and build output of the clean export | Code and dependency output only | 30 days |
| Amplify firewall (WAF) log | Not configured | — | Off |
| S3 log delivery | Not configured for access, firewall or database logs | — | Off |
| CloudTrail | CloudTrail records Bedrock Runtime `Converse` calls and KMS `Sign` calls as management events, by default. They are visible in Event history for 90 days and in any trail the account has. The AWS example Bedrock event shows only `modelId` in `requestParameters`; the `Sign` event carries the key, the algorithm and the message type ([source](https://docs.aws.amazon.com/bedrock/latest/userguide/logging-using-cloudtrail.html)). The Task 11.3 canary search verifies that no prompt or answer text appears. Read in Task 11.3 ([`at7-canary-preview.md`](../privacy/at7-canary-preview.md)): the `Converse` event's `requestParameters` has `inferenceConfig` and `modelId`, and its `additionalEventData` has `inputTokens` and `outputTokens`; the `Sign` event's `requestParameters` has `keyId`, `messageType` and `signingAlgorithm`. No canary appeared. | No prompt or answer | Account default |
| Bedrock model-invocation logging | Absent: there is no `loggingConfig` in `eu-west-1`; project `default`/`active`/`inherit`, account mode `none` (B4) | — | None |
| Monitor workflow (GitHub Actions) | One line per target: URL and `pass` or `fail` with the attempt number | Public URL and result | GitHub's run-log retention |

**Personal metadata in AWS-managed logs.** The access log, and possibly the database log, hold personal metadata (IP address, user agent, user ID, guest pseudonym), never prompt or answer text. The README privacy section (Task 13.1) discloses this with the sampling and the retention.

**Content-bearing query strings:** none.
- `/api/infer` takes its prompt only in the `POST` body.
- `/` and `/verify` send nothing in a URL. The guards and the live checks found no content in any request path.
- `/signin` uses only the fixed `notice` keys (for example `signin-failed`), never an email or password.
- So the production access log (5 %) cannot record prompt or answer content.

## Framework and dependency defaults

- **Next.js telemetry (observation).** `next build` prints "Next.js now collects completely anonymous telemetry regarding usage". `NEXT_TELEMETRY_DISABLED` is not set, locally or in the Amplify build (`deploy.build` is `npx @aws-amplifygen3/adapter-nextjs`). Next.js documents the telemetry as anonymous build and usage data (framework version, feature flags), without application content or environment values.
  - **Recommendation:** set `NEXT_TELEMETRY_DISABLED=1` in the build, either as a non-sensitive build-scoped variable or in `deploy.build`, under its own approval.
  - Nothing was changed in this round.
- **Amplify CLI telemetry:** every CLI call in the gates ran with `AWS_AMPLIFY_TELEMETRY=0`.
- **AWS SDK clients:** one attempt and no logger configured, so the SDK writes nothing to the runtime log.
- **`pg` and db-js:** no logging configured.
- **Better Auth** runs in the Amplify backend, outside this application's logs.
