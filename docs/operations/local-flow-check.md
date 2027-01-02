# README local flow, followed from a clean export (Task 13.1)

**Date:** 2027-01-02. **Source:** `git archive` of the release-candidate commit `10698c5` into an empty directory. Node.js 24, no AWS variables, no `.secrets/`, no `amplify.local.json`.

| Step (README section 9) | Result |
| --- | --- |
| `npm ci --ignore-scripts` | exit 0 |
| `npm test` | 953 tests: 951 passed, 2 skipped (the two bundle tests, before the first build) |
| `npm run build` | exit 0 |
| `npm start` (`next start`) | `/`, `/verify`, `/signin`, `/receipts` and `/keys/v1.json` each return 200 |
| `/signin` | "… not configured in this environment" |
| `/receipts` | "Coming later" page |
| `GET /api/health` | `503 {"status":"unavailable"}` (no database) |
| `POST /api/infer` with a valid prompt | `503 {"error":"POLICY_UNAVAILABLE", "request_id": …}` |
| `/verify` with a real guest receipt, no backend | "Signature verified", against the committed manifest (the README screenshot run) |

No hidden step or secret was needed. The release checks (`CHROMIUM_PATH=… npm run check:release -- --install`) were run separately on the same commit (see the pull request).
