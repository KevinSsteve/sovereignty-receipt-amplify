import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalizeReceiptPayloadV1,
  canonicalizeReceiptPayloadV2,
  computeReceiptPayloadHash,
} from "../lib/crypto/canonical-payload.mjs";
import {
  verifyChainLink,
  verifyReceipt,
} from "../lib/crypto/receipt-verifier.mjs";
import {
  createContentBinding,
  verifyContentBinding,
} from "../lib/crypto/content-binding.mjs";
import { runPreInvocationPipeline } from "../lib/inference/pipeline.mjs";
import {
  INFERENCE_POLICY,
  integrationConfigFromEnv,
} from "../lib/inference/policy.mjs";
import { validateReceiptEnvelopeV1 } from "../lib/schema/receipt.mjs";
import { encodeBase64Url } from "../lib/schema/primitives.mjs";
import { createBedrockInference } from "../lib/server/bedrock-inference.mjs";
import {
  MAX_RECEIPT_ATTEMPTS,
  RECEIPT_FAILURES,
  createAuthenticatedReceiptService,
  nextChainPosition,
} from "../lib/server/authenticated-receipt.mjs";
import {
  ANSWER,
  APP_VERSION,
  KEY_ARN,
  OWNER,
  PROMPT,
  actor,
  inferenceResult,
  makeKey,
  manifestOf,
  memoryStore,
  mockKms,
  seams,
  signRaw,
} from "./helpers/receipt-fixtures.mjs";

// Everything is local: a mocked KMS client backed by a local P-256 key, the
// real KMS signer, the real verifier and an in-memory store. No AWS, no
// database, no network.

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("network disabled");
};
const consoleCalls = [];
for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}

const KEY = await makeKey("active");
const RETIRED = await makeKey("retired", "2029-01-01T00:00:00.000Z");
const MANIFEST = manifestOf(RETIRED, KEY);

const request = (overrides = {}) => ({
  actor: actor(),
  prompt: PROMPT,
  result: inferenceResult(),
  ...overrides,
});

function service({
  store = memoryStore(),
  kms = mockKms(KEY),
  manifest = MANIFEST,
  keyId = KEY.keyId,
  applicationVersion = APP_VERSION,
  extraSeams = seams(),
} = {}) {
  return {
    store,
    kms,
    instance: createAuthenticatedReceiptService({
      store,
      createSigner: kms.createSigner,
      manifest,
      keyId,
      applicationVersion,
      seams: extraSeams,
    }),
  };
}

const failed = (result, error) => {
  assert.deepEqual(result, { ok: false, error });
  assert.ok(Object.isFrozen(result));
  const text = JSON.stringify(result);
  for (const banned of [PROMPT, ANSWER, OWNER, KEY_ARN, "SECRET", "envelope"]) {
    assert.equal(text.includes(banned), false, banned);
  }
};

const isVerified = async (envelope) =>
  (await verifyReceipt(envelope, MANIFEST)).verified === true;

// ---------------- success ----------------
test("first receipt: read, sign, verify, insert; the answer appears only after insert", async () => {
  const { instance, store, kms } = service();
  const result = await instance.create(request());
  assert.equal(result.ok, true);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.value));
  assert.deepEqual(Object.keys(result.value).sort(), ["answer", "envelope"]);
  assert.equal(result.value.answer, ANSWER);
  assert.equal(await isVerified(result.value.envelope), true);
  assert.equal(result.value.envelope.payload.sequence, 1);
  assert.equal(result.value.envelope.payload.previous_receipt_hash, null);
  assert.equal(result.value.envelope.signature.key_id, KEY.keyId);
  assert.equal(kms.log.sends.length, 1);
  assert.deepEqual(store.log, { reads: 1, inserts: 1, conflicts: 0 });
});

test("the stored row is derived only from the verified envelope", async () => {
  const { instance, store } = service();
  const { value } = await instance.create(request());
  assert.equal(store.rows.length, 1);
  const [row] = store.rows;
  assert.deepEqual(Object.keys(row), [
    "receipt_id",
    "owner_id",
    "sequence",
    "previous_receipt_hash",
    "canonical_payload",
    "payload_hash",
    "signature_der",
    "key_id",
  ]);
  const env = value.envelope;
  assert.equal(row.receipt_id, env.payload.receipt_id);
  assert.equal(row.owner_id, OWNER);
  assert.equal(row.sequence, env.payload.sequence);
  assert.equal(row.previous_receipt_hash, env.payload.previous_receipt_hash);
  assert.equal(
    row.canonical_payload,
    canonicalizeReceiptPayloadV2(env.payload).value.text,
  );
  assert.equal(row.payload_hash, env.receipt_hash);
  assert.equal(
    row.payload_hash,
    (await computeReceiptPayloadHash(env.payload)).value,
  );
  assert.equal(row.signature_der, env.signature.value);
  assert.equal(row.key_id, env.signature.key_id);
  const text = JSON.stringify(row);
  assert.equal(text.includes(PROMPT), false, "no prompt in the row");
  assert.equal(text.includes(ANSWER), false, "no answer in the row");
});

test("a chain of three: each predecessor hash links, and every link verifies", async () => {
  const { instance, store } = service();
  const envelopes = [];
  for (let i = 0; i < 3; i += 1) {
    envelopes.push((await instance.create(request())).value.envelope);
  }
  assert.deepEqual(
    store.rows.map((r) => r.sequence),
    [1, 2, 3],
  );
  assert.equal(
    envelopes[1].payload.previous_receipt_hash,
    envelopes[0].receipt_hash,
  );
  assert.equal(
    envelopes[2].payload.previous_receipt_hash,
    envelopes[1].receipt_hash,
  );
  assert.equal((await verifyChainLink(envelopes[0], MANIFEST)).chain, "first");
  assert.equal(
    (await verifyChainLink(envelopes[1], MANIFEST, envelopes[0])).chain,
    "match",
  );
  assert.equal(
    (await verifyChainLink(envelopes[2], MANIFEST, envelopes[1])).chain,
    "match",
  );
});

test("owners have independent chains", async () => {
  const { instance, store } = service();
  await instance.create(request());
  await instance.create(request({ actor: actor("user-CANARY-other") }));
  await instance.create(request());
  assert.deepEqual(
    store.rows.map((r) => [r.owner_id, r.sequence]),
    [
      [OWNER, 1],
      ["user-CANARY-other", 1],
      [OWNER, 2],
    ],
  );
});

// ---------------- local concurrency ----------------
test("two concurrent calls: both sign sequence 1, one inserts, the other re-reads and re-signs sequence 2", async () => {
  const store = memoryStore({ barrier: 2 });
  const { instance, kms } = service({ store });
  const [a, b] = await Promise.all([
    instance.create(request()),
    instance.create(request()),
  ]);
  assert.equal(a.ok && b.ok, true);
  // Both first attempts signed sequence 1; one lost the insert.
  assert.equal(store.log.conflicts, 1);
  assert.equal(store.log.reads, 3);
  assert.equal(kms.log.sends.length, 3, "the loser signed twice");
  const signedSequences = kms.log.sends.map(
    (c) => JSON.parse(new TextDecoder().decode(c.input.Message)).sequence,
  );
  assert.deepEqual(signedSequences.sort(), [1, 1, 2]);
  // Final table: sequences 1 and 2, correctly linked, different signatures.
  const rows = [...store.rows].sort((x, y) => x.sequence - y.sequence);
  assert.deepEqual(
    rows.map((r) => r.sequence),
    [1, 2],
  );
  assert.equal(rows[1].previous_receipt_hash, rows[0].payload_hash);
  assert.notEqual(rows[0].signature_der, rows[1].signature_der);
  assert.notEqual(rows[0].receipt_id, rows[1].receipt_id);
  // The returned envelopes are exactly the stored ones; no stale signature.
  const returned = [a.value.envelope, b.value.envelope].sort(
    (x, y) => x.payload.sequence - y.payload.sequence,
  );
  assert.deepEqual(
    returned.map((e) => e.signature.value),
    rows.map((r) => r.signature_der),
  );
  // The discarded sequence-1 signature of the loser was never stored.
  const storedSignatures = new Set(rows.map((r) => r.signature_der));
  const allSignedMessages = kms.log.sends.length;
  assert.equal(storedSignatures.size, 2);
  assert.equal(allSignedMessages - storedSignatures.size, 1);
  for (const envelope of returned) {
    assert.equal(await isVerified(envelope), true);
  }
  assert.equal(
    (await verifyChainLink(returned[1], MANIFEST, returned[0])).chain,
    "match",
  );
});

test("three concurrent calls produce a continuous unique chain 1, 2, 3", async () => {
  const store = memoryStore({ barrier: 3 });
  const { instance, kms } = service({ store });
  const results = await Promise.all([
    instance.create(request()),
    instance.create(request()),
    instance.create(request()),
  ]);
  assert.equal(
    results.every((r) => r.ok),
    true,
  );
  const rows = [...store.rows].sort((x, y) => x.sequence - y.sequence);
  assert.deepEqual(
    rows.map((r) => r.sequence),
    [1, 2, 3],
  );
  assert.equal(rows[1].previous_receipt_hash, rows[0].payload_hash);
  assert.equal(rows[2].previous_receipt_hash, rows[1].payload_hash);
  assert.equal(new Set(rows.map((r) => r.signature_der)).size, 3);
  assert.equal(new Set(rows.map((r) => r.receipt_id)).size, 3);
  // 1 + 2 + 3 signatures: every conflict produced a new signature.
  assert.equal(kms.log.sends.length, 6);
  assert.equal(store.log.conflicts, 3);
});

test("a conflict on all three attempts fails with no answer; exactly three attempts", async () => {
  const store = memoryStore({ conflictAlways: true });
  const { instance, kms } = service({ store });
  failed(
    await instance.create(request()),
    RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED,
  );
  assert.equal(MAX_RECEIPT_ATTEMPTS, 3);
  assert.deepEqual(store.log, { reads: 3, inserts: 3, conflicts: 3 });
  assert.equal(kms.log.sends.length, 3);
  // Three different signed payloads: nothing reused across attempts.
  const ids = kms.log.sends.map(
    (c) => JSON.parse(new TextDecoder().decode(c.input.Message)).receipt_id,
  );
  assert.equal(new Set(ids).size, 3);
  assert.equal(store.rows.length, 0);
});

test("each conflict retry builds a new receipt ID, salt and signature", async () => {
  let conflicts = 1;
  const base = memoryStore();
  const store = {
    ...base,
    readLatest: base.readLatest,
    async insertComplete(row) {
      if (conflicts > 0) {
        conflicts -= 1;
        return "conflict";
      }
      return base.insertComplete(row);
    },
  };
  const { instance, kms } = service({ store });
  const result = await instance.create(request());
  assert.equal(result.ok, true);
  const [first, second] = kms.log.sends.map((c) =>
    JSON.parse(new TextDecoder().decode(c.input.Message)),
  );
  assert.notEqual(first.receipt_id, second.receipt_id);
  assert.notEqual(first.content_binding.salt, second.content_binding.salt);
  assert.equal(result.value.envelope.payload.receipt_id, second.receipt_id);
  assert.equal(base.rows[0].receipt_id, second.receipt_id);
});

// ---------------- failures ----------------
test("read unavailable: persistence failure, no sign, no insert, no retry", async () => {
  for (const behavior of [
    async () => ({ ok: false, category: "unavailable" }),
    async () => {
      throw new Error("SECRET");
    },
    async () => null,
    async () => ({ ok: "true", value: null }),
  ]) {
    const store = { ...memoryStore(), readLatest: behavior };
    const { instance, kms } = service({ store });
    failed(
      await instance.create(request()),
      RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED,
    );
    assert.equal(kms.log.sends.length, 0);
  }
});

test("insert unavailable: persistence failure with no retry", async () => {
  for (const outcome of [
    "unavailable",
    "inserted ",
    null,
    undefined,
    1,
    { ok: true },
  ]) {
    let inserts = 0;
    const base = memoryStore();
    const store = {
      ...base,
      async insertComplete() {
        inserts += 1;
        return outcome;
      },
    };
    const { instance, kms } = service({ store });
    failed(
      await instance.create(request()),
      RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED,
    );
    assert.equal(inserts, 1, `no retry after ${String(outcome)}`);
    assert.equal(kms.log.sends.length, 1);
  }
  const throwing = {
    ...memoryStore(),
    async insertComplete() {
      throw new Error("SECRET");
    },
  };
  failed(
    await service({ store: throwing }).instance.create(request()),
    RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED,
  );
});

test("sequence overflow and invalid predecessors stop before signing", async () => {
  for (const latest of [
    { sequence: Number.MAX_SAFE_INTEGER, payloadHash: "H".repeat(42) + "A" },
    { sequence: 1, payloadHash: "bad" },
    { sequence: "1", payloadHash: "H".repeat(42) + "A" },
    { sequence: 1, payloadHash: "H".repeat(42) + "A", extra: true },
  ]) {
    const store = {
      ...memoryStore(),
      readLatest: async () => ({ ok: true, value: latest }),
    };
    const { instance, kms } = service({ store });
    failed(
      await instance.create(request()),
      RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED,
    );
    assert.equal(kms.log.sends.length, 0);
  }
  assert.equal(
    nextChainPosition({
      sequence: Number.MAX_SAFE_INTEGER - 1,
      payloadHash: "H".repeat(42) + "A",
    }).sequence,
    Number.MAX_SAFE_INTEGER,
  );
});

test("a signer failure: NO_RECEIPT, no insert, no answer", async () => {
  for (const name of [
    "AccessDeniedException",
    "ThrottlingException",
    "KMSInternalException",
  ]) {
    const store = memoryStore();
    const { instance } = service({ store, kms: mockKms(KEY, { fail: name }) });
    failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(store.log.inserts, 0);
  }
  for (const sign of [
    async () => ({ ok: false, category: "timeout" }),
    async () => {
      throw new Error("SECRET");
    },
    async () => ({ ok: true }),
    async () => null,
  ]) {
    const store = memoryStore();
    const instance = createAuthenticatedReceiptService({
      store,
      createSigner: () => ({ sign }),
      manifest: MANIFEST,
      keyId: KEY.keyId,
      applicationVersion: APP_VERSION,
      seams: seams(),
    });
    failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(store.log.inserts, 0);
  }
});

test("ARN/fingerprint binding: a signature by a key other than the manifest's active key is never inserted", async () => {
  // The configured ARN really points to a different key than the manifest's
  // active key_id: the envelope does not verify, so nothing is stored.
  const other = await makeKey("active");
  for (const signWith of [other, RETIRED]) {
    const store = memoryStore();
    const { instance, kms } = service({ store, kms: mockKms(signWith) });
    failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(kms.log.sends.length, 1);
    assert.equal(store.log.inserts, 0);
  }
});

test("an envelope that does not match this attempt is refused (stale or tampered)", async () => {
  // A signer that returns an earlier, genuinely valid envelope (stale).
  const { instance: first } = service();
  const stale = (await first.create(request())).value.envelope;
  assert.equal(await isVerified(stale), true);
  const store = memoryStore();
  const instance = createAuthenticatedReceiptService({
    store,
    createSigner: () => ({ sign: async () => ({ ok: true, value: stale }) }),
    manifest: MANIFEST,
    keyId: KEY.keyId,
    applicationVersion: APP_VERSION,
    // Default seams: a fresh random receipt ID and salt for this attempt.
  });
  failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
  assert.equal(store.log.inserts, 0);
});

test("manifest, version and signer configuration failures: NO_RECEIPT with nothing sent", async () => {
  const second = await makeKey("active");
  for (const config of [
    { manifest: manifestOf(RETIRED) },
    { manifest: null },
    // Task 8.4: the configured key ID must name exactly one active key.
    { keyId: second.keyId },
    { keyId: RETIRED.keyId },
    { keyId: "" },
    { keyId: null },
    { keyId: "not-a-key-id" },
    { keyId: `${KEY.keyId}=` },
    { manifest: manifestOf(KEY, { ...KEY, entry: { ...KEY.entry } }) },
    { applicationVersion: "A".repeat(40) },
    { applicationVersion: null },
  ]) {
    const store = memoryStore();
    const { instance, kms } = service({ store, ...config });
    failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(kms.log.sends.length, 0);
    assert.equal(store.log.reads, 0);
  }
  for (const createSigner of [
    () => {
      throw new Error("SECRET");
    },
    () => null,
    () => ({}),
  ]) {
    const store = memoryStore();
    const instance = createAuthenticatedReceiptService({
      store,
      createSigner,
      manifest: MANIFEST,
      keyId: KEY.keyId,
      applicationVersion: APP_VERSION,
    });
    failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(store.log.reads, 0);
  }
});

test("two active keys: each configured key ID signs with its own key only", async () => {
  const second = await makeKey("active", "2030-06-01T00:00:00.000Z");
  const manifest = manifestOf(RETIRED, KEY, second);
  for (const [selected, other] of [
    [KEY, second],
    [second, KEY],
  ]) {
    const received = [];
    const store = memoryStore();
    const kms = mockKms(selected);
    const { instance } = service({
      store,
      manifest,
      keyId: selected.keyId,
      kms: {
        ...kms,
        createSigner: (keyId) => {
          received.push(keyId);
          return kms.createSigner(keyId);
        },
      },
    });
    const result = await instance.create(request());
    assert.equal(result.ok, true);
    assert.deepEqual(received, [selected.keyId]);
    assert.equal(result.value.envelope.signature.key_id, selected.keyId);
    assert.equal(result.value.envelope.payload.signing.key_id, selected.keyId);
    assert.equal(store.log.inserts, 1);
    // The other active key's signature under this configuration is refused.
    const wrong = memoryStore();
    const { instance: mismatched } = service({
      store: wrong,
      manifest,
      keyId: selected.keyId,
      kms: mockKms(other),
    });
    failed(await mismatched.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(wrong.log.inserts, 0);
  }
});

test("two active keys: a valid envelope signed by the other key under its own ID is NO_RECEIPT with no insert", async () => {
  const second = await makeKey("active", "2030-06-01T00:00:00.000Z");
  const manifest = manifestOf(KEY, second);
  const foreignSigner = mockKms(second).createSigner(second.keyId);
  const store = memoryStore();
  const requested = [];
  const instance = createAuthenticatedReceiptService({
    store,
    createSigner: (keyId) => {
      requested.push(keyId);
      return foreignSigner;
    },
    manifest,
    keyId: KEY.keyId,
    applicationVersion: APP_VERSION,
    seams: seams(),
  });
  failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
  assert.deepEqual(requested, [KEY.keyId]);
  assert.equal(store.log.inserts, 0);
  assert.equal(store.rows.length, 0);
});

test("the signer is configured with the configured active key ID", async () => {
  const received = [];
  createAuthenticatedReceiptService({
    store: memoryStore(),
    createSigner: (keyId) => {
      received.push(keyId);
      return { sign: async () => ({ ok: false }) };
    },
    manifest: MANIFEST,
    keyId: KEY.keyId,
    applicationVersion: APP_VERSION,
  });
  assert.deepEqual(received, [KEY.keyId]);
});

test("malformed internal input is SERVICE_UNAVAILABLE before any read", async () => {
  const runs = { count: 0 };
  for (const candidate of [
    null,
    {},
    { ...request(), extra: 1 },
    request({ actor: { type: "guest" } }),
    request({ actor: { type: "authenticated", userId: "" } }),
    request({ prompt: "" }),
    request({ result: { ...inferenceResult(), raw: "x" } }),
    request({
      actor: Object.defineProperty({ type: "authenticated" }, "userId", {
        enumerable: true,
        get() {
          runs.count += 1;
          return OWNER;
        },
      }),
    }),
    new Proxy(request(), {
      ownKeys() {
        throw new Error("SECRET");
      },
    }),
  ]) {
    const store = memoryStore();
    const { instance } = service({ store });
    failed(
      await instance.create(candidate),
      RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
    );
    assert.equal(store.log.reads, 0);
  }
  assert.equal(runs.count, 0);
});

test("the owner is the authoritative actor's userId and nothing else", async () => {
  const { instance, store } = service();
  // Fields named like an owner elsewhere in the input are refused, not used.
  failed(
    await instance.create({ ...request(), ownerId: "attacker" }),
    RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
  );
  failed(
    await instance.create(
      request({
        result: { ...inferenceResult(), userId: "attacker" },
      }),
    ),
    RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
  );
  await instance.create(request());
  assert.deepEqual(
    store.rows.map((r) => r.owner_id),
    [OWNER],
  );
});

// ---------------- no substring heuristics: structural guarantees ----------------
const ROW_COLUMNS = [
  "receipt_id",
  "owner_id",
  "sequence",
  "previous_receipt_hash",
  "canonical_payload",
  "payload_hash",
  "signature_der",
  "key_id",
];

async function createdWith(overrides) {
  const { instance, store } = service();
  const result = await instance.create(request(overrides));
  return { result, store };
}

test("false positive regression: the active key ID as the prompt still creates a receipt", async () => {
  const { result, store } = await createdWith({ prompt: KEY.keyId });
  assert.equal(result.ok, true);
  assert.equal(store.rows.length, 1);
  // The public key ID legitimately equals the prompt; that is not a flow.
  assert.equal(store.rows[0].key_id, KEY.keyId);
  const binding = await verifyContentBinding(
    result.value.envelope.payload.content_binding,
    { prompt: KEY.keyId, response: ANSWER },
  );
  assert.deepEqual({ ...binding.value }, { input: "match", output: "match" });
});

test("false positive regression: the active key ID as the answer still creates a receipt", async () => {
  const { result, store } = await createdWith({
    result: inferenceResult({ answer: KEY.keyId }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.answer, KEY.keyId);
  assert.equal(store.rows[0].key_id, KEY.keyId);
});

test("false positive regression: a long prompt equal to fixed public payload text is valid", async () => {
  const fixedText = '"policy":{"decision":"allow","id":"eu-in-region-v1"}';
  assert.ok(fixedText.length >= 32);
  const { result, store } = await createdWith({
    prompt: fixedText,
    result: inferenceResult({
      answer: "openai.gpt-oss-20b-1:0 Sovereignty Receipt",
    }),
  });
  assert.equal(result.ok, true);
  assert.ok(store.rows[0].canonical_payload.includes(fixedText));
  // A provider request ID equal to the prompt is also not refused.
  const same = "CANARY-".repeat(10);
  const echoed = await createdWith({
    prompt: same,
    result: inferenceResult({ providerRequestId: same.slice(0, 64) }),
  });
  assert.equal(echoed.result.ok, true);
});

test("structure: the canonical payload and row hold only the approved fields", async () => {
  const { result, store } = await createdWith({});
  const payload = JSON.parse(store.rows[0].canonical_payload);
  assert.deepEqual(Object.keys(payload).sort(), [
    "application",
    "chain_scope",
    "content_binding",
    "inference",
    "issued_at",
    "policy",
    "previous_receipt_hash",
    "receipt_id",
    "schema_version",
    "sequence",
    "signing",
    "usage",
  ]);
  assert.deepEqual(Object.keys(payload.content_binding).sort(), [
    "algorithm",
    "input_hash",
    "output_hash",
    "salt",
    "text_encoding",
  ]);
  assert.deepEqual(Object.keys(payload.inference).sort(), [
    "model_id",
    "profile_id",
    "provider",
    "provider_request_id",
    "requested_geography",
    "routing_mode",
    "source_region",
  ]);
  assert.equal(payload.schema_version, "2.0");
  assert.equal(payload.inference.profile_id, null);
  assert.deepEqual(Object.keys(store.rows[0]), ROW_COLUMNS);
  assert.deepEqual(
    payload,
    JSON.parse(JSON.stringify(result.value.envelope.payload)),
  );
});

test("structure: no field is derived from the prompt or answer; only salted hashes bind them", async () => {
  // Two receipts that differ only in prompt and answer differ only in the
  // content-binding hashes (and the fresh per-attempt identifiers).
  const fixedSeams = () => ({
    clock: () => new Date(Date.UTC(2030, 0, 1)),
    generateReceiptId: () => "00000000-0000-4000-8000-000000000001",
    randomBytes: (n) => new Uint8Array(n).fill(3),
  });
  const one = service({ extraSeams: fixedSeams() });
  const two = service({ extraSeams: fixedSeams() });
  const a = (await one.instance.create(request())).value.envelope.payload;
  const b = (
    await two.instance.create(
      request({
        prompt: "a completely different prompt",
        result: inferenceResult({ answer: "a different answer" }),
      }),
    )
  ).value.envelope.payload;
  const strip = (payload) => {
    const copy = JSON.parse(JSON.stringify(payload));
    delete copy.content_binding.input_hash;
    delete copy.content_binding.output_hash;
    return copy;
  };
  assert.deepEqual(strip(a), strip(b));
  assert.notEqual(a.content_binding.input_hash, b.content_binding.input_hash);
  assert.notEqual(a.content_binding.output_hash, b.content_binding.output_hash);
  // The binding still verifies the exact texts and refuses any other text.
  const verify = (payload, prompt, response) =>
    verifyContentBinding(payload.content_binding, { prompt, response });
  assert.deepEqual(
    { ...(await verify(a, PROMPT, ANSWER)).value },
    { input: "match", output: "match" },
  );
  assert.deepEqual(
    { ...(await verify(a, PROMPT + " ", ANSWER + " ")).value },
    { input: "mismatch", output: "mismatch" },
  );
});

// ---------------- one strict frozen envelope copy ----------------
test("a hostile signer that mutates its envelope after validation cannot change the row or result", async () => {
  const inner = mockKms(KEY).createSigner(KEY.keyId);
  let original;
  let mutate = () => {};
  const store = memoryStore();
  const realInsert = store.insertComplete;
  store.insertComplete = async (row) => {
    mutate(); // the signer's object changes after validation, before insert
    return realInsert(row);
  };
  const instance = createAuthenticatedReceiptService({
    store,
    createSigner: () => ({
      async sign(input) {
        const signed = await inner.sign(input);
        // A valid but fully mutable deep copy of the envelope.
        original = JSON.parse(JSON.stringify(signed.value));
        mutate = () => {
          original.payload.sequence = 99;
          original.payload.previous_receipt_hash = "H".repeat(42) + "A";
          original.receipt_hash = "R".repeat(42) + "A";
          original.signature.value = "MEUCIQ";
          original.signature.key_id = "K".repeat(42) + "A";
        };
        return { ok: true, value: original };
      },
    }),
    manifest: MANIFEST,
    keyId: KEY.keyId,
    applicationVersion: APP_VERSION,
    seams: seams(),
  });
  const result = await instance.create(request());
  assert.equal(result.ok, true);
  assert.equal(original.payload.sequence, 99, "the signer's object did change");
  const [row] = store.rows;
  const env = result.value.envelope;
  assert.notEqual(env, original);
  assert.ok(
    Object.isFrozen(env) &&
      Object.isFrozen(env.payload) &&
      Object.isFrozen(env.signature),
  );
  assert.equal(env.payload.sequence, 1);
  assert.equal(env.payload.previous_receipt_hash, null);
  assert.equal(row.sequence, 1);
  assert.equal(row.previous_receipt_hash, null);
  assert.equal(row.payload_hash, env.receipt_hash);
  assert.equal(row.signature_der, env.signature.value);
  assert.equal(row.key_id, KEY.keyId);
  assert.notEqual(row.signature_der, "MEUCIQ");
  assert.equal(await isVerified(env), true);
});

test("a malformed signer envelope is NO_RECEIPT with no insert", async () => {
  const valid = (
    await mockKms(KEY)
      .createSigner(KEY.keyId)
      .sign({
        payload: (await service().instance.create(request())).value.envelope
          .payload,
        prompt: PROMPT,
        response: ANSWER,
      })
  ).value;
  for (const bad of [
    { ...JSON.parse(JSON.stringify(valid)), extra: 1 },
    { payload: valid.payload, receipt_hash: valid.receipt_hash },
    {
      ...JSON.parse(JSON.stringify(valid)),
      signature: { ...valid.signature, encoding: "P1363" },
    },
    Object.defineProperty(JSON.parse(JSON.stringify(valid)), "receipt_hash", {
      enumerable: true,
      get: () => valid.receipt_hash,
    }),
    null,
    "envelope",
  ]) {
    const store = memoryStore();
    const instance = createAuthenticatedReceiptService({
      store,
      createSigner: () => ({ sign: async () => ({ ok: true, value: bad }) }),
      manifest: MANIFEST,
      keyId: KEY.keyId,
      applicationVersion: APP_VERSION,
    });
    failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(store.log.inserts, 0);
  }
});

// ---------------- pipeline -> receipt service, directly ----------------
test("integration: the real pipeline success outcome goes straight into create()", async () => {
  const converse = {
    $metadata: { requestId: "0f8fad5b-d9cb-469f-a165-70867728950e" },
    output: { message: { role: "assistant", content: [{ text: ANSWER }] } },
    stopReason: "end_turn",
    usage: { inputTokens: 12, outputTokens: 9 },
  };
  const inference = createBedrockInference({
    createClient: () => ({ send: async () => converse }),
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
  });
  const reads = { guestSource: 0 };
  const body = new TextEncoder().encode(JSON.stringify({ prompt: PROMPT }));
  const outcome = await runPreInvocationPipeline(
    {
      method: "POST",
      contentType: "application/json",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(body);
          controller.close();
        },
      }),
      readGuestSource: () => {
        reads.guestSource += 1;
        return null;
      },
    },
    {
      auth: {
        hasSessionCookie: async () => true,
        lookupVerifiedUser: async () => ({ userId: OWNER }),
      },
      policy: INFERENCE_POLICY,
      readIntegrationConfig: () =>
        integrationConfigFromEnv({
          BEDROCK_MODEL_ID: "openai.gpt-oss-20b-1:0",
          BEDROCK_REGION: "eu-west-1",
        }),
      admission: { admit: async () => "admitted" },
      inference,
    },
  );
  assert.equal(outcome.ok, true);
  const { ok, ...fields } = outcome;
  assert.equal(ok, true);
  assert.deepEqual(Object.keys(fields).sort(), ["actor", "prompt", "result"]);
  const { instance, store } = service();
  const created = await instance.create(fields);
  assert.equal(created.ok, true);
  assert.equal(store.log.inserts, 1);
  assert.deepEqual(
    store.rows.map((r) => r.owner_id),
    [OWNER],
  );
  assert.equal(reads.guestSource, 0, "no header or address read for an owner");
  assert.equal(created.value.answer, ANSWER);
  // The old field name is refused: no implicit adapter exists.
  const { result, ...rest } = fields;
  failed(
    await instance.create({ ...rest, inferenceResult: result }),
    RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
  );
});

test("an empty answer (D5) is signed, verified and persisted; its binding covers the empty string", async () => {
  const { instance, store, kms } = service();
  const result = await instance.create(
    request({ result: inferenceResult({ answer: "", outputTokens: 0 }) }),
  );
  assert.equal(result.ok, true);
  assert.equal(result.value.answer, "");
  const env = result.value.envelope;
  assert.equal(env.payload.schema_version, "2.0");
  assert.equal(await isVerified(env), true);
  assert.equal(kms.log.sends.length, 1);
  assert.deepEqual(store.log, { reads: 1, inserts: 1, conflicts: 0 });
  assert.equal(store.rows[0].payload_hash, env.receipt_hash);
  assert.equal(store.rows[0].signature_der, env.signature.value);
  const verify = async (response) => ({
    ...(
      await verifyContentBinding(env.payload.content_binding, {
        prompt: PROMPT,
        response,
      })
    ).value,
  });
  assert.deepEqual(await verify(""), { input: "match", output: "match" });
  for (const other of [" ", "\u0000", ANSWER]) {
    assert.deepEqual(await verify(other), {
      input: "match",
      output: "mismatch",
    });
  }
});

// ---------------- v1 -> v2 boundary ----------------

/** A real schema 1.0 receipt for OWNER, signed locally by `key`. */
async function legacyV1Receipt(key) {
  const binding = await createContentBinding({
    prompt: PROMPT,
    response: ANSWER,
  });
  const payload = {
    schema_version: "1.0",
    receipt_id: "00000000-0000-4000-8000-0000000000f1",
    issued_at: "2029-12-31T23:59:59.000Z",
    chain_scope: "user",
    sequence: 1,
    previous_receipt_hash: null,
    application: {
      name: "Sovereignty Receipt",
      version: APP_VERSION,
      region: "eu-west-1",
    },
    inference: {
      provider: "amazon-bedrock",
      profile_id: "eu.synthetic-test-profile",
      model_id: "synthetic-test-model",
      requested_geography: "EU",
      provider_request_id: "synthetic-legacy-request-0001",
    },
    policy: { id: "eu-only-v1", decision: "allow" },
    usage: { input_tokens: 12, output_tokens: 9 },
    content_binding: { ...binding.value },
    signing: { algorithm: "ECDSA_SHA_256", key_id: key.keyId },
  };
  const canonical = canonicalizeReceiptPayloadV1(payload);
  assert.equal(canonical.ok, true);
  const envelope = validateReceiptEnvelopeV1({
    payload,
    receipt_hash: (await computeReceiptPayloadHash(payload)).value,
    signature: {
      algorithm: "ECDSA_SHA_256",
      encoding: "DER",
      value: encodeBase64Url(signRaw(canonical.value.bytes, key.secretKey)),
      key_id: key.keyId,
    },
  });
  assert.equal(envelope.ok, true);
  return { envelope: envelope.value, text: canonical.value.text };
}

test("persistence across the v1 -> v2 boundary: a v1 predecessor gets a v2 successor", async () => {
  const legacy = await legacyV1Receipt(KEY);
  assert.equal(await isVerified(legacy.envelope), true);
  const store = memoryStore();
  store.rows.push({
    receipt_id: legacy.envelope.payload.receipt_id,
    owner_id: OWNER,
    sequence: 1,
    previous_receipt_hash: null,
    canonical_payload: legacy.text,
    payload_hash: legacy.envelope.receipt_hash,
    signature_der: legacy.envelope.signature.value,
    key_id: KEY.keyId,
  });
  // Hold the insert open, to show no answer exists before it completes.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let started;
  const insertStarted = new Promise((resolve) => (started = resolve));
  const events = [];
  const insertComplete = store.insertComplete;
  store.insertComplete = async (row) => {
    events.push("insert-start");
    started("insert-start");
    await gate;
    const outcome = await insertComplete(row);
    events.push(`insert-${outcome}`);
    return outcome;
  };
  const { instance, kms } = service({ store });
  const pending = instance.create(request()).then((result) => {
    events.push("result");
    return result;
  });
  // Whichever comes first: the held insert, or (a failure) a result.
  const first = await Promise.race([
    insertStarted,
    pending.then(() => "result"),
  ]);
  assert.equal(first, "insert-start");
  // Give the service further turns while the insert is held: still no result.
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(events, ["insert-start"], "no result before the insert");
  release();
  const result = await pending;
  assert.deepEqual(events, ["insert-start", "insert-inserted", "result"]);

  assert.equal(result.ok, true);
  assert.equal(result.value.answer, ANSWER);
  const env = result.value.envelope;
  assert.equal(env.payload.schema_version, "2.0");
  assert.equal(env.payload.policy.id, "eu-in-region-v1");
  assert.equal(env.payload.sequence, 2);
  assert.equal(env.payload.previous_receipt_hash, legacy.envelope.receipt_hash);
  assert.equal(await isVerified(env), true);
  assert.equal(
    (await verifyChainLink(env, MANIFEST, legacy.envelope)).chain,
    "match",
  );
  // One signature, one insert, no conflict: no stale signature was stored.
  assert.equal(kms.log.sends.length, 1);
  assert.deepEqual(store.log, { reads: 1, inserts: 1, conflicts: 0 });
  assert.deepEqual(
    store.rows.map((row) => row.sequence),
    [1, 2],
  );
  const [old, row] = store.rows;
  assert.equal(
    old.payload_hash,
    legacy.envelope.receipt_hash,
    "v1 row untouched",
  );
  assert.equal(row.payload_hash, env.receipt_hash);
  assert.equal(row.signature_der, env.signature.value);
  assert.equal(row.previous_receipt_hash, legacy.envelope.receipt_hash);
  assert.equal(
    row.canonical_payload,
    canonicalizeReceiptPayloadV2(env.payload).value.text,
  );
});

test("the service object is frozen and exposes only create", () => {
  const { instance } = service();
  assert.ok(Object.isFrozen(instance));
  assert.deepEqual(Object.keys(instance), ["create"]);
});

// Registered last: it checks everything above.
test("nothing was logged and no network call happened", () => {
  assert.deepEqual(consoleCalls, []);
  assert.equal(fetchCalls, 0);
});
