# Release 1 preview gate evidence

**Date:** 2027-01-01. **Environment:** `preview` of app `sovereignty-receipt` in `eu-west-1` only. Production was not touched.

**Result:** Tasks 8.4, 9.1, 10.1 and 10.2 pass their live preview checks. Two findings came out of the gate:

- the `__odpl` cookie is an Amplify skew-protection cookie, so the gate's "no cookie" criterion was wrong and is corrected below;
- sign-out does not remove the `__Host-` session cookie. This reopens Task 4.1; the fix is in PR #48, and a live preview check of that fix is still pending.

**Sanitization:** this document holds no answer text, email address, user ID, token, IP address or cookie value. The only response header recorded is `X-Application-Request-Id`. Every prompt was synthetic ("Synthetic release check …"). The KMS ARN and account ID are not recorded.

## 1. Merges (GitHub, Phase A)

| Step                                                                   | Result                                                                                                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preconditions                                                          | PR #46 head `a79e05f6…`, PR #47 head `3a412dba…`, `main` `578eba4e…`, both open and mergeable                                                                 |
| PR #46, squash, head pinned                                            | **M46** `c707e2436ee83ee4b0f4318eb2703d5ff8ff676a`: one parent `578eba4e…`, tree `20d6cd04dd90c3735ba8ed12e04831092aab6f7a` (as expected)                     |
| PR #47, squash, head pinned (after GitHub reported it mergeable again) | **R1** `56caa211ac5c9c219777bb0af3bb62fbc8c44a21`: one parent M46, tree `c603131d428b669c9b43dffbd0fcce519bed93c1`, the combined tree validated at 906 of 906 |

Both branches were kept.

## 2. Read-only preflight (Phase B)

The driver allowed only `get` and `list` verbs, plus KMS `DescribeKey`, `GetPublicKey`, `GetKeyPolicy`, `ListGrants` and `ListAliases`. It ran with `AWS_MAX_ATTEMPTS=1`, printed only allowlisted fields, and stopped at the first difference.

| Item                                         | Expected                                                                                                                                                                                                          | Actual                                                         |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Active preview deployment                    | `5d3hxlyexp`, source `474a5d8…`, count 24                                                                                                                                                                         | same (24 deployments, `SUCCEEDED`, branch `source-upload`)     |
| Variables (name, type, scope)                | `BEDROCK_MODEL_ID` and `BEDROCK_REGION` PLAINTEXT/ALL; `SOVEREIGNTY_GUEST_HMAC_KEY` and `SOVEREIGNTY_KMS_KEY_ARN` SENSITIVE/ALL; `SOVEREIGNTY_APPLICATION_VERSION` PLAINTEXT/ALL; no `SOVEREIGNTY_SIGNING_KEY_ID` | same; version value `474a5d8035759fef35375624f7fb23d61f7201cf` |
| Role `sovereignty-receipt-preview-execution` | `FULL`; permissions hash `5f286d71…7ece`; trust hash `52510448…8cb4`                                                                                                                                              | same                                                           |
| Integrations                                 | gpt-oss connected (`openai.gpt-oss-20b-1:0`, `eu-west-1`, no profile); Nova disconnected                                                                                                                          | same                                                           |
| KMS key                                      | Enabled, `ECC_NIST_P256`, `SIGN_VERIFY`, single-Region; 0 grants, 0 aliases; final-policy hash `15946394…72fa`, no violations, no temporary signer                                                                | same                                                           |
| `GetPublicKey` SPKI fingerprint              | `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`                                                                                                                                                                     | same                                                           |
| `public/keys/v1.json` at R1                  | only that key, `active`                                                                                                                                                                                           | same                                                           |
| Bedrock retention                            | default project `default`/`active`/`inherit`; account `none`; no invocation `loggingConfig`                                                                                                                       | same                                                           |

Read operations: `amplifygen3` 6, `iam` 2, `kms` 5, `bedrock` 3.

## 3. Writes and deployment (Phase C)

- **Clean export of R1:** `git archive` of R1 (197 files). `npm ci --ignore-scripts`, `npm test` gave 906 tests (904 passed, 2 skipped) before the build, `npm run build` succeeded, and `npm test` gave **906 of 906** after it.
- **Writes** (`aws amplifygen3 var set … --type PLAINTEXT --scope ALL`, stdin closed):
  1. `SOVEREIGNTY_SIGNING_KEY_ID` = `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`;
  2. `SOVEREIGNTY_APPLICATION_VERSION` = `56caa211ac5c9c219777bb0af3bb62fbc8c44a21`.
- **Deploy** (once, no retry, no `--yes`, `--allow-install` or `--allow-destroy`): `CI=true aws amplifygen3 deploy --app sovereignty-receipt --env preview --config amplify.jsonc --region eu-west-1` from the clean export.
  - Deployment **`1m5drvsg2y`** succeeded in 37 s. It applied 0 migrations and skipped 1, and the backend was READY on `source-upload`, with `/health` answering 200.
- **Readback:**
  - 25 deployments, with `1m5drvsg2y` active and `SUCCEEDED`;
  - the six variables by name, type and scope, with the two plaintext values as set;
  - role mode `FULL` with unchanged hashes, integrations unchanged, KMS and retention unchanged.

## 4. Live checks (Phase D)

Headless Chromium 1232 through Playwright: desktop 1280×900 and a 390×844 mobile viewport. Target: `https://preview-ubad--sovereignty-receipt.amplify.app`.

### D1. Checks without inference (Node `fetch`)

| Check                                                           | Expected                                       | Actual                           | `X-Application-Request-Id`             |
| --------------------------------------------------------------- | ---------------------------------------------- | -------------------------------- | -------------------------------------- |
| `GET /`                                                         | 200, guest text                                | 200, guest text                  | none                                   |
| `GET /verify`                                                   | 200                                            | 200                              | none                                   |
| `GET /keys/v1.json`                                             | 200, byte-equal to `public/keys/v1.json` at R1 | 200, byte-equal                  | none                                   |
| `GET /api/health`                                               | 200 `{"status":"ok"}`                          | 200, same                        | none                                   |
| `GET /api/infer`                                                | 405, `Allow: POST`                             | 405, `Allow: POST`               | `7ec094f2-037d-4995-aa47-adf1a06b8086` |
| `POST`, `Content-Type: text/plain`                              | 400 `INVALID_REQUEST`                          | 400 `INVALID_REQUEST`            | `a3b59219-2397-43f2-992d-a8bfaced05f4` |
| `POST`, JSON with a `model` override                            | 403 `POLICY_DENIED`                            | 403 `POLICY_DENIED`              | `d7c1fd70-a5a8-4fc8-8786-c7c576589b60` |
| `POST`, valid prompt, random `__Host-amplifygen3.session_token` | 401 `INVALID_SESSION`, no answer               | 401 `INVALID_SESSION`, no answer | `09d14c72-0645-44cd-beee-276837068349` |

### Admissions

4 admitted inferences: 2 as guest (`guest-desktop`, `guest-mobile`) and 2 signed in (`signed-1`, `signed-2`). A fifth request, from the ended session in D5, got 401 before admission.

### D2. Guests through `/` (fresh context each, no cookies beforehand)

|         | Receipt ID                             | Receipt hash                                  | Key ID                                        |
| ------- | -------------------------------------- | --------------------------------------------- | --------------------------------------------- |
| desktop | `47f75e1e-3f72-4c15-bc99-2463bec4c999` | `1kcmBYaGJTsuTC_I2QUgDzqiuk4qxsjCa3zY72BTQsA` | `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4` |
| mobile  | `e754d3b5-4cba-4cd1-8214-f87fa122990b` | `iRcX7mpvZr20jfd6l_VV38idV4Eom2eplv6tG3HDISw` | `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4` |

Both were sequence null, and a successful response carries no request ID header by design.

Expected and actual: both responses were 200 with exactly `{answer, receipt, persisted}`, `persisted` false, `chain_scope` `none`, null sequence and null previous hash. Both key IDs equalled the preview key, `application.version` was R1 and the schema was 2.0.

**The page:**

- It showed the sent prompt, the answer, the summary with "not stored", the guest note and the download button.
- The `/verify` link opened in a new tab (`target="_blank"`, `rel="noopener noreferrer"`).
- The downloaded receipt equalled the response receipt.
- The URL stayed `/` with no query string, and localStorage, sessionStorage and `document.cookie` were empty.
- Exactly one request carried content, `POST /api/infer`, and no URL contained the prompt.

### D3. Signed in through `/` (one foreground process)

The user was created with `backend user create --email-verified` (random `@example.com` address, password on stdin). The browser signed in through the `/signin` form, and `/` then showed "You are signed in".

|                                          | Receipt ID                             | Sequence | Receipt hash                                  | Key ID      |
| ---------------------------------------- | -------------------------------------- | -------- | --------------------------------------------- | ----------- |
| signed-1 (desktop)                       | `9456d009-7864-457d-9762-f67b8f580477` | 1        | `m1v7yJMn0dONXG6kxbVx1hJglCl97lm6dLkrxXw1DfM` | preview key |
| signed-2 (mobile viewport, same session) | `dee03b62-09b7-4c9e-9592-7c3f5cef4d2d` | 2        | `DrBj08ilXH3RrIh6VKpk3OXI3eozfhaZyWWZ5A4-OxI` | preview key |

- **Receipts:** both were 200 with `persisted` true and `chain_scope` `user`. Receipt 2's `previous_receipt_hash` equalled receipt 1's receipt hash. `application.version` was R1, and both downloads equalled their responses.
- **Storage and requests:** localStorage and sessionStorage stayed empty, no URL held content, and exactly two requests carried content (`POST /api/infer`).
- **Data API read:**
  - The backend URL and publishable key were read in memory.
  - A token came from `/auth/token` with the user's own session cookie (200).
  - One `GET /rest/receipts` read selecting `owner_id, receipt_id, sequence, previous_receipt_hash, canonical_payload, payload_hash, signature_der, key_id`, ordered by sequence, returned 200 and exactly two rows.
  - Each row matched its receipt on receipt ID, sequence, previous hash, canonical payload (recomputed with the repository's canonicalizer), payload hash, signature and key ID. Both rows had one owner.

### D4. `/verify` in fresh anonymous contexts (desktop and mobile viewport; the mobile run is AT-8)

- **Receipts verified:** each receipt was loaded through the file input with the exact prompt and response from its own API response. Each gave "Signature verified" with both bindings matching.
- **Chain verdicts:** guests gave "No chain: a guest receipt is not stored or chained". `signed-1` gave "First receipt of its chain". `signed-2` with `signed-1` as predecessor gave "The supplied predecessor links to this receipt".
- **AT-1:** all four passed on both viewports.
  - A changed signed value (`usage.output_tokens` + 1) did not verify.
  - An altered DER signature did not verify.
  - One changed word of the prompt gave a prompt binding mismatch, while the signature stayed valid and the response binding still matched.
  - A whitespace-only and key-order-only change still verified.
- **Claim limitation:** the full limitation was visible on both viewports.
- **Requests:** 0 requests after the page loaded, and nothing in storage, the URL or `document.cookie`.
- **The `__odpl` check:** the driver's strict "no context cookie" assertion failed for this check (see section 5).

### D5. Ended session and teardown

| Step                                                                 | Expected                                                   | Actual                                                                                                                          |
| -------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `backend user delete --id … --yes`, browser still holding its cookie | exit 0                                                     | exit 0                                                                                                                          |
| Follow-up `backend user get --id …`                                  | exit 249, no user object                                   | exit 249, no user object                                                                                                        |
| Load `/`                                                             | "Your session has ended"                                   | shown                                                                                                                           |
| Send one prompt through the page                                     | 401 `INVALID_SESSION`, the fixed message with a request ID | 401 `INVALID_SESSION`, request ID `87d9eee2-d12e-48a5-8ebd-6924355bee85`, message "Your session is no longer valid…", no answer |
| `/signin`                                                            | the sign-out form                                          | shown (1 button)                                                                                                                |
| Click Sign out, then `/`                                             | cookie removed, guest mode                                 | **the session cookie stayed and `/` still showed "session has ended"** (finding 2, section 6)                                   |

The browser was closed, the process ended, and its secrets with it. No teardown deletion was needed.

### Admissions and receipts (D6)

Admitted inferences: **4**, as budgeted. The receipt IDs, sequences, key IDs and receipt hashes are in D2 and D3.

## 5. Corrected cookie criterion and the `__odpl` finding

- The gate's check "no cookie is set" was too strict. Fresh visitors receive an httpOnly `__odpl` cookie on page navigations. It comes from Amplify skew protection, not from the application.
- The AWS documentation says Amplify enables skew protection on every new environment, with a cookie that names the deployment and a 24-hour lifetime: https://docs.aws.amazon.com/amplify/latest/userguide/skew-protection.html
- An independent read of the public response headers on 2027-01-01 (10 GET requests, no inference) found `__odpl` only on page-navigation requests, never on plain requests. Its attributes were `Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Strict`, and its value was the same for fresh visitors. No value is recorded.
- **Correct criterion:** the application sets no cookie for guests, and no prompt, answer or receipt appears in any cookie, the URL or browser storage. In this gate `document.cookie` was empty and storage was empty on every page, the only cookie in a fresh context was `__odpl`, and no URL held content.
- The readback of `Web.SkewProtectionConfig` from the environment follows at the next preview gate.
- The README privacy section (Task 13.1) must name this platform cookie.

## 6. Finding: sign-out does not remove the `__Host-` session cookie (Task 4.1 reopened)

- **Defect:** on a deployed environment, "Sign out" leaves the `__Host-amplifygen3.session_token` cookie in the browser.
- **Root cause:**
  - Next.js 16.5.3 `cookies().delete(name)` serializes `<name>=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT` with no `Secure`. A probe with `ResponseCookies` from `next/dist/compiled/@edge-runtime/cookies` showed it, and `delete({ name, path: "/", secure: true })` adds `Secure`.
  - RFC 6265bis 4.1.3.2 (and 4.1.3.1 for `__Secure-`) makes a user agent reject a `__Host-` Set-Cookie without `Secure`: https://httpwg.org/http-extensions/draft-ietf-httpbis-rfc6265bis.html
  - A deletion is a Set-Cookie, so the browser keeps the cookie. The local backend uses an unprefixed cookie, which is why local tests passed.
  - The same bare `jar.delete(name)` is used for the stale-cookie removal in `signIn`.
- **Impact:**
  - After a normal sign-out the backend revokes the session, but the dead cookie stays. `/` then shows "Your session has ended", and guest mode is unreachable.
  - If the backend sign-out call fails, the browser stays signed in after "Sign out".
  - Requests fail closed with 401 in both cases.
- **Fix:** PR #48 (`fix/sign-out-host-cookie`, local tests, four mutations, local headless check). A live preview check is still required, and it blocks Task 14.3.
- Task 4.1 is reopened. Its preview evidence (`docs/evidence/auth/preview-email-auth.md`, Sign-out row) was not a real-browser result; an erratum is recorded there.

## 7. Residuals

- WebKit and a real iOS device were not tested. Only Chromium was used, on desktop and in a mobile viewport, because no WebKit is installed. A real-device check goes to Task 12.2.
- Guest non-persistence is shown here (`persisted` false in both guest responses, and the guest service has no store). The test suite shows zero store calls for guests. The database-side search for guest rows and the log search go to Task 11.3 (AT-7).
- Two active keys are proven locally only. They run live at Tasks 14.3 to 14.5.
- The README privacy section (Task 13.1) must name the Amplify skew-protection cookie.
- **Variable snapshot:** deployment `1m5drvsg2y` carries its build-time variable snapshot. The superseded deployments (including `5d3hxlyexp`) keep theirs. The configured variables are the six listed in section 3.
- The fifth request, with the ended session, got 401 before admission. The admission counter was not used for it.
