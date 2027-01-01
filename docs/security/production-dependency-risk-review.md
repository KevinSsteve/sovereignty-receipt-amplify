# Production dependency risk review: Better Auth phone-number advisory

**Status:** proposed; effective only when the Product Owner records the decision in Task 14.1

This review does not record an acceptance. Until Task 14.1 records a decision, production stays blocked by [`dependency-risk-acceptance.md`](dependency-risk-acceptance.md), which covers development and `preview` only.

## 1. Facts

| Item             | Value                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Advisory         | [GHSA-q747-mqgr-4gh7](https://github.com/better-auth/better-auth/security/advisories/GHSA-q747-mqgr-4gh7)                                                 |
| Affected range   | `better-auth` `>=0.4.12-beta.7 <1.7.16`                                                                                                                   |
| Severity         | High                                                                                                                                                      |
| Affected feature | The phone-number plugin: a phone number could be saved on an account before it was verified, and phone verification codes shared storage with other flows |
| Upstream patch   | `better-auth` `1.7.16` (and `1.8.0-beta.5`)                                                                                                               |
| Installed path   | `@aws-amplifygen3/auth-js` `1.0.0` pins `better-auth` `1.7.7` exactly; `@aws-amplifygen3/db-js` `1.0.0` depends on that `auth-js`                         |
| `npm audit`      | 3 high entries, all this one advisory (`better-auth`, `auth-js`, `db-js`); no critical                                                                    |

**npm registry reads** (`npm view`, read-only, 2027-01-01T10:44Z):

| Package                    | Latest   | Published versions                                                                | Relevant dependency                        |
| -------------------------- | -------- | --------------------------------------------------------------------------------- | ------------------------------------------ |
| `@aws-amplifygen3/auth-js` | `1.0.0`  | `0.0.1`, `1.0.0`                                                                  | `better-auth` `1.7.7` (exact)              |
| `@aws-amplifygen3/db-js`   | `1.0.0`  | `0.0.1`, `1.0.0`                                                                  | `@aws-amplifygen3/auth-js` `1.0.0` (exact) |
| `better-auth`              | `1.7.32` | dist-tags: `beta` `1.8.0-beta.13`, `release-1.6` `1.6.35`, `release-1.4` `1.4.22` | —                                          |

The upstream fix exists, but no official Amplify Auth release has adopted it.

## 2. Exposure

- **Same configuration as preview:** production and preview share one `amplify.jsonc`. `backend.auth` enables only `emailAndPassword`, with `requireEmailVerification: true`, and has no `plugins` block. Production therefore runs the exact configuration already exercised in preview.
- **Feature not reachable:** there is no phone-number, SMS or OTP plugin, form field, route or flow in `app/` or `lib/`. The app calls only `createServerAuth(...).getUser()`.
- **Guard tests:** `tests/dependency-risk.test.mjs` fails the build if any phone, SMS or OTP configuration, field or route appears, if `auth-js` stops being exactly pinned, or if the recorded versions stop matching `package-lock.json`.
- **Compensating controls:** mandatory email verification; identity only from the server-authoritative `getUser()` lookup with `emailVerified === true`; only `email` and `password` read from sign-in requests; install scripts disabled (`npm ci --ignore-scripts`).

## 3. Options

| Option | Description                                                | Consequence                                                                               |
| ------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A      | Accept for production with conditions                      | Production can ship on the critical path; the advisory stays disclosed                    |
| B      | Wait for an official `auth-js` release that adopts the fix | No date is known; risk of no production site by the submission deadline (15 January 2027) |
| C      | Override `better-auth` with npm `overrides`                | Remains prohibited: compatibility with `auth-js` `1.0.0` is not established               |

## 4. Recommendation: option A, with conditions

1. No phone, SMS or OTP plugin, field or route, enforced by the existing guards.
2. Recheck npm at Task 14.1, before Task 14.4 and before Task 15.4.
3. Upgrade to the first official release that adopts `better-auth` `1.7.16` or later, then run `npm audit`, the full test suite and a preview check.
4. Any new high or critical advisory blocks the release.
5. Disclose the accepted advisory in the README security section.
6. The acceptance ends at the first official fix or at the end of judging, whichever comes first.

## 5. Decision

Not recorded. The Product Owner records it in Task 14.1.
