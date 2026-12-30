# Prepared AWS Support question: cross-Region data retention (U-3)

- **Status: prepared, NOT sent.** No Support case was opened and no message was sent. Sending it requires explicit Product Owner approval.
- **Contents:** this text contains no account ID, real ARN, request ID, secret or user data.
- **Plan:** `docs/evidence/inference/task-7-4-live-validation-plan.md` (gate G0).

---

**Subject:** Data retention mode `none` with a geographic cross-Region inference profile (bedrock-runtime, Converse)

**Context**

- Endpoint: `bedrock-runtime`
- API: `Converse`
- Source Region: `eu-west-1`
- Model identifier: the system-defined geographic cross-Region inference profile `eu.amazon.nova-2-lite-v1:0`
- Retention scope: the request names no project (no `projectIdentifier`), so it runs in the account's default project in `eu-west-1`. The effective data retention mode for that default project would be `none`, set at account level with `PutAccountDataRetention` in `eu-west-1`.

**Questions**

1. When this request is routed by the profile to a destination Region other than `eu-west-1`, does the effective `none` mode of the source Region's account/default project govern all processing of the request in that destination Region?
2. Are any account-level or project-level data retention settings of the **destination** Region consulted for this request? If they are, which setting takes precedence?
3. Under the effective `none` mode, is there any retention of the request's inputs or outputs, in the source or any destination Region, other than the exception the AWS Service Terms describe for content that automated systems flag as potential CSAM?
4. Which public AWS document confirms this behavior for `bedrock-runtime` `Converse` requests that use a system-defined geographic cross-Region inference profile?

---

**Answer handling:** record only the answer's substance, the date, and the public document reference or a non-identifying case reference. Do not record account details.
