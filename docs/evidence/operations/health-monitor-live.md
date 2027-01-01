# Task 11.1: health endpoint and monitor, live in preview

**Date:** 2027-01-01 (UTC). **Deployment:** `7g1a6h62p6`, a clean export of R3 `c37e4f91ff5c66ad284f5edacd5714452544ff09` (the merge of PR #55). **Result: Task 11.1 passes.** Local design and tests: [`health-monitor-local.md`](health-monitor-local.md).

## D1: checks without inference (20:51Z)

| Check | Result |
| --- | --- |
| `POST` and `GET /api/diagnostics/at4-runtime-policy` | 404 and 404 |
| `/keys/v1.json` | byte-equal to `public/keys/v1.json` at R3, with two keys |
| `GET /` | 200, guest text |
| `GET /verify` | 200 |
| `GET /api/health` | 200, exactly `{"status":"ok"}`; `Content-Type: application/json`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; 946 ms |

## D2: the anonymous page and the first request after idle

No scheduled monitor run fell in the window: the Actions run list shows only the F run at 21:28Z. Times are from `app get` (`Backend.DatabaseUsage.LastUsedAt`).

**First attempt (deviation).** After 7 minutes with no request (from 20:52:32Z), L1 read 20:55:00 at 20:59:39Z. So Last used had moved forward with no request since 20:52. It appears to advance in 5-minute steps for a while after the last real use, here the D1 health probe at 20:51. After three cookie-less views at 20:59:41Z, L2 read 21:00:00 at 21:02:43Z. Because the baseline was still moving, this attempt is inconclusive. The guest step did not run, because the browser path was not set, so no inference was made.

**Rerun (recorded).** The same steps, except:
- L1 was taken only after two Last used reads 5 minutes apart were equal;
- L2 and L3 were read 6 minutes after their step, instead of 3, so each read crosses a 5-minute boundary.

| Step | Time (UTC) | Last used |
| --- | --- | --- |
| Idle from 21:03:10; stability reads at 21:10:17 and 21:15:19 | | 21:00:00 and 21:00:00 |
| **L1** | 21:15:19 | **21:00:00** |
| Three cookie-less navigation `GET /` (21:15:21), each 200 with the guest text | | |
| **L2** (6 minutes later) | 21:21:23 | **21:00:00**, equal to L1 |
| One guest prompt through `/`, headless Chromium (desktop), at 21:21:26 | | |
| **L3** (6 minutes later) | 21:27:30 | **21:25:19**, later than L1 |

- **The anonymous page makes no backend call** (review R2, live). Three cookie-less views left Last used unchanged, while one guest prompt moved it.
- **First request after idle:** the guest prompt, sent 21 minutes after the last backend use, returned **200 in 1,479 ms**. There was no 503, so the second prompt was not needed.
- **Receipt:**
  - schema `2.0`, `chain_scope` `none`, `persisted` `false`;
  - `signature.key_id` and `payload.signing.key_id` are both the preview key ID `EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4`;
  - `application.version` is R3;
  - the download equals the response;
  - the repository verifier returns `verified: true`, with schema valid, payload hash match, key found and signature valid, against the served two-key manifest.
- **`/verify`** in a fresh desktop context, with the downloaded receipt and its exact prompt and answer: "Signature verified", chain "No chain: a guest receipt is not stored or chained", prompt and answer bindings both "Matches the signed hash", and **0 requests** after the page loaded.
- **Admissions used: 1** (limit 2).
- BCU-hours stayed at 0.3417 throughout.

## D3: signed-in display (0 inferences, one foreground process)

1. A synthetic verified `@example.com` user was created (`backend user create --email-verified`, password on standard input). Exit 0.
2. After sign-in through `/signin`, `/` showed "You are signed in".
3. After sign-out through `/signin`, 0 session cookies were left, and `/` showed the guest text.
4. `backend user delete --id … --yes` returned exit 0. This is the documented non-interactive flag, required in a headless session. The follow-up `get` returned **exit 249** with no user object.

No email address, user ID, password or cookie was printed or stored. `POST /api/infer` was called 0 times.

## F: one monitor run

`POST /repos/…/actions/workflows/health-monitor.yml/dispatches` with `ref=main` at 21:28:27Z.

- Run `53202345890` (`workflow_dispatch`, head R3) ran 21:28:29Z to 21:28:39Z.
- Conclusion: **success**.
- Printed line: `https://preview-ubad--sovereignty-receipt.amplify.app/api/health pass (attempt 1 of 3)`.

Scheduled runs (`17 6,18 * * *`) start from the default branch, now that the workflow is on `main`.
