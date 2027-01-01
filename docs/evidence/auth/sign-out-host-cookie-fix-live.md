# Sign-out fix live evidence (Task 4.1)

**Date:** 2027-01-01. **Environment:** `preview` of app `sovereignty-receipt` in `eu-west-1` only. Production was not touched and no production environment action was taken.

**Result:** the sign-out fix (PR #48) passes live on the preview deployment `kre6hwdt6k` (source R2). Sign-out removes the `__Host-amplifygen3.session_token` cookie on desktop and on a mobile viewport, and an ended session can sign out and return to guest mode. **0 inferences** were sent in this round.

**Sanitization:** no email address, user ID, token, IP address, answer text or cookie value is recorded. The only response header recorded is `X-Application-Request-Id`. Next.js build IDs are taken from public HTML. The `__odpl` value (the same for every visitor, not a credential) is not recorded.

## 1. Merges (GitHub, Phase A)

| Step | Result |
| --- | --- |
| Preconditions | `main` `56caa211…`; PR #48 head `075ab5a1…` and PR #49 head `5d9507fb…`, both open and mergeable |
| PR #48, squash, head pinned | **M48** `57473a6db3eb407b6fd687097e81c761772d4c9c`: one parent `56caa211…`, tree `4661e4a4a78f4463397a9ff21b51415599d6f6ca` (as expected) |
| PR #49, squash, head pinned (after GitHub reported it mergeable again) | **R2** `3d190e6267a197935679833a57d7025ca1886710`: one parent M48, tree `6a07064c9ec411427c81ffa5b7a7b9b8960dce29` (the reviewer's combined tree) |

Both branches were kept.

## 2. Read-only checks (Phase B)

Only `get` and `list` verbs were used, plus the KMS reads of the last gate. `AWS_MAX_ATTEMPTS=1`, no retry.

| Item | Expected | Actual |
| --- | --- | --- |
| Active deployment | `1m5drvsg2y`, source R1, count 25 | same |
| Variables | six, by name, type and scope; `SOVEREIGNTY_SIGNING_KEY_ID` = preview key ID; `SOVEREIGNTY_APPLICATION_VERSION` = `56caa211…` | same |
| Role | `FULL`; permissions `5f286d71…7ece`; trust `52510448…8cb4` | same |
| Integrations | gpt-oss connected; Nova disconnected | same |
| KMS key and fingerprint | Enabled, `ECC_NIST_P256`, no grants or aliases, policy hash `15946394…72fa`, fingerprint `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4` | same |
| Bedrock retention | default project `inherit`; account `none`; no invocation `loggingConfig` | same |
| `Web.SkewProtectionConfig` (`env get --env preview`) | record | `{"Status": "ENABLED", "CookieMaxAgeSeconds": 86400}` |

- **Production backend branch (P-3 blocker):**
  - `env list`: a `production` environment exists (permission mode `SCOPED`, no active deployment, no applied backend config).
  - `branch list --env production`: no branches. `branch list --env preview`: only `source-upload`.
  - The local CLI help (AWS CLI 2.44.10, `aws amplifygen3 deploy help`, no AWS call) says: "For an app with a backend, the deployment runs against one branch of the environment's backend, and each branch has its own database. Amplify picks the branch: production in the production environment, and source-upload in any other environment. It creates the branch, with a new database, the first time a deploy needs it."
  - The same help says, for `--branch-arn`: "In the production environment only the production branch is accepted."
- **U-9, read-only:** `app get` and `env get` return no plan, overage or billing field. They return only `Backend.DatabaseUsage` (`MonthlyBackendCapacityUnitHours` 0.0917 at 2027-01-01, last used the same day), and `Security.Firewall` "Secured by default". So the Basic plan and no-overage state are **not** shown by the CLI and stay open. The billing console was not used.

## 3. Deploy (Phase C)

- **Clean export of R2** (`git archive`, 200 files; a separate copy of the same export was used for the tests):
  - `npm ci --ignore-scripts`.
  - `npm test`: 916 tests, 914 passed and 2 skipped (the bundle tests), before the build.
  - `npm run build` succeeded.
  - `npm test` after the build: **916 of 916**.
  - `npm audit`: 3 high, all GHSA-q747-mqgr-4gh7.
- **Write:** `var set SOVEREIGNTY_APPLICATION_VERSION 3d190e6267a197935679833a57d7025ca1886710 --type PLAINTEXT --scope ALL`. No other variable was changed.
- **Deploy** (once, no retry; no `--yes`, `--allow-install` or `--allow-destroy`): `CI=true aws amplifygen3 deploy --app sovereignty-receipt --env preview --config amplify.jsonc --region eu-west-1` from a clean export.
  - Deployment **`kre6hwdt6k`** succeeded in 52 s and became active at 2027-01-01T17:04:31Z. It applied 0 migrations and skipped 1, and the backend was READY on `source-upload`.
- **Readback:** 26 deployments with `kre6hwdt6k` active and `SUCCEEDED`. The six variables and the two plaintext values are as expected (version = R2). The role hashes, `FULL` mode and the integrations are unchanged.

## 4. Live checks (Phase D)

Headless Chromium 1232 through Playwright, with every browser context created after `kre6hwdt6k` was active. The user was created with `backend user create --email-verified` (random `@example.com` address, password on stdin) and deleted in the same process.

### D1. Without a session

| Check | Expected | Actual |
| --- | --- | --- |
| `GET /` | 200 with the guest text | 200 with the guest text |
| `GET /verify` | 200 | 200 |
| `GET /keys/v1.json` | byte-equal to `public/keys/v1.json` at R2 | byte-equal |
| `GET /api/health` | 200 | 200 |
| `GET /api/infer` | 405, `Allow: POST` | 405, `Allow: POST` (request ID `595d450a-48c8-42b1-8538-f86233afa008`) |

### D2. Sign-out of a valid session

| Step | Desktop 1280×900 | Mobile 390×844 |
| --- | --- | --- |
| `/` after signing in through `/signin` | "You are signed in" | same |
| Context holds the session cookie (name, attributes) | `__Host-amplifygen3.session_token`, Secure, HttpOnly, Path=/ | same |
| Set-Cookie on the sign-out response (attributes only) | `Path=/`, `Secure`, `Expires=Thu, 01 Jan 1970 00:00:00 GMT`, empty value, no `Domain` (one header, POST 200) | same |
| Cookie in the context after the redirect | none | none |
| `/` afterwards | guest text | guest text |
| Backend `get-session` with the old cookie value | 200, no session object | 200, no session object |

### D3. Ended session, then sign-out (desktop)

| Step | Expected | Actual |
| --- | --- | --- |
| Sign the same user in again | "You are signed in" | as expected |
| `backend user delete --id … --yes`, then a follow-up get | exit 0, then exit 249 and no user object | exit 0, then exit 249, no user object |
| `/` | "Your session has ended" (not the guest text) | as expected |
| `/signin` | the sign-out form | shown (1 button) |
| Click Sign out | cookie removed | cookie removed |
| `/` | guest text | guest text |

The browser was closed, the process ended, and its secrets with it. No teardown deletion was needed.

**Inferences: 0.** The driver counted every `POST /api/infer` in every context: 0.

### D4. Skew probe (public GETs through `curl`; Node's `fetch` overrides the `Sec-Fetch-*` headers)

Next.js build IDs come from the public RSC payload. `B_old` is the build of `1m5drvsg2y` (read before the deploy) and `B_new` is the build of `kre6hwdt6k`.

| Request | Cookie | 0.7 min after activation | 1.9 min after activation |
| --- | --- | --- | --- |
| Navigation (`Accept: text/html`, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`) | none | build `B_new`; sets `__odpl` (`Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Strict`); the value differs from the pre-deploy value | not repeated (the `B_new` cookie is reused below) |
| Non-navigation (`Accept: */*`, `Sec-Fetch-Mode: cors`, `Sec-Fetch-Dest: empty`) | old `__odpl` | **`B_old`** | **`B_old`** |
| Non-navigation | none | `B_new` | `B_new` |
| Non-navigation | new `__odpl` | `B_new` | `B_new` |
| Next.js data request (`RSC: 1`, `Accept: text/x-component`, `/?_rsc`) | old `__odpl` | **`B_old`** | **`B_old`** |
| Data request | none | `B_new` | `B_new` |
| Data request | new `__odpl` | `B_new` | `B_new` |

- A bare `RSC: 1` request to `/` gets a 307 to `/?_rsc`, so the probe requests `/?_rsc` directly. Only the navigation request sets the cookie.
- **Answer:** yes. A superseded deployment (`1m5drvsg2y`) still serves non-navigation and data requests whose `__odpl` cookie names it, while requests with no cookie or with the new cookie get the new deployment. It was measured only 0.7 and 1.9 minutes after supersession. The 24-hour behavior and the end of the window were not measured.
- This means a fix or restoration deploy does not move pages that are already open. The skew-protection setting stays a Task 14.1 decision.

## 5. Deviations

- The synthetic user's password was passed on standard input, not through a pseudo-terminal, as in the earlier gate. The CLI reads it from standard input when piped.
- The probe used `curl` instead of Node's `fetch`, for the reason above.
- No WebKit or real-device run (no WebKit is installed).
