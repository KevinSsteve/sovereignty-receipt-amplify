import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalizeReceiptPayloadV1,
  computePayloadHash,
} from "../lib/crypto/canonical-payload.mjs";
import {
  verifyChainLink,
  verifyReceipt,
} from "../lib/crypto/receipt-verifier.mjs";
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
  inferenceResult: inferenceResult(),
  ...overrides,
});

function service({
  store = memoryStore(),
  kms = mockKms(KEY),
  manifest = MANIFEST,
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
    canonicalizeReceiptPayloadV1(env.payload).value.text,
  );
  assert.equal(row.payload_hash, env.receipt_hash);
  assert.equal(row.payload_hash, (await computePayloadHash(env.payload)).value);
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
    { manifest: manifestOf(KEY, second) },
    { manifest: null },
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
      applicationVersion: APP_VERSION,
    });
    failed(await instance.create(request()), RECEIPT_FAILURES.NO_RECEIPT);
    assert.equal(store.log.reads, 0);
  }
});

test("the signer is configured with the manifest's single active key ID", async () => {
  const received = [];
  createAuthenticatedReceiptService({
    store: memoryStore(),
    createSigner: (keyId) => {
      received.push(keyId);
      return { sign: async () => ({ ok: false }) };
    },
    manifest: MANIFEST,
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
    request({ inferenceResult: { ...inferenceResult(), raw: "x" } }),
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
        inferenceResult: { ...inferenceResult(), userId: "attacker" },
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

test("a long prompt or answer echoed into a payload field is refused (content canary)", async () => {
  const longText = "CANARY-".repeat(10);
  const { instance, store } = service();
  // The provider request ID cannot hold spaces but can hold this text.
  failed(
    await instance.create(
      request({
        prompt: longText,
        inferenceResult: inferenceResult({ providerRequestId: longText }),
      }),
    ),
    RECEIPT_FAILURES.NO_RECEIPT,
  );
  assert.equal(store.log.inserts, 0);
  // A short prompt that happens to equal fixed field text still works.
  assert.equal((await instance.create(request({ prompt: "user" }))).ok, true);
});

test("an empty answer is a valid receipt", async () => {
  const { instance } = service();
  const result = await instance.create(
    request({ inferenceResult: inferenceResult({ answer: "" }) }),
  );
  assert.equal(result.ok, true);
  assert.equal(result.value.answer, "");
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
