# Sovereignty Receipt

## 1. What it is

When an AI answer matters, the person who receives it often cannot tell which model the application used, under which declared policy, or whether the text was changed afterwards. Sovereignty Receipt is a small web application for that person. Every answer comes with a receipt signed by AWS KMS. The receipt binds the declared model, Region and policy, the provider's token counts, and salted hashes of the prompt and the answer. Anyone can check it later, in the browser, against a public key. The promise is simple: **no receipt, no answer.** If the application cannot sign and, for signed-in users, store the receipt, it does not show the answer.

"Sovereignty Receipt" is the product name. What a receipt proves, and what it does not, is stated in section 6 and on every page of the application.

**Status (2027-01-02):** Release 1 runs in the `preview` environment and passed its acceptance tests there (section 11). Production is pending Tasks 14.3 to 14.5.

- Preview: https://preview-ubad--sovereignty-receipt.amplify.app
- Production: the URL is added here after the first production deployment (Task 14.4).

It was built for the AWS "Amplify Your Ideas" hackathon with Next.js and AWS Amplify Gen 3.

## 2. How it works

1. **Ask.** On `/`, a guest or a signed-in user sends a prompt (at most 4,000 UTF-8 bytes). The request carries only the prompt. The model, Region and policy are fixed on the server, and a request that tries to change them is refused with `403 POLICY_DENIED`.
2. **Sign.** The server calls Amazon Bedrock, builds the receipt, and signs it with AWS KMS (`ECDSA_SHA_256`, key `ECC_NIST_P256`).
3. **Store or not.** For a signed-in user, the receipt is appended to that user's chain in the database before the answer is released. A guest receipt is never stored.
4. **Download.** The page shows the answer, a receipt summary and a button that downloads the receipt as JSON.
5. **Verify.** On `/verify`, anyone can check the receipt in the browser. Nothing they paste or choose leaves their device.

![The home page after a guest prompt: the answer, the receipt summary and the download button](docs/images/home-guest-receipt.png)

![The verifier with a verified receipt and both content bindings matching](docs/images/verify-verified.png)

The screenshots show the release-candidate interface with a real receipt issued by the preview on 2027-01-02 for a synthetic prompt (see [`docs/images/README.md`](docs/images/README.md)).

## 3. Architecture and trust boundaries

| Part | What it does | Trust boundary |
| --- | --- | --- |
| **AWS Amplify Gen 3 hosting and compute** (`eu-west-1`) | Serves the Next.js pages and runs the two API routes, `POST /api/infer` and `GET /api/health`, under a custom execution role in `FULL` permission mode | Content is delivered through a global CDN, so TLS can terminate outside the EU |
| **Amplify backend**: PostgreSQL, Auth and the Data API | Email-and-password sign-in with mandatory email verification. The `public.receipts` table (append-only, row-level security) and `private.admit_request` (usage counters). The Data API lets a signed-in user read only their own receipts | Managed by AWS. The application reaches the database only through fixed, parameterized statements |
| **Amazon Bedrock** | The direct foundation model `openai.gpt-oss-20b-1:0` in `eu-west-1`, with the `Converse` API. No inference profile and no streaming | The IAM policy allows only this model in this Region. Where AWS processed a request is AWS's record, not the receipt's |
| **AWS KMS** | One asymmetric signing key per environment. The runtime role may only `Sign`, with `RAW` messages and `ECDSA_SHA_256` | The key policy and the role policy are reviewed templates in [`infra/iam/`](infra/iam/), with published hashes |
| **Public key manifest** `/keys/v1.json` | The public keys (SPKI) and their fingerprints | A verifier trusts a key only as far as it trusts the key's link to this operator |
| **Browser verifier** `/verify` | Checks the structure, the receipt hash, the key fingerprint, the signature, an optional predecessor link, and optional prompt and answer bindings, all in the browser | Runs on the visitor's device with the Web Crypto API |

Design: [`.kiro/specs/sovereignty-receipt-mvp/design.md`](.kiro/specs/sovereignty-receipt-mvp/design.md). Requirements and tasks are in the same folder.

## 4. The receipt

A receipt is a JSON envelope with three parts: `payload`, `receipt_hash` and `signature`. The current payload is **schema 2.0**. Schema 1.0 is kept only for historical receipts and test vectors.

- **Identity and time:** `receipt_id` (a UUID) and `issued_at` (UTC, milliseconds).
- **Chain:**
  - `chain_scope` is `user` for a signed-in user and `none` for a guest;
  - `sequence` counts from 1 in each user's chain;
  - `previous_receipt_hash` links to the receipt before it.
  - A guest receipt has `sequence` and `previous_receipt_hash` set to `null`.
- **Application:** `name`, `version` (the source commit) and `region` (`eu-west-1`).
- **Inference:** `provider` (`amazon-bedrock`), `routing_mode` (`in-region`), `source_region` (`eu-west-1`), `profile_id` (`null`), `model_id` (`openai.gpt-oss-20b-1:0`), `requested_geography` (`EU`) and `provider_request_id`.
- **Policy:** `id` (`eu-in-region-v1`) and `decision` (`allow`).
- **Usage:** the input and output token counts that Bedrock reported.
- **Content binding:** SHA-256 over UTF-8, with one random 32-byte `salt`, an `input_hash` of the prompt and an `output_hash` of the answer. The text itself is not in the receipt.
- **Signing:** the algorithm (`ECDSA_SHA_256`) and the `key_id`, which is base64url(SHA-256 of the public key's SPKI).

`receipt_hash` is the SHA-256 of the canonical (RFC 8785) payload. The `signature` is the KMS signature over those canonical bytes, in DER.

**Declared values.** `policy.id` `eu-in-region-v1`, `requested_geography` `EU`, `routing_mode`, `source_region` and `application.region` are the **application's declared policy values**. The signature proves that the application signed them. They are **not proof of where AWS processed the request**. CloudTrail is separate, delayed evidence, and the receipt omits an "effective Region" on purpose.

**Keys** (both listed in [`/keys/v1.json`](public/keys/v1.json), both `active`):

| Environment | Key ID |
| --- | --- |
| preview | `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4` |
| production | `DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM` |

## 5. Verify a receipt

1. Open `/verify`.
2. Paste the receipt JSON, or choose the downloaded file.
3. Optionally:
   - add the predecessor receipt, to check the chain link;
   - paste the exact prompt and the exact answer, to check the content bindings.
4. Select **Verify**.

| Check | Verdicts |
| --- | --- |
| Schema | "Valid receipt structure" or "Invalid receipt structure" |
| Payload hash | "The receipt hash matches the signed payload", or it does not |
| Key | "The signing key is in the public key manifest"; otherwise unknown, a fingerprint mismatch, or an invalid key or manifest |
| Signature | "The signature is valid", "does not verify" or "is malformed" |
| Chain link | "No chain" (guest), "First receipt of its chain", "Predecessor not supplied", a match, or a mismatch |
| Prompt and answer | "Matches the signed hash", "Does not match the signed hash" or "Not supplied" |

The heading reads **"Signature verified"** only when the structure, the payload hash, the key and the signature all pass. A changed word in the prompt leaves the signature valid but shows a binding mismatch. Whitespace and key order in the JSON do not matter, because the payload is canonicalized.

## 6. What a receipt does not prove

From design section 14. A valid receipt establishes only that:

- the payload bytes are unchanged since the holder of the matching KMS private key signed them;
- the application declared the included policy, profile, model and Region metadata and the provider-reported token counts;
- supplied text matches the signed salted hashes when the verifier reports a match;
- a supplied predecessor links to the current receipt when the chain check passes.

It does not establish:

- hardware, GPU, Nitro, enclave, TPM or confidential-computing attestation;
- the correctness of model execution or of every arithmetic operation;
- that the operator's source, dependencies, Amplify build, deployment, IAM, database or CloudTrail configuration was honest. The Amplify build uses the same environment role that can call KMS;
- the actual destination Region, without separate AWS evidence;
- the completeness of an omitted chain history;
- the secrecy of low-entropy text once a public salt and hash are disclosed;
- exception-free provider non-retention beyond the applicable AWS documentation and terms;
- EU-only CDN delivery or TLS termination.

The public key proves cryptographic continuity only to the extent that a verifier trusts its binding to this operator, through the public repository, the live domain or an independently obtained fingerprint.

## 7. Privacy

- **The application does not persist prompts or answers.** It makes no provider-level zero-retention claim.
- **Signed-in receipts are stored** in `public.receipts`, which has no content columns: the owner, the sequence, the chain link, the canonical payload (salted hashes only), the payload hash, the signature and the key ID. Each user can read only their own rows.
- **Guest receipts are never stored.** For the guest limit, the server HMAC-pseudonymizes the visitor's address and keeps only that pseudonym in hourly counters. The raw address is not stored.
- **Logs:**
  - **runtime log:** one allowlisted line per request, with no prompt, answer, user or address. 7 days in preview; the production log group is bounded after the first production deployment;
  - **Amplify access logs:** off in preview. In production, 5 % sampling and 7 days. Each line includes the client IP address and user agent, and on backend lines the user ID. No request or response body;
  - **database logs:** 7 days;
  - **CloudTrail Event history:** 90 days. It records Bedrock `Converse` and KMS `Sign` calls without content. The account has no trail;
  - **Bedrock model-invocation logging:** off.

  Details: [`docs/evidence/operations/logging-audit.md`](docs/evidence/operations/logging-audit.md). The end-to-end canary test found no prompt or answer text in any store ([`docs/evidence/privacy/at7-canary-preview.md`](docs/evidence/privacy/at7-canary-preview.md)).
- **Bedrock data retention:** the account retention mode is `none`, and the default project inherits it. AWS qualifies this with the AWS Service Terms exception for content that automated systems flag as potential CSAM.
- **Cookies:**
  - anonymous visitors get no cookie, because skew protection is disabled in both environments;
  - signed-in users get the HttpOnly `__Host-` session cookie;
  - the application uses no analytics, localStorage or sessionStorage.
- **Limits:** 5 guest prompts per hour per address, and 100 prompts per UTC day for the whole deployment.

## 8. Security

- **Accepted advisory.** `better-auth` (a dependency of the official `@aws-amplifygen3/auth-js` and `@aws-amplifygen3/db-js`) carries advisory **GHSA-q747-mqgr-4gh7** (high), about its phone-number plugin. This application uses email and password only, with no phone, SMS or OTP plugin, field or route, and guards enforce that. The Product Owner accepted the advisory for production on 2027-01-01 with six conditions. Condition 5 requires this disclosure. The others:
  - (1) no phone plugin;
  - (2) a recheck at each release gate;
  - (3) an upgrade at the first official fix;
  - (4) any new high or critical advisory blocks the release;
  - (6) the acceptance ends at the first official fix or at the end of judging.

  See [`docs/security/production-dependency-risk-review.md`](docs/security/production-dependency-risk-review.md). `npm run audit:check` fails on any other high or critical advisory ([`docs/security/accepted-advisories.json`](docs/security/accepted-advisories.json)).
- **Least-privilege IAM.** The execution role may invoke only the approved model in `eu-west-1` and sign only with its environment's key. The normalized policies have published hashes (permissions `5f286d71…7ece`, trust `52510448…8cb4`), equal in both environments after the approved substitutions. A live test confirmed the denials for other models, inference profiles, another Region, streaming, the other key, EC2 and IAM ([`docs/evidence/security/at4-gpt-oss-runtime-policy-live.md`](docs/evidence/security/at4-gpt-oss-runtime-policy-live.md)).
- **The signing key is not isolated from the build.** The Amplify build runs with the same role that can call KMS `Sign`, so a receipt is not a build-proven attestation.
- **Reporting a problem:** open a GitHub issue that names the affected area, without exploit details, secrets or personal data. The maintainer will arrange a private channel.

## 9. Run it locally

Prerequisites: Node.js 24 and npm.

```bash
npm ci --ignore-scripts
npm test
npm run build
npm start          # or: npm run dev
```

The release checks run everything in one command, including headless browser tests, the dependency audit and the secret scan. They need a Chromium or Google Chrome executable ([`docs/operations/release-checks.md`](docs/operations/release-checks.md)):

```bash
CHROMIUM_PATH=/path/to/chromium npm run check:release
```

**Without a backend** (no AWS variables):
- `/`, `/verify` and `/receipts` render;
- `/verify` works fully offline, against the committed key manifest;
- `/signin` reports that sign-in is not configured;
- `POST /api/infer` answers `503 POLICY_UNAVAILABLE`, because there is no approved Bedrock integration;
- `GET /api/health` answers `503 {"status":"unavailable"}`, because there is no database.

## 10. Deploy your own (cost and AWS resources)

> **Every step below creates AWS resources or can incur cost.** Run them in order, in your own account, and only after reading the linked runbook. Nothing in sections 1 to 9 needs AWS.

1. **Amplify app and preview deploy.** From a clean `git archive` export: `CI=true aws amplifygen3 deploy --app <your-app> --env preview --config amplify.jsonc --region eu-west-1`. This creates the app, the backend (Auth, PostgreSQL, Data API) and the migration. Runbook: [`docs/evidence/preview/deployment.md`](docs/evidence/preview/deployment.md), [`docs/evidence/database/preview-migration-apply.md`](docs/evidence/database/preview-migration-apply.md).
2. **Variables:** `SOVEREIGNTY_GUEST_HMAC_KEY` (a fresh secret), `SOVEREIGNTY_KMS_KEY_ARN` (secret), `SOVEREIGNTY_SIGNING_KEY_ID` and `SOVEREIGNTY_APPLICATION_VERSION`, with `aws amplifygen3 var set` (`--secret` values on standard input).
3. **Bedrock integration:** `aws amplifygen3 integration connect bedrock --arn arn:aws:bedrock:eu-west-1::foundation-model/openai.gpt-oss-20b-1:0 …` ([`docs/evidence/inference/in-region-gpt-oss-m5c-integration.md`](docs/evidence/inference/in-region-gpt-oss-m5c-integration.md)).
4. **KMS key and execution role** from the templates in [`infra/iam/`](infra/iam/), checked by `lib/security/` before creation ([`docs/evidence/security/preview-kms-key-and-vector.md`](docs/evidence/security/preview-kms-key-and-vector.md), [`docs/evidence/security/production-prerequisites.md`](docs/evidence/security/production-prerequisites.md)). Add the key's public SPKI to `public/keys/v1.json`.
5. **`FULL` permission mode** with the role: `aws amplifygen3 env edit --env <env> --role-arn … --role-permissions-mode full`.
6. **Production:** the same steps for the `production` environment, in the order of [`docs/release/production-readiness-plan.md`](docs/release/production-readiness-plan.md).

**Cost (estimate dated 2027-01-01)** for one environment at the measured workload:
- about **$1.12 a month** measured, and about **$2.69 a month** in the worst case at the 100-per-day cap. Both include one KMS key at about $1 a month;
- each additional KMS key adds about $1 a month (this deployment has two);
- Amplify **Basic: $0**, with overages disabled (captured 2027-01-02, [`docs/evidence/release/amplify-plan-u9.md`](docs/evidence/release/amplify-plan-u9.md)).

Details and sources: [`docs/release/task-14-1-production-prerequisites-approval.md`](docs/release/task-14-1-production-prerequisites-approval.md), section 5.

## 11. Acceptance results

Release 1 in preview, 2027-01-02 ([`docs/evidence/release/release-1-acceptance-preview.md`](docs/evidence/release/release-1-acceptance-preview.md)):

| AT | Result |
| --- | --- |
| AT-1 | Pass: tampered values and signatures fail; a changed word shows a binding mismatch; formatting changes still verify |
| AT-2 | Pass: another user's token reads 0 of a user's receipts through the Data API |
| AT-3 | Pass: inserts without a token (401) and with another user's token (403) are denied |
| AT-4 | Pass: `model` and `region` overrides get 403; IAM denies other models, profiles, Regions, streaming and the other key ([IAM evidence](docs/evidence/security/at4-gpt-oss-runtime-policy-live.md)) |
| AT-5 | Pass: the sixth guest request in an hour gets 429 |
| AT-6 | Pass: with an unusable key, 503 `NO_RECEIPT` and no answer; after the restoration, 200 |
| AT-7 | Pass: no canary in any store ([canary evidence](docs/evidence/privacy/at7-canary-preview.md)) |
| AT-8 | Pass: an anonymous mobile viewport verifies, and a real Android device was checked by the Product Owner; iOS untested |

Production acceptance follows in Task 14.5.

## 12. The AWS Agent Toolkit Amplify skill

The `aws-amplify` skill (v3) of the AWS Agent Toolkit was installed in Kiro on 2026-12-29 and loaded before the scaffold. It guided the Amplify Gen 3 structure (`amplify.jsonc`, the Next.js adapter build), the environment model, and the `aws amplifygen3` commands used for deploys, variables, integrations and logs. Evidence, public and sanitized: [`docs/evidence/amplify-skill/`](docs/evidence/amplify-skill/).

## 13. License

[Apache-2.0](LICENSE).
