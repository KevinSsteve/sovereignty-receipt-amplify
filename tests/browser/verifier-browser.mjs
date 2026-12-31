// Browser check for the local Task 5.3 verifier. Loads the real modules and
// the committed public test vectors; results go to window.__results.
import { p256 } from "@noble/curves/nist.js";

import { decodeStrictBase64, encodeBase64 } from "../../lib/crypto/base64.mjs";
import { canonicalizeReceiptPayloadV1 } from "../../lib/crypto/canonical-payload.mjs";
import {
  derBytesToP1363,
  derSignatureToP1363,
} from "../../lib/crypto/der-signature.mjs";
import {
  importP256Spki,
  parseKeyManifestV1,
  spkiFingerprint,
} from "../../lib/crypto/key-manifest.mjs";
import {
  verifyChainLink,
  verifyReceipt,
} from "../../lib/crypto/receipt-verifier.mjs";

const checks = [];
const check = (name, condition) =>
  checks.push({ name, pass: Boolean(condition) });
const clone = (v) => JSON.parse(JSON.stringify(v));
const hex = (s) => Uint8Array.from(s.match(/../g).map((x) => parseInt(x, 16)));

async function run() {
  const local = await (
    await fetch("../vectors/p256/local-receipts-v1.json")
  ).json();
  const rfc = await (await fetch("../vectors/p256/rfc6979-a25.json")).json();
  const manifestRaw = JSON.stringify(local.manifest);
  const manifest = parseKeyManifestV1(manifestRaw);
  check("manifest:parse", manifest.ok);
  const R = local.receipts;
  const spkiBounds = { maxEncodedLength: 344, minBytes: 1, maxBytes: 256 };
  const spki = decodeStrictBase64(local.manifest.keys[0].spki_der, spkiBounds);
  check(
    "spki:fingerprint",
    (await spkiFingerprint(spki)) === local.manifest.keys[0].key_id,
  );

  for (const name of ["guest", "first", "second"]) {
    const v = await verifyReceipt(
      JSON.stringify(R[name].envelope),
      manifest.value,
    );
    check(
      `verify:${name}`,
      v.verified &&
        v.schema === "valid" &&
        v.payload_hash === "match" &&
        v.key === "found" &&
        v.signature === "valid",
    );
    const counterpart = clone(R[name].envelope);
    counterpart.signature.value = R[name].counterpart_signature_value;
    check(
      `verify:${name}:counterpart-s`,
      (await verifyReceipt(counterpart, manifest.value)).verified,
    );
  }
  const tampered = clone(R.first.envelope);
  tampered.payload.usage.output_tokens = 5;
  const t = await verifyReceipt(tampered, manifest.value);
  check(
    "verify:tampered",
    t.payload_hash === "mismatch" && t.signature === "invalid" && !t.verified,
  );
  const wrongHash = clone(R.first.envelope);
  wrongHash.receipt_hash = "Z".repeat(42) + "A";
  const w = await verifyReceipt(wrongHash, manifest.value);
  check(
    "verify:separate-verdicts",
    w.payload_hash === "mismatch" && w.signature === "valid" && !w.verified,
  );

  const key = await importP256Spki(spki);
  const env = R.first.envelope;
  const sig = derSignatureToP1363(env.signature.value).value;
  const bytes = canonicalizeReceiptPayloadV1(env.payload).value.bytes;
  check(
    "message:canonical-bytes",
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      sig,
      bytes,
    ),
  );
  check(
    "message:not-payload-hash",
    !(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      sig,
      new TextEncoder().encode(env.receipt_hash),
    )),
  );

  // RFC 6979 high-S vector and its low-S counterpart.
  const rfcSpki = new Uint8Array([
    ...hex("3059301306072a8648ce3d020106082a8648ce3d030107034200"),
    4,
    ...hex(rfc.public_key.ux),
    ...hex(rfc.public_key.uy),
  ]);
  const rfcKey = await importP256Spki(rfcSpki);
  const s = rfc.signatures[0];
  const high = new p256.Signature(
    BigInt("0x" + s.r),
    BigInt("0x" + s.s),
  ).toBytes("der");
  const low = new p256.Signature(
    BigInt("0x" + s.r),
    p256.Point.Fn.ORDER - BigInt("0x" + s.s),
  ).toBytes("der");
  let both = true;
  for (const der of [high, low]) {
    both &&= await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      rfcKey,
      derBytesToP1363(der).value,
      new TextEncoder().encode("sample"),
    );
  }
  check(
    "rfc6979:high-and-low-s",
    both && p256.Signature.fromBytes(high, "der").hasHighS(),
  );

  check("der:trailing-byte", !derBytesToP1363(Uint8Array.of(...high, 0)).ok);
  check(
    "der:zero-r",
    !derBytesToP1363(
      Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01),
    ).ok,
  );
  check(
    "der:leading-zero",
    !derBytesToP1363(
      Uint8Array.of(0x30, 0x07, 0x02, 0x02, 0x00, 0x01, 0x02, 0x01, 0x01),
    ).ok,
  );

  const p384 = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-384" },
    true,
    ["sign", "verify"],
  );
  check(
    "import:p384-refused",
    (await importP256Spki(
      new Uint8Array(await crypto.subtle.exportKey("spki", p384.publicKey)),
    )) === null,
  );
  const rsa = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 1024,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  check(
    "import:rsa-refused",
    (await importP256Spki(
      new Uint8Array(await crypto.subtle.exportKey("spki", rsa.publicKey)),
    )) === null,
  );
  let edRefused = true;
  try {
    const ed = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ]);
    edRefused =
      (await importP256Spki(
        new Uint8Array(await crypto.subtle.exportKey("spki", ed.publicKey)),
      )) === null;
  } catch {
    edRefused = true;
  }
  check("import:ed25519-refused", edRefused);
  check(
    "import:trailing-byte-refused",
    (await importP256Spki(Uint8Array.of(...spki, 0))) === null,
  );
  check("import:non-extractable", key.extractable === false);

  const unknown = {
    schema_version: "1.0",
    keys: [{ ...local.manifest.keys[0], key_id: "Q".repeat(42) + "A" }],
  };
  check(
    "key:fingerprint-mismatch",
    (await verifyReceipt(R.first.envelope, unknown)).key === "unknown",
  );
  const dup = parseKeyManifestV1(
    JSON.stringify({
      schema_version: "1.0",
      keys: [local.manifest.keys[0], local.manifest.keys[0]],
    }),
  );
  check("manifest:duplicate-id", !dup.ok);
  check(
    "manifest:base64url-refused",
    !parseKeyManifestV1(
      manifestRaw.replace(
        local.manifest.keys[0].spki_der,
        encodeBase64(spki).replace(/\+/g, "-").replace(/\//g, "_"),
      ),
    ).ok || !/[+/]/.test(encodeBase64(spki)),
  );

  check(
    "chain:guest",
    (await verifyChainLink(R.guest.envelope, manifest.value)).chain ===
      "not_applicable",
  );
  check(
    "chain:first",
    (await verifyChainLink(R.first.envelope, manifest.value)).chain === "first",
  );
  check(
    "chain:not-supplied",
    (await verifyChainLink(R.second.envelope, manifest.value)).chain ===
      "not_supplied",
  );
  check(
    "chain:match",
    (await verifyChainLink(R.second.envelope, manifest.value, R.first.envelope))
      .chain === "match",
  );
  const badPrior = clone(R.first.envelope);
  badPrior.signature.value = R.second.envelope.signature.value;
  check(
    "chain:predecessor-signature",
    (await verifyChainLink(R.second.envelope, manifest.value, badPrior))
      .chain === "mismatch",
  );
  check(
    "chain:guest-predecessor",
    (await verifyChainLink(R.second.envelope, manifest.value, R.guest.envelope))
      .chain === "mismatch",
  );

  // Current receipt is fully verified before chain evaluation.
  const sigOf = (env, value) => ({
    ...clone(env),
    signature: { ...env.signature, value },
  });
  const badSig = R.second.envelope.signature.value;
  check(
    "chain:guest-invalid-signature",
    (await verifyChainLink(sigOf(R.guest.envelope, badSig), manifest.value))
      .chain === "current_invalid",
  );
  check(
    "chain:first-invalid-signature",
    (await verifyChainLink(sigOf(R.first.envelope, badSig), manifest.value))
      .chain === "current_invalid",
  );
  check(
    "chain:wrong-receipt-hash",
    (
      await verifyChainLink(
        { ...clone(R.second.envelope), receipt_hash: "Z".repeat(42) + "A" },
        manifest.value,
      )
    ).chain === "current_invalid",
  );
  check(
    "chain:unknown-current-key",
    (await verifyChainLink(R.second.envelope, unknown)).chain ===
      "current_invalid",
  );
  check(
    "chain:malformed-current-der",
    (
      await verifyChainLink(
        sigOf(R.second.envelope, "MAYCAQACAQE"),
        manifest.value,
      )
    ).chain === "current_invalid",
  );
  const tamperedPrior = clone(R.first.envelope);
  tamperedPrior.payload.usage.input_tokens = 9;
  check(
    "chain:predecessor-hash-mismatch",
    (await verifyChainLink(R.second.envelope, manifest.value, tamperedPrior))
      .chain === "mismatch",
  );
  check(
    "chain:wrong-sequence",
    (
      await verifyChainLink(
        R.second.envelope,
        manifest.value,
        R.second.envelope,
      )
    ).chain === "mismatch",
  );

  // Exact manifest arrays.
  const extra = [local.manifest.keys[0]];
  extra.extra = 1;
  let invoked = false;
  const accessor = [local.manifest.keys[0]];
  Object.defineProperty(accessor, "x", {
    enumerable: true,
    get() {
      invoked = true;
      throw new Error("no");
    },
  });
  const { validateKeyManifestV1 } =
    await import("../../lib/crypto/key-manifest.mjs");
  check(
    "manifest-array:extra-property",
    !validateKeyManifestV1({ schema_version: "1.0", keys: extra }).ok,
  );
  check(
    "manifest-array:accessor",
    !validateKeyManifestV1({ schema_version: "1.0", keys: accessor }).ok &&
      !invoked,
  );
  check(
    "manifest-array:sparse",
    !validateKeyManifestV1({
      schema_version: "1.0",
      keys: [local.manifest.keys[0], , local.manifest.keys[0]],
    }).ok,
  );

  // Receipt schema 2.0 (Task 7.M M4): v2 verifies, a chain may cross from
  // v1 to v2, and v2 tampering fails. The v1 checks above are unchanged.
  const v2 = await (
    await fetch("../vectors/p256/local-receipts-v2.json")
  ).json();
  const R2 = v2.receipts;
  for (const name of ["guest", "first", "second", "crossing_second"]) {
    check(
      `v2:${name}:verified`,
      (await verifyReceipt(R2[name].envelope, v2.manifest)).verified === true,
    );
  }
  check(
    "v2:text-input:verified",
    (await verifyReceipt(JSON.stringify(R2.first.envelope), v2.manifest))
      .verified === true,
  );
  check(
    "v2:chain:v2-to-v2",
    (await verifyChainLink(R2.second.envelope, v2.manifest, R2.first.envelope))
      .chain === "match",
  );
  check(
    "v2:chain:v1-to-v2",
    (
      await verifyChainLink(
        R2.crossing_second.envelope,
        v2.manifest,
        R2.legacy_first.envelope,
      )
    ).chain === "match",
  );
  const profiledV2 = clone(R2.first.envelope);
  profiledV2.payload.inference.profile_id = "eu.amazon.nova-2-lite-v1:0";
  check(
    "v2:profile-refused",
    (await verifyReceipt(profiledV2, v2.manifest)).schema === "invalid",
  );
  const tamperedV2 = clone(R2.first.envelope);
  tamperedV2.payload.usage.input_tokens = 7;
  check(
    "v2:tampered-not-verified",
    (await verifyReceipt(tamperedV2, v2.manifest)).verified === false,
  );
  const unknownV2 = clone(R2.first.envelope);
  unknownV2.payload.schema_version = "3.0";
  check(
    "v2:unknown-version-refused",
    (await verifyReceipt(unknownV2, v2.manifest)).schema === "invalid",
  );
}

run()
  .then(() => {
    window.__results = { done: true, checks };
  })
  .catch((error) => {
    window.__results = { done: true, error: String(error?.name), checks };
  });
