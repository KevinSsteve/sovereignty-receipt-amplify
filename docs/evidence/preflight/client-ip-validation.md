# Trusted client-IP validation plan

- **Reviewed:** 2026-12-29T19:18:11Z
- **Status:** Planning only; no preview exists and no request was sent.
- **Assumption:** U-4 remains open.

## Candidate request property

The candidate application-visible property is the HTTP `X-Forwarded-For` request header read by the future Next.js route handler, for example through the framework's server-side headers API.

AWS CloudFront documents that it obtains the viewer address from the TCP connection and appends that address to the end of an incoming `X-Forwarded-For` value before forwarding to an origin. However, current Amplify Gen 3 documentation does not establish:

- that this exact header is exposed unchanged to Amplify Next.js route handlers;
- how many Amplify-managed proxy hops append to it;
- which element is authoritative at the route handler;
- whether clients can reach the origin without the expected CloudFront path.

Amplify access logs expose a `client_ip` field, but that field is not documented as an application request property. AWS also warns that `client_ip` on anonymous backend access-log lines is unverified. It cannot be used as the runtime rate-limit key without deployed evidence.

No source is considered trustworthy during preflight.

## Preview validation procedure

Task 3.3 must run these tests only after a preview exists. The preview diagnostic must avoid retaining or returning raw addresses in public evidence; compare ephemeral observations and publish only sanitized outcomes or HMACs.

### 1. Baseline path

1. Send an HTTPS request from a known direct client without an `X-Forwarded-For` header.
2. Observe the route-handler candidate header in transient debug output.
3. Compare it transiently with the client's known public address and the web-surface access-log `client_ip`.
4. Record chain length, ordering, and whether an IPv4 or IPv6 address is visible.

### 2. Spoofing

1. Repeat with attacker-controlled values such as `X-Forwarded-For: 198.51.100.1` and a multi-element list.
2. Confirm whether CloudFront appends the real viewer address and whether downstream Amplify infrastructure adds further elements.
3. Prove that the parser selects only an element added by trusted infrastructure, never the left-most or another client-controlled value merely because it is syntactically valid.
4. Reject the design if two requests from one viewer can choose different pseudonyms by changing supplied headers.

### 3. Proxy chains

Run from:

- a normal residential/mobile connection;
- a controlled forward proxy or VPN;
- IPv4 and IPv6 networks where available.

For each path, document the observed chain shape and which hop CloudFront appends. Do not infer a fixed index until every observed Amplify-managed hop is understood.

### 4. Normalization

After selecting the authoritative token, use a maintained IP-address parser and test:

- canonical dotted-decimal IPv4;
- compressed and expanded IPv6 equivalence;
- uppercase/lowercase IPv6 hex;
- IPv4-mapped IPv6 addresses;
- optional brackets and ports if Amplify exposes them;
- whitespace and comma handling;
- invalid, private, loopback, link-local, unspecified, and multiple-address inputs.

The same logical address must produce one canonical byte representation before HMAC-SHA-256. Raw IP values must never be stored in PostgreSQL or committed as evidence.

### 5. HMAC stability and separation

- Use a deployment secret unavailable to the browser.
- Verify repeated requests from the same normalized address produce the same 32-byte HMAC within the deployment.
- Verify a changed secret changes the pseudonym.
- Confirm logs and errors contain neither the raw address nor the secret.

## Trust acceptance criteria

U-4 closes only if preview evidence shows all of the following:

1. the route handler receives a stable candidate header through the documented Amplify/CloudFront path;
2. the authoritative chain element can be selected without trusting client-supplied elements;
3. clients cannot bypass the trusted edge/origin path;
4. IPv4/IPv6 normalization is deterministic;
5. spoofed headers cannot create a different pseudonym for the same observed viewer;
6. only the HMAC pseudonym reaches application persistence.

If these conditions fail, implementation stops for a Spec decision. It must not silently replace the IP limit with a cookie, browser fingerprint, user-agent key, or untrusted header.

## Task and assumption status

- **Task 1.4:** complete as a validation-plan task.
- **U-4:** open until Task 3.3 runs the deployed preview tests.

## AWS commands executed

None. No Amplify or CloudFront resource exists to inspect.

## Sources

- [CloudFront request behavior and client IP addresses](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html#RequestCustomIPAddresses)
- [Amplify access-log fields](https://docs.aws.amazon.com/amplify/latest/userguide/using-access-logs.html#using-access-logs-fields)
- [Amplify server-side code](https://docs.aws.amazon.com/amplify/latest/userguide/backend-server-code.html)

External AWS documentation is paraphrased; source links are provided above.