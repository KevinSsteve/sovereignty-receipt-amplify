# Release 1 local evidence: Tasks 8.4, 10.1 and 10.2

**Status:** local implementation only (2027-01-01). No AWS command, deployment, variable write, model, KMS, database, CloudTrail or log activity. Tasks 8.4, 10.1 and 10.2 stay `[ ]` until the preview gate.

## Task 8.4: signing key per environment (design section 6.5)

- The receipt runtime (`lib/server/receipt-runtime.mjs`) reads exactly three variables, by name and through property descriptors only: `SOVEREIGNTY_KMS_KEY_ARN`, `SOVEREIGNTY_APPLICATION_VERSION` and `SOVEREIGNTY_SIGNING_KEY_ID`. The key ID must be a strict 32-byte base64url value. There is no fallback.
- `selectSigningKey(manifest, keyId)` (`lib/server/receipt-signing-key.mjs`) replaces `selectActiveSigningKey`. It requires exactly one manifest key with that `key_id`, and its status must be `active`. Several active keys are allowed. A missing, malformed, unknown or retired key ID makes the runtime not ready, so the pipeline answers 503 `SERVICE_UNAVAILABLE` before admission.
- Readiness runs the existing `importManifestKey` check on the selected key only. The signer factory serves only that key ID. Both receipt services get the key ID explicitly.
- The verifier still accepts every manifest key by `key_id`. `public/keys/v1.json` is unchanged.
- **Next preview deployment:** it must set `SOVEREIGNTY_SIGNING_KEY_ID` to `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4` (plaintext). Without it, every request gets 503 before admission.

## Task 10.1: guest receipts

- `/api/infer` uses one entry point, `runReceiptPreInvocationPipeline`. No session cookie means guest. A session that is present but does not verify stays 401 `INVALID_SESSION` and is never downgraded.
- The receipt-readiness check runs for both actors, before the guest source is read and before admission.
- Guest admission is the unchanged Task 7.2 path: `CloudFront-Viewer-Address` only, HMAC pseudonym, 5 per hour and the shared 100 per day.
- `lib/server/guest-receipt.mjs` builds a schema 2.0 guest payload (`chain_scope` `none`, `sequence` and `previous_receipt_hash` null), signs it, verifies it against the manifest and the selected key, and checks that the verified copy signs exactly the payload built. It has no store and imports no database module.
- The handler sends authenticated actors to `create()` and guests to `createGuest()`. The envelope's chain scope must match the actor (`user` or `none`). The success body is exactly `{answer, receipt, persisted}`, and `persisted` is `false` for a guest. A signing failure is 503 `NO_RECEIPT` with no answer.
- Logging is unchanged: the allowlisted fields only. No address, pseudonym or content.

## Task 10.2: the `/` page (design section 4.1)

- `app/page.tsx` (server) derives only a `signedIn` boolean from the authoritative session lookup. `app/infer-form.tsx` (client) holds the prompt and the answer in component state only.
- Helpers in `lib/ui/inference-client.mjs` (no imports): the UTF-8 byte count against 4,000 bytes, the one request (same-origin `POST /api/infer`, JSON body `{prompt}`, no query string), the fixed message for each stable error code, the receipt summary and the JSON download.
- Submit is disabled while a request is pending and while the prompt is not sendable. There is no automatic retry. The page adds no API route and no third-party script. The section 14 claim limitation is on the page.

### Local browser check

Headless Chromium through Playwright, served by route interception from the built `.next` output (origin `https://app.test`, every other origin aborted). The first `/api/infer` answer was the real local server's 503 `POLICY_UNAVAILABLE` (no Bedrock variables locally). The second was a synthetic guest receipt signed by a local test key.

| Check | Desktop 1280×900 | Mobile 390×844 |
| --- | --- | --- |
| Byte count for `Synthetic €😀 prompt` | 24 / 4,000 | 24 / 4,000 |
| 4,001 bytes: "too long" and submit disabled | yes | yes |
| Error view: fixed message plus request ID | yes | yes |
| Success view: answer, 7 summary rows, "not stored" | yes | yes |
| Download equals the receipt JSON | yes | yes |
| URL after use | `https://app.test/` | `https://app.test/` |
| localStorage, sessionStorage, cookies | empty | empty |
| Horizontal overflow | none | none |
| Requests | `GET /`, route prefetches, `POST /api/infer` with body `{"prompt":…}` only | same |

A live signed-in and guest check with real receipts is part of the preview gate.

## Readiness-plan correction (backend branch)

The local CLI help (AWS CLI 2.44.10: `aws amplifygen3 deploy help`, `branch help`, `branch get help`) says Amplify picks `production` in the production environment and `source-upload` in any other environment, and that in production only the `production` branch is accepted. So a manual upload does **not** use `source-upload` in every environment. `APPROVED_BACKEND_BRANCH.production` stays `production`, and the code is unchanged. Because this is documentation rather than a readback, the plan now makes it a blocker for P-3: a separately authorized read-only check confirms the branch name before the production role is rendered.

## Review round 1 (2027-01-01)

Changes made for the review of PR #46 (head `9dbaa50`). All are local; no AWS activity.

- **46-1 bundle marker.**
  - The bundle test no longer forbids `eu-in-region-v1",decision`. That string is the public receipt schema, which `/verify` must bundle, so the test failed once combined with PR #47.
  - It now forbids `processingRegions` (`lib/inference/policy.mjs`) and `policyDecision` (`lib/server/authenticated-receipt-payload.mjs`). A new test checks that each marker exists in its server module and in no module under `lib/schema`, `lib/crypto` or `lib/ui`.
  - Without `.next/static`, the bundle test reports itself as skipped through `t.skip`.
- **46-2 unstored guest receipts.**
  - Both `/verify` links on `/` open in a new tab (`target="_blank"`, `rel="noopener noreferrer"`).
  - The page state is the pure `nextPageState` in `lib/ui/inference-client.mjs`. A submission and a failure keep the last success (answer, receipt and the prompt sent), and a failure is shown next to it. Only a new success replaces it.
  - The guest note says that sending another prompt or leaving the page discards the current guest receipt.
  - The download's object URL is revoked after 60 seconds (`DOWNLOAD_URL_LIFETIME_MS`), not at once.
- **46-3 prompt handling.**
  - The textarea has no `name`, so a native submission before hydration carries no prompt.
  - The textarea is read-only while a request is pending.
  - The success view shows the prompt that was sent, from component state only.
- **46-4 ended session.**
  - `/` uses `sessionViewFrom({configured, authenticated, sessionCookieCount})`, the same rule as `/signin`, and passes two booleans (`signedIn`, `sessionEnded`).
  - For an ended session, the form shows "Your session has ended" with a link to `/signin` instead of the guest text.
  - `/signin` now also shows the sign-out form when `expired` is true.
- **46-5 session probe fails closed.** Stage 5 treats every `hasSessionCookie()` result other than exactly `false` as a present session: it runs the lookup, and returns 401 unless the session verifies. Tests cover `true`, `1`, `"true"`, `{}`, `undefined`, `null`, `"false"` and `0`. No fake needed changing; all already return booleans.
- **46-6 selected-key tests.**
  - New behavioral unit test: a manifest with two active keys, the first selected, and a fully valid envelope signed by the second key under its own key ID. `verifySignedEnvelope` returns null.
  - New service-level tests: the authenticated path gives `NO_RECEIPT` with zero inserts, and the guest path gives `NO_RECEIPT`.
  - The comment near the stale-envelope test was corrected. A new test covers the exact, chained, sequenced, hash-mismatch and key-mismatch cases of `isExactGuestEnvelope`.
- **46-7 wording.** The lede now says "The application declares one fixed model and one AWS Region for every request and returns the answer only with a receipt signed by AWS KMS…".

### Residual note (46-8, no code change)

- `lib/auth/server.ts` calls `createServerAuth` without `storageKey`. The SDK would therefore also read the fallback jar cookie `__Host-backend-auth-token.session`, which `isSessionCookieName` does not recognize.
- The app never sets that cookie, because sign-in uses server actions. So a request carrying only that cookie is treated as a guest.
- Revisit this if the browser auth client is ever used.

### Local checks after the review

Local servers (`next start`, no AWS variables) fed the headless browser through route interception.

**Ended session.** A second local server had `AMPLIFY_BACKEND_URL=http://127.0.0.1:9` (an unreachable loopback address) and a synthetic `amplifygen3.session_token` cookie. With it:
- `/` showed "Your session has ended" and not the guest text;
- `POST /api/infer` answered 401 `INVALID_SESSION`;
- `/signin` showed the "Your session has ended" section with its sign-out form.

Without the cookie, `/` showed guest mode.

**Headless results** (desktop 1280×900 and mobile 390×844, same results on both; served from the combined build of PRs #46 and #47):
- The `/verify` link on load had `target="_blank"` and `rel="noopener noreferrer"`. The success-view link is covered by the source guard.
- The textarea has no `name`. It was read-only while the request was pending and editable afterwards.
- The success view showed the sent prompt, including its line break.
- The download equalled the receipt, and the object URL was not revoked within 1.5 seconds.
- A second request answered 429. Its fixed message and request ID appeared next to the kept success, and the original prompt stayed shown.
- The guest note was present.
- Storage and cookies stayed empty, the URL stayed `/`, and there was no horizontal overflow.

### Note for Task 12.1 (no change now)

`npm run check` runs the tests before the build, so the bundle tests skip there. Task 12.1 must run the tests again after the build.

## Validation

- Tests after review round 1, from a clean `npm ci --ignore-scripts`: 875 tests. Before the build: 874 passed and 1 skipped (the bundle test, with no build output). After the build: 875 of 875, 0 skipped. Lint: the one existing warning. Format, typecheck and `git diff --check` pass. `npm audit`: the same 3 high entries (GHSA-q747-mqgr-4gh7). API routes: `/api/health` and `/api/infer` only.
- Combined tree with PR #47 (`git merge-tree --write-tree`, tree `d9c840f9fe419b81f8ec6dc9537f15a746d33005`, throwaway worktree never pushed): 906 tests. Before the build: 904 passed and 2 skipped. After the build: 906 of 906.
- Initial round: 854 of 854.
- Browser benches (headless Chromium, allow-listed harness): crypto 17 of 17, KMS vector 17 of 17, verifier 50 of 50.
- Guard updates: the Task 8.2 guards that pinned the two-variable read, the authenticated-only entry point and `persisted: true` now pin the three-variable read, the one guest-capable entry point and the actor-derived `persisted`. Two app-wide guards (`tests/bedrock-inference-guards.test.mjs`, `tests/kms-receipt-signer-guards.test.mjs`) exempt only `app/page.tsx` and `app/infer-form.tsx` from the plain words "answer" and "KMS", which the page must show; those files still get the code-level patterns, and `tests/inference-page.test.mjs` adds the page's own guards.
- Review mutations: 6 of 6 killed, each restored and checked by SHA-256:
  - a submission clearing the last success (the former `setOutcome(null)`);
  - synchronous `revokeObjectURL`;
  - `name="prompt"` restored;
  - `=== true` restored in stage 5;
  - the selected-key comparison removed from `verifySignedEnvelope`, killed by the behavioral test alone;
  - the old bundle marker restored, killed in the combined post-build run.
- Initial mutations (rerun after the review, with updated target strings): 15 of 15 killed, every file restored and checked by SHA-256. They covered an invalid session downgraded to guest, a guest receipt persisted, `persisted: true` for a guest, an answer before verification, the wrong key with two active keys, fallback keys (an unknown ID or a missing variable), prompt or answer written to storage or the URL, readiness skipped for guests, the chain-scope check removed, the store given to the guest service, a retired key selectable, and submit enabled over the limit.
