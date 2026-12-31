// Task 8.2: the authenticated-only pipeline entry point and its readiness
// check, next to the unchanged guest-capable entry point. Mocks only.

// Tripwires first: installed before any module under test evaluates.
import { consoleCalls, network } from "./helpers/tripwires.mjs";

import assert from "node:assert/strict";
import test from "node:test";

import {
  ADMISSION_RESULTS,
  PIPELINE_FAILURES,
  runAuthenticatedPreInvocationPipeline,
  runPreInvocationPipeline,
} from "../lib/inference/pipeline.mjs";
import {
  ERROR_CANARY,
  fakeDeps,
  fakeReadiness,
  viewRequest,
} from "./helpers/infer-fixtures.mjs";
import { OWNER, PROMPT } from "./helpers/receipt-fixtures.mjs";

const failed = (entry) => ({
  ok: false,
  status: entry.status,
  error: entry.error,
});

/** Nothing downstream of Auth ran. */
function assertStoppedAtAuth(calls, requestCalls, readinessCalls) {
  assert.equal(requestCalls.guestSourceReads, 0, "guest source");
  assert.equal(calls.configRead.length, 0, "integration config");
  assert.equal(calls.admit.length, 0, "admission");
  assert.equal(calls.invoke.length, 0, "inference");
  assert.equal(readinessCalls.length, 0, "readiness");
}

test("the guest-capable entry point keeps its two-argument contract and guest path", async () => {
  assert.equal(runPreInvocationPipeline.length, 2);
  const { deps, calls } = fakeDeps({ session: "none" });
  const { request, calls: requestCalls } = viewRequest();
  const outcome = await runPreInvocationPipeline(request, deps);
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.actor, { type: "guest" });
  assert.equal(outcome.prompt, PROMPT);
  assert.equal(requestCalls.guestSourceReads, 1);
  assert.deepEqual(calls.admit, [
    { actorType: "guest", cloudFrontViewerAddress: "198.51.100.10:46532" },
  ]);
  assert.equal(calls.invoke.length, 1);
});

test("the guest-capable entry point never runs a readiness check", async () => {
  const { deps } = fakeDeps({ session: "verified" });
  const { readiness, calls } = fakeReadiness(false);
  const { request } = viewRequest();
  const outcome = await runPreInvocationPipeline(request, deps, readiness);
  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 0);
});

test("no session cookie is 401 INVALID_SESSION before guest source, admission and inference", async () => {
  const { deps, calls } = fakeDeps({ session: "none" });
  const { readiness, calls: readinessCalls } = fakeReadiness(true);
  const { request, calls: requestCalls } = viewRequest();
  const outcome = await runAuthenticatedPreInvocationPipeline(
    request,
    deps,
    readiness,
  );
  assert.deepEqual(outcome, failed(PIPELINE_FAILURES.INVALID_SESSION));
  assert.equal(calls.hasSessionCookie.length, 1);
  assert.equal(calls.lookup.length, 0, "no lookup without a cookie");
  assertStoppedAtAuth(calls, requestCalls, readinessCalls);
});

for (const session of ["invalid", "throws", "cookie-throws"]) {
  test(`a ${session} session stays 401 and is never downgraded`, async () => {
    const { deps, calls } = fakeDeps({ session });
    const { readiness, calls: readinessCalls } = fakeReadiness(true);
    const { request, calls: requestCalls } = viewRequest();
    const outcome = await runAuthenticatedPreInvocationPipeline(
      request,
      deps,
      readiness,
    );
    assert.deepEqual(outcome, failed(PIPELINE_FAILURES.INVALID_SESSION));
    assertStoppedAtAuth(calls, requestCalls, readinessCalls);
    assert.doesNotMatch(JSON.stringify(outcome), new RegExp(ERROR_CANARY));
  });
}

test("a verified session follows the authenticated path in the fixed stage order", async () => {
  const { deps, calls } = fakeDeps({ session: "verified" });
  const { readiness, calls: readinessCalls } = fakeReadiness(true, calls.order);
  const { request, calls: requestCalls } = viewRequest();
  const outcome = await runAuthenticatedPreInvocationPipeline(
    request,
    deps,
    readiness,
  );
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.actor, { type: "authenticated", userId: OWNER });
  assert.equal(outcome.prompt, PROMPT);
  assert.deepEqual(Object.keys(outcome), ["ok", "actor", "prompt", "result"]);
  assert.deepEqual(calls.order, [
    "hasSessionCookie",
    "lookup",
    "config",
    "readiness",
    "admit",
    "invoke",
  ]);
  assert.deepEqual(readinessCalls, [[]], "called once, with no arguments");
  assert.deepEqual(calls.admit, [
    { actorType: "authenticated", scope: "deployment_day" },
  ]);
  assert.equal(requestCalls.guestSourceReads, 0);
});

test("both entry points give the same outcome for a verified session", async () => {
  const a = fakeDeps({ session: "verified" });
  const b = fakeDeps({ session: "verified" });
  const guestCapable = await runPreInvocationPipeline(
    viewRequest().request,
    a.deps,
  );
  const authenticated = await runAuthenticatedPreInvocationPipeline(
    viewRequest().request,
    b.deps,
    fakeReadiness(true).readiness,
  );
  assert.deepEqual(authenticated, guestCapable);
  assert.deepEqual(b.calls.admit, a.calls.admit);
  assert.deepEqual(b.calls.invoke, a.calls.invoke);
});

const NOT_READY = [
  ["false", false],
  ["a throw", "throws"],
  ["a promise of false", () => Promise.resolve(false)],
  ["a rejected promise", () => Promise.reject(new Error(ERROR_CANARY))],
  ['a promise of "true"', () => Promise.resolve("true")],
  ["a promise of 1", () => Promise.resolve(1)],
  ["a thenable of an object", () => Promise.resolve({ ready: true })],
  ['the string "true"', () => "true"],
  ["1", () => 1],
  ["an object", () => ({ ready: true })],
  ["undefined", () => undefined],
];
for (const [label, answer] of NOT_READY) {
  test(`readiness ${label} is 503 SERVICE_UNAVAILABLE before admission and inference`, async () => {
    const { deps, calls } = fakeDeps({ session: "verified" });
    const { readiness, calls: readinessCalls } = fakeReadiness(answer);
    const outcome = await runAuthenticatedPreInvocationPipeline(
      viewRequest().request,
      deps,
      readiness,
    );
    assert.deepEqual(outcome, failed(PIPELINE_FAILURES.SERVICE_UNAVAILABLE));
    assert.equal(readinessCalls.length, 1);
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
  });
}

test("readiness may return a promise of true; it is awaited before admission", async () => {
  const { deps, calls } = fakeDeps({ session: "verified" });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { readiness, calls: readinessCalls } = fakeReadiness(() => gate);
  const pending = runAuthenticatedPreInvocationPipeline(
    viewRequest().request,
    deps,
    readiness,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(readinessCalls.length, 1);
  assert.equal(calls.admit.length, 0, "admission waits for readiness");
  assert.equal(calls.invoke.length, 0);
  release(true);
  const outcome = await pending;
  assert.equal(outcome.ok, true);
  assert.equal(calls.admit.length, 1);
  assert.equal(calls.invoke.length, 1);
});

test("an async isReady resolving to true passes", async () => {
  const { deps } = fakeDeps({ session: "verified" });
  const outcome = await runAuthenticatedPreInvocationPipeline(
    viewRequest().request,
    deps,
    Object.freeze({
      async isReady() {
        return true;
      },
    }),
  );
  assert.equal(outcome.ok, true);
});

for (const [label, readiness] of [
  ["missing", undefined],
  ["null", null],
  ["without isReady", Object.freeze({})],
  ["with a non-function isReady", Object.freeze({ isReady: true })],
]) {
  test(`a ${label} readiness object fails closed with 503`, async () => {
    const { deps, calls } = fakeDeps({ session: "verified" });
    const outcome = await runAuthenticatedPreInvocationPipeline(
      viewRequest().request,
      deps,
      readiness,
    );
    assert.deepEqual(outcome, failed(PIPELINE_FAILURES.SERVICE_UNAVAILABLE));
    assert.equal(calls.admit.length, 0);
    assert.equal(calls.invoke.length, 0);
  });
}

test("readiness runs only after parse, Auth, policy and integration pass", async () => {
  const cases = [
    [{ body: "{" }, {}, PIPELINE_FAILURES.INVALID_REQUEST],
    [
      { body: JSON.stringify({ prompt: PROMPT, model_id: "x" }) },
      {},
      PIPELINE_FAILURES.POLICY_DENIED,
    ],
    [{ method: "GET" }, {}, PIPELINE_FAILURES.METHOD_NOT_ALLOWED],
    [{ contentType: "text/plain" }, {}, PIPELINE_FAILURES.INVALID_REQUEST],
    [{}, { session: "none" }, PIPELINE_FAILURES.INVALID_SESSION],
    [{}, { policy: {} }, PIPELINE_FAILURES.POLICY_UNAVAILABLE],
    [
      {},
      { env: { BEDROCK_MODEL_ID: "other", BEDROCK_REGION: "eu-west-1" } },
      PIPELINE_FAILURES.POLICY_UNAVAILABLE,
    ],
  ];
  for (const [requestOptions, depOptions, expected] of cases) {
    const { deps, calls } = fakeDeps({ session: "verified", ...depOptions });
    const { readiness, calls: readinessCalls } = fakeReadiness(true);
    const outcome = await runAuthenticatedPreInvocationPipeline(
      viewRequest(requestOptions).request,
      deps,
      readiness,
    );
    assert.deepEqual(outcome, failed(expected), expected.error);
    assert.equal(readinessCalls.length, 0, expected.error);
    assert.equal(calls.admit.length, 0, expected.error);
    assert.equal(calls.invoke.length, 0, expected.error);
  }
});

test("after readiness, admission and inference failures keep their codes", async () => {
  for (const [options, expected] of [
    [
      { admission: ADMISSION_RESULTS.RATE_LIMITED },
      PIPELINE_FAILURES.RATE_LIMITED,
    ],
    [{ admission: "throws" }, PIPELINE_FAILURES.ADMISSION_UNAVAILABLE],
    [{ admission: "maybe" }, PIPELINE_FAILURES.ADMISSION_UNAVAILABLE],
    [{ inference: "throws" }, PIPELINE_FAILURES.INFERENCE_FAILED],
  ]) {
    const { deps } = fakeDeps({ session: "verified", ...options });
    const outcome = await runAuthenticatedPreInvocationPipeline(
      viewRequest().request,
      deps,
      fakeReadiness(true).readiness,
    );
    assert.deepEqual(outcome, failed(expected), expected.error);
  }
  const { deps } = fakeDeps({
    session: "verified",
    inference: { ok: false, category: "throttled" },
  });
  const outcome = await runAuthenticatedPreInvocationPipeline(
    viewRequest().request,
    deps,
    fakeReadiness(true).readiness,
  );
  assert.deepEqual(outcome, {
    ...failed(PIPELINE_FAILURES.INFERENCE_FAILED),
    category: "throttled",
  });
});

test("Task 10.1 can still route guests through the guest-capable entry point", async () => {
  // The authenticated entry point refuses the same guest request that the
  // guest-capable one admits: guest support is a choice of entry point.
  const guest = fakeDeps({ session: "none" });
  const authenticated = fakeDeps({ session: "none" });
  const allowed = await runPreInvocationPipeline(
    viewRequest().request,
    guest.deps,
  );
  const refused = await runAuthenticatedPreInvocationPipeline(
    viewRequest().request,
    authenticated.deps,
    fakeReadiness(true).readiness,
  );
  assert.equal(allowed.ok, true);
  assert.equal(allowed.actor.type, "guest");
  assert.deepEqual(refused, failed(PIPELINE_FAILURES.INVALID_SESSION));
  assert.equal(guest.calls.admit[0].actorType, "guest");
  assert.equal(authenticated.calls.admit.length, 0);
});

test("no failure outcome carries content, and nothing logs or reaches the network", async () => {
  const { deps } = fakeDeps({ session: "invalid" });
  const outcome = await runAuthenticatedPreInvocationPipeline(
    viewRequest().request,
    deps,
    fakeReadiness(true).readiness,
  );
  const text = JSON.stringify(outcome);
  assert.doesNotMatch(text, new RegExp(`${PROMPT}|${OWNER}|${ERROR_CANARY}`));
  assert.equal(consoleCalls.length, 0);
  assert.deepEqual(network.attempts, []);
});
