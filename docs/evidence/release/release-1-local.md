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

## Validation

- Tests: 854 of 854 (765 before this PR), before and after the build. Lint: the one existing warning. Format, typecheck, `git diff --check` pass. `npm audit`: the same 3 high entries (GHSA-q747-mqgr-4gh7). API routes: `/api/health` and `/api/infer` only.
- Browser benches (headless Chromium, allow-listed harness): crypto 17 of 17, KMS vector 17 of 17, verifier 50 of 50.
- Guard updates: the Task 8.2 guards that pinned the two-variable read, the authenticated-only entry point and `persisted: true` now pin the three-variable read, the one guest-capable entry point and the actor-derived `persisted`. Two app-wide guards (`tests/bedrock-inference-guards.test.mjs`, `tests/kms-receipt-signer-guards.test.mjs`) exempt only `app/page.tsx` and `app/infer-form.tsx` from the plain words "answer" and "KMS", which the page must show; those files still get the code-level patterns, and `tests/inference-page.test.mjs` adds the page's own guards.
- Mutations: 15 of 15 killed, every file restored and checked by SHA-256. They covered an invalid session downgraded to guest, a guest receipt persisted, `persisted: true` for a guest, an answer before verification, the wrong key with two active keys, fallback keys (an unknown ID or a missing variable), prompt or answer written to storage or the URL, readiness skipped for guests, the chain-scope check removed, the store given to the guest service, a retired key selectable, and submit enabled over the limit.
