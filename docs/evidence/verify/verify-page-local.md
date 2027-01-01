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

## No request

The manifest is bundled from `public/keys/v1.json` (design 7.3 allows the bundled manifest), so the page makes no request while it verifies. Nothing is sent or stored. There is no `fetch`, beacon, socket, form action, server action, storage or URL use. The guards in `tests/verify-page.test.mjs` enforce this.

## Tests

`tests/verify-page.test.mjs` has 22 tests:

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
