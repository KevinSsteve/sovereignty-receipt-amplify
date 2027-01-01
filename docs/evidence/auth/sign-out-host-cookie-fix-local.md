# Sign-out fix for `__Host-` session cookies: local evidence

**Status:** local only (2027-01-01). No AWS command, no request to the preview URL. A live preview check is still required and is a Release 1 blocker before Task 14.3 (see `docs/release/production-readiness-plan.md`).

## The defect

- The Release 1 preview gate found that after "Sign out" on a deployed environment the session cookie stays in the browser. `/` then shows "Your session has ended", and guest mode is unreachable. Requests fail closed with 401.
- **Root cause:**
  - Next.js 16.5.3 `cookies().delete(name)` serializes `<name>=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT` with no `Secure`.
  - A deletion is a Set-Cookie. RFC 6265bis 4.1.3 makes a user agent reject a `__Host-` Set-Cookie (4.1.3.2) or a `__Secure-` Set-Cookie (4.1.3.1) that lacks `Secure`, so the browser keeps the cookie.
  - The deployed backend uses `__Host-amplifygen3.session_token`. The local backend uses the unprefixed `amplifygen3.session_token`, which is why local tests passed.
- The stale-cookie removal in `signIn` used the same bare `jar.delete(name)`.

## The fix

- `lib/auth/core.mjs`: `sessionCookieDeletion(name, policy)` returns a frozen `{ name, path: "/", secure }` for a name the removal rules accept, and null for any other name.
  - `secure` is true exactly for names starting with `__Host-` or `__Secure-`.
  - It never carries a domain, a value or an expiry.
  - `planSignOutCookieRemoval` and `planSignInCookieWrites` are unchanged.
- `app/signin/actions.ts`: both removal loops call `jar.delete(deletion)` with the helper's result and skip null. No bare-name `jar.delete(` call remains.

## Tests (`tests/sign-out-cookie-deletion.test.mjs`, 10 tests)

- The descriptor is correct for every documented family:
  - the token cookies, the `__Host-` jar cookie and its `.0` to `.9` chunks, and the unprefixed local and jar names;
  - unrelated names (`theme`, `evil-…`, `__odpl`, `__Host-theme`, out-of-range chunks, non-strings) get null.
  - It accepts exactly the names the removal rules accept.
- Serialization with Next's own serializer (`ResponseCookies` from `next/dist/compiled/@edge-runtime/cookies`, importable here):
  - each prefixed descriptor gives `Path=/`, `Secure`, a 1970 expiry and no `Domain`;
  - each unprefixed one has no `Secure`;
  - a bare-name deletion of a `__Host-` cookie has no `Secure`, which documents the defect.
- Source guard: each of the two `jar.delete(` calls takes the helper's result, and none takes a bare name.

## Mutations

4 of 4 killed, and each file was restored and checked by SHA-256.

| Mutation | Killed by |
| --- | --- |
| Bare `jar.delete(name)` in sign-out | the source guard |
| `secure: false` for a `__Host-` name | the descriptor and serialization tests |
| A `domain` added to the descriptor | the descriptor and serialization tests |
| Sign-in stale-cookie removal back to bare names | the source guard |

## Local headless Chromium check (desktop 1280×900 and mobile 390×844)

- The production build was served locally with the backend variables pointed at an unreachable loopback URL, so the backend sign-out call fails and is ignored.
- Chromium accepted a host-only `__Host-amplifygen3.session_token` (Secure, HttpOnly, Path=/) on `http://localhost`. It was set from a real Set-Cookie response (no `Domain`), not through `addCookies`, which Chromium rejected for this cookie.
- `/` and `/signin` showed "Your session has ended", and `/signin` showed the sign-out form.

| Run | Cookie after clicking Sign out | `/` afterwards |
| --- | --- | --- |
| Fixed code | none | guest mode (both viewports) |
| Bare-delete mutation (build restored afterwards) | `__Host-amplifygen3.session_token` still present (both viewports) | still "session has ended" |

## Not covered

- A real deployed backend and a real session.
- A deployed `https` origin.
- The live preview check remains.

The reopening of Task 4.1 and the erratum in `docs/evidence/auth/preview-email-auth.md` are in the evidence PR for the preview gate.
