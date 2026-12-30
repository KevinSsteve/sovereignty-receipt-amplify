# Guest client-address source decision (U-4, Task 3.3)

- **Decided:** 2026-12-30, by the Product Owner.
- **Status:** **U-4 is closed for the current AWS Amplify-hosted architecture. Task 3.3 is complete.**
- **Not done here:** this document does not implement Task 7.2. No guest rate limiting, header parsing, HMAC code or new dependency exists on `main`.
- **AWS activity:** none. This decision combines official AWS documentation with the existing preview diagnostic evidence. No deployment, variable, Bedrock, KMS, database, IAM or environment operation was run for it.

## Decision

`CloudFront-Viewer-Address` is the approved guest client-address source for the current AWS Amplify hosted deployment.

The guest rate limit is a cost and abuse control. It is not an authentication or security identity boundary.

## Basis

Official AWS documentation and observed preview behavior are listed separately.

### Official AWS documentation

1. **The header carries the viewer address and source port.** CloudFront documents `CloudFront-Viewer-Address` as containing the viewer's IP address and the request's source port, with the IPv4 example `198.51.100.10:46532`. CloudFront can add it through an origin request policy, but not a cache policy. Source: [Add CloudFront request headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/adding-cloudfront-headers.html#cloudfront-headers-viewer-location).
2. **The managed firewall sees every request first.** Amplify documents that its managed firewall inspects every request before it reaches application code, on every plan, with nothing to configure. Sources: [Security in Amplify](https://docs.aws.amazon.com/amplify/latest/userguide/security.html#security-default) and [Firewall](https://docs.aws.amazon.com/amplify/latest/userguide/WAF-integration.html).
3. **`X-Forwarded-For` keeps caller values.** CloudFront takes the viewer address from the TCP connection and appends it to any `X-Forwarded-For` value the caller sent. It also notes that every node on the path may modify that header. CloudFront removes a caller's `X-Real-IP`. Source: [Request and response behavior for custom origins: client IP addresses and request headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html#RequestCustomIPAddresses).

AWS sources are paraphrased. Content was rephrased for compliance with licensing restrictions.

**Not documented by AWS:** Amplify does not document which CloudFront-added headers its managed distribution forwards to Next.js server code. The presence of `CloudFront-Viewer-Address` at the route handler is an observed fact (below), not a documented one.

### Observed preview behavior

These observations come from [`client-ip-diagnostic-results.md`](client-ip-diagnostic-results.md): deployment `u89ddwf8y5`, 2026-12-29, 7 authorized requests from one client network over IPv4.

4. **Present at the route:** `CloudFront-Viewer-Address` was present in the Next.js server route when the caller sent nothing, as IPv4 with a port.
5. **Caller value replaced:** a caller-supplied `CloudFront-Viewer-Address` was replaced by CloudFront/Amplify infrastructure. Its pseudonym stayed equal to the baseline.
6. **Matches the viewer position:** its IP pseudonym matched the observed viewer position in `X-Forwarded-For`.
7. **Unaffected by spoofing:** spoofed `X-Forwarded-For` prefixes of 1, 2 and 3 elements did not change it.

### Product Owner assessment

8. **No alternate public origin:** the current managed Amplify deployment exposes no alternate public application origin. Amplify manages the CloudFront distribution and the compute behind it, and the app has no customer-configured origin, load balancer, custom CDN or proxy. This assessment is the Product Owner's. No direct-origin probe was run.

The historical result recorded that the diagnostic alone was insufficient. That conclusion stands as written. The Product Owner closed U-4 by combining the diagnostic with the official documentation above.

## Accepted and rejected headers

| Header | Decision | Reason |
| --- | --- | --- |
| `CloudFront-Viewer-Address` | **Accepted** as the only guest source | AWS documents it as the viewer address and port. Preview showed infrastructure replaces caller values |
| `X-Forwarded-For` | **Rejected** | Caller-supplied elements are kept at the left (AWS doc and preview). The leftmost value is attacker-controlled. Index-based selection depends on an undocumented hop count |
| `True-Client-IP` | **Rejected** | Passed through when the caller sent it in preview, so it is attacker-controlled |
| `Forwarded` | **Rejected** | Passed through when the caller sent it in preview |
| `X-Real-IP` (client-supplied) | **Rejected** | CloudFront removes it. It was absent in preview. Any value that appears would not come from the documented path |

No cookie, browser fingerprint, user agent or other header replaces the approved source.

## Trust boundary

The header is trusted only inside the current Amplify-managed request path: viewer, then the Amplify managed firewall and CloudFront, then Amplify compute running the Next.js server.

- **Not an identity:** the header is not a user identity and does not identify a person, account or device.
- **Authenticated requests:** these do not use IP as their user identity. They use the verified Amplify Auth user. Their admission increments only the shared deployment-day counter (design section 5.2).
- **Custom domain:** a future custom domain stays acceptable only if it still terminates through the same managed Amplify/CloudFront path.

## Normalization contract (Task 7.2, not implemented)

Task 7.2 implements and tests this contract. Dependency selection, including whether to use `ipaddr.js`, belongs to Task 7.2. No parser is added to `main` by this decision.

1. **Source:** read only `CloudFront-Viewer-Address`.
2. **Single value:** reject multiple values. This includes repeated header lines and a combined value containing a comma.
3. **Format:** parse the documented `IP:source-port` representation.
4. **Accept** only:
   - canonical IPv4 with a port, such as `198.51.100.10:46532`;
   - bracketed IPv6 with a port, such as `[2001:db8::1]:46532`.
5. **Reject:**
   - a missing port;
   - an invalid port (non-decimal, out of `0`–`65535` range, signs, whitespace or extra characters);
   - a malformed address;
   - multiple addresses;
   - private, loopback, link-local and unspecified addresses, unless AWS documentation later establishes a legitimate managed form.
6. **Port:** discard the source port after parsing. It never enters the pseudonym.
7. **Parser:** normalize the IP with the reviewed `ipaddr.js` behavior or an equivalent maintained parser.
8. **IPv4-mapped IPv6:** convert to one consistent form, so that `::ffff:198.51.100.10` and `198.51.100.10` give the same pseudonym.
9. **HMAC:** compute HMAC-SHA-256 over only the canonical IP bytes (4 bytes for IPv4, 16 for IPv6). The key is an environment secret, separate for preview and production, and never available to the browser.
10. **Persist:** store only the 32-byte HMAC pseudonym, as the guest `actor_key`.
11. **No raw values:** never persist the raw header or the raw IP.

Test fixtures must use documentation ranges only (RFC 5737 for IPv4, RFC 3849 for IPv6).

## Fail-closed behavior

- **Missing or malformed header:** if `CloudFront-Viewer-Address` is missing, repeated or malformed, or the address is rejected, guest inference fails closed. It returns a generic error before admission and before Bedrock. Task 7.1 fixed this as HTTP 503 `{"error":"GUEST_SOURCE_UNAVAILABLE"}` (design section 10). No counter row is written, and no fallback header or identifier is tried.
- **Authenticated requests:** unaffected, because they do not use IP as identity.
- **Logging:** application code never logs or persists raw IP values, the raw header, or the HMAC key. Errors carry only a fixed reason code.

## Limitations

- **Shared addresses:** NAT, corporate proxies, mobile carrier NAT and VPNs can make several users share one address. They then share one hourly guest limit.
- **Rotating addresses:** IPv6 privacy addresses can rotate, so one user may get several pseudonyms. The deployment-wide daily cap still bounds total guest cost.
- **IPv6 untested:** only IPv4 from one client network was observed. AWS documents only an IPv4 example. The bracketed IPv6 form in the contract is the Product Owner's decision and is not shown in the CloudFront Developer Guide. If the deployed IPv6 form differs, those guests fail closed until the contract is revalidated. Task 7.2 tests should therefore cover IPv6 parsing explicitly.
- **Platform access logs:** Amplify platform access logs may record a client IP under AWS logging behavior. This is outside application persistence and is covered by explicit retention (design section 5.2).

## Invalidation conditions

Any of the following invalidates this decision and requires revalidation before guest inference may rely on the header:

- changing hosting provider or leaving Amplify-managed hosting;
- custom proxying in front of the app or between CloudFront and the app;
- exposing an origin that can be reached without the managed Amplify/CloudFront path;
- custom CDN behavior, including a second CDN or edge functions that rewrite headers;
- any other change to the network architecture;
- a custom domain that does not terminate through the same managed Amplify/CloudFront path;
- AWS documentation changing the meaning or format of `CloudFront-Viewer-Address`.

## Relation to guest rate limiting

The guest hourly limit (5 per UTC hour per pseudonym) and the deployment-wide daily cap (100) bound cost and abuse. The pseudonym is a coarse, best-effort bucket key. A client that controls many addresses can obtain more hourly attempts. The deployment-day cap still applies to every request.

## Status

| Item | Status |
| --- | --- |
| U-4 | **Closed** for the current Amplify-hosted architecture |
| Task 3.3 | **Complete** |
| Task 7.1 | Not complete |
| Task 7.2 | Not complete; implements the normalization contract above |
| U-7 | Open (full-path latency is measured, and U-7 closes, in Task 8.3; ownership updated 2026-12-30) |

## Related evidence

- Validation plan: [`docs/evidence/preflight/client-ip-validation.md`](../preflight/client-ip-validation.md)
- Diagnostic results: [`docs/evidence/preview/client-ip-diagnostic-results.md`](client-ip-diagnostic-results.md)
