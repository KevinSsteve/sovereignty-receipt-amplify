# Release checks (Task 12.1)

One command runs every automated check, in order, and stops at the first failure:

```bash
CHROMIUM_PATH=/path/to/chromium npm run check:release            # in a checkout with dependencies installed
CHROMIUM_PATH=/path/to/chromium npm run check:release -- --install # runs npm ci --ignore-scripts first
```

It prints a summary table with each step's result, detail and time. The CI workflow (`.github/workflows/ci.yml`) runs the same command on every pull request, on every push to `main`, and on demand.

## Task 12.1 items and their commands

| Task 12.1 item | Command | What fails it |
| --- | --- | --- |
| Install from the lockfile | `npm ci --ignore-scripts` (`--install`) | Any install error. Lifecycle scripts stay disabled |
| Format | `npm run format:check` | Any file that is not Prettier-formatted (code, tests, scripts and root JSON; Markdown is not reformatted) |
| Lint | `npm run lint` | Any ESLint error. Warnings are counted and reported |
| Type check | `npm run typecheck` | Any TypeScript error |
| Unit tests | `npm test` | Any failing test. The two bundle tests skip before the first build |
| Build | `npm run build` | Any build error. Next.js telemetry is disabled for this run |
| Unit tests after the build | `npm test` | Any failing **or skipped** test |
| Browser tests | `npm run test:browser` | Any page in `tests/browser/` that does not report all of its checks as passed, or that errors or times out |
| Dependency audit | `npm run audit:check` | A high or critical advisory not in `docs/security/accepted-advisories.json`, or a change to an accepted advisory's package set. Moderate and low findings are warnings |
| Secret scan | `npm run hygiene` | A tracked file with an AWS access key ID, a private-key PEM header, a GitHub token, a JWT-shaped string, an ARN with an account number, a 12-digit account-like number, an email outside the example domains, or an IPv4 address outside the documentation ranges and loopback. The allowlist in `scripts/repo-hygiene.mjs` gives a reason for each entry |
| No credentials or local state | `npm run hygiene` | A tracked `.env*`, `*.pem`, `*.key`, `amplify.local.json`, `.secrets/`, `.amplify/`, `node_modules/` or `.next/` path |
| Generated files | `npm run hygiene` (last step, after the build) | Any untracked or modified file in `git status --porcelain` |
| History secret scan (Task 13.2) | `npm run hygiene -- --history` | The same patterns in any blob reachable from any ref |
| Migration lint | `npm test` (`tests/migrations.test.mjs`) | Schema, RLS, grants or append-only rules differing from the reviewed migration |
| Database integration | Not automated locally | `tests/migrations.test.mjs` checks the schema, RLS, grants and append-only rules statically. Task 12.2 exercises the database live in preview (AT-2, AT-3, AT-5, AT-6) |

## Prerequisites

- Node.js 24 and npm.
- **A Chromium or Google Chrome executable** for the browser tests, named by `CHROMIUM_PATH`. `playwright-core` is an exact-pinned dev dependency and downloads no browser. The runner fails with a clear message when `CHROMIUM_PATH` is unset or missing. In CI it is the runner's Google Chrome (`/usr/bin/google-chrome`).
- A git checkout. The hygiene step reads `git ls-files` and `git status`, so a `git archive` export needs `git init` and a commit first, or use `git worktree add`.
- The browser runner serves the repository on `127.0.0.1` with Node's `http` module (a secure context for Web Crypto) and aborts every request outside that origin.

## CI action pins

| Action | Tag | Commit | How it was verified |
| --- | --- | --- | --- |
| `actions/checkout` | `v7.0.1` (latest release) | `3d3c42e5aac5ba805825da76410c181273ba90b1` | `gh api repos/actions/checkout/releases/latest`, then `git/ref/tags/v7.0.1` (object type `commit`). The commit is verified by GitHub, and `compare/v7.0.1...<sha>` is `identical` |
| `actions/setup-node` | `v7.2.0` (latest release) | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` | The same three read-only calls |

The workflow has `permissions: contents: read`, `persist-credentials: false`, no secrets, no deploy and no AWS access.
