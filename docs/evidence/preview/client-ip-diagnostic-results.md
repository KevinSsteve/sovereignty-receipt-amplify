# Preview client-IP diagnostic results (Task 3.3)

> **Decision note (2026-12-30):** the Product Owner later closed U-4 for the current Amplify-hosted architecture by combining these observations with official AWS documentation. `CloudFront-Viewer-Address` is the approved guest source. See [`client-ip-source-decision.md`](client-ip-source-decision.md). The historical observations and conclusion below are unchanged.

**Conclusion: the evidence is not sufficient to close U-4. Task 3.3 remains incomplete.** No client-IP source is trusted yet. One candidate looks promising and needs a small amount of further evidence (see "Decision").

All values below are sanitized. No raw IP, forwarding header, token, HMAC key, expiry timestamp, account identifier, ARN, private console URL, production reserved URL or complete raw response was recorded. Digest labels (`D1`, `D2`, …) are per-run aliases for HMAC digests and carry no address information.

## Scope and identifiers

| Item                                             | Value                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------- |
| Application / Region                             | `sovereignty-receipt` / `eu-west-1`                                             |
| Environment                                      | `preview` only                                                                  |
| Test date                                        | 2026-12-29 (UTC)                                                                |
| Diagnostic commit                                | `2e7447ec07b57497b5dcddfbe04e493a9c8a4cf5` (PR #5, closed unmerged)             |
| Diagnostic deployment that produced the evidence | `u89ddwf8y5`                                                                    |
| Diagnostic window for that deployment            | 21:15:08Z to 21:17:59Z; diagnostic variables were set for roughly three minutes |
| Restored `main` commit                           | `081c0dede5af5da76cd2fd00503b17e21bcf2e4a`                                      |
| Restored deployment                              | `hizxnkp5fx` (active, `SUCCEEDED`)                                              |
| Previous normal scaffold deployment              | `uqhtkajreu` (inactive)                                                         |

### Permanently retired diagnostic deployments

| Deployment ID | Outcome                                                                                                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `23bi0n2zlp`  | Deployed; the controlling process was terminated by the sandbox before any request was sent. No data.                                                                                  |
| `6y2089k9uv`  | Deployed; every request returned 403 and the likely cause is that my test client sent no `User-Agent` (the same client with a `User-Agent` succeeded on the next deployment). No data. |
| `u89ddwf8y5`  | Deployed; produced all the evidence below.                                                                                                                                             |

**All three are permanently retired. They must never be promoted, rolled back to, or used as a rollback target, and `production` must never receive them.** They remain in Amplify deployment history, and the deployment interface has no delete operation. Their token and HMAC key values were generated in shell memory, never printed or stored, and are now unrecoverable. Each route also becomes inert about one hour after its deployment because of the code-enforced absolute expiry.

## Variables and cleanup

Four names were used, all in `preview` only: `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_ENABLED` (plain), `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT` (plain, about one hour ahead, never published), `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_TOKEN` (secret) and `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_HMAC_KEY` (secret).

After the final run, read-only `var list` showed no variables in `preview` and none in `production`. The restored deployment `hizxnkp5fx` is active and `production` still has no active deployment.

## Network paths

| Path category                                            | Result                                                                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Sandbox default egress (system-selected family)          | Tested, same result as IPv4                                                                     |
| Forced IPv4                                              | Tested                                                                                          |
| IPv6                                                     | **Unavailable**: the sandbox has no IPv6 route (connection failed). Not tested.                 |
| VPN, mobile, second independent network, corporate proxy | **Unavailable**: no trusted existing path. No third-party proxy service was used or introduced. |

Only **one client network** was exercised. The sandbox sets a transparent-proxy environment flag, so its egress address may itself be shared or proxied.

## Pre-test checks on the diagnostic deployment

For the diagnostic deployment `u89ddwf8y5`, with no token or an incorrect token: `POST` returned the generic 404 with `Cache-Control: no-store` in both cases. `GET`, `HEAD`, `PUT`, `DELETE`, `PATCH` and `OPTIONS` also returned the generic no-store 404. `/`, `/api/health` (exact body `{"status":"ok"}`), `/signin`, `/receipts` and `/verify` returned HTTP 200. No unauthorized path succeeded.

## Header presence and structure (deployment `u89ddwf8y5`)

Seven authorized requests were made. Nonces were non-sensitive. Spoofed fixtures were RFC 5737 documentation addresses only.

| Header                      | Present when caller supplied nothing | Caller-supplied value                                                             |
| --------------------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| `X-Forwarded-For`           | Yes                                  | Preserved; the caller's elements stay at the left of the chain                    |
| `CloudFront-Viewer-Address` | Yes (IPv4 with port)                 | **Replaced**: its pseudonym stayed identical to baseline when spoofed             |
| `X-Real-IP`                 | No                                   | Dropped: still absent after a spoofed value was sent                              |
| `True-Client-IP`            | No                                   | **Passed through**: absent at baseline, present and attacker-controlled when sent |
| `Forwarded`                 | No                                   | **Passed through**: present when sent                                             |

Baseline `X-Forwarded-For` had **4 elements** on every request, all valid IPv4:

| Position      | Category       | Behaviour                                                                                |
| ------------- | -------------- | ---------------------------------------------------------------------------------------- |
| 0 (leftmost)  | public unicast | Same pseudonym (`D1`) in every request; equals the `CloudFront-Viewer-Address` pseudonym |
| 1             | public unicast | Not constant: three different pseudonyms across the 7 requests                           |
| 2             | private range  | Pseudonym differed between requests                                                      |
| 3 (rightmost) | public unicast | Same pseudonym (`D4`) in every request                                                   |

With 1, 3 and 2 spoofed `X-Forwarded-For` elements (the last case also spoofed the four other candidate headers), the chain grew by exactly the spoofed count and the spoofed elements appeared on the left.

## Findings

- **Repeatability:** the pseudonym for the viewer position was identical across repeats and across the default and forced-IPv4 paths. This is one network path, so this shows determinism only.
- **Leftmost-valid candidate is attacker-controlled.** It changed in all three spoofed cases and must not be used.
- **Rightmost-valid candidate is unaffected by spoofing** (same pseudonym in all cases). The observed evidence cannot tell whether it identifies the client or is a shared Amplify/CloudFront hop. With one client network, a value that never changes is exactly what an infrastructure address would produce. It is **not** accepted as a client identifier.
- **`CloudFront-Viewer-Address` is the strongest candidate.** The value stayed stable when the caller sent a different one, and it matches the chain's viewer position. It is only a single-network observation.
- **Fixed offset from the right** (the viewer element sat 4th from the right in every request, regardless of spoofed prefixes) would also have been stable, but it depends on a constant hop count that was observed on only seven requests.
- `True-Client-IP` and `Forwarded` are attacker-controllable and must not be used.

## Application and runtime logging

| Question                                                  | Result                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Did the diagnostic app emit any log line?                 | No. The code contains no logging statement and the runtime log held only platform startup lines.                                                                                                                                                 |
| Do runtime logs contain raw headers, IPs, tokens or keys? | No. 19 non-empty runtime-log lines were checked privately for the token, HMAC key, the incorrect test token, the spoofed documentation ranges, forwarding header names, diagnostic response fields and the route path. Every check was negative. |
| IPv4-like matches in runtime logs                         | Six lines, all Next.js server start banners showing the container bind address. They contain no client or request data.                                                                                                                          |
| Preview access logging                                    | Not configured before, during or after (`logs-config get` showed access logs "Not configured").                                                                                                                                                  |
| AWS-managed `client_ip`                                   | Amplify access logs may carry a platform-generated `client_ip` field. This is a documented platform boundary, not an application persistence failure. No access-log query was made and no raw managed-log value was read.                        |
| Logging configuration changed                             | No.                                                                                                                                                                                                                                              |
| Raw managed-log values intentionally avoided              | Yes.                                                                                                                                                                                                                                             |

Read-only inspection also showed that `production` has the Amplify default of CloudWatch access logs at 5% sampling. It was neither changed nor queried, and it has no deployment. Retention and sampling remain for the later approved logging task.

## Decision

The evidence does not meet the four U-4 conditions:

| Condition                                                                | Status                                                                                                                                          |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Selected candidate is added by trusted Amplify/CloudFront infrastructure | Partly shown: a caller-supplied `CloudFront-Viewer-Address` was replaced. Not confirmed against official Amplify documentation for this header. |
| Caller-supplied prefixes cannot change the selected pseudonym            | Shown for `CloudFront-Viewer-Address` and for a fixed offset from the right. Only one client network and 7 requests.                            |
| Origin cannot be reached through a path that bypasses the trusted hop    | **Not tested.** No direct origin address was discovered or probed.                                                                              |
| Normalization is deterministic and only the HMAC reaches persistence     | Deterministic on one network. Persistence is a later design task.                                                                               |

**Missing evidence:**

1. A second, independent client network (ideally IPv6 or mobile) showing the viewer pseudonym changes with the client and is not a shared hop.
2. Official AWS documentation or a direct test showing the origin cannot be reached without passing the trusted CloudFront hop.
3. Confirmation that `CloudFront-Viewer-Address` is a documented, supported input to Amplify Gen 3 server code.

**Smallest next decision:** the Product Owner chooses between (a) authorizing one more bounded preview-only window in which a Product-Owner-operated device on a different network sends the requests (this needs a new diagnostic deployment and a secret handed over out of band), or (b) accepting `CloudFront-Viewer-Address` provisionally for development while U-4 stays open until condition 1 and 2 are met before release. No cookie, fingerprint or user-agent key is substituted.

**U-4:** open. **U-7:** open. Bedrock, KMS and database latency cannot be measured from this frontend-only diagnostic.

## Expiry and deployment-history residual risk

Amplify keeps earlier deployments in history, and a historical deployment retains the variables it was built with. Removing variables does not prove erasure. The diagnostic's absolute expiry (maximum two hours, set at about one hour) makes each diagnostic route return the generic 404 once expired, even if an operator later promotes it. The residual historical artefact is accepted only for this temporary preview diagnostic.

## Operational notes

- Two early attempts failed because the sandbox terminates background processes when a tool call ends. The cleanup trap could not run, so I unset the variables manually immediately afterwards. Exposure was limited by the unknown token and the one-hour expiry.
- The third attempt failed because the test client sent no `User-Agent`. I fixed the client and re-ran against a new deployment.
- A stale ignored `.next` build directory from the diagnostic branch broke the type-check on `main`. I deleted only that generated output and the `tsbuildinfo` file, then rebuilt.

## AWS write operations executed

All with `--app sovereignty-receipt`, in `preview` only. Secret values were piped through standard input from shell variables.

- `aws amplifygen3 var set SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_ENABLED true --env preview`
- `aws amplifygen3 var set SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT <value withheld> --env preview`
- `printf %s "$TOKEN" | aws amplifygen3 var set SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_TOKEN --secret --env preview`
- `printf %s "$HMAC" | aws amplifygen3 var set SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_HMAC_KEY --secret --env preview`
- `aws amplifygen3 deploy --env preview` from `2e7447e` (three times: `23bi0n2zlp`, `6y2089k9uv`, `u89ddwf8y5`)
- `aws amplifygen3 var unset <each of the four names> --env preview`
- `aws amplifygen3 deploy --env preview` from `081c0de` (restoration: `hizxnkp5fx`)

The four-variable set sequence ran four times, one of which stopped after three variables, and the unset sequence ran after each run. Read-only commands: `app list`, `env list`, `env get`, `deployment list`, `var list`, `logs-config get`, `logs get --log-type runtime` and `integration list`. No `promote`, `rollback`, `deployment disable`, delete, `access-control`, `logs-config edit`, backend, integration, KMS, Bedrock or IAM command was run.

## Cleanup and restoration

1. All four variables unset from `preview`, then confirmed absent from `preview` and `production`.
2. `main` at `081c0de` checked out clean; `npm ci --ignore-scripts`, format check, lint, type-check, build, `npm run check`, `git diff --check` and the secret scan passed.
3. Restored deployment `hizxnkp5fx` deployed explicitly to `preview` and confirmed active.
4. The diagnostic route on the restored deployment returns a no-store 404 for every method. `/` returned 200, `/api/health` returned exactly `{"status":"ok"}`, and `/signin`, `/receipts` and `/verify` returned 200. Preview remains public.
5. `production` has no active deployment, no variables and no diagnostic code. No backend or integration exists.
6. Draft PR #5 was closed without merging. Its branch is preserved as audit evidence, and its commit must never be deployed again.
