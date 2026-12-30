# AWS Support case submission for gate G0 (U-3)

- **Date submitted:** 2026-12-30.
- **Status:** one technical support request was submitted, once. It is **awaiting response**. No substantive response has been received or evaluated.
- **G0:** `awaiting response`. G0 has **not** passed. U-3 and Task 7.4 stay open.
- **Approved question:** `docs/evidence/inference/aws-support-question-cross-region-retention.md`.
- **Plan and G0 conditions:** `docs/evidence/inference/task-7-4-live-validation-plan.md`.

## What was submitted

| Field       | Value                                                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Interface   | AWS Support API (`us-east-1`), with the isolated official AWS CLI 2.44.10                                                              |
| Subject     | `Which data retention scope governs a cross-Region inference profile request (bedrock-runtime, Converse)`                              |
| Issue type  | `technical`                                                                                                                            |
| Service     | `service-bedrock`                                                                                                                      |
| Category    | `general-guidance`                                                                                                                     |
| Severity    | `low` (the lowest level the API returned)                                                                                              |
| Language    | `en`                                                                                                                                   |
| Attachments | none                                                                                                                                   |
| CC          | none                                                                                                                                   |
| Body        | only the approved "Context" and "Questions" sections, unchanged. The Markdown metadata and the "Answer handling" section were not sent |

The body states explicitly that the `none` configuration is **hypothetical** and conditional on a future check (G1), and that the most recent observation of the account mode in `eu-west-1` was `inherit`. The body contains no account ID, ARN, request ID, e-mail address, URL, secret or user data.

**Why this category:** the Bedrock service offered no data-privacy or cross-Region-inference category. `general-guidance` was the only category that fit a general technical question.

## Sequence

1. **Preflight (read-only):** `describe-services` and `describe-severity-levels`. The Support API was available without any support-plan change, upgrade or purchase.
2. **Dry run:** exactly one `create-case` dry run reached AWS. It returned only `DryRunOperationException: Request validated successfully`. An earlier attempt failed locally in the CLI with a parameter error (temporary input file not found) before any request was sent.
3. **Submission:** exactly one `create-case` call, which succeeded.
4. **Confirmation:** one `describe-cases` read for that case, without communications. It confirmed the subject, service, category, severity and language. The status observed right after creation was `unassigned`.

No communication was added to the case, and the case was not changed or resolved. There was **zero activity outside the AWS Support API**: no deployment, and no Bedrock, KMS, CloudTrail, database, IAM, Amplify, variable, secret or data-retention operation.

## Omitted identifiers

The full case ID and the display ID are intentionally omitted from this repository, because the case ID embeds the AWS account ID. No hash or other derived form of either is recorded. The private reference exists only in the AWS Support Center and in the operator's private conversation.

## Rules for the future answer

- **No polling:** do not poll the case automatically. Wait for a notification or an explicit Product Owner instruction.
- **Read once:** when an answer exists, read it once, and sanitize it before any commit.
- **No raw response:** never save the raw response in the repository.
- **No identifiers:** never repeat case or account identifiers.
- **Evaluate substance:** evaluate the answer against all three G0 pass conditions in the plan. A complete answer can still be a **stop**.
- **G1 waits:** G1 does not start without a later review and a separate authorization.
