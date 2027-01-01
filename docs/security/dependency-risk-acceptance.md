# Dependency risk acceptance: Better Auth phone-number advisory

**Scope:** temporary and narrow. It covers development and the `preview` environment only. It is **not** an acceptance for production or competition submission.

**Production (2027-01-01):** production is now covered by a separate production decision, option A with six conditions: [`production-dependency-risk-review.md`](production-dependency-risk-review.md). The scope of this document is unchanged.

**Status (2026-12-30):** the Product Owner accepted this exception for `preview` only, and it was exercised there by preview deployment `tt0hx0gtbx`. Before that deployment, `auth-js` `1.0.0` was still the newest official release, it still pinned `better-auth@1.7.7`, and `npm audit` still reported only this advisory. **The exception remains prohibited for production.**

Recorded versions: @aws-amplifygen3/auth-js=1.0.0; better-auth=1.7.7

## The finding

| Item | Value |
|---|---|
| Direct package | `@aws-amplifygen3/auth-js` `1.0.0` (exact pin in `package.json`), Apache-2.0 |
| Vulnerable transitive package | `better-auth` `1.7.7`, which `auth-js@1.0.0` pins exactly |
| Advisory | [GHSA-q747-mqgr-4gh7](https://github.com/better-auth/better-auth/security/advisories/GHSA-q747-mqgr-4gh7) |
| Affected range | `>=0.4.12-beta.7 <1.7.16` |
| Severity | High |
| Affected feature | Better Auth's phone-number plugin. A phone number could be saved on an account before it was verified, and phone verification codes shared storage with other flows |
| Upstream patch | `better-auth` `1.7.16` (and `1.8.0-beta.5` on the beta line), per the official advisory |
| Supported fix through Amplify | None yet. `@aws-amplifygen3/auth-js@1.0.0` is the latest official Amplify Auth package, and it pins `better-auth@1.7.7` exactly, so the upstream patch is not available through the official package |

`npm audit` reports `better-auth` itself, `@aws-amplifygen3/auth-js` because it depends on it, and, since Task 7.2, `@aws-amplifygen3/db-js` because it depends on `auth-js`. That is three high entries for one advisory (see "Server database path" below). The finding is **not** suppressed, overridden or hidden.

The upstream fix exists, but the official Amplify Auth package has not adopted it. **Manually overriding the transitive `better-auth` version (for example with npm `overrides`) is prohibited**, because its compatibility with `auth-js@1.0.0` has not been established. The official Amplify Auth package stays.

## Why the affected feature is unreachable

- The app enables only `emailAndPassword` in `amplify.jsonc` `backend.auth`. It has no `plugins` block, so no phone-number, SMS, phone OTP or email OTP plugin is configured.
- The app has no phone-number form field, route, server action, account-recovery flow or SMS code. The only sign-in and sign-up inputs are an email address and a password.
- The advisory concerns the phone-number plugin. The app never enables it, and it does not call any phone-number API of the SDK.
- The app only calls the documented `createServerAuth(...).getUser()` lookup.

## Compensating controls

- Email verification is required (`requireEmailVerification: true`) before sign-in is accepted.
- Identity comes only from the server-authoritative `getUser()` lookup, and it fails closed unless `emailVerified === true`.
- Request fields other than `email` and `password` are never read.
- Guard tests (`tests/dependency-risk.test.mjs`) fail the build if any phone, SMS or OTP configuration, form field or route appears, if `auth-js` stops being exactly pinned, or if the versions in this document stop matching `package-lock.json`.
- Install scripts stay disabled (`npm ci --ignore-scripts`).

## Verification performed

- `amplify.jsonc` contains no `plugins` block and no `phone`, `sms` or `otp` key or value.
- `app/` and `lib/` contain no phone-number field, route or flow.
- `npm audit` was run and reported exactly these two high findings and nothing else, before Task 7.2. Since Task 7.2 it reports three high entries, all for this one advisory (see "Server database path").

## Server database path (Task 7.2, preview development only)

Recorded server database path: @aws-amplifygen3/db-js=1.0.0; pg=8.23.1; ipaddr.js=2.5.0

**Date:** 2026-12-30. These three packages were added for the guest admission adapter (`lib/server/`). Each is an exact pin, and install scripts stay disabled.

| Package | Version | Licence | Install script | Audit finding | Notes |
| --- | --- | --- | --- | --- | --- |
| `@aws-amplifygen3/db-js` | `1.0.0` | Apache-2.0 | none | **Inherits GHSA-q747-mqgr-4gh7** through `@aws-amplifygen3/auth-js` | Official Amplify Gen 3 database connector, the latest release. Its only dependency is `auth-js` `1.0.0`, the same exact version this app pins, so the lock file keeps a single `auth-js` and a single `better-auth` `1.7.7` |
| `pg` | `8.23.1` | MIT | none | none | node-postgres, the latest release. 12 small transitive packages (`pg-*`, `postgres-*`, `pgpass`, `split2`, `xtend`; MIT or ISC). `pg-cloudflare` is optional. No install script anywhere in the tree |
| `ipaddr.js` | `2.5.0` | MIT | none | none | The latest release, with no dependencies. Used only for address syntax and category classification |

**Audit effect, not hidden:** `npm audit` now reports **three** high entries instead of two: `better-auth`, `@aws-amplifygen3/auth-js` and `@aws-amplifygen3/db-js`.

- **Same advisory:** all three entries are the same advisory, GHSA-q747-mqgr-4gh7 in `better-auth` `1.7.7`, reached through one installed copy. `db-js` only adds a third dependency path.
- **Nothing new:** there is no new distinct advisory and no critical finding. `pg` and `ipaddr.js` have no finding.
- **Not suppressed:** nothing is suppressed or overridden.

**Why the acceptance still holds:** `db-js` uses `auth-js` only for AWS credential signing of the relay token. No phone-number, SMS or OTP feature exists, and the guard tests above still enforce that across `app/` and `lib/`, including the new `lib/server/` modules.

**Server-only use:**
- `db-js`, `pg` and `ipaddr.js` are imported only under `lib/server/`.
- No `app/` file or client module imports them or `lib/server/` (`tests/usage-admission-guards.test.mjs`).
- No route uses the adapter yet, so the browser bundle and the deployed preview are unchanged.

**Build exposure of the guest HMAC key:** `SOVEREIGNTY_GUEST_HMAC_KEY` uses Amplify scope `ALL`, because the Next.js runtime needs it. The build therefore receives it too, so code that runs during the build could read it.
- **Accepted boundary:** this is accepted under the build-role trust boundary (design TB-6A), the same one that already gives the build every environment-role permission.
- **Controls:** the same controls apply: `npm ci --ignore-scripts`, exact pins, lockfile review, approved commits only, and a fixed `deploy.build` command that prints no environment variables.
- **Live gate:** the build logs are searched for the exact test secret during the live Task 7.2 gate.

**Scope:** this extension is accepted for **preview development only**. **Production remains blocked** until either an official Amplify Auth/db-js release adopts `better-auth` `1.7.16` or later, or a separate production review accepts the path.

**Guards** (`tests/dependency-risk.test.mjs`):
- the three packages stay exactly pinned and match this document;
- `db-js` depends only on the pinned `auth-js`;
- the lock file holds exactly one `auth-js`;
- no package other than the pre-existing `esbuild` declares an install script.

## Required follow-up

1. Recheck for a new official `@aws-amplifygen3/auth-js` release before any preview-backend release, before production, and before competition submission.
2. **Remove this exception** as soon as an official compatible `@aws-amplifygen3/auth-js` release adopts `better-auth` `1.7.16` or later, by upgrading to it and re-running `npm audit`.
3. **Enabling any phone-number, SMS or phone OTP feature invalidates this exception and blocks release.**
4. Any additional or different high or critical audit finding also blocks the pull request.
5. This document is not an acceptance for production. Production needs its own review.
