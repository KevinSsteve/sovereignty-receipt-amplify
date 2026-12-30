# Dependency risk acceptance: Better Auth phone-number advisory

**Scope:** temporary and narrow. It covers development and the `preview` environment only. It is **not** an acceptance for production or competition submission.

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

`npm audit` still reports two high findings: `better-auth` itself, and `@aws-amplifygen3/auth-js` because it depends on it. The finding is **not** suppressed, overridden or hidden.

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
- `npm audit` was run and reports exactly these two high findings and nothing else.

## Required follow-up

1. Recheck for a new official `@aws-amplifygen3/auth-js` release before any preview-backend release, before production, and before competition submission.
2. **Remove this exception** as soon as an official compatible `@aws-amplifygen3/auth-js` release adopts `better-auth` `1.7.16` or later, by upgrading to it and re-running `npm audit`.
3. **Enabling any phone-number, SMS or phone OTP feature invalidates this exception and blocks release.**
4. Any additional or different high or critical audit finding also blocks the pull request.
5. This document is not an acceptance for production. Production needs its own review.
