# Temporary preview client-IP diagnostic plan

## Status and scope

This document describes a temporary, preview-only diagnostic for Task 3.3. The diagnostic implementation is prepared for security review but has **not** been deployed. Task 3.3 remains incomplete.

The diagnostic route is:

```text
POST /api/diagnostics/client-ip
```

It is disabled by default and returns a generic 404 unless all four dedicated preview-only variables are valid, the absolute expiry has not passed, and the caller supplies the correct one-time authorization token.

This branch is temporary, must not be merged into `main`, and must be closed after Task 3.3. Deployment, secret creation/removal, preview restoration, and any AWS write require separate Product Owner authorization.

## Dedicated environment variables

Four variables are required. Names may be committed; values must never be committed, printed, logged, returned, or exposed to browser code.

```text
SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_ENABLED
SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_TOKEN
SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_HMAC_KEY
SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT
```

`SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT` is server-only and is not a secret, but it must be set only in `preview`. Its value is an RFC 3339 UTC timestamp with a trailing `Z`, with optional fractional seconds of up to three digits (for example `2030-01-01T00:30:00Z`). Offsets, other formats and calendar-invalid dates are malformed.

These names are deliberately separate from future production rate-limiting configuration.

## Security boundary

The route:

- accepts diagnostic input through POST only; every other HTTP method returns the same concealed no-store 404 response;
- returns 404 when disabled or when the token is missing/incorrect;
- hashes both authorization values and uses a constant-time comparison over fixed-length digests;
- requires a separate base64url HMAC key of at least 32 bytes;
- accepts only a JSON object containing one bounded nonce matching `[A-Za-z0-9_-]{1,64}`;
- rejects malformed JSON, unexpected fields, unsafe nonces, oversized bodies, oversized forwarding headers, and chains over 16 elements;
- never returns raw addresses, forwarding-header values, token values, or HMAC keys;
- never writes request objects, headers, IPs, tokens, keys, or diagnostic responses to application-controlled logs (see Logging boundaries);
- applies `Cache-Control: no-store` to every response;
- emits stable `NOT_FOUND` and `INVALID_REQUEST` errors;
- has no production fallback.

The response contains only schema/version metadata, the caller's bounded nonce, header-presence booleans, structural chain counts/categories, HMAC pseudonyms, and candidate-selection results for strategies under evaluation. It does not state that any candidate is trusted.

## Logging boundaries

Two boundaries are kept separate.

### Application-controlled logs

Runtime logs (stdout/stderr) and every other store the application controls must never contain raw IPs, raw forwarding headers, authorization tokens, HMAC keys, complete request objects, diagnostic responses containing linkable data, or attacker-supplied forwarding-header values. The diagnostic code writes no log lines.

### AWS-managed access logs

Amplify access logs are platform-generated and may contain a `client_ip` field. This diagnostic does not control that field and does not claim it is absent.

- Preview access-log configuration was confirmed by read-only inspection to be empty, so no access-log sampling is configured. The diagnostic will not enable or expand access logging.
- No logging configuration will be changed. Retention and sampling remain subject to the later approved logging task.
- Raw `client_ip` values in managed logs will not be queried, copied or published.
- If AWS records platform metadata by default, that is a documented platform boundary and a trust and retention boundary. It is not an application logging failure or application persistence.
- Tokens, HMAC keys and attacker-supplied forwarding values must still never appear in AWS-managed logs.

## Absolute expiry

Amplify keeps earlier successful deployments in deployment history, and an authorized operator could promote or roll back to one. A historical deployment retains the environment variables it was built with. Unsetting variables protects later deployments, but it does not prove the values are erased from an immutable historical deployment. The code therefore enforces an absolute expiry.

- The intended diagnostic window is about one hour. Set the expiry to approximately one hour after diagnostic activation.
- The code accepts an expiry at most two hours after the current server time. The extra hour is only an operational buffer.
- The server clock is read on every request. A client-supplied time is never used.
- Expiry is evaluated before the token is compared, before the body is read and before any forwarding header is parsed or analysed.
- The route returns the same concealed no-store 404 as disabled mode when the expiry is absent, malformed, at or before the current time, or more than two hours ahead.
- The timestamp is never returned, logged or described in an error, and the 404 body and headers are identical to disabled mode.
- Knowing the old authorization token or HMAC key does not bypass expiry. All non-POST methods continue to return the same 404.

## Parsing and normalization

The implementation pins `ipaddr.js` `2.5.0` under the MIT licence. It is a small maintained parser and avoids regular-expression-only IP validation.

Covered forms and categories include:

- canonical IPv4 and surrounding whitespace;
- compressed and expanded IPv6;
- uppercase/lowercase IPv6 equivalence;
- IPv4-mapped IPv6;
- bracketed IPv6 with and without a port;
- IPv4 with a port;
- invalid and empty elements;
- excessive/multiple values;
- private, loopback, link-local, unspecified, and unicast ranges without assigning trust.

Externally routable-looking fixtures use RFC 5737 and RFC 3849 documentation ranges. Category tests additionally use IANA special-use private, loopback, link-local, and unspecified ranges. No fixture is a real user address.

## Future authorized execution sequence

Do not execute these steps without separate Product Owner authorization:

1. Generate a one-time preview-only authorization token.
2. Generate a separate one-time preview-only HMAC key.
3. Set both as preview-only Amplify secrets without printing values.
4. Enable diagnostic mode only in `preview`, setting `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT` to approximately one hour ahead (never more than two hours).
5. Deploy the reviewed temporary diagnostic commit to `preview`.
6. Run baseline and spoofing tests.
7. Compare HMACs without publishing raw IPs.
8. Test available IPv4, IPv6, VPN/proxy, and direct paths.
9. Save only sanitized conclusions.

## Cleanup verification

Do not execute these steps without separate Product Owner authorization:

1. Unset `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_ENABLED`.
2. Unset `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_TOKEN`.
3. Unset `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_HMAC_KEY`.
4. Unset `SOVEREIGNTY_PREVIEW_IP_DIAGNOSTIC_EXPIRES_AT`.
5. Redeploy the normal approved `main` source to `preview`.
6. Confirm the four variable names are absent from the current preview environment.
7. Confirm the active deployment is the restored normal deployment.
8. Confirm the diagnostic route returns the generic 404.
9. Confirm `production` never received any diagnostic variable or deployment, and still has no `ActiveDeployment`.
10. Record the historical diagnostic deployment ID as prohibited from promotion.

## Deployment-history boundary

- The diagnostic deployment ID must be recorded in sanitized evidence.
- The diagnostic deployment remains in Amplify deployment history. The Amplify CLI `deployment` commands available to this project (`abort`, `authorize`, `create`, `disable`, `get`, `list`, `promote`) include no delete operation, so it cannot currently be deleted through the documented deployment interface. No safe way to remove only one historical deployment is documented, and none will be attempted.
- After `main` is restored, the deployment is permanently retired. It must never be promoted or used as a rollback target, and `production` must never receive it.
- Its route is inert after the absolute expiry even if an authorized operator later promotes it, because the expiry check precedes token, body and header handling.
- Removing the variables does not prove erasure from the immutable historical deployment. That residual artefact is accepted only for this temporary preview diagnostic.
- Environment deletion, app deletion, rollback, promote and deployment disable are not part of this plan and must not be used.
- If Amplify later documents a safe way to remove only a historical deployment without affecting the environment, it may be proposed but must not be run without separate approval.

## Planned request matrix

Use non-sensitive nonces and no customer content:

| Case                                         | Purpose                                                         |
| -------------------------------------------- | --------------------------------------------------------------- |
| No caller-supplied `X-Forwarded-For`         | Establish baseline structural chain and HMACs                   |
| One documentation-range spoofed prefix       | Determine whether the evaluated rightmost digest remains stable |
| Several documentation-range spoofed prefixes | Determine chain ordering and attacker influence                 |
| Repeated request from one network path       | Verify deterministic pseudonym generation                       |
| Available IPv4 path                          | Verify IPv4 normalization and stability                         |
| Available IPv6 path                          | Verify IPv6 normalization and stability                         |
| Controlled VPN/proxy path                    | Observe additional forwarding elements without assuming trust   |

The test records only element counts, categories, strategy names, and HMAC digests. Raw request headers and addresses remain transient and are not copied into evidence.

## Stop conditions

Stop without broadening permissions if:

- the route is reachable without all four preview-only variables or after the expiry;
- missing or incorrect tokens do not return 404;
- the application or diagnostic code emits a raw IP, raw forwarding header, diagnostic token, HMAC key or complete diagnostic response into runtime logs, responses, repository evidence or another application-controlled store;
- preview variables are visible in browser code;
- `production` receives diagnostic code, variables, or a deployment;
- a request path cannot be tested without retaining raw user data;
- temporary variables cannot be removed and the normal preview restored safely;
- the expiry cannot be set within two hours, or the diagnostic deployment would need to be promoted or rolled back to.

Do not treat AWS's `client_ip` access-log field as an application stop condition; record it as a trust and retention boundary if present.

## Future Task 3.3 logging evidence

Task 3.3 evidence must separately report:

1. whether the diagnostic app emitted any log line;
2. whether runtime logs contain raw headers, IPs, tokens or keys;
3. whether preview access logging was enabled or disabled;
4. the documented possibility of AWS-managed `client_ip`;
5. whether any logging configuration was changed;
6. whether raw managed-log values were intentionally avoided.

The evidence must not quote or publish any actual IP address.

## Current unresolved questions

The future deployment must determine:

- which forwarding headers Amplify passes to a Next.js route handler;
- whether CloudFront or another Amplify-managed hop appends to `X-Forwarded-For`;
- the stable ordering and number of trusted infrastructure hops;
- whether an attacker-controlled prefix can affect each evaluated strategy;
- whether direct origin bypass is possible;
- how available IPv4, IPv6, and proxy paths differ;
- which strategy, if any, can support the final guest-limit design.

No candidate becomes trusted until deployed evidence closes these questions.
