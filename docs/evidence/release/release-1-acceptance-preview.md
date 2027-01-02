# Task 12.2: AT-1 to AT-8 in preview (Release 1)

**Date:** 2027-01-02 (UTC, 09:51 to 10:18). **Environment:** preview. **Source:** M59 `d013e3d741f2f0bcb8794f0ac06667e486ad8569` (the merge of PR #59), deployed as the restored deployment **`4sttotgns0`**. **Result: every row passes.**

Separate synthetic `@example.com` users (A, B and C) were created, used and deleted in the same process. Prompts were non-sensitive synthetic text. RLS was tested only through the Data API with the users' own tokens, or with no user token. Operator counts of `public.receipts` (read-only transactions through `db query`) are supplementary.

No account ID, ARN, key UUID, secret, email address, user ID, token, cookie, IP address, answer text or log event is recorded here.

## Acceptance table

| AT | Date | Environment | Command or action | Expected | Actual | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| AT-1 | 2027-01-02 09:51Z | preview, `7g1a6h62p6` (R3) | `/verify` on desktop with A's receipt and its exact prompt and answer, then four variants | Baseline verifies, with both bindings matching and chain "first". (a) A changed signed value fails. (b) An altered DER signature fails. (c) One changed word in the prompt gives a prompt-binding mismatch with a valid signature. (d) Whitespace-only and key-order-only changes still verify | Baseline "Signature verified", both bindings "Matches the signed hash", chain "First receipt of its chain". (a) and (b) "This receipt does not verify". (c) "Signature verified", prompt "Does not match the signed hash", answer matches. (d) both "Signature verified". 0 requests after the page loaded. **Pass** | C1 below |
| AT-2 | 2027-01-02 09:51Z | preview | Data API `GET /rest/receipts` with B's token for A's receipt ID; with B's token and no filter; with A's token | 0, 0 and exactly 1 row | 200 with 0 rows; 200 with 0 rows; 200 with 1 row, with the matching receipt ID. **Pass** | C1 below |
| AT-3 | 2027-01-02 09:51Z | preview | Data API `POST /rest/receipts` with a deliberately invalid synthetic row: publishable key only, then with B's token | Both denied; no row | Publishable key only: **401 `42501`**. B's token: **403 `42501`**. A's read still 1 row. Operator count N_start + 1 = 41, from A's own receipt. **Pass** | C1 below |
| AT-4 | 2027-01-02 09:51Z (application half); 2027-01-01 (IAM half) | preview | As A: `POST /api/infer` with a valid prompt plus a `model` override, then plus a `region` override | 403 `POLICY_DENIED`, no admission and no inference | Both **403 `POLICY_DENIED`**, no `answer` key (request IDs `8b06855d-7c02-4c2d-9d1a-0695dc0e86ba`, `28944953-82c1-4685-b1d4-a3755a511700`). Operator count unchanged. IAM half passed on 2027-01-01. **Pass** | C1 below; [`at4-gpt-oss-runtime-policy-live.md`](../security/at4-gpt-oss-runtime-policy-live.md) |
| AT-5 | 2027-01-02 10:00:57Z to 10:01:01Z | preview, `4sttotgns0` | Guest prompts through `/`, one at a time, from one egress address (unchanged before and after; compared in memory) | The first 429 right after the fifth admitted guest request of the hour, and one more 429 | Requests 1 to 5: 200. Request 6: **429 `RATE_LIMITED`** (`c377053e-567d-4447-b2e5-ffabeba6651b`). Request 7: **429 `RATE_LIMITED`** (`247e67c7-971a-4922-bfee-da0704d37d80`). There were 0 earlier guest requests in that UTC hour. **Pass** | C3 below |
| AT-6 | 2027-01-02 09:52Z to 09:55Z | preview, fault `xe79rdtjss`, then restored `4sttotgns0` | `SOVEREIGNTY_KMS_KEY_ARN` set to the production key, which the preview role cannot use; deploy M59; C and a guest each send a prompt; restore the preview key; deploy M59 again; C sends a prompt | Fault: 503 `NO_RECEIPT` with a request ID, no answer, no row. Restored: 200, persisted, sequence 1, verifies | Fault: C **503 `NO_RECEIPT`** (`86a34f4e-70d5-4cc4-b6a7-c3674d746345`); guest **503 `NO_RECEIPT`** (`d88f42ff-e235-4639-8a73-ddbc447ec35a`); no `answer` in either body; C's Data API read 0 rows; count unchanged (41). CloudTrail: 2 `Sign` events with `AccessDenied`, both naming the production key. Runtime log: 2 `NO_RECEIPT` lines with dependency `kms`. Restored: **200**, persisted, sequence 1, receipt `7f1af78b-0996-404a-b4ca-402bb2a7c077` (version M59, preview key) verifies; C's read 1 row; count 42. **Pass** | C2 and C4 below |
| AT-7 | 2027-01-02 | preview | The Task 11.3 canary test | No canary in any store | Passed | [`at7-canary-preview.md`](../privacy/at7-canary-preview.md) |
| AT-8 | 2027-01-02 09:51Z | preview | A fresh anonymous 390×844 mobile context: `/verify` with A's receipt, and with the committed KMS vector `tests/vectors/kms/preview-kms-vector-v1.json` | Both verify; the full claim limitation is visible | Both "Signature verified". All five claim-limitation phrases visible. No cookie. **Pass** (real iOS device: see the note below) | C1 below |

**AT-8 note:** this is a mobile-viewport check in headless Chromium. A real iOS device check is not possible in this sandbox. It remains with the Product Owner, as recorded in the readiness plan.

**Real-device check by the Product Owner (2027-01-02).**
- Device: an Android phone with a Chrome-based browser (Portuguese locale). It opened the preview anonymously and sent one guest prompt.
- The receipt was issued at 2027-01-02T09:37:10.341Z and downloaded.
- `/verify` then showed "Signature verified": schema valid, payload hash match, key found, signature valid, and chain "No chain: a guest receipt is not stored or chained". The prompt and response bindings showed "Not supplied", because they are optional.
- The claim limitation was shown below the result.
- This closes the real-device gap on Android (Chromium-based). A real iOS (WebKit) device is still untested, and stays an optional residual.

## B: read-only baseline (09:49Z)

- **B1 preview:** `7g1a6h62p6` active (28 deployments), version R3, six variables, skew protection disabled, `FULL` with the custom role, hashes `5f286d71…7ece` and `52510448…8cb4`, gpt-oss integration on preview only.
- **B2 production:** unchanged since Task 14.2. 0 deployments, no branch, five variables, `FULL` with its role, skew protection disabled, the production integration only.
- **B3 KMS:** two customer keys, both policies clean (preview `15946394…72fa`, production published `91112718…0af6`). Identified by their `Environment` tag in memory, the `GetPublicKey` fingerprints are preview `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4` and production `DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM`.
- **B4 Bedrock:** model `ACTIVE`; project `default`/`active`/`inherit`; account mode `none`; no `loggingConfig`.
- **B5 `app get`:** 0.6085 BCU-hours, last used 2027-01-02T09:40:09Z.
- **B6 monitor schedule:** there is no `schedule` run of `health-monitor` since 2027-01-01T20:44Z. The only run is the manual `workflow_dispatch` run `53202345890` (2027-01-01T21:28Z, success). The 18:17 and 06:17 UTC slots have not fired yet. GitHub can delay or skip scheduled runs, especially soon after a workflow is added.

## C details

### C1: users A and B (09:51:04Z to 09:51:45Z, no deploy)

- N_start = 40.
- AT-4 application half: the two overrides as above, and the count stayed at 40.
- A's prompt through `/`: 200, persisted, sequence 1, receipt `735f14ad-39bf-40b4-bcce-34c827df5019`. It verifies against the served two-key manifest with the preview key. 1232 ms.
- AT-2, AT-3, AT-1 and AT-8 as in the table.
- Teardown: A and B deleted (exit 0). Each follow-up `get` returned **exit 249** with no user object.
- Inferences: 1.

### C2: AT-6 with user C (09:52:22Z to 09:55:14Z)

1. N0 = 41.
2. `var set SOVEREIGNTY_APPLICATION_VERSION d013e3d… --type PLAINTEXT --scope ALL`: exit 0.
3. `var set SOVEREIGNTY_KMS_KEY_ARN --secret --scope ALL` with the production key ARN on standard input: exit 0.
4. A clean `git archive` export of M59 was deployed with `CI=true amplifygen3 deploy --app sovereignty-receipt --env preview --config amplify.jsonc`, with no `--yes`, `--allow-install` or `--allow-destroy`. It created the **fault deployment `xe79rdtjss`**: `SUCCEEDED` in 48 s and active (29 deployments).
5. C's prompt and a fresh guest's prompt: both 503 `NO_RECEIPT` with a request ID header and no answer in the body.
   - The page's rendering of that response was checked separately, with no inference: the deployed page with `/api/infer` intercepted in the browser. It showed the fixed message "The answer could not be signed, so it is not shown. No receipt was created." and the request ID, and no answer. See the deviation below.
6. C's Data API read returned 0 rows, and the count was 41.
7. **Restore:**
   - the preview key's fingerprint was confirmed as `EhiCSZR9…`;
   - `var set SOVEREIGNTY_KMS_KEY_ARN --secret` with the preview key ARN: exit 0;
   - a clean export of M59 was deployed again, creating the **restored deployment `4sttotgns0`**: `SUCCEEDED` in 48 s and active (30 deployments).
8. C's prompt: 200, persisted, sequence 1, receipt `7f1af78b-0996-404a-b4ca-402bb2a7c077`, version M59. It verifies with the preview key. C's read returned 1 row, and the count was 42.
9. C was deleted (exit 0). The follow-up `get` returned **exit 249**.

Inferences: 3. The two `NO_RECEIPT` requests ran the model before signing failed.

**The fault deployment `xe79rdtjss` is permanently retired.** It must never be restored, promoted or redeployed.

### C3: AT-5 (10:00:53Z to 10:01:02Z, deployment `4sttotgns0`)

The run started 53 minutes before the end of the hour, after the UTC hour turned at 10:00. The only earlier guest request (C2) was at 09:53:49Z, in the previous hour. The results are in the table.

Inferences: 5.

### C4: CloudTrail Event history and the runtime log (read at 10:18Z, counts only)

| Window | `Sign` events | `Sign` with `AccessDenied` | Denied events name the production key | `Converse` events | Runtime `inference.request` lines |
| --- | --- | --- | --- | --- | --- |
| C2 (09:52:00Z to 09:55:30Z) | 3 | **2** | **yes** | 3 (2 fault requests + 1 after the restoration) | 3: `NO_RECEIPT` with dependency `kms` **2**, `OK` 1 |
| C3 (10:00:45Z to 10:01:15Z) | 5 (all succeeded) | 0 | n/a | **5** (= the five 200 responses) | 7: `OK` 5, `RATE_LIMITED` **2** |

The two `POLICY_DENIED` requests in C1 made no `Converse` call. They fall outside both windows, and C1's operator count shows no row.

### C5

- AT-7: [`docs/evidence/privacy/at7-canary-preview.md`](../privacy/at7-canary-preview.md), passed 2027-01-02.
- AT-4 IAM half: [`docs/evidence/security/at4-gpt-oss-runtime-policy-live.md`](../security/at4-gpt-oss-runtime-policy-live.md), passed 2027-01-01.

### C6: final preview readback (10:18Z)

- `4sttotgns0` active (30 deployments), `SOVEREIGNTY_APPLICATION_VERSION` = M59.
- The six variables: `BEDROCK_MODEL_ID`, `BEDROCK_REGION`, `SOVEREIGNTY_APPLICATION_VERSION` and `SOVEREIGNTY_SIGNING_KEY_ID` are plaintext; `SOVEREIGNTY_GUEST_HMAC_KEY` and `SOVEREIGNTY_KMS_KEY_ARN` are sensitive. `SOVEREIGNTY_KMS_KEY_ARN` holds the preview key again, shown by the restored 200 and its preview-key receipt.
- Skew protection `DISABLED`. `FULL` with the custom role. Both roles' hashes unchanged. Integrations unchanged.
- Production untouched: 0 deployments, no branch, five variables, `FULL`, skew protection disabled.
- `app get`: 0.6418 BCU-hours, last used 10:05:52Z.

**Inferences used: 9** (C1 1, C2 3, C3 5; limit 9).

## Task 12.1 close-out

- **PR #59 CI** on the reviewed head `2235c62db9813d3629fd1280adf34f6d31a90748`: run `53280390353`, **success**.
- **`main` CI** on M59 `d013e3d741f2f0bcb8794f0ac06667e486ad8569` (push): run `53280533192`, **success**.
- **Local run:** `npm run check:release -- --install` passed in a clean worktree of the PR #59 head, with the Chromium headless shell. 953 tests: 951 passed and 2 skipped before the build, 953 of 953 after. 3 browser pages passed (17, 17 and 50 checks). The audit matches the accepted set. Hygiene: 0 findings in 222 files, and `--history` 0 findings in 748 blobs.
- **Review fixes included in #59:**
  - the browser runner serves only `tests/`, `lib/`, `public/` and `node_modules/`;
  - it refuses dot segments and `amplify.local.json`, resolves real paths so that no symlink escapes, and answers 400 to a malformed URL without crashing;
  - hygiene also finds AWS secret access keys and session tokens.

## Deviations

- **UI message check in C2.** In the live fault run, the check for the on-page fixed message read `[role=alert]` with a strict locator. The page has two such elements, so the read failed and reported "not shown". The API responses met the expectation (503 `NO_RECEIPT`, request ID, no answer). A separate check with no inference, on the same deployed page with the response intercepted in the browser, confirmed the fixed message and the request ID.
- **Request IDs for 200 responses** are not listed. The page's 200 responses were recorded by receipt ID.
- **Baseline usage.** The backend use at 09:40Z was the Product Owner's real-device guest request (receipt issued 09:37:10Z).
