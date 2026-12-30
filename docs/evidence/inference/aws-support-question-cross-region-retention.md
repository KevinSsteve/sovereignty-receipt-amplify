# AWS Support question: cross-Region data retention (U-3)

- **Status: submitted once on 2026-12-30, awaiting response.** No substantive response has been received or evaluated. G0 stays open (`awaiting response`). Submission record: `docs/evidence/inference/aws-support-case-submission.md`.
- **Contents:** this text contains no account ID, real ARN, request ID, secret or user data.
- **Plan:** `docs/evidence/inference/task-7-4-live-validation-plan.md` (gate G0). G0 passes only on the substance of the answer, as defined there.

---

**Subject:** Which data retention scope governs a cross-Region inference profile request (bedrock-runtime, Converse)

**Context**

- Endpoint: `bedrock-runtime`
- API: `Converse`
- Source Region: `eu-west-1`
- Model identifier: the system-defined geographic cross-Region inference profile `eu.amazon.nova-2-lite-v1:0`, whose destination Regions are `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`, `eu-west-1` and `eu-west-3` (six Regions in total, including the source Region).
- Project scope: the request names no project (no `projectIdentifier`), so it runs in the account's default project in `eu-west-1`.
- Retention configuration: **hypothetical.** We are evaluating a configuration in which the default project in `eu-west-1` has mode `inherit` and the account mode in `eu-west-1` is `none`. That configuration is conditional on a future check and is not confirmed; our most recent observation of the account mode in `eu-west-1` was `inherit`.

**Questions**

1. For this request, which account-level or project-level data retention setting, in which Region, governs the processing of the request when the profile routes it to a destination Region other than `eu-west-1`?
2. Do any account-level or project-level data retention settings of the **destination** Region participate in how this request is handled? If they do, how do they combine with the source Region's settings, and which takes precedence?
3. In the hypothetical configuration above, please enumerate any retention of the request's inputs or outputs that can apply, in the source Region or in any destination Region, including any exception (for example, the exception the AWS Service Terms describe for content that automated systems flag as potential CSAM).
4. If one exists, which public AWS document describes the governing behavior for `bedrock-runtime` `Converse` requests that use a system-defined geographic cross-Region inference profile?

---

**Answer handling:** record only the answer's substance, the date, and the public document reference or a non-identifying case reference. Do not record account details. Evaluate the answer against the G0 pass and stop conditions; an answer that responds to every question can still be a stop.
