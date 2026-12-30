// Browser check for Task 5.2: loads the real modules in a browser and checks
// the same vectors as the Node tests. Results go to window.__results.
// Run with Playwright serving the repository at http://repo.test/ (see
// docs/evidence/crypto/jcs-content-hashing.md).
import canonicalize from "canonicalize";

import {
  canonicalizeReceiptPayloadV1,
  canonicalizeWithinLimit,
  computePayloadHash,
  prepareUnsignedReceipt,
} from "../../lib/crypto/canonical-payload.mjs";
import {
  createContentBinding,
  hashBoundText,
  verifyContentBinding,
} from "../../lib/crypto/content-binding.mjs";
import { sha256Base64Url } from "../../lib/crypto/sha256.mjs";
import { parseReceiptPayloadV1 } from "../../lib/schema/receipt.mjs";

const SALT = Uint8Array.from({ length: 32 }, (_, i) => i);
const SALT_B64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const PROMPT = "Synthetic prompt: line one\nline two\r\n  indented 👋 é";
const RESPONSE = "Synthetic response.\n";
const IN_HASH = "SNDJs6NWzomvQmAfW6LsOQpk3aL5Y5FH1YAhpXCm7AM";
const OUT_HASH = "d4Og6RqOp45oLzEtwqv3STpFcbKD1_VauWy6Wv9Us9c";
const PAYLOAD_HASH = "6uWeaiIkcb1UvINI3fZqBSyzJbJW2l1xfobkyDRs3UA";

const payload = {
  schema_version: "1.0",
  receipt_id: "3f2c1b7e-9d4a-4c1e-8b2f-6a5d4c3b2a10",
  issued_at: "2030-01-31T23:59:59.999Z",
  chain_scope: "user",
  sequence: 2,
  previous_receipt_hash: "p".repeat(42) + "A",
  application: {
    name: "Sovereignty Receipt",
    version: "0123456789abcdef0123456789abcdef01234567",
    region: "eu-west-1",
  },
  inference: {
    provider: "amazon-bedrock",
    profile_id: "eu.synthetic-profile-v1",
    model_id: "synthetic.model-v1:0",
    requested_geography: "EU",
    provider_request_id: "00000000-synthetic-request",
  },
  policy: { id: "eu-only-v1", decision: "allow" },
  usage: { input_tokens: 12, output_tokens: 34 },
  content_binding: {
    algorithm: "SHA-256",
    text_encoding: "UTF-8",
    salt: SALT_B64,
    input_hash: IN_HASH,
    output_hash: OUT_HASH,
  },
  signing: { algorithm: "ECDSA_SHA_256", key_id: "S".repeat(42) + "A" },
};

const checks = [];
const check = (name, condition) =>
  checks.push({ name, pass: Boolean(condition) });

async function run() {
  for (const name of [
    "arrays",
    "french",
    "structures",
    "unicode",
    "values",
    "weird",
  ]) {
    const input = await (
      await fetch(`../vectors/jcs/input/${name}.json`)
    ).text();
    const hex = await (await fetch(`../vectors/jcs/outhex/${name}.txt`)).text();
    const expected = hex
      .trim()
      .split(/\s+/)
      .map((h) => parseInt(h, 16));
    const actual = [
      ...new TextEncoder().encode(canonicalize(JSON.parse(input))),
    ];
    check(
      `rfc8785:${name}`,
      JSON.stringify(actual) === JSON.stringify(expected),
    );
  }
  check(
    "sha256:abc",
    (await sha256Base64Url(new TextEncoder().encode("abc"))) ===
      "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
  );
  const binding = await createContentBinding(
    { prompt: PROMPT, response: RESPONSE },
    { randomBytes: () => new Uint8Array(SALT) },
  );
  check(
    "binding:vector",
    binding.ok &&
      binding.value.salt === SALT_B64 &&
      binding.value.input_hash === IN_HASH &&
      binding.value.output_hash === OUT_HASH,
  );
  check(
    "binding:nfd-differs",
    (await hashBoundText("input", SALT, "\u00e9")).value !==
      (await hashBoundText("input", SALT, "e\u0301")).value,
  );
  const fresh = new Set();
  for (let i = 0; i < 16; i += 1)
    fresh.add(
      (await createContentBinding({ prompt: "x", response: "y" })).value.salt,
    );
  check("binding:fresh-salts", fresh.size === 16);
  check(
    "payload:canonical",
    canonicalizeReceiptPayloadV1(payload).value.bytes.length === 959,
  );
  check(
    "payload:hash",
    (await computePayloadHash(payload)).value === PAYLOAD_HASH,
  );
  const spaced = parseReceiptPayloadV1(JSON.stringify(payload, null, 2));
  check(
    "payload:whitespace-invariant",
    (await computePayloadHash(spaced.value)).value === PAYLOAD_HASH,
  );
  check(
    "limit:4096",
    canonicalizeWithinLimit({ k: "a".repeat(4088) }).ok === true,
  );
  check(
    "limit:4097",
    canonicalizeWithinLimit({ k: "a".repeat(4089) }).ok === false,
  );
  const verdict = await verifyContentBinding(payload.content_binding, {
    prompt: PROMPT,
    response: RESPONSE + "x",
  });
  check(
    "verify:separate",
    verdict.value.input === "match" && verdict.value.output === "mismatch",
  );
  const prepared = await prepareUnsignedReceipt({
    payload,
    prompt: PROMPT,
    response: RESPONSE,
  });
  check(
    "prepare:hash",
    prepared.ok && prepared.value.payload_hash === PAYLOAD_HASH,
  );
}

run()
  .then(() => {
    window.__results = { done: true, ua: navigator.userAgent, checks };
  })
  .catch((error) => {
    window.__results = { done: true, error: String(error?.name), checks };
  });
