// Task 10.1: the guest-capable receipt entry point of /api/infer, the guest
// payload builder and the guest receipt service. Mocks only: a local P-256
// key behind a mocked KMS client. No database, no AWS, no network.

// Tripwires first: installed before any module under test evaluates.
import { consoleCalls, network } from "./helpers/tripwires.mjs";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  canonicalizeReceiptPayloadV2,
  payloadHashFromCanonicalBytes,
} from "../lib/crypto/canonical-payload.mjs";
import { verifyContentBinding } from "../lib/crypto/content-binding.mjs";
import { verifyReceipt } from "../lib/crypto/receipt-verifier.mjs";
import {
  ADMISSION_RESULTS,
  PIPELINE_FAILURES,
  runPreInvocationPipeline,
  runReceiptPreInvocationPipeline,
} from "../lib/inference/pipeline.mjs";
import {
  GUEST_CHAIN_SCOPE,
  buildAuthenticatedReceiptPayload,
  buildGuestReceiptPayload,
  validateGuestReceiptSource,
} from "../lib/server/authenticated-receipt-payload.mjs";
import {
  GUEST_RECEIPT_FAILURES,
  createGuestReceiptService,
  isExactGuestEnvelope,
} from "../lib/server/guest-receipt.mjs";
import {
  ERROR_CANARY,
  GUEST_ADDRESS,
  fakeDeps,
  fakeReadiness,
  viewRequest,
} from "./helpers/infer-fixtures.mjs";
import {
  ANSWER,
  APP_VERSION,
  OWNER,
  PROMPT,
  actor,
  inferenceResult,
  makeKey,
  manifestOf,
  mockKms,
  seams,
} from "./helpers/receipt-fixtures.mjs";

const root = new URL("..", import.meta.url).pathname;
const code = (path) =>
  readFileSync(`${root}${path}`, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

const KEY = await makeKey("active");
const SECOND = await makeKey("active", "2030-06-01T00:00:00.000Z");
const RETIRED = await makeKey("retired", "2029-01-01T00:00:00.000Z");
const MANIFEST = manifestOf(RETIRED, KEY, SECOND);
const GUEST = Object.freeze({ type: "guest" });

const failed = (entry) => ({
  ok: false,
  status: entry.status,
  error: entry.error,
});

// ---------------- the pipeline entry point ----------------

test("the receipt entry point: no session cookie is a guest, admitted by viewer address after readiness", async () => {
  assert.equal(runReceiptPreInvocationPipeline.length, 3);
  const { deps, calls } = fakeDeps({ session: "none" });
  const { readiness, calls: readinessCalls } = fakeReadiness(true, calls.order);
  const { request, calls: requestCalls } = viewRequest();
  const outcome = await runReceiptPreInvocationPipeline(
    request,
    deps,
    readiness,
  );
  assert.equal(outcome.ok, true);
  assert.deepEqual(Object.keys(outcome), ["ok", "actor", "prompt", "result"]);
  assert.deepEqual(outcome.actor, { type: "guest" });
  assert.equal(outcome.prompt, PROMPT);
  assert.deepEqual(calls.order, [
    "hasSessionCookie",
    "config",
    "readiness",
    "admit",
    "invoke",
  ]);
  assert.deepEqual(readinessCalls, [[]]);
  assert.equal(calls.lookup.length, 0);
  assert.equal(requestCalls.guestSourceReads, 1);
  assert.deepEqual(calls.admit, [
    { actorType: "guest", cloudFrontViewerAddress: GUEST_ADDRESS },
  ]);
});

test("the receipt entry point: a verified session is unchanged from the authenticated path", async () => {
  const { deps, calls } = fakeDeps({ session: "verified" });
  const { readiness } = fakeReadiness(true, calls.order);
  const { request, calls: requestCalls } = viewRequest();
  const outcome = await runReceiptPreInvocationPipeline(
    request,
    deps,
    readiness,
  );
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.actor, { type: "authenticated", userId: OWNER });
  assert.deepEqual(calls.order, [
    "hasSessionCookie",
    "lookup",
    "config",
    "readiness",
    "admit",
    "invoke",
  ]);
  assert.deepEqual(calls.admit, [
    { actorType: "authenticated", scope: "deployment_day" },
  ]);
  assert.equal(requestCalls.guestSourceReads, 0);
});

for (const session of ["invalid", "throws", "cookie-throws"]) {
  test(`the receipt entry point: a ${session} session stays 401 and is never downgraded to guest`, async () => {
    const { deps, calls } = fakeDeps({ session });
    const { readiness, calls: readinessCalls } = fakeReadiness(true);
    const { request, calls: requestCalls } = viewRequest();
    const outcome = await runReceiptPreInvocationPipeline(
      request,
      deps,
      readiness,
    );
    assert.deepEqual(outcome, failed(PIPELINE_FAILURES.INVALID_SESSION));
    assert.equal(requestCalls.guestSourceReads, 0);
    assert.equal(readinessCalls.length, 0);
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
    assert.doesNotMatch(JSON.stringify(outcome), new RegExp(ERROR_CANARY));
  });
}

for (const [label, answer] of [
  ["false", false],
  ["a throw", "throws"],
  ["a promise of false", () => Promise.resolve(false)],
  ['the string "true"', () => "true"],
]) {
  test(`the receipt entry point: guest readiness ${label} is 503 before the guest source and admission`, async () => {
    const { deps, calls } = fakeDeps({ session: "none" });
    const { readiness } = fakeReadiness(answer);
    const { request, calls: requestCalls } = viewRequest();
    const outcome = await runReceiptPreInvocationPipeline(
      request,
      deps,
      readiness,
    );
    assert.deepEqual(outcome, failed(PIPELINE_FAILURES.SERVICE_UNAVAILABLE));
    assert.equal(requestCalls.guestSourceReads, 0);
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
  });
}

for (const readiness of [null, undefined, {}, { isReady: true }]) {
  test(`the receipt entry point: a malformed readiness ${JSON.stringify(readiness)} fails closed for a guest`, async () => {
    const { deps, calls } = fakeDeps({ session: "none" });
    const outcome = await runReceiptPreInvocationPipeline(
      viewRequest().request,
      deps,
      readiness,
    );
    assert.deepEqual(outcome, failed(PIPELINE_FAILURES.SERVICE_UNAVAILABLE));
    assert.equal(calls.admit.length, 0);
  });
}

for (const guestSource of [
  null,
  "",
  "198.51.100.10",
  "198.51.100.10:1, 203.0.113.7:2",
  "host.example:443",
  `${"1".repeat(70)}:1`,
]) {
  test(`the receipt entry point: guest source ${JSON.stringify(guestSource)} is 503 GUEST_SOURCE_UNAVAILABLE before admission`, async () => {
    const { deps, calls } = fakeDeps({ session: "none" });
    const { request } = viewRequest({ guestSource });
    const outcome = await runReceiptPreInvocationPipeline(
      request,
      deps,
      fakeReadiness(true).readiness,
    );
    assert.deepEqual(
      outcome,
      failed(PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE),
    );
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
  });
}

for (const [admission, entry] of [
  [ADMISSION_RESULTS.RATE_LIMITED, PIPELINE_FAILURES.RATE_LIMITED],
  [
    ADMISSION_RESULTS.INVALID_GUEST_SOURCE,
    PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE,
  ],
  [ADMISSION_RESULTS.UNAVAILABLE, PIPELINE_FAILURES.ADMISSION_UNAVAILABLE],
  ["throws", PIPELINE_FAILURES.ADMISSION_UNAVAILABLE],
]) {
  test(`the receipt entry point: guest admission ${admission} is ${entry.error} with no Bedrock call`, async () => {
    const { deps, calls } = fakeDeps({ session: "none", admission });
    const outcome = await runReceiptPreInvocationPipeline(
      viewRequest().request,
      deps,
      fakeReadiness(true).readiness,
    );
    assert.deepEqual(outcome, failed(entry));
    assert.equal(calls.admit.length, 1);
    assert.equal(calls.invoke.length, 0);
  });
}

test("the guest-capable entry point without readiness is unchanged", async () => {
  const { deps } = fakeDeps({ session: "none" });
  const { readiness, calls } = fakeReadiness(false);
  const outcome = await runPreInvocationPipeline(
    viewRequest().request,
    deps,
    readiness,
  );
  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 0);
});

// ---------------- the guest payload ----------------

test("validateGuestReceiptSource: exactly { type: 'guest' }; no identity of any kind", () => {
  const good = validateGuestReceiptSource({
    actor: GUEST,
    prompt: PROMPT,
    result: inferenceResult(),
  });
  assert.deepEqual(Object.keys(good), ["prompt", "result"]);
  assert.ok(Object.isFrozen(good) && Object.isFrozen(good.result));
  for (const bad of [
    { type: "guest", userId: OWNER },
    { type: "guest", address: GUEST_ADDRESS },
    { type: "guest", pseudonym: "x" },
    { type: "authenticated", userId: OWNER },
    { type: "authenticated" },
    { type: "Guest" },
    {},
    null,
  ]) {
    assert.equal(
      validateGuestReceiptSource({
        actor: bad,
        prompt: PROMPT,
        result: inferenceResult(),
      }),
      null,
      JSON.stringify(bad),
    );
  }
  assert.equal(
    validateGuestReceiptSource({
      actor: GUEST,
      prompt: "",
      result: inferenceResult(),
    }),
    null,
  );
  assert.equal(
    validateGuestReceiptSource({
      actor: GUEST,
      prompt: PROMPT,
      result: inferenceResult(),
      extra: 1,
    }),
    null,
  );
});

test("buildGuestReceiptPayload: schema 2.0, chain_scope none, no sequence or predecessor", async () => {
  const built = await buildGuestReceiptPayload(
    {
      actor: GUEST,
      prompt: PROMPT,
      result: inferenceResult(),
      applicationVersion: APP_VERSION,
      keyId: KEY.keyId,
    },
    seams(),
  );
  assert.equal(built.ok, true);
  assert.deepEqual(Object.keys(built.value), ["payload", "prompt", "answer"]);
  const payload = built.value.payload;
  assert.equal(GUEST_CHAIN_SCOPE, "none");
  assert.equal(payload.schema_version, "2.0");
  assert.equal(payload.chain_scope, "none");
  assert.equal(payload.sequence, null);
  assert.equal(payload.previous_receipt_hash, null);
  assert.equal(payload.signing.key_id, KEY.keyId);
  assert.equal(payload.application.version, APP_VERSION);
  assert.doesNotMatch(JSON.stringify(payload), /CANARY|198\.51|owner|user/i);
  const binding = await verifyContentBinding(payload.content_binding, {
    prompt: PROMPT,
    response: ANSWER,
  });
  assert.equal(binding.value.input, "match");
  assert.equal(binding.value.output, "match");
});

test("the guest and authenticated payloads differ only in chain fields (same seams)", async () => {
  const guest = await buildGuestReceiptPayload(
    {
      actor: GUEST,
      prompt: PROMPT,
      result: inferenceResult(),
      applicationVersion: APP_VERSION,
      keyId: KEY.keyId,
    },
    seams(),
  );
  const signedIn = await buildAuthenticatedReceiptPayload(
    {
      actor: actor(),
      prompt: PROMPT,
      result: inferenceResult(),
      applicationVersion: APP_VERSION,
      sequence: 1,
      previousReceiptHash: null,
      keyId: KEY.keyId,
    },
    seams(),
  );
  const { chain_scope: a, sequence: b, ...guestRest } = guest.value.payload;
  const { chain_scope: c, sequence: d, ...userRest } = signedIn.value.payload;
  assert.deepEqual([a, b, c, d], ["none", null, "user", 1]);
  assert.deepEqual(guestRest, userRest);
});

test("buildGuestReceiptPayload refuses anything but the exact guest inputs", async () => {
  const base = {
    actor: GUEST,
    prompt: PROMPT,
    result: inferenceResult(),
    applicationVersion: APP_VERSION,
    keyId: KEY.keyId,
  };
  for (const bad of [
    { ...base, actor: actor() },
    { ...base, sequence: 1 },
    { ...base, previousReceiptHash: null },
    { ...base, keyId: "x" },
    { ...base, applicationVersion: "A".repeat(40) },
    { ...base, result: inferenceResult({ stopReason: "guardrail" }) },
    null,
  ]) {
    assert.deepEqual(await buildGuestReceiptPayload(bad, seams()), {
      ok: false,
      category: "invalid_input",
    });
  }
});

// ---------------- the guest receipt service ----------------

function guestService({
  keyId = KEY.keyId,
  manifest = MANIFEST,
  kms = mockKms(KEY),
  applicationVersion = APP_VERSION,
} = {}) {
  return {
    kms,
    instance: createGuestReceiptService({
      createSigner: kms.createSigner,
      manifest,
      keyId,
      applicationVersion,
      seams: seams(),
    }),
  };
}
const guestInput = () => ({
  actor: GUEST,
  prompt: PROMPT,
  result: inferenceResult(),
});

test("a guest receipt is signed, verified against the manifest and returned; nothing else", async () => {
  const { instance, kms } = guestService();
  const created = await instance.create(guestInput());
  assert.equal(created.ok, true);
  assert.deepEqual(Object.keys(created.value), ["answer", "envelope"]);
  assert.equal(created.value.answer, ANSWER);
  assert.ok(Object.isFrozen(created.value.envelope.payload));
  assert.equal(kms.log.sends.length, 1);
  const verdict = await verifyReceipt(created.value.envelope, MANIFEST);
  assert.equal(verdict.verified, true);
  assert.equal(created.value.envelope.payload.chain_scope, "none");
});

test("two active keys: the guest service signs with the configured key only", async () => {
  for (const key of [KEY, SECOND]) {
    const kms = mockKms(key);
    const received = [];
    const instance = createGuestReceiptService({
      createSigner: (keyId) => {
        received.push(keyId);
        return kms.createSigner(keyId);
      },
      manifest: MANIFEST,
      keyId: key.keyId,
      applicationVersion: APP_VERSION,
    });
    const created = await instance.create(guestInput());
    assert.equal(created.ok, true);
    assert.deepEqual(received, [key.keyId]);
    assert.equal(created.value.envelope.signature.key_id, key.keyId);
  }
  // A signature by the other active key is refused.
  const { instance } = guestService({ keyId: KEY.keyId, kms: mockKms(SECOND) });
  assert.deepEqual(await instance.create(guestInput()), {
    ok: false,
    error: GUEST_RECEIPT_FAILURES.NO_RECEIPT,
  });
});

test("two active keys: a guest envelope signed by the other key under its own ID is NO_RECEIPT", async () => {
  // A fully valid guest envelope, signed by the second active key under
  // its own key ID, returned by a signer wired to the selected key.
  const { instance: second } = guestService({
    keyId: SECOND.keyId,
    kms: mockKms(SECOND),
  });
  const foreign = (await second.create(guestInput())).value.envelope;
  assert.equal((await verifyReceipt(foreign, MANIFEST)).verified, true);
  const instance = createGuestReceiptService({
    createSigner: () => ({
      sign: async () => ({ ok: true, value: foreign }),
    }),
    manifest: MANIFEST,
    keyId: KEY.keyId,
    applicationVersion: APP_VERSION,
  });
  assert.deepEqual(await instance.create(guestInput()), {
    ok: false,
    error: GUEST_RECEIPT_FAILURES.NO_RECEIPT,
  });
});

test("missing, unknown, malformed or retired key IDs: NO_RECEIPT with nothing sent", async () => {
  const unknown = await makeKey("active");
  for (const keyId of [
    null,
    "",
    "x",
    unknown.keyId,
    RETIRED.keyId,
    `${KEY.keyId}=`,
  ]) {
    const kms = mockKms(KEY);
    const { instance } = guestService({ keyId, kms });
    assert.deepEqual(await instance.create(guestInput()), {
      ok: false,
      error: GUEST_RECEIPT_FAILURES.NO_RECEIPT,
    });
    assert.equal(kms.log.sends.length, 0, String(keyId));
  }
});

test("a KMS failure, a failed sign or a malformed envelope is NO_RECEIPT with no answer", async () => {
  const failing = mockKms(KEY, { fail: "AccessDeniedException" });
  const { instance } = guestService({ kms: failing });
  const created = await instance.create(guestInput());
  assert.deepEqual(created, {
    ok: false,
    error: GUEST_RECEIPT_FAILURES.NO_RECEIPT,
  });
  assert.doesNotMatch(JSON.stringify(created), /CANARY|SECRET/);
  for (const sign of [
    async () => ({ ok: false }),
    async () => null,
    async () => ({ ok: true, value: {} }),
    async () => {
      throw new Error(ERROR_CANARY);
    },
  ]) {
    const instance2 = createGuestReceiptService({
      createSigner: () => ({ sign }),
      manifest: MANIFEST,
      keyId: KEY.keyId,
      applicationVersion: APP_VERSION,
    });
    assert.deepEqual(await instance2.create(guestInput()), {
      ok: false,
      error: GUEST_RECEIPT_FAILURES.NO_RECEIPT,
    });
  }
});

test("a valid but stale or chained envelope is refused", async () => {
  // A genuinely valid guest envelope from an earlier call (stale).
  const { instance: first } = guestService();
  const stale = (await first.create(guestInput())).value.envelope;
  const instance = createGuestReceiptService({
    createSigner: () => ({ sign: async () => ({ ok: true, value: stale }) }),
    manifest: MANIFEST,
    keyId: KEY.keyId,
    applicationVersion: APP_VERSION,
  });
  assert.deepEqual(await instance.create(guestInput()), {
    ok: false,
    error: GUEST_RECEIPT_FAILURES.NO_RECEIPT,
  });
  // isExactGuestEnvelope refuses a stale envelope against a fresh payload
  // (default seams: new receipt ID, salt and time) and a missing envelope.
  const built = await buildGuestReceiptPayload({
    ...guestInput(),
    applicationVersion: APP_VERSION,
    keyId: KEY.keyId,
  });
  assert.equal(await isExactGuestEnvelope(stale, built.value.payload), false);
  assert.equal(await isExactGuestEnvelope(null, built.value.payload), false);
});

test("isExactGuestEnvelope: exact guest envelope only; chained, hash or key mismatches refused", async () => {
  const built = await buildGuestReceiptPayload({
    ...guestInput(),
    applicationVersion: APP_VERSION,
    keyId: KEY.keyId,
  });
  const payload = built.value.payload;
  const hashOf = async (p) => {
    const canonical = canonicalizeReceiptPayloadV2(p);
    return canonical.ok
      ? payloadHashFromCanonicalBytes(canonical.value.bytes)
      : "H".repeat(42) + "A";
  };
  const envelopeOf = async (p, overrides = {}) => ({
    payload: p,
    receipt_hash: await hashOf(p),
    signature: { key_id: p.signing.key_id },
    ...overrides,
  });
  // The exact envelope for this payload passes.
  assert.equal(
    await isExactGuestEnvelope(await envelopeOf(payload), payload),
    true,
  );
  // A chained payload is refused even when it is the payload built.
  const chained = {
    ...payload,
    chain_scope: "user",
    sequence: 1,
    previous_receipt_hash: null,
  };
  assert.equal(
    await isExactGuestEnvelope(await envelopeOf(chained), chained),
    false,
  );
  // A schema-valid chained payload fails only the chain check.
  assert.equal(canonicalizeReceiptPayloadV2(chained).ok, true);
  const sequenced = { ...payload, sequence: 2 };
  assert.equal(
    await isExactGuestEnvelope(await envelopeOf(sequenced), sequenced),
    false,
  );
  // A receipt hash that does not match the canonical payload is refused.
  assert.equal(
    await isExactGuestEnvelope(
      await envelopeOf(payload, { receipt_hash: "H".repeat(42) + "A" }),
      payload,
    ),
    false,
  );
  // A signature key ID other than the payload's signing key is refused.
  assert.equal(
    await isExactGuestEnvelope(
      await envelopeOf(payload, { signature: { key_id: SECOND.keyId } }),
      payload,
    ),
    false,
  );
});

// ---------------- stage 5 fails closed on the session probe ----------------

for (const [label, probe] of [
  ["true", true],
  ["1", 1],
  ['"true"', "true"],
  ["{}", {}],
  ["undefined", undefined],
  ["null", null],
  ['"false"', "false"],
  ["0", 0],
]) {
  test(`a session probe of ${label} is a present session: lookup, then 401 unless verified`, async () => {
    for (const verified of [false, true]) {
      const { deps, calls } = fakeDeps({
        session: verified ? "verified" : "invalid",
      });
      const probed = {
        ...deps,
        auth: Object.freeze({
          async hasSessionCookie() {
            return probe;
          },
          lookupVerifiedUser: deps.auth.lookupVerifiedUser,
        }),
      };
      const { request, calls: requestCalls } = viewRequest();
      const outcome = await runReceiptPreInvocationPipeline(
        request,
        probed,
        fakeReadiness(true).readiness,
      );
      assert.equal(calls.lookup.length, 1, "the lookup always runs");
      assert.equal(requestCalls.guestSourceReads, 0, "never a guest");
      if (verified) {
        assert.equal(outcome.ok, true);
        assert.deepEqual(outcome.actor, {
          type: "authenticated",
          userId: OWNER,
        });
      } else {
        assert.deepEqual(outcome, failed(PIPELINE_FAILURES.INVALID_SESSION));
        assert.equal(calls.admit.length, 0);
      }
    }
  });
}

test("only an exact false probe means no session (guest)", async () => {
  const { deps, calls } = fakeDeps({ session: "none" });
  const outcome = await runReceiptPreInvocationPipeline(
    viewRequest().request,
    deps,
    fakeReadiness(true).readiness,
  );
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.actor, { type: "guest" });
  assert.equal(calls.lookup.length, 0);
});

test("the guest service refuses a signed-in actor or extra input", async () => {
  const { instance, kms } = guestService();
  for (const input of [
    { actor: actor(), prompt: PROMPT, result: inferenceResult() },
    { ...guestInput(), extra: 1 },
    {
      actor: { type: "guest", userId: OWNER },
      prompt: PROMPT,
      result: inferenceResult(),
    },
    null,
  ]) {
    assert.deepEqual(await instance.create(input), {
      ok: false,
      error: GUEST_RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
    });
  }
  assert.equal(kms.log.sends.length, 0);
});

test("structure: the guest service has no store and no database path", () => {
  const source = code("lib/server/guest-receipt.mjs");
  assert.doesNotMatch(
    source,
    /receipt-store|db-js|from "pg"|readLatest|insertComplete|store\b/,
  );
  assert.doesNotMatch(source, /console\.|fetch\(|process\.env/);
  const imports = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(imports, [
    "../crypto/canonical-payload.mjs",
    "./authenticated-receipt-payload.mjs",
    "./receipt-signing-key.mjs",
  ]);
});

test("nothing prints to the console and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.deepEqual(network.attempts, []);
});
