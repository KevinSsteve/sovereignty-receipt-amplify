# Local email authentication (Task 4.1, local portion)

**Status: Task 4.1 is incomplete.** The approved verification flow is the official link-based one (below). The code and configuration are in place and unit-tested, but the local Amplify backend could not run in this session, so email verification and the User A / User B sign-in conditions are **not proven**. Nothing was deployed and no AWS resource was created or changed.

## Why the local backend did not run

`aws amplifygen3 local run` needs Docker (or Finch). This session has none. `docker` is a stub that refuses to run:

```text
container_runtime_not_found: Docker is installed but not running:
`docker info` failed: podman: docker is not available in this session
```

The Amplify Skill says not to install a runtime or work around a missing one, so I did neither. I did not start any container, Mailpit instance or local database.

## Local-only Amplify commands executed

| Command | Effect |
|---|---|
| `aws amplifygen3 local help` and `local init help` | Read help text. Confirmed `local init` creates no cloud resources. |
| `aws amplifygen3 local init --type fullstack --skip-install` | Rewrote `amplify.jsonc` with the backend block active. Created `migrations/` (empty), `.secrets/db_password` and `amplify.local.json`, all gitignored. Appended `.secrets/` and `/amplify.local.json` to `.gitignore`. Ran no package install. |
| `aws amplifygen3 local run --skip-migrations` | Failed immediately with `container_runtime_not_found` (above). Started nothing. |
| `aws amplifygen3 var set help`, `var unset help`, `var list help` | Read in an earlier phase. Not used here. |

No `create`, `deploy`, cloud `env`, cloud `backend`, `var set`, `access-control`, `logs-config edit` or production command ran in this phase. The only AWS API calls were read-only checks of the existing environments before merging PR #6 (`env get` and `var list` for `preview` and `production`).

`local init` also reset `deploy.install` to `npm ci`. I restored the approved `npm ci --ignore-scripts`. Prettier adds trailing commas to `amplify.jsonc`, which `local run` rejects, so the file is listed in `.prettierignore` and kept strict.

## Auth configuration (`amplify.jsonc`, `backend.auth`)

```jsonc
"auth": {
  "appName": "Sovereignty Receipt",
  "emailAndPassword": {
    "enabled": true,
    "requireEmailVerification": true,
    "minPasswordLength": 12,
    "maxPasswordLength": 128
  }
}
```

No social login, passwordless login, SMS, custom SMTP, plugin, hosted sign-in page or `trustedOrigins` entry is configured. The backend block must not be deployed until the Product Owner authorizes a preview backend.

## Package added

| Package | Version | Licence | Why |
|---|---|---|---|
| `@aws-amplifygen3/auth-js` | `1.0.0` (exact) | Apache-2.0 | Provides `createServerAuth(...).getUser()`, the documented server-authoritative session lookup (`GET /auth/get-session`). |

Installed with `npm install --save-exact --ignore-scripts`. It brings `better-auth@1.7.7` and other transitive packages. `local init` was run with `--skip-install`, so `backend-client-js`, `postgrest-js` and `db-js` were not added. No new package has an install script (`esbuild`, already present through the Amplify adapter, is unchanged).

**`npm audit` reports 2 high-severity findings, both from the transitive `better-auth@1.7.7`** (advisory GHSA-q747-mqgr-4gh7, phone-number plugin). The finding is neither suppressed nor overridden. It is recorded as a temporary, narrow risk acceptance in [`docs/security/dependency-risk-acceptance.md`](../../security/dependency-risk-acceptance.md), and guard tests enforce its conditions. The base branch reports 0 findings.

## What was built

- `lib/auth/core.mjs`: pure validation, generic error mapping, session-cookie selection, and the only identity derivation (`resolveAuthenticatedUser`).
- `lib/auth/backend.mjs`: calls to the documented `/auth/sign-up/email`, `/auth/sign-in/email` and `/auth/sign-out` endpoints, with injectable `fetch`.
- `lib/auth/server.ts`: `getAuthenticatedIdentity()` using `createServerAuth(...).getUser()`.
- `app/signin/page.tsx` and `actions.ts`: the sign-up, sign-in and sign-out experience as server actions.
- `tests/auth.test.mjs`, `tests/auth-cookies.test.mjs`, `tests/dependency-risk.test.mjs`: 36 tests in total. `package.json` gained `npm test`, and `npm run check` now runs it.

Behavior:

- Sign-up and sign-in forms post to server actions. The only request fields read are `email` and `password`. `owner_id`, user id and role fields are never read.
- Sign-up always answers with the same notice for a new address, an existing address and a successful request.
- Sign-in uses one generic notice for a wrong password, an unknown address and an unverified address.
- The identity comes only from `getUser()`. A missing user, an error, a missing id or an address that is not strictly `emailVerified === true` means "not authenticated" (fail closed).
- The page shows the signed-in email only. It shows no id, token or cookie value.
- Redirects carry only a fixed notice key from an allow-list. No credentials, codes or error details go in a URL.
- The session cookie is HTTP-only, `SameSite=Lax`, `Secure` for the `__Host-`/`__Secure-` names. The code uses no `localStorage`, `sessionStorage`, `console` call or analytics (a test asserts this).
- A session cookie that no longer validates shows "Your session has ended." Sign-out calls the backend (best effort) and always deletes the session cookies.
- `/receipts` and the other routes are unchanged placeholders. No receipt table, rate limit, RLS migration or Task 4.2 work exists.

## Approved verification flow (link-based)

The Product Owner approved the current documented Amplify flow. Verified email ownership is the requirement, not a code-entry form.

1. `emailAndPassword.requireEmailVerification` is `true`.
2. Sign-up sends a verification email.
3. The user opens the verification link. This verifies the address but does **not** sign the user in.
4. The user then signs in with email and password.
5. An unverified user's sign-in is refused with `EMAIL_NOT_VERIFIED`. The UI maps it to the same generic message as a wrong password, so it does not reveal whether an account exists.

Not added: `emailOtp`, passwordless email codes, a verification-code form, SMS, phone-number authentication and two-factor email OTP. No `callbackURL` is passed on sign-up, because no callback URL has been reviewed. Without one, the link ends on the backend's own confirmation page, which is acceptable. The actual link behavior must be established by a later preview-backend test.

## Session cookies

Source: the AWS "Server-side rendering" documentation and the installed `@aws-amplifygen3/auth-js@1.0.0`. The package exports `createServerAuth`, `getSessionCookie`, `serializeCookie` and `defaultStorageKey`. It exports **no** helper that parses a backend `Set-Cookie` response, and `createServerAuth` forwards only the exact documented names. So the app uses a strict parser of its own limited to the documented patterns, and takes the jar cookie base name from the official `defaultStorageKey`.

Accepted families (exact names only; a suffix or substring match is never enough):

| Family | Name | Notes |
|---|---|---|
| Local backend | `amplifygen3.session_token` | Plain HTTP, not `Secure` |
| Deployed backend | `__Host-amplifygen3.session_token` | `Secure` |
| Cross-subdomain | `__Secure-amplifygen3.session_token` | Accepted only if `advanced.crossSubDomainCookies` is configured. It is not, so it is rejected on sign-in. Sign-out and stale-cookie removal still recognize it. |
| Browser-client jar | `__Host-<storageKey>.session`, or the unprefixed form on plain `http:`, split as `.0`, `.1`, ... when large | Storage key from the SDK's `defaultStorageKey`. At most 10 chunks, matching the SDK's own limit |

The documentation says a **large session is split across the `<storageKey>.session.N` jar cookies**. It documents the backend's `session_token` as one cookie, so the app accepts chunks only for the jar family and never for `session_token`. Whether this app's server-action sign-in ever receives jar chunks is unproven; the jar cookie is normally written by the browser client, which this app does not use. The chunk logic is there so a split session cannot be silently truncated.

Rules enforced by `selectSessionCookies`:

- every accepted cookie keeps its exact name, is percent-decoded once before the Next.js setter, and is set HTTP-only, `SameSite=Lax`, `Path=/`, and `Secure` only for `__Host-` and `__Secure-` names;
- each positive `Max-Age` is preserved; `Max-Age=0` or an empty value is a stale variant and is skipped;
- the whole response fails closed (no session) on malformed percent-encoding, a negative or non-numeric `Max-Age`, duplicate names, more than one cookie family, a chunk set without chunk 0 or with a gap, or an unchunked cookie mixed with chunks;
- unrecognized names are ignored and never copied;
- sign-in sets every accepted cookie and removes stale documented session cookies (an old family or leftover chunks); sign-out forwards and deletes every documented session cookie and nothing unrelated;
- no cookie name or value is logged or rendered.

## Test method and sanitized results

| Check | Method | Result |
|---|---|---|
| Config requires verified email, 12-character minimum, no extra settings, and `npm ci --ignore-scripts` | Unit test parses `amplify.jsonc` | Pass |
| Form validation (email shape, password length 12 to 128) | Unit tests | Pass |
| Owner, user id and role fields cannot affect identity | Unit test with a spy form that records every read | Only `email` and `password` read |
| Generic, non-enumerating error mapping | Unit tests | Pass |
| Session-cookie selection (skips empty stale variants, decodes) | Unit tests | Pass |
| Identity fails closed on error, missing user, missing id, unverified or non-boolean `emailVerified` | Unit tests | Pass |
| Token-like extras on the lookup do not change identity; public view has no id | Unit tests | Pass |
| Unverified sign-in returns no cookie even if a cookie header is sent | Unit test with faked responses | Pass |
| Network failure becomes a generic notice with no detail | Unit test | Pass |
| Page render with no backend configured, and `/api/health` | `next start` smoke test | Page says authentication is not configured; health returns exactly `{"status":"ok"}` |
| Page render read path | `next start` against a **contract stub of my own**, not Amplify, implementing only `GET /auth/get-session` | Anonymous: two forms. Verified-user cookie: "Signed in as", email shown, no id leaked. Unverified-user cookie and unknown cookie: forms plus "session has ended". The app sent `apikey` and the cookie to `/auth/get-session`. |
| Public routes `/`, `/receipts`, `/verify`, `/api/health` | Same smoke test | HTTP 200 |

All 36 unit tests pass (cookie families, chunks and fail-closed cases are in `tests/auth-cookies.test.mjs`; the dependency guards are in `tests/dependency-risk.test.mjs`). No real email, password, verification code, user id or token appears in this document. Test addresses used the reserved `example.com` domain.

The stub proves the Next.js integration compiles, renders and calls the SDK in the documented shape. It does **not** prove how a real Amplify backend behaves.

## Local backend lifecycle

None. No container, database, mail catcher or dev-server process was started by `local run`. The smoke test started two short-lived processes (a Node stub and `next start`) in one foreground command and stopped them before it exited. A final check found no remaining process. The temporary scripts live under `/projects/sandbox/.tools/` and are not committed.

## Not proven (needs a working local stack or a preview backend)

1. A new account cannot sign in until its email is verified, against the real backend (`EMAIL_NOT_VERIFIED`).
2. The verification link works end to end, and where it lands without a `callbackURL`.
3. An invalid or expired verification link or code is rejected.
4. Two verified users (User A and User B) sign in independently and see separate identities.
5. Real sign-up, sign-in and sign-out cookie handling, including `Origin`/`Secure` behavior and the cookie name in a deployed backend.
6. Session expiry against a real backend. Only a missing or invalid session was simulated.
7. Whether the backend returns `emailVerified: true` in `getUser()` for verified users. The app fails closed, so if it omits the field every user would be locked out. This must be checked first.
8. The sign-out cookie re-encoding (`encodeURIComponent`) matches what the backend expects.
9. Whether a real deployed backend ever returns jar-cookie chunks, and the real cookie names and chunk behavior.
10. No database application table was created. That is true by construction (`migrations/` is empty), but it was not checked against a running database.

## Task 4.1 status

**Incomplete.** Its validation condition (an unverified email cannot establish an accepted session, User A and User B sign in independently, and server validation derives identity authoritatively) is only partly supported by unit tests. Tasks 4.2 and later, Task 3.3, U-4 and U-7 are untouched.

## Confirmation

No AWS write operation, deployment, environment variable, secret, backend, database, integration, KMS key, IAM change or logging change occurred. The existing preview deployment (`hizxnkp5fx`) and the production environment are unchanged.
