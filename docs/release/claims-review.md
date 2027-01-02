# Task 12.3: claim review (Release 1 candidate)

**Date:** 2027-01-02. **Scope:**
- the UI (`app/`, `lib/ui/`), the page metadata, and the receipt labels and fields;
- the README (rewritten in Task 13.1 and reviewed here) and `docs/operations/`;
- the code comments that users or reviewers read, the key manifest and the error messages.

**Search (case-insensitive):** attestation, confidential computing, EU-only, EU data, data residency, zero retention, no retention, never retained, never leaves, sovereign, sovereignty, guarantee, proves, ensures, compliant, GDPR, private, secure, tamper-proof, in Ireland, inference Region, processed in and runs in. The review also looked for any wording that presents the application Region as the effective inference Region (Region, `eu-west-1`, EU, geography, retention, stored).

**Standard:**
- design section 14 (the explicit claim limitations);
- requirement 6.6: say only that the application does not persist prompts or responses, and make no provider-level zero-retention claim.

Where relevant, the wording must carry the boundaries for the global CDN, CloudTrail, key trust, chain completeness and AWS retention.

**Result:** 24 hits reviewed. 16 are accurate, 3 needed qualification, 1 was wrong and 4 are signed receipt values that cannot change. 4 changes were made: 3 to the UI and the README rewrite.

## Findings

| # | Location | Text | Verdict | Change |
| --- | --- | --- | --- | --- |
| 1 | `app/page.tsx` eyebrow | "Sovereign AI Cloud · Hackathon MVP" | Needs qualification. It reads as a product category claim ("sovereign cloud") that the receipt does not establish | **Changed** to "Verifiable AI receipts · Hackathon MVP" |
| 2 | `app/page.tsx` `<h1>`, `app/layout.tsx` title; `application.name` in the receipt | "Sovereignty Receipt" | Accurate as a **name**. The same page states what a receipt proves and does not prove, directly below the form, and the README explains the name in section 1 | None. The name is also a signed value (`application.name`) |
| 3 | `app/layout.tsx` description | "AI answers with signed, independently verifiable receipts." | Accurate. Anyone can verify with the public key, and key trust is stated on `/verify` and in the README | None |
| 4 | `app/page.tsx` lede | "The application declares one fixed model and one AWS Region for every request …" | Accurate: it says "declares", not "runs in" | None |
| 5 | `app/page.tsx` | "What a receipt proves, and what it does not" and the two paragraphs below it | Accurate and bounded. They cover attestation, model correctness, the operator's code, build, deployment and AWS configuration, the destination Region, chain completeness, provider retention exceptions, EU-only delivery, guessable text and key trust | None |
| 6 | `app/verify/page.tsx` lede | "Nothing you paste or choose here leaves your device." | Accurate: 0 requests after the page loads (Task 12.2 AT-1, AT-8) | None |
| 7 | `app/verify/page.tsx` limitation list | "does not prove the actual destination Region without separate AWS evidence"; "global CDN, and TLS may terminate outside the EU"; "… IAM or CloudTrail configuration was honest"; "Provider non-retention is bounded by AWS documentation and terms"; key trust | Accurate. It carries the CDN, CloudTrail, key-trust, chain and retention boundaries | None |
| 8 | `app/verify/verify-form.tsx` summary | "Declared by this verified receipt: …" | Accurate: it says "declared" | None |
| 9 | `app/verify/verify-form.tsx` comment | "runs in this browser tab" | Accurate (the verifier, not inference) | None |
| 10 | `app/receipts/page.tsx` | "Receipt storage and export are intentionally absent from this scaffold." Eyebrow "Placeholder" | **Wrong**: signed-in receipts are stored | **Changed** to "The list and JSON export of your stored receipts come in a later release. Signed-in receipts are already stored in your own chain; download each one from the home page when you receive it." The eyebrow is now "Coming later" |
| 11 | `lib/ui/inference-client.mjs` receipt summary | Labels "Policy", "Model", "Region" | Needs qualification. "Region" next to `eu-west-1` can read as the effective inference Region | **Changed** to "Declared policy", "Declared model", "Declared Region" (design 4.1 lists the fields, not the labels). The guard in `tests/inference-page.test.mjs` was updated narrowly |
| 12 | `lib/ui/inference-client.mjs` `POLICY_DENIED` | "The request asked to change the model, Region or policy. The application does not allow that." | Accurate | None |
| 13 | `lib/ui/inference-client.mjs` `NO_RECEIPT`, `RECEIPT_PERSISTENCE_FAILED` | "The answer could not be signed, so it is not shown. …", "The receipt could not be stored …" | Accurate (AT-6) | None |
| 14 | `app/infer-form.tsx` | "Your receipts are stored in your own chain." "Guest receipts are not stored …" "Not stored: this guest receipt exists only in this page." | Accurate (AT-2, AT-7) | None |
| 15 | `lib/ui/verify-client.mjs` | "not a valid Sovereignty Receipt"; "No chain: a guest receipt is not stored or chained" | Accurate (name; guest behavior) | None |
| 16 | `app/signin/actions.ts` comments | "Secure" (cookie attribute) | Accurate, technical | None |
| 17 | `docs/operations/release-checks.md` | "a secure context for Web Crypto" | Accurate, technical | None |
| 18 | `public/keys/v1.json` | Key fields only | No claim | None |
| 19 | Old `README.md` | "In-Region model"; "a receipt is not a build-proven attestation"; dated deployment notes | Mostly accurate, but stale and written for the builder | **README rewritten** (Task 13.1). The new text was reviewed against section 14: it says "declared" for every policy, model and Region value, states requirement 6.6 in its own words, reproduces section 14 in full, names the Bedrock CSAM retention exception, and names what the access logs hold |
| 20 | Receipt `policy.id` (schema 2.0) | `eu-in-region-v1` | **Signed value; cannot change.** It is the application's declared policy ID, not a certification | Explained in README section 4 as a declared value |
| 21 | Receipt `inference.requested_geography` | `EU` | **Signed value; cannot change.** A requested policy, not where AWS processed the request | Explained in README section 4 |
| 22 | Receipt `inference.routing_mode`, `source_region`, `application.region` | `in-region`, `eu-west-1`, `eu-west-1` | **Signed values; cannot change.** The routing mechanism the application used. The payload omits `effective_region` on purpose (design 6.1) | Explained in README section 4 |
| 23 | Schema 1.0 `policy.id` (`lib/schema/receipt.mjs`, historical KMS vector) | `eu-only-v1` | **Signed historical value; cannot change.** No new receipt uses it. Listed for the reviewer: "EU-only" in a historical policy ID is a label of the earlier profile-based policy, not a delivery claim | None. README section 4 says schema 1.0 is historical |
| 24 | `lib/schema/receipt.mjs` comment | "policy `eu-only-v1`" | Accurate (it describes the historical schema) | None |

## Not yet reviewable

The article draft (Task 15.2) and the video script (Task 15.1) do not exist yet. Task 12.3 runs again for them before submission.
