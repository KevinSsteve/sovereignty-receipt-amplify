# Verify page local evidence (Task 9.1)

**Status:** local implementation only (2027-01-01). No AWS activity of any kind. Task 9.1 stays `[ ]` until the preview gate (AT-1 and AT-8 in preview on current mobile and desktop browsers).

## What was built

- `app/verify/page.tsx`: the static page, with the R10.6 claim limitation. Its one link has prefetch turned off.
- `app/verify/verify-form.tsx` (client) provides:
  - receipt input by paste or file;
  - an optional predecessor, by paste or file;
  - optional exact prompt and response text;
  - separate verdicts for schema, payload hash, key, signature, chain link, prompt binding and response binding.
- `lib/ui/verify-client.mjs` is pure and imports only `lib/crypto/content-binding.mjs`, `lib/crypto/receipt-verifier.mjs` and `lib/schema/receipt.mjs`.
  - A receipt the strict parser refuses (schema 1.0 or 2.0 only, 32 KiB, depth, duplicate keys, Unicode) gives a local error. It is never evaluated as valid.
  - A file larger than 32 KiB or not valid UTF-8 is refused locally.
- Styles live in a CSS module (`app/verify/verify.module.css`). `globals.css` is unchanged.

## No request, and an approved deviation from design 7.3

The page makes no request while it verifies, and nothing is sent or stored. There is no `fetch`, beacon, socket, form action, server action, storage or URL use, and the one link has prefetch turned off. The guards in `tests/verify-page.test.mjs` enforce this.

**Approved deviation (Product Owner, 2027-01-01).**
- Design 7.3 step 3 says the key comes "from bundled export data or `/keys/v1.json`". A manifest imported into the page bundle is neither. The first version of this document wrongly said that design 7.3 allows it.
- The Product Owner approved the deviation. The bundled copy is built from the same `public/keys/v1.json` that is served at `/keys/v1.json`, and the page makes no request.
- Design 7.3 step 3 now carries the dated note: "(Amended 2027-01-01, Task 9.1.) The /verify page uses the manifest from public/keys/v1.json bundled at build time, the same file served at /keys/v1.json, and makes no request."

## Tests

`tests/verify-page.test.mjs` had 22 tests in the initial round (31 after the review):

- **Vectors that verify:**
  - the real preview KMS vector (schema 1.0), checked against the committed manifest;
  - every local v1 and v2 vector, including the guests (`chain_scope` `none`, chain "not applicable"), the chained receipts and a cross-version chain link.
- **AT-1 mutations that fail:**
  - a signed semantic value: the model, Region and policy are refused by the schema, and a token count fails the signature;
  - the recorded KMS semantic change, changed signature and malformed DER;
  - an altered signature;
  - a receipt checked against the wrong manifest;
  - one changed word of the prompt and of the response, each a binding mismatch while the signature stays valid.
- Whitespace and key order do not change the verdict.
- Malformed input (13 variants plus non-string values) gives a local error, never a verdict.

Mutations: 7 of 7 killed, with every file restored and checked by SHA-256. They were:

- a manifest fetched from another origin;
- a receipt beacon;
- the receipt written to storage;
- a malformed receipt evaluated anyway;
- a binding verdict that ignores the supplied text;
- `verified` that ignores the signature;
- the link prefetch turned back on.

## Review round 1 (2027-01-01)

Changes made for the review of PR #47 (head `a0b221a`). All are local; no AWS activity.

- **47-1 stale verdicts.**
  - The page state is the pure `nextVerifyState` in `lib/ui/verify-client.mjs`.
  - Every input change and every file load bumps a revision and clears the result.
  - A verification records the revision it started from. Its result is discarded if any input changed while it ran.
- **47-2 predecessor messages.**
  - `predecessorNote` shows the malformed-predecessor hint only for a `mismatch`.
  - A predecessor supplied with a `first`, `not_applicable` or `current_invalid` verdict gets a neutral note that it was not used, with the reason.
  - The mismatch label is now "The supplied predecessor does not verify or does not link to this receipt".
- **47-3 claim limitation.** The page keeps the R10.6 sentence and adds the design section 14 and 6.2 limitations:
  - a short or guessable text can be confirmed from the public salt and hash;
  - the receipt does not prove the actual destination Region without separate AWS evidence;
  - content delivery uses a global CDN, and TLS may terminate outside the EU;
  - it does not prove that the operator's source, build, deployment, IAM or CloudTrail configuration was honest;
  - provider non-retention is bounded by AWS documentation and terms;
  - the key is trustworthy only through the public repository, the live domain or an independently obtained fingerprint.

  The text avoids the words the app-wide guards forbid, and those guards are unchanged. The hint now also explains that pasted line breaks become LF, so CRLF text will not match.
- **47-4 unverified display.**
  - While the receipt does not verify, the binding rows use the neutral tone, with "Matches this receipt's hash, but the receipt does not verify" (or the mismatch equivalent).
  - The summary line is labelled "Declared by the receipt, not verified".
- **47-5 file input.** `file.size` is checked against the 32 KiB limit before the file is read. A failed read shows `FILE_UNREADABLE`.
- **47-6 AT-1 tests.**
  - New mutations of signed fields the schema does not pin: `provider_request_id`, `issued_at`, `content_binding.input_hash` and `usage.output_tokens`.
  - `receipt_hash` is recomputed each time. The test asserts payload hash `match`, signature `invalid` and `verified` false.
  - The bundle test reports itself as skipped through `t.skip` when there is no build output.
- **47-7** The deviation above is now recorded accurately.

### Headless check after the review

Desktop 1280×900 and mobile 390×844, with the same results on both, served from the combined build of PRs #46 and #47:
- The real KMS vector gave "Signature verified". Editing the prompt, the receipt or the predecessor removed the verdict panel at once.
- The KMS vector supplied with a predecessor gave "First receipt of its chain" and the neutral note "The supplied predecessor was not used: this is the first receipt of its chain…". A malformed predecessor gave the same neutral note, with no malformed hint.
- The KMS semantic-change vector gave "This receipt does not verify". The prompt row was neutral, with "…and the receipt does not verify", and the summary said "Declared by the receipt, not verified".
- A file load cleared the result. A 40,000-byte file was refused with the size message before it was read.
- All 6 limitation items were present.
- No request after the page loaded. Storage and cookies stayed empty, the URL stayed `/verify`, and there was no horizontal overflow.

### Validation after the review

- From a clean `npm ci --ignore-scripts`: 796 tests. Before the build: 795 passed and 1 skipped (the bundle test). After the build: 796 of 796.
- Format, typecheck and `git diff --check` pass. Lint: the one existing warning. `npm audit`: the same 3 high entries. API routes: `/api/health` and `/api/infer` only.
- Identifier scan: 190 files, 0 hits. Secret scan: 0 hits.
- Combined tree with PR #46: 906 tests. Before the build: 904 passed and 2 skipped. After the build: 906 of 906.
- Review mutations: 4 of 4 killed, each restored and checked by SHA-256. They were: the result not cleared on input change, a textarea bypassing `changed()`, the malformed-predecessor hint shown for `first`, and one claim phrase dropped.

## Initial round

## Local browser check

Headless Chromium through Playwright, served by route interception from the built `.next` output. Every other origin was aborted.

| Check | Desktop 1280×900 | Mobile 390×844 |
| --- | --- | --- |
| Real KMS vector | "Signature verified", 7 verdicts | same |
| KMS semantic change | "does not verify", signature invalid | same |
| Malformed text | local error | local error |
| File input | loads the receipt | loads the receipt |
| Storage, cookies, URL | empty; `/verify` | same |
| Horizontal overflow | none | none |

The only request after the page loaded was a Next.js prefetch of `/` for the "Return home" link, which carries no receipt data. That link now has prefetch turned off.
