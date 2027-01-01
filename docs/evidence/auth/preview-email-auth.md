# Preview email authentication evidence (Task 4.1)

**Result: Task 4.1 is complete for `preview`.** Every enforcement condition the Product Owner set was met against the real deployed preview backend. The verification-link click and natural 7-day expiry were not exercised (see "Limitations"). Production was not touched.

All values are sanitized. No synthetic email address, password, user ID, cookie, token, backend URL, publishable key, database endpoint, account ID, ARN, production URL or raw backend response is recorded. Users are named only by alias.

## Deployment

| Item | Value |
|---|---|
| Date (UTC) | 2026-12-30 |
| Source commit | `b2fd96295d218b6d4792587c9aefdeb5ebbc1111` (`main` after squash-merging PR #7; clean tree) |
| Command | `aws amplifygen3 deploy --app sovereignty-receipt --env preview --no-wait` |
| Preview deployment | `tt0hx0gtbx`, `SUCCEEDED`, active |
| Previous preview deployment | `hizxnkp5fx`, now inactive |
| Backend | Created by this deployment ("App has no backend; creating it from amplify.jsonc"). `Backend.Status: READY` |
| Backend branch | `preview` / `source-upload` only |
| Permission mode | `SCOPED` for both environments |
| Migrations | 0 applied, 0 pending. Migration run `SUCCEEDED` |
| Application tables | None. The Data API's schema description lists 0 table paths |
| Integrations | None |
| Production | No active deployment, no backend branch, no variables |

Resources created: the Amplify-managed backend, the preview `source-upload` backend branch with its PostgreSQL database, Auth, the Data API, and the standard deployment bindings (`AMPLIFY_BACKEND_URL` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY` injected into the deployment). Preview database logs show as enabled by the platform default. No KMS key, Bedrock integration, IAM policy or production resource was created.

## Applied Auth configuration

Read back with `env get --env preview` ("Applied backend config"). It matches `amplify.jsonc` exactly:

```json
{
  "appName": "Sovereignty Receipt",
  "emailAndPassword": {
    "enabled": true,
    "requireEmailVerification": true,
    "minPasswordLength": 12,
    "maxPasswordLength": 128
  }
}
```

No phone, SMS, OTP, social, magic-link, passkey, two-factor, managed sign-in page or other plugin is configured.

## Dependency-risk exception

Rechecked before deploying. `@aws-amplifygen3/auth-js` `1.0.0` is still the newest official release (`latest`). It still pins `better-auth@1.7.7`. `npm audit` still reports exactly the two documented high findings (GHSA-q747-mqgr-4gh7, phone-number plugin) and nothing else. The exception was exercised in preview only and remains prohibited for production ([`docs/security/dependency-risk-acceptance.md`](../../security/dependency-risk-acceptance.md)).

## Test method

All tests were driven from the sandbox against the public preview URL and its backend, with short foreground commands. Each synthetic user had a unique `@example.com` address and a random 32-character password, both held only in process memory. Verified users were created with `backend user create --email-verified`, with the password on standard input. The UI flow submitted the real `/signin` server-action forms without JavaScript, keeping cookies in an in-memory jar.

| Alias | How it was created |
|---|---|
| Unverified | `backend user create` without `--email-verified` |
| UI sign-up | Through the public sign-up form (stays unverified) |
| User A, User B | `backend user create --email-verified` |

## Results

| Check | Result |
|---|---|
| Unverified user, backend sign-in | 403 `EMAIL_NOT_VERIFIED`, no session cookie issued |
| Unverified user, UI sign-in | Redirect to the fixed `signin-failed` notice, no session cookie set, page shows only the generic message, no email or error code shown |
| UI sign-up | Fixed `check-email` notice, no session. The same notice for an already-registered address (no enumeration) |
| UI sign-up user, sign-in | 403 `EMAIL_NOT_VERIFIED`, no session |
| User A, UI sign-in | Signed in; page shows User A's email only |
| User B, UI sign-in | Signed in independently; page shows User B's email only |
| Authoritative identity | The page identity comes only from `createServerAuth(...).getUser()`. A and B resolve to different identities (IDs compared in memory, not recorded) |
| `emailVerified` | Boolean `true` for A and B, from the backend session lookup. The app only accepts `=== true`, so the signed-in pages also prove the deployed `getUser()` returned `true` |
| Cross-use | A's cookie authenticates only as A, B's only as B |
| Request-controlled identity | `owner_id`, `user_id` and `role` sent as form fields on sign-in, and as query parameters set to B's ID, left the identity as A |
| Fail closed | Malformed value, unknown value, look-alike cookie name and empty value each show no signed-in session |
| UI leakage | No user ID, cookie value or password appears in any page |
| Public routes | `/`, `/receipts`, `/verify`, `/signin` return 200; `/api/health` returns exactly `{"status":"ok"}` |

## Cookie structure (no values)

| Fact | Observed |
|---|---|
| Family | Deployed host-locked session token (`__Host-` session-token family). No jar cookie, no `__Secure-` cookie |
| Count | One active cookie per sign-in, **no chunks**. The backend also sent 10 empty stale-variant cookies, which the app skipped |
| Attributes from the backend | `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, `Max-Age` present |
| Attributes the app set | Same: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, `Max-Age` |
| Matching rules | The observed name matched a documented accepted family. No rule was broadened |
| Copying | The app copied the one required cookie, and `getUser()` accepted it |
| Sign-out | Backend accepted the forwarded cookie encoding. The app deleted the documented session cookie (1 deleted) and kept an unrelated cookie |
| Revocation | The old cookie stopped authenticating immediately and still failed 35 seconds later. A separate session of the same user stayed valid, so sign-out ended only that session |

**Erratum (2027-01-01).** The Sign-out row's "1 deleted" was not a real-browser result. The app's deletion header was `<name>=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT` with no `Secure`, and a browser rejects a `__Host-` Set-Cookie without `Secure` (RFC 6265bis 4.1.3.2), so the browser keeps the cookie. The Revocation row is unaffected: the backend session is revoked. The Release 1 preview gate found the defect (`docs/evidence/release/release-1-preview.md`, section 6), and the fix is in [PR #48](https://github.com/KevinSsteve/sovereignty-receipt-amplify/pull/48). Task 4.1 is reopened until the fix passes a live preview check.

**Fix verified live (2027-01-01).** The fix in PR #48 passed on the deployed preview: sign-out now removes the `__Host-` session cookie. See [`docs/evidence/auth/sign-out-host-cookie-fix-live.md`](sign-out-host-cookie-fix-live.md).

## Limitations

- **Verification-link click not exercised.** No controlled inbox was available, and per the Amplify documentation the shared sender does not deliver to `example.com`. The invalid and expired link paths are also untested. Backend enforcement of verification was proven directly.
- **Natural expiry not exercised.** The 7-day session lifetime was not waited out, and the session policy was not changed to shorten it. Malformed, unknown, signed-out and server-revoked sessions were tested and fail closed.
- **Trusted origins.** The preview backend trusts the preview site automatically, and the server-side calls use the backend's own origin. No `trustedOrigins` entry was needed. Production origins are verified only at production deployment.
- **Jar-cookie chunks** were not observed on this flow, so chunk handling is covered by unit tests only.

## Privacy and logging

The preview runtime log (13 lines) was checked privately after the tests.

- No synthetic address, the test prefix or the `example.com` domain appears in it.
- No password, cookie or token value, no publishable key, no user ID and no raw Auth response appears.
- No stack trace or auth error code appears.

Redirects carry only fixed notice keys. No managed access-log `client_ip` value was queried.

## Test-user cleanup

Every run deleted its users in a `finally` step and then listed users. The final `backend user list` for `preview` reports **0 users**. Temporary scripts under `/projects/sandbox/.tools/auth-test/` were removed and no test process remains. The backend, database branch, environment and app were not deleted.

## Discrepancies during testing

My first two live runs reported that sign-in did not reach a signed-in page. The cause was in my test harness, not the app:

- **Case mismatch:** the harness built addresses with uppercase aliases, while the app normalizes email to lowercase, so the "shows email" check could never match.
- **Text split:** React splits the "Signed in as" text with comment markers, so that string check also missed.

To confirm this, I ran a local `next start` reproduction against the preview backend, and I sent the deployed app's own cookie back unchanged. Both showed the correct user. I fixed the harness and changed no application code or cookie rule. Each of these runs used fresh synthetic users and deleted them.

## Status

- **Task 4.1:** complete (`tasks.md` updated).
- **Task 4.2 and later:** untouched. No migration or application table exists.
- **U-4:** open. **U-7:** open.
- **Production:** untouched.

## AWS write commands executed

All in `preview`, `--app sovereignty-receipt`:

- `deploy --env preview --no-wait` (created the backend and deployment `tt0hx0gtbx`)
- `backend user create --email <synthetic> [--email-verified]` with the password on stdin (synthetic users only)
- `backend user delete --email <synthetic> --yes` (each synthetic user)

The UI sign-up created further unverified synthetic users through the app; they were deleted the same way. Read-only commands: `app list`, `app get`, `env get`, `var list`, `branch list`, `migration list`, `deployment list`, `deployment get`, `integration list`, `backend info`, `backend user list` and `logs get --log-type runtime`.
