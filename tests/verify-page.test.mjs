// Task 9.1: the anonymous browser verifier `/verify`. The verification
// helper runs here in Node.js over the same modules the browser bundles;
// source and built-bundle guards prove the page makes no request. No
// network, no AWS.

// Tripwires first: installed before any module under test evaluates.
import { consoleCalls, network } from "./helpers/tripwires.mjs";

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { buildAuthenticatedReceiptPayload } from "../lib/server/authenticated-receipt-payload.mjs";
import {
  canonicalizeReceiptPayload,
  payloadHashFromCanonicalBytes,
} from "../lib/crypto/canonical-payload.mjs";
import {
  INITIAL_VERIFY_STATE,
  LOCAL_ERRORS,
  MAX_RECEIPT_BYTES,
  VERDICT_TEXT,
  bindingView,
  decodeReceiptFile,
  nextVerifyState,
  predecessorNote,
  verifyReceiptInput,
} from "../lib/ui/verify-client.mjs";
import {
  ANSWER,
  APP_VERSION,
  PROMPT,
  actor,
  inferenceResult,
  makeKey,
  manifestOf,
  mockKms,
  seams,
} from "./helpers/receipt-fixtures.mjs";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
function walk(directory, pattern) {
  const out = [];
  if (!existsSync(join(root, directory))) return out;
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory())
      out.push(...walk(path, pattern));
    else if (pattern.test(name)) out.push(path);
  }
  return out;
}
const json = (path) => JSON.parse(read(path));

const COMMITTED = json("public/keys/v1.json");
const KMS = json("tests/vectors/kms/preview-kms-vector-v1.json");
const V1 = json("tests/vectors/p256/local-receipts-v1.json");
const V2 = json("tests/vectors/p256/local-receipts-v2.json");
const text = (value) => JSON.stringify(value, null, 2);

const FORM = "app/verify/verify-form.tsx";
const PAGE = "app/verify/page.tsx";
const HELPER = "lib/ui/verify-client.mjs";

const verified = (result) => {
  assert.equal(result.ok, true);
  assert.equal(result.verified, true);
  assert.equal(result.schema, "valid");
  assert.equal(result.payload_hash, "match");
  assert.equal(result.key, "found");
  assert.equal(result.signature, "valid");
};

/** A fresh v2 receipt with real content binding, signed by a local key. */
async function signedWithText(sequence = 1, previousReceiptHash = null) {
  const key = await makeKey("active");
  const built = await buildAuthenticatedReceiptPayload(
    {
      actor: actor(),
      prompt: PROMPT,
      result: inferenceResult(),
      applicationVersion: APP_VERSION,
      sequence,
      previousReceiptHash,
      keyId: key.keyId,
    },
    seams(),
  );
  const signed = await mockKms(key).createSigner(key.keyId).sign({
    payload: built.value.payload,
    prompt: PROMPT,
    response: ANSWER,
  });
  assert.equal(signed.ok, true);
  return {
    envelope: JSON.parse(JSON.stringify(signed.value)),
    manifest: manifestOf(key),
  };
}

// ---------------- the vectors verify ----------------

test("the real preview KMS vector verifies against the committed manifest", async () => {
  const result = await verifyReceiptInput({
    receiptText: text(KMS.envelope),
    manifest: COMMITTED,
  });
  verified(result);
  assert.equal(result.summary.schemaVersion, "1.0");
  assert.equal(result.summary.keyId, KMS.key_id);
  assert.equal(result.chain, "first");
  assert.equal(result.prompt, "not_supplied");
  assert.equal(result.response, "not_supplied");
});

for (const [label, vectors] of [
  ["v1", V1],
  ["v2", V2],
]) {
  for (const [name, entry] of Object.entries(vectors.receipts)) {
    test(`the local ${label} vector '${name}' verifies`, async () => {
      const result = await verifyReceiptInput({
        receiptText: JSON.stringify(entry.envelope),
        manifest: vectors.manifest,
      });
      verified(result);
      if (entry.envelope.payload.chain_scope === "none") {
        assert.equal(result.chain, "not_applicable");
        assert.equal(result.summary.chainScope, "none");
      }
    });
  }
}

test("a chained v2 receipt links to its supplied predecessor, across versions too", async () => {
  for (const [current, prior] of [
    [V2.receipts.second, V2.receipts.first],
    [V2.receipts.crossing_second, V2.receipts.legacy_first],
  ]) {
    const result = await verifyReceiptInput({
      receiptText: text(current.envelope),
      predecessorText: text(prior.envelope),
      manifest: V2.manifest,
    });
    verified(result);
    assert.equal(result.chain, "match");
  }
  const none = await verifyReceiptInput({
    receiptText: text(V2.receipts.second.envelope),
    manifest: V2.manifest,
  });
  assert.equal(none.chain, "not_supplied");
  const wrong = await verifyReceiptInput({
    receiptText: text(V2.receipts.second.envelope),
    predecessorText: text(V2.receipts.guest.envelope),
    manifest: V2.manifest,
  });
  assert.equal(wrong.chain, "mismatch");
  const malformed = await verifyReceiptInput({
    receiptText: text(V2.receipts.second.envelope),
    predecessorText: "{not json",
    manifest: V2.manifest,
  });
  assert.equal(malformed.chain, "mismatch");
  assert.equal(malformed.predecessorError, "MALFORMED_PREDECESSOR");
  assert.equal(malformed.verified, true, "the receipt itself still verifies");
});

test("exact prompt and response text match their bindings separately", async () => {
  const { envelope, manifest } = await signedWithText();
  const result = await verifyReceiptInput({
    receiptText: text(envelope),
    prompt: PROMPT,
    response: ANSWER,
    manifest,
  });
  verified(result);
  assert.equal(result.prompt, "match");
  assert.equal(result.response, "match");
  const onlyPrompt = await verifyReceiptInput({
    receiptText: text(envelope),
    prompt: PROMPT,
    manifest,
  });
  assert.equal(onlyPrompt.prompt, "match");
  assert.equal(onlyPrompt.response, "not_supplied");
});

// ---------------- AT-1 mutations ----------------

test("AT-1: a changed signed semantic value fails the signature", async () => {
  for (const [label, mutate] of [
    ["model", (p) => (p.inference.model_id = "other.model")],
    ["Region", (p) => (p.inference.source_region = "us-east-1")],
    ["policy", (p) => (p.policy.id = "other-policy")],
    ["tokens", (p) => (p.usage.output_tokens += 1)],
  ]) {
    const { envelope, manifest } = await signedWithText();
    mutate(envelope.payload);
    const result = await verifyReceiptInput({
      receiptText: text(envelope),
      manifest,
    });
    // A value the strict schema fixes (model, Region, policy) is refused
    // as a malformed receipt; any other change fails the signature.
    if (result.ok === false) {
      assert.equal(result.error, "MALFORMED_RECEIPT", label);
    } else {
      assert.equal(result.verified, false, label);
      assert.equal(result.signature, "invalid", label);
    }
    assert.notEqual(result.verified, true, label);
  }
  // The real KMS vector's recorded semantic change also fails.
  const kms = await verifyReceiptInput({
    receiptText: text(KMS.negative.semantic_payload_change.envelope),
    manifest: COMMITTED,
  });
  assert.equal(kms.verified, false);
  assert.equal(kms.signature, "invalid");
});

/** Recompute receipt_hash so only the signature can catch the change. */
async function rehash(envelope) {
  const canonical = canonicalizeReceiptPayload(envelope.payload);
  assert.equal(canonical.ok, true);
  envelope.receipt_hash = await payloadHashFromCanonicalBytes(
    canonical.value.bytes,
  );
  return envelope;
}

test("AT-1: a changed signed field the schema does not pin fails only the signature", async () => {
  for (const [label, mutate] of [
    [
      "provider_request_id",
      (p) => (p.inference.provider_request_id = "other-provider-request"),
    ],
    ["issued_at", (p) => (p.issued_at = "2030-01-02T00:00:00.000Z")],
    [
      "content_binding.input_hash",
      (p) => (p.content_binding.input_hash = "I".repeat(42) + "A"),
    ],
    ["usage.output_tokens", (p) => (p.usage.output_tokens += 1)],
  ]) {
    const { envelope, manifest } = await signedWithText();
    mutate(envelope.payload);
    await rehash(envelope);
    const result = await verifyReceiptInput({
      receiptText: text(envelope),
      manifest,
    });
    assert.equal(result.ok, true, label);
    assert.equal(result.schema, "valid", label);
    assert.equal(result.payload_hash, "match", label);
    assert.equal(result.key, "found", label);
    assert.equal(result.signature, "invalid", label);
    assert.equal(result.verified, false, label);
  }
});

test("AT-1: whitespace and key order do not change the verdict", async () => {
  const { envelope, manifest } = await signedWithText();
  const reordered = {
    signature: envelope.signature,
    receipt_hash: envelope.receipt_hash,
    payload: Object.fromEntries(Object.entries(envelope.payload).reverse()),
  };
  verified(
    await verifyReceiptInput({
      receiptText: JSON.stringify(reordered, null, 7),
      manifest,
    }),
  );
});

test("AT-1: an altered signature fails", async () => {
  const { envelope, manifest } = await signedWithText();
  const value = envelope.signature.value;
  const flipped = { ...envelope, signature: { ...envelope.signature } };
  const at = value.length - 5;
  flipped.signature.value =
    value.slice(0, at) + (value[at] === "A" ? "B" : "A") + value.slice(at + 1);
  const result = await verifyReceiptInput({
    receiptText: text(flipped),
    manifest,
  });
  assert.equal(result.verified, false);
  assert.ok(["invalid", "malformed"].includes(result.signature));
  for (const name of ["changed_signature", "malformed_der"]) {
    const kms = await verifyReceiptInput({
      receiptText: text(KMS.negative[name].envelope),
      manifest: COMMITTED,
    });
    assert.equal(kms.verified, false, name);
  }
  const wrongKey = await verifyReceiptInput({
    receiptText: text(envelope),
    manifest: COMMITTED,
  });
  assert.equal(wrongKey.verified, false);
  assert.equal(wrongKey.key, "unknown");
});

test("AT-1: one changed word of the text is a binding mismatch, the signature stays valid", async () => {
  const { envelope, manifest } = await signedWithText();
  const result = await verifyReceiptInput({
    receiptText: text(envelope),
    prompt: PROMPT.replace("capital", "Capital"),
    response: ANSWER.replace("Testville", "Testtown"),
    manifest,
  });
  verified(result);
  assert.equal(result.prompt, "mismatch");
  assert.equal(result.response, "mismatch");
});

// ---------------- malformed input ----------------

test("malformed input gives a local error, never a valid verdict", async () => {
  const good = text(V2.receipts.first.envelope);
  for (const input of [
    "",
    "   ",
    "{",
    "[]",
    "null",
    '"receipt"',
    "{}",
    good.replace('"2.0"', '"3.0"'),
    good.replace("{", '{"extra": 1, '),
    good.replace('"receipt_hash"', '"receipt_hash": "x", "receipt_hash"'),
    `${good.slice(0, -2)}, "payload": {}}`,
    "x".repeat(MAX_RECEIPT_BYTES + 1),
    JSON.stringify({ answer: "A", receipt: V2.receipts.first.envelope }),
  ]) {
    const result = await verifyReceiptInput({
      receiptText: input,
      manifest: V2.manifest,
    });
    assert.equal(result.ok, false, input.slice(0, 40));
    assert.ok(["NO_RECEIPT", "MALFORMED_RECEIPT"].includes(result.error));
    assert.equal(result.verified, undefined);
  }
  for (const value of [undefined, null, 42, {}]) {
    const result = await verifyReceiptInput({
      receiptText: value,
      manifest: V2.manifest,
    });
    assert.deepEqual(result, { ok: false, error: "NO_RECEIPT" });
  }
});

test("a file larger than a receipt, or not UTF-8, is refused locally", () => {
  assert.deepEqual(decodeReceiptFile(new Uint8Array(MAX_RECEIPT_BYTES + 1)), {
    ok: false,
    error: "FILE_TOO_LARGE",
  });
  assert.deepEqual(decodeReceiptFile(Uint8Array.from([0xff, 0xfe, 0x41])), {
    ok: false,
    error: "FILE_UNREADABLE",
  });
  assert.deepEqual(decodeReceiptFile(new TextEncoder().encode('{"a":1}')), {
    ok: true,
    text: '{"a":1}',
  });
  for (const key of ["FILE_TOO_LARGE", "FILE_UNREADABLE", "NO_RECEIPT"]) {
    assert.ok(LOCAL_ERRORS[key].length > 10);
  }
});

test("every verdict value has a plain-language label", () => {
  for (const values of Object.values(VERDICT_TEXT)) {
    for (const label of Object.values(values)) {
      assert.ok(label.length > 5);
    }
  }
  assert.deepEqual(Object.keys(VERDICT_TEXT), [
    "schema",
    "payload_hash",
    "key",
    "signature",
    "chain",
    "binding",
  ]);
});

// ---------------- stale results (47-1) ----------------

test("every input change clears the result; a result from older input is discarded", () => {
  const RESULT = Object.freeze({ ok: true, verified: true });
  let state = nextVerifyState(INITIAL_VERIFY_STATE, { type: "start" });
  assert.deepEqual(state, { revision: 0, busy: true, result: null });
  state = nextVerifyState(state, {
    type: "finish",
    revision: 0,
    result: RESULT,
  });
  assert.deepEqual(state, { revision: 0, busy: false, result: RESULT });
  // Editing any input, or loading a file, clears the shown verdict.
  state = nextVerifyState(state, { type: "input" });
  assert.deepEqual(state, { revision: 1, busy: false, result: null });
  // A verification that started at revision 1 ...
  state = nextVerifyState(state, { type: "start" });
  // ... is discarded when input changed while it ran.
  state = nextVerifyState(state, { type: "input" });
  state = nextVerifyState(state, {
    type: "finish",
    revision: 1,
    result: RESULT,
  });
  assert.deepEqual(state, { revision: 2, busy: false, result: null });
  // A local error is shown at once and cleared by the next change.
  const ERROR = Object.freeze({ ok: false, error: "FILE_TOO_LARGE" });
  state = nextVerifyState(state, { type: "error", result: ERROR });
  assert.equal(state.result, ERROR);
  state = nextVerifyState(state, { type: "input" });
  assert.equal(state.result, null);
  assert.equal(nextVerifyState(state, { type: "other" }), state);
});

test("the form clears the result on every input change and file load", () => {
  const form = code(FORM);
  assert.match(form, /useReducer\(/);
  // Every textarea goes through changed(), which bumps the revision.
  const areas = [...form.matchAll(/<textarea[\s\S]*?\/>/g)].map((m) => m[0]);
  assert.equal(areas.length, 4);
  for (const area of areas) {
    assert.match(
      area,
      /onChange=\{\(event\) => changed\(set\w+, event\.target\.value\)\}/,
    );
  }
  assert.match(
    form,
    /function changed\(set: \(text: string\) => void, text: string\) \{\s*set\(text\);\s*revision\.current \+= 1;\s*dispatch\(\{ type: "input" \}\);/,
  );
  // A file load clears the result before reading.
  const read = form.slice(form.indexOf("async function readFile"));
  assert.ok(
    read.indexOf('dispatch({ type: "input" })') < read.indexOf("arrayBuffer"),
  );
  // The file size is checked before the file is read; a failed read is
  // the fixed FILE_UNREADABLE message.
  assert.ok(
    read.indexOf("file.size > MAX_RECEIPT_BYTES") < read.indexOf("arrayBuffer"),
  );
  assert.match(
    read,
    /try \{\s*bytes = new Uint8Array\(await file\.arrayBuffer\(\)\);\s*\} catch \{[\s\S]*?FILE_UNREADABLE/,
  );
  // A verification records its starting revision.
  assert.match(form, /const started = revision\.current;/);
  assert.match(
    form,
    /dispatch\(\{ type: "finish", revision: started, result: next \}\);/,
  );
  assert.doesNotMatch(form, /setResult/);
});

// ---------------- predecessor messaging (47-2) ----------------

test("the malformed-predecessor hint appears only for a mismatch", () => {
  const base = {
    predecessorSupplied: true,
    predecessorError: "MALFORMED_PREDECESSOR",
  };
  assert.deepEqual(predecessorNote({ ...base, chain: "mismatch" }), {
    tone: "bad",
    text: LOCAL_ERRORS.MALFORMED_PREDECESSOR,
  });
  for (const chain of ["first", "not_applicable", "current_invalid", "match"]) {
    const note = predecessorNote({ ...base, chain });
    assert.notEqual(note?.text, LOCAL_ERRORS.MALFORMED_PREDECESSOR, chain);
  }
  assert.equal(
    predecessorNote({ ...base, chain: "mismatch", predecessorError: null }),
    null,
  );
});

test("a supplied predecessor that was not used gets a neutral note with the reason", () => {
  for (const [chain, reason] of [
    ["first", "first receipt of its chain"],
    ["not_applicable", "guest receipt is not chained"],
    ["current_invalid", "the receipt itself does not verify"],
  ]) {
    for (const predecessorError of [null, "MALFORMED_PREDECESSOR"]) {
      const note = predecessorNote({
        chain,
        predecessorSupplied: true,
        predecessorError,
      });
      assert.equal(note.tone, "neutral", chain);
      assert.ok(note.text.startsWith("The supplied predecessor was not used:"));
      assert.ok(note.text.includes(reason), chain);
    }
  }
  for (const chain of ["first", "match", "mismatch", "not_supplied"]) {
    assert.equal(
      predecessorNote({
        chain,
        predecessorSupplied: false,
        predecessorError: null,
      }),
      null,
    );
  }
  assert.equal(predecessorNote(null), null);
});

test("end to end: predecessor notes for first, guest, invalid and malformed cases", async () => {
  const prior = text(V2.receipts.first.envelope);
  const first = await verifyReceiptInput({
    receiptText: prior,
    predecessorText: text(V2.receipts.second.envelope),
    manifest: V2.manifest,
  });
  assert.equal(first.chain, "first");
  assert.equal(first.predecessorSupplied, true);
  assert.equal(predecessorNote(first).tone, "neutral");
  const guest = await verifyReceiptInput({
    receiptText: text(V2.receipts.guest.envelope),
    predecessorText: prior,
    manifest: V2.manifest,
  });
  assert.equal(guest.chain, "not_applicable");
  assert.match(predecessorNote(guest).text, /guest receipt is not chained/);
  const invalid = await verifyReceiptInput({
    receiptText: text(V2.receipts.second.envelope),
    predecessorText: prior,
    manifest: COMMITTED,
  });
  assert.equal(invalid.chain, "current_invalid");
  assert.match(predecessorNote(invalid).text, /does not verify/);
  const malformedFirst = await verifyReceiptInput({
    receiptText: prior,
    predecessorText: "{not json",
    manifest: V2.manifest,
  });
  assert.equal(malformedFirst.chain, "first");
  assert.notEqual(
    predecessorNote(malformedFirst).text,
    LOCAL_ERRORS.MALFORMED_PREDECESSOR,
  );
  const malformedSecond = await verifyReceiptInput({
    receiptText: text(V2.receipts.second.envelope),
    predecessorText: "{not json",
    manifest: V2.manifest,
  });
  assert.equal(malformedSecond.chain, "mismatch");
  assert.equal(
    predecessorNote(malformedSecond).text,
    LOCAL_ERRORS.MALFORMED_PREDECESSOR,
  );
});

test("the mismatch label says the predecessor does not verify or does not link", () => {
  assert.equal(
    VERDICT_TEXT.chain.mismatch,
    "The supplied predecessor does not verify or does not link to this receipt",
  );
});

// ---------------- unverified display (47-4) ----------------

test("binding rows are neutral, with a caveat, while the receipt does not verify", () => {
  assert.deepEqual(bindingView("match", true), {
    text: "Matches the signed hash",
    tone: "good",
  });
  assert.deepEqual(bindingView("mismatch", true), {
    text: "Does not match the signed hash",
    tone: "bad",
  });
  assert.deepEqual(bindingView("match", false), {
    text: "Matches this receipt's hash, but the receipt does not verify",
    tone: "neutral",
  });
  assert.equal(bindingView("mismatch", false).tone, "neutral");
  assert.match(bindingView("mismatch", false).text, /does not verify/);
  for (const verified of [true, false]) {
    assert.equal(bindingView("not_supplied", verified).tone, "neutral");
  }
  const form = code(FORM);
  assert.match(form, /bindingView\(result\.prompt, verified\)/);
  assert.match(form, /bindingView\(result\.response, verified\)/);
  assert.match(form, /"Declared by the receipt, not verified:"/);
});

// ---------------- network and storage guards ----------------

const FORBIDDEN =
  /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|navigator\.|import\(|localStorage|sessionStorage|indexedDB|document\.cookie|history\.(push|replace)State|location\.|searchParams|URLSearchParams|["']use server["']|<form[^>]*action=|formAction|next\/script|dangerouslySetInnerHTML/;

test("the verifier makes no request: the manifest is bundled, nothing is sent", () => {
  for (const path of [FORM, PAGE, HELPER]) {
    assert.doesNotMatch(code(path), FORBIDDEN, path);
  }
  assert.match(read(FORM), /^"use client";$/m);
  assert.match(
    code(FORM),
    /import KEY_MANIFEST_V1 from "\.\.\/\.\.\/public\/keys\/v1\.json";/,
  );
  assert.match(code(FORM), /manifest: KEY_MANIFEST_V1,/);
  // No link prefetch either: the page makes no request after it loads.
  assert.doesNotMatch(code(PAGE), /<Link(?![^>]*prefetch=\{false\})[^>]*>/);
  // The form is handled locally: preventDefault, no action attribute.
  assert.match(code(FORM), /event\.preventDefault\(\);/);
  assert.match(code(FORM), /<form onSubmit=\{verify\}/);
  // The helper imports only browser-safe crypto and schema modules.
  assert.deepEqual(
    [...code(HELPER).matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]),
    [
      "../crypto/content-binding.mjs",
      "../crypto/receipt-verifier.mjs",
      "../schema/receipt.mjs",
    ],
  );
  for (const path of [FORM, PAGE]) {
    assert.doesNotMatch(
      code(path),
      /lib\/server|lib\/auth|lib\/inference|process\.env/,
      path,
    );
  }
});

const CLAIM_PHRASES = [
  // R10.6
  "signed application declaration and its content binding",
  "hardware execution",
  "GPU arithmetic",
  "complete chain history",
  "independent AWS control",
  // design section 14 and 6.2
  "The salt and the hashes are public. Anyone who holds the receipt can confirm a short or guessable prompt or response",
  "does not prove the actual destination Region without separate AWS evidence",
  "Content delivery uses a global CDN, and TLS may terminate outside the EU",
  "source, build, deployment, IAM or CloudTrail configuration was honest",
  "Provider non-retention is bounded by AWS documentation and terms",
  "through the public repository, the live domain or an independently obtained fingerprint",
];

test("the verify page states the R10.6 and design section 14 claim limitations", () => {
  const page = read(PAGE)
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, " ");
  for (const phrase of CLAIM_PHRASES) {
    assert.ok(page.includes(phrase), phrase);
  }
});

test("the text hint explains exact matching and CRLF line breaks", () => {
  const form = read(FORM).replace(/\s+/g, " ");
  for (const phrase of [
    "Text must match exactly, byte for byte.",
    "Line breaks pasted into a text box become LF, so text whose original line breaks were CRLF will not match.",
  ]) {
    assert.ok(form.includes(phrase), phrase);
  }
});

test("the built verify bundle holds no server module or environment variable name", (t) => {
  const files = walk(".next/static", /\.js$/);
  if (files.length === 0) {
    t.skip("no .next/static build output in this checkout");
    return;
  }
  const bundle = files.map((path) => read(path)).join("\n");
  assert.ok(
    bundle.includes("Verify in this browser"),
    "the verifier is bundled",
  );
  for (const forbidden of [
    "SOVEREIGNTY_",
    "BEDROCK_",
    "AMPLIFY_BACKEND",
    "receipt-store",
    "receipt-runtime",
    "infer-handler",
    "client-kms",
    "client-bedrock-runtime",
    "createServerAuth",
    "/keys/v1.json",
  ]) {
    assert.equal(bundle.includes(forbidden), false, forbidden);
  }
});

test("nothing prints to the console and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.deepEqual(network.attempts, []);
});
