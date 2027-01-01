# Receipt signing and persistence failure, and full-path latency (Task 8.3)

**Task 8.3 live acceptance passes.**

- **Date:** 2026-12-31.
- **AT-6 passes:** a KMS failure after a successful model response released no answer and stored no receipt.
- **U-7 is resolved for the measured workload**, under the Product Owner's criteria (section 5).
- **The Task 8.2 chain-order fix is validated live:** one user's chain reached sequence 21. Defect record: [`receipt-chain-order-defect.md`](receipt-chain-order-defect.md).
- **Production** is untouched.
- **Sanitization:** this document contains no ARN, key UUID, account ID, principal, email, user or owner ID, receipt ID, request ID, cookie, token, prompt, answer, receipt, signature or raw event.

## 1. Local failure injection

The first Task 8.3 bullet (unexpected KMS metadata, database failure, exhausted chain conflicts) is covered by existing tests. Each test below exists at base commit `474a5d8035759fef35375624f7fb23d61f7201cf`, with exactly this name.

| Category | File | Test |
| --- | --- | --- |
| Unexpected KMS metadata | `tests/kms-receipt-signer.test.mjs` | "response: wrong or missing KeyId, algorithm or signature is invalid_response" |
| Unexpected KMS metadata | `tests/authenticated-receipt.test.mjs` | "ARN/fingerprint binding: a signature by a key other than the manifest's active key is never inserted" |
| Unexpected KMS metadata | `tests/authenticated-receipt.test.mjs` | "a malformed signer envelope is NO_RECEIPT with no insert" |
| Unexpected KMS metadata | `tests/infer-handler.test.mjs` | "a KMS failure is 503 NO_RECEIPT with no answer and no row" |
| Database failure | `tests/authenticated-receipt.test.mjs` | "read unavailable: persistence failure, no sign, no insert, no retry" |
| Database failure | `tests/authenticated-receipt.test.mjs` | "insert unavailable: persistence failure with no retry" |
| Database failure | `tests/infer-handler.test.mjs` | "a failing store is 503 RECEIPT_PERSISTENCE_FAILED" |
| Exhausted conflicts | `tests/authenticated-receipt.test.mjs` | "a conflict on all three attempts fails with no answer; exactly three attempts" |
| Exhausted conflicts | `tests/infer-handler.test.mjs` | "exhausted conflicts are 503 RECEIPT_PERSISTENCE_FAILED" |

The fault seams are constructor parameters: the injected store, signer factory, KMS client, connector and timers. They are not reachable from a request, a header, a query string or an environment variable, so **production has no fault-injection control**. The only routes are `/api/health` and `/api/infer`, and no diagnostic or fault route exists.

## 2. Deployed KMS-unavailable case (AT-6)

### Fault configuration

- **Fault deployment:** `wayta1fpcq`, a clean export of `94667a582636e4db99ee7474bf377b4c15d26045`; `SUCCEEDED`, 0 migrations applied, deployment count 22.
- **`SOVEREIGNTY_KMS_KEY_ARN`:** pointed to a syntactically valid key ARN in the same account and Region. One `DescribeKey` returned `NotFoundException`, proving the key does not exist. The ARN passes the route's `isApprovedKeyArn` shape check and differs from the real ARN.
- **`SOVEREIGNTY_APPLICATION_VERSION`:** held `94667a5…`.
- **Unchanged:** no code, route, IAM or key change. The real key was not disabled or modified.

### Result

- **Exactly one authenticated request:** 503 `NO_RECEIPT`.
  - The body was exactly `{error, request_id}`, and the request ID matched the `X-Application-Request-Id` header.
  - There was no `answer`, `receipt` or `persisted` field.
- **Database:** one RLS-scoped read (limit 2) for the synthetic user returned **0 rows**.
- **Order of events:** the route produces `NO_RECEIPT` only after a typed inference success, so the KMS failure followed a successful model response.

### CloudTrail correlation

One fixed window, from two minutes before to two minutes after the request. 40 polls of 2 lookups each (80 reads), every result page complete:
- exactly one runtime-role `Converse` event: direct model `openai.gpt-oss-20b-1:0`, `eu-west-1`, no profile;
- exactly one runtime-role `Sign` event carrying an `errorCode`;
- zero successful runtime-role `Sign` events.

**Limitation:** the `Sign` event could not be tied to the fake ARN, because the matcher found no key identifier in `requestParameters.keyId` or `resources`. The error code and the field details were not recorded. The IAM explicit deny on other keys may have refused the call before KMS; this is not confirmed. **The Product Owner accepted the fault behavior as functionally approved with this limitation.**

### Restoration

- The real ARN was set again through standard input.
- Deployment `ggszi78agy` from the same commit: `SUCCEEDED`, deployment count 23, ended 2026-12-31T19:19:25.880Z. All readbacks passed, including the KMS and manifest binding.
- `wayta1fpcq` is permanently retired.

## 3. First latency run and defect discovery

- **Where and when:** on `ggszi78agy`, 2026-12-31 20:25:52.104Z–20:26:02.279Z.
- **Results:**
  - requests 1–10 returned 200;
  - request 11 returned 503 `RECEIPT_PERSISTENCE_FAILED`;
  - one RLS read showed 10 rows and none for request 11.
- **Latency, not used for U-7:**
  - cold candidate 1,637 ms, sent 66.4 minutes after the deployment ended, so probably not a cold start;
  - nine warm samples from 643 to 829 ms.
- **Incidental live evidence:** request 11 shows that a failure after signing releases no answer and stores no row.
- **Cause:** the chain-order defect, [`receipt-chain-order-defect.md`](receipt-chain-order-defect.md).

## 4. Fix deployment and latency rerun

### Deployment

- **Merge:** PR #43 squash-merged as `474a5d8035759fef35375624f7fb23d61f7201cf`.
- **Version:** `SOVEREIGNTY_APPLICATION_VERSION` set to that commit.
- **Deployment:** `5d3hxlyexp`, a clean export of that commit.
  - `SUCCEEDED`; Build, Migration and Deploy `SUCCEEDED`.
  - 0 migrations applied; deployment count 24.
  - Ended 2026-12-31T22:27:54.746Z.
- **Session:** created before the deployment, and it survived it.

### Request 1 and safe checks

- **Request 1 (first-after-deploy / cold candidate):** 3,002 ms, sent 0.4 minutes after the deployment ended.
- **Safe checks after request 1, without cookies:**
  - `GET /api/health`: 200 with `{"status":"ok"}`;
  - `GET /api/infer`: 405 with `Allow: POST`;
  - empty `POST /api/infer`: 400 `INVALID_REQUEST`;
  - no-cookie `POST /api/infer`: 401 `INVALID_SESSION`.

### Twenty sequential warm requests

| Statistic | ms |
| --- | --- |
| Sorted samples | 539, 555, 560, 578, 578, 581, 590, 623, 627, 631, 632, 632, 643, 650, 654, 662, 760, 839, 861, 893 |
| min | 539 |
| p50 (10th value) | 631 |
| **p95 (19th value, nearest-rank)** | **861** |
| max | 893 |
| mean | 655 |

The list is rounded to whole milliseconds. The mean was computed from the unrounded values; the mean of the rounded list is 654.4.

### Responses and persistence

- 21 × 200, and every receipt validated:
  - strict schema v2, policy `eu-in-region-v1`, direct model, `in-region`, `eu-west-1`, profile null;
  - application version `474a5d8…`, chain scope `user`, the active manifest key;
  - payload hash, P-256 signature, and prompt and answer bindings;
  - no content in the signed payload.
- **Chain:** 1–21, continuous.
- **Database:** one RLS read returned exactly 21 matching rows.
- **Signed payloads:** 81 input and 36 output tokens per receipt; every answer 2 UTF-8 bytes.
- **The fix, live:** sequences 11–21 were stored and verified.

## 5. U-7 resolution

### Criteria

The Product Owner's criteria were:
1. every response is receipt-or-nothing;
2. every latency is below the documented 60-second hosting-compute invocation timeout (`docs/evidence/preflight/amplify-runtime.md`).

**Both are met:** 21 receipt-or-nothing successes, a 3,002 ms cold candidate, and warm p95 861 ms with max 893 ms.

### Scope and limits

- **What was timed:** client-observed round trips from the operator environment, including network and TLS. Server-side duration was not observed.
- **Cold measurement:** one first-after-deploy candidate instead of a cold p95, by Product Owner decision. The deployment's migration step and the sign-in touched the backend shortly before, so a cold database is not claimed. Other public traffic cannot be excluded.
- **Workload:** one user, one fixed prompt, 36 output tokens. Long outputs up to 512 tokens were not measured. Requests were sequential only; this was no load test.

### Timeout budget (from the code; no code changed)

| Bound | Value | Source |
| --- | --- | --- |
| Bedrock abort | 45 s, 1 attempt | `BEDROCK_SETTINGS.timeoutMs` |
| KMS Sign abort | 5 s, 1 attempt | `KMS_SIGNING_SETTINGS.timeoutMs` |
| Receipt store, per operation | connection 5 s + query 4 s (statement 3 s) | `RECEIPT_DB_SETTINGS` |
| Admission, one operation | connection 5 s + query 4 s (statement 3 s) | `ADMISSION_DB_SETTINGS` |
| Receipt attempts | 3 | `MAX_RECEIPT_ATTEMPTS` |
| Auth session lookup (`getUser()`) | no application-configured bound | `lib/auth/server.ts` |
| db-js credential lookup (`pgConfig()`) and `client.end()` | no application-configured bound | `lib/server/receipt-store.mjs`, `lib/server/usage-admission.mjs` |

One receipt attempt is a read (9 s) plus a KMS Sign (5 s) plus an insert (9 s): 23 s.

| Worst case | Sum |
| --- | --- |
| admission 9 s + Bedrock 45 s + one receipt attempt 23 s | **77 s** |
| admission 9 s + Bedrock 45 s + three receipt attempts 69 s | **123 s** |

Both exceed 60 seconds, before adding the unbounded Auth and credential lookups.

**Residual risk, not a U-7 blocker:** if the platform ends an invocation, no answer is released, because the response is built only after the insert is confirmed. A committed receipt may then exist without a delivered response. The chain stays consistent, because the next request reads that receipt as its predecessor.

## 6. Deployment hygiene

- **Active deployment:** `5d3hxlyexp`, source and application version `474a5d8035759fef35375624f7fb23d61f7201cf`.
- **Restoring:** only by a clean-export deploy of that commit or a later reviewed one, with `SOVEREIGNTY_APPLICATION_VERSION` set to the same commit.
- **Never promote or restore:**
  - `t6plmizzol` and `ggszi78agy` (chain-order defect);
  - `wayta1fpcq` (fault configuration);
  - `wlya0zeqf5` (retired harness).

## 7. Permanent artefacts and activity

- **Receipts:** 31 new, content-free, append-only receipts under two deleted synthetic owners: 0 from the fault run, 10 from the defect run and 21 from the rerun. No global row count is claimed.
- **Inferred, not observed:** 33 Bedrock calls and 33 admission increments (1 + 11 + 21). KMS Sign was not counted, except the one failed fault attempt seen in CloudTrail.
- **Reads:**
  - CloudTrail was read only in the fault phase;
  - no log, Support or production activity;
  - the latency runs made no KMS read;
  - in the fault run, the ARNs went only through standard input and the AWS SDK.
- **Cleanup:** every synthetic user was signed out and deleted, and credentials, cookies and content ended with each process.
