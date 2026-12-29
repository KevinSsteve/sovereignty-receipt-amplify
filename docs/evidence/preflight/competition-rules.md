# Competition rules preflight

- **Reviewed:** 2026-12-29T19:18:11Z
- **Authority:** [AWS Amplify Your Ideas competition rules](https://builder.aws.com/build/hackathons/f6996585-e410-3e91-911c-cffaf779e7ae/amplify-your-ideas?tab=rules)
- **Rules last updated:** 9 December 2026
- **Scope:** Read-only rules review. No application code, AWS resource, or deployment was created.

## Approved MVP decisions recorded for Task 0.1

The Product Owner approved:

- application, backend, and KMS source Region: `eu-west-1`;
- maximum input: 4,000 UTF-8 bytes;
- maximum model output: 512 tokens;
- guest limit: five admitted requests per trusted client-IP pseudonym per fixed UTC hour;
- deployment limit: 100 admitted inference attempts per UTC day;
- no OpenAI-compatible endpoint or project API keys in the MVP;
- Part A as the only implementation scope; Part B remains context and is not implemented.

These decisions satisfy the approval questions in Task 0.1. No implementation task was started.

## Current rule findings for Task 0.2

The official rules currently require:

| Rule | Spec/task coverage |
|---|---|
| Submission by 15 January 2027 at 11:59 p.m. PT | Requirements R2.9; Task 15.4 keeps a two-day internal buffer. |
| AWS Agent Toolkit with the Amplify skill, installed and used | Requirements R1; Task 2 produces public sanitized evidence. |
| Live, publicly reachable web application on AWS Amplify | Requirements R2.1; Tasks 14.4–14.5 deploy and verify only after approval. |
| Amplify free tier | Requirements R2.1 selects Amplify Basic with overages unavailable/off; Task 14 verifies the actual plan before release. |
| Public GitHub repository with application code and README | Requirements R2.2–R2.3; Tasks 13.1–13.3. |
| Approved OSI open-source licence | Repository is public and GitHub identifies `Apache-2.0`; Tasks 13.2 and 15.3 recheck. |
| Public demo video under three minutes | Requirements R2.5; Task 15.1 targets 2:45 and includes the required verbal/description disclosures. |
| Builder Center article of at least 500 words | Requirements R2.6; Task 15.2 covers overview, problem, aha moment, community resource, lessons, cost, category, and links. |
| One permitted category | `#commercial-potential` is selected in Requirements R2.4 and checked in Task 15.2. |
| Original, previously unpublished application | Requirements R2.4; Tasks 13.2 and 15.3. |
| Ship gate: app, article, repository, and video present and publicly reachable | Tasks 14.5 and 15.1–15.4. |
| Eligible entrant/team and one entry | Requirements R2.7; Task 15.3 remains a human submission gate. |

## Rule/spec conflicts

The blueprint said no free tier was assumed. The competition rules are authoritative and require the Amplify front end on the free tier. The approved Spec resolves this by selecting the free Amplify Basic plan. Bedrock, KMS, and CloudWatch remain separately billed AWS services and require dated cost estimates.

## Validation result

- Task 0.1: validation supported by explicit Product Owner approval.
- Task 0.2: validation supported by the dated rules review and the mapping above.
- The rules must be re-read in Task 15.3 because AWS can update competition terms.

External source content is paraphrased; the authoritative link is provided above.