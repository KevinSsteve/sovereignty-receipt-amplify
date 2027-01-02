# Task 13.2: repository compliance audit

**Date:** 2027-01-02. **Audited commit:** M60 `a371c98bc7d3c31303dcba20e8acd363ca6225f1`, plus the release-candidate branch `release/r1-candidate`. **Result: compliant, with three license observations** (section 2).

## 1. License and visibility

- `LICENSE` is the Apache License 2.0.
- GitHub reports the repository as **public**, with license SPDX ID **`Apache-2.0`** (`gh api repos/KevinSsteve/sovereignty-receipt-amplify`, read 2027-01-02). Apache-2.0 is OSI-approved, as the competition rules require ([`competition-rules.md`](../evidence/preflight/competition-rules.md)).

## 2. Third-party licenses

The full table, generated from `package-lock.json`, is in [`third-party-licenses.md`](third-party-licenses.md).

- **Shipped or server (not `dev` in the lockfile):** 144 packages. MIT 69, Apache-2.0 53, LGPL-3.0-or-later 10, ISC 4, Apache-2.0 AND LGPL-3.0-or-later 3, 0BSD 2, Apache-2.0 AND LGPL-3.0-or-later AND MIT 1, CC-BY-4.0 1, BSD-3-Clause 1.
- **Dev only:** 393 packages. MIT 342, Apache-2.0 21, ISC 17, BSD-2-Clause 7, BlueOak-1.0.0 2, Python-2.0 1, MPL-2.0 1, BSD-3-Clause 1, CC0-1.0 1.
- **Missing license field:** none.

Flagged (not in the permissive set):

| Package | License | Where | Assessment |
| --- | --- | --- | --- |
| `@img/sharp-libvips-*` (10), `@img/sharp-wasm32`, `@img/sharp-win32-*` (3) | LGPL-3.0-or-later, alone or combined with Apache-2.0 and MIT | Optional, platform-specific binaries of `sharp`, an optional dependency of `next` for image optimization | The application does not use `next/image`, and npm installs only the binary for the build platform. LGPL-3.0 is weak copyleft for a dynamically loaded library; redistribution of the binary would need its notice and source offer. No change needed for this repository, which ships source only |
| `caniuse-lite` | CC-BY-4.0 | Browser-support data used by the build toolchain | A data license that requires attribution. It is not code copyleft. No change needed |
| `axe-core` | MPL-2.0 | Dev only (the lint toolchain) | File-level weak copyleft. It is not shipped. No change needed |

## 3. History secret scan

`npm run hygiene -- --history` on M60 (a clean worktree) scanned **758 blobs** reachable from any ref: **0 findings**. The patterns were AWS access key IDs, AWS secret access keys, AWS session tokens, private-key PEM headers, GitHub tokens, JWT-shaped strings, ARNs with an account, account-like numbers, emails outside the example domains, and IPv4 outside the documentation ranges and loopback.

## 4. Originality and timing

- **The rules:** the competition rules snapshot from Task 0.2 ([`competition-rules.md`](../evidence/preflight/competition-rules.md), reviewed 2026-12-29T19:18:11Z, rules last updated 9 December 2026) requires an original, previously unpublished application, submitted by 15 January 2027 at 11:59 p.m. PT.
- **First commit:** `91e49e4` "Initial commit", 2026-12-29 19:29:18 +0100. The repository was created on GitHub on 2026-12-29T18:29:17Z. Every later commit is in this repository's history and was created for the hackathon: the spec (2026-12-29), the scaffold with the Amplify skill, the backend and migrations, the receipt cryptography and verifier, the Bedrock and KMS integration, the pages, the tests and the evidence.
- **Third-party code** enters only as npm dependencies under their own licenses (section 2). No code was copied from a previously published application.
- The snapshot records no submission-period start date. Task 15.3 re-reads the rules before submission.

## 5. Skill evidence

The AWS Agent Toolkit `aws-amplify` skill evidence is public and sanitized in [`docs/evidence/amplify-skill/`](../evidence/amplify-skill/): `README.md` (installation and loading), `scaffold-prompt.md`, `local-commands.md` and `aws-cli-update.md`. The history scan above covers these files.

## 6. No credentials or local state tracked

`npm run hygiene` on M60 scanned 225 tracked files: **0 findings**, and the working tree was clean. No `.env*`, `*.pem`, `*.key`, `amplify.local.json`, `.secrets/`, `.amplify/`, `node_modules/` or `.next/` path is tracked (`git ls-files` returns none). `.gitignore` lists the local-state paths.
