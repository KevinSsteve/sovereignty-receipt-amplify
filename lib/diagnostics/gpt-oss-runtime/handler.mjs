// TEMPORARY preview-only Task 7.M M5-E runtime-acceptance diagnostic:
// request handler. DO NOT MERGE. Branch test/gpt-oss-m5e-runtime-acceptance
// must never be merged.
//
// Order: pre-body gate -> bounded body and strict { nonce } -> post-body
// expiry recheck (clock read again) -> per-instance one-shot budget ->
// integration variables checked against INFERENCE_POLICY (before any client
// exists) -> application request ID -> dynamic load of the runtime module ->
// one real-adapter invocation -> metadata and result checks -> fixed
// response.
//
// One-call boundary: one adapter invocation per accepted request, and at
// most one accepted invocation per server instance (the budget is module
// state of one instance). Separate serverless instances are not coordinated;
// deployment-wide "exactly one request" is an M5-E4 operational control.
//
// Every refusal is the same generic no-store 404; a refused request never
// touches the body or loads the runtime. Any failure after the gate is the
// one fixed content-free no-store 503. Nothing is logged, nothing is
// retried. The adapter result's `answer` value is never read: only its own
// key names and the four non-answer values used in the response.

import {
  INFERENCE_POLICY,
  integrationConfigFromEnv,
  isApprovedIntegrationConfig,
  isApprovedPolicy,
} from "../../inference/policy.mjs";
import { isProviderRequestId } from "../../inference/provider-request-id.mjs";
import {
  createApplicationRequestId,
  isApplicationRequestId,
} from "../../server/request-id.mjs";
import { BLOCK_KINDS } from "./block-metadata.mjs";
import {
  evaluateBody,
  evaluatePreBodyGate,
  isExpiryCurrentlyValid,
} from "./gate.mjs";

const HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
});

export const NOT_FOUND_BODY = '{"error":"not_found"}';
export const UNAVAILABLE_BODY = '{"error":"diagnostic_unavailable"}';

export function notFoundResponse() {
  return new Response(NOT_FOUND_BODY, { status: 404, headers: HEADERS });
}

export function unavailableResponse() {
  return new Response(UNAVAILABLE_BODY, { status: 503, headers: HEADERS });
}

/** The exact adapter success keys, sorted. */
export const RESULT_KEYS = Object.freeze([
  "answer",
  "inputTokens",
  "outputTokens",
  "providerRequestId",
  "stopReason",
]);
const STOP_REASONS = Object.freeze(["end_turn", "max_tokens"]);

/** The exact success keys, in response order. */
export const SUCCESS_KEYS = Object.freeze([
  "applicationRequestId",
  "providerRequestId",
  "invocationStartedAt",
  "invocationEndedAt",
  "durationMs",
  "inputTokens",
  "outputTokens",
  "stopReason",
  "blocks",
]);
export const BLOCK_KEYS = Object.freeze([
  "total",
  "kinds",
  "reasoningContent",
  "text",
]);

/**
 * At most one accepted invocation per server instance, whatever happens
 * next. Module state of one instance: it does not coordinate separate
 * serverless instances.
 */
export function createInvocationBudget() {
  let spent = false;
  return Object.freeze({
    take() {
      if (spent) return false;
      spent = true;
      return true;
    },
  });
}

/** @param {unknown} value */
const isCount = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * @param {unknown} metadata
 * @returns {metadata is { total: number, kinds: readonly string[], reasoningContent: number, text: number }}
 */
function isAcceptedMetadata(metadata) {
  if (typeof metadata !== "object" || metadata === null) return false;
  const m = /** @type {Record<string, any>} */ (metadata);
  return (
    Array.isArray(m.kinds) &&
    m.kinds.every((/** @type {unknown} */ k) =>
      BLOCK_KINDS.includes(/** @type {string} */ (k)),
    ) &&
    m.total === m.kinds.length &&
    m.reasoningContent ===
      m.kinds.filter((/** @type {string} */ k) => k === "reasoningContent")
        .length &&
    m.text ===
      m.kinds.filter((/** @type {string} */ k) => k === "text").length &&
    m.reasoningContent >= 1 &&
    m.text >= 1
  );
}

/**
 * Reads the four non-answer values only. The `answer` value is never read.
 *
 * @param {unknown} result the adapter's return value
 */
function readSuccess(result) {
  if (typeof result !== "object" || result === null) return null;
  const r = /** @type {Record<string, unknown>} */ (result);
  if (r.ok !== true) return null;
  const value = r.value;
  if (typeof value !== "object" || value === null) return null;
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== RESULT_KEYS.length ||
    keys.some((k) => typeof k !== "string") ||
    [.../** @type {string[]} */ (keys)].sort().join(",") !==
      RESULT_KEYS.join(",")
  ) {
    return null;
  }
  /** @param {string} name */
  const data = (name) => {
    const d = Object.getOwnPropertyDescriptor(value, name);
    return d && "value" in d ? d.value : undefined;
  };
  const providerRequestId = data("providerRequestId");
  const inputTokens = data("inputTokens");
  const outputTokens = data("outputTokens");
  const stopReason = data("stopReason");
  if (
    !isProviderRequestId(providerRequestId) ||
    !isCount(inputTokens) ||
    !isCount(outputTokens) ||
    typeof stopReason !== "string" ||
    !STOP_REASONS.includes(stopReason)
  ) {
    return null;
  }
  return { providerRequestId, inputTokens, outputTokens, stopReason };
}

/**
 * @param {{ method: string, headers: { get(name: string): string | null }, body: ReadableStream<Uint8Array> | null }} request
 * @param {{
 *   env: Readonly<Record<string, string | undefined>>,
 *   now: () => number,
 *   monotonic: () => number,
 *   budget: { take(): boolean },
 *   loadRuntime: () => Promise<{ createDiagnosticInvocation: () => { invokeOnce(): Promise<unknown>, observation(): { sends: number, metadata: unknown } } }>,
 *   generateId?: () => unknown,
 * }} deps
 */
export async function handleGptOssRuntimeDiagnostic(request, deps) {
  const pre = evaluatePreBodyGate({
    method: request.method,
    env: deps.env,
    header: (name) => request.headers.get(name),
    now: deps.now(),
  });
  if (!pre.ok) return notFoundResponse();

  let body;
  try {
    body = await evaluateBody(request.body);
  } catch {
    return notFoundResponse();
  }
  if (!body.ok) return notFoundResponse();

  // Post-body expiry recheck: a request that began before expiry and
  // finished its body after it is refused like any other refusal, before
  // the budget, the integration check, the request ID or any runtime load.
  if (!isExpiryCurrentlyValid(deps.env, deps.now())) {
    return notFoundResponse();
  }

  // The gate passed. From here on every failure is the fixed 503.
  if (!deps.budget.take()) return unavailableResponse();
  try {
    if (
      !isApprovedPolicy(INFERENCE_POLICY) ||
      !isApprovedIntegrationConfig(
        integrationConfigFromEnv(deps.env),
        INFERENCE_POLICY,
      )
    ) {
      return unavailableResponse();
    }
    const applicationRequestId = createApplicationRequestId(deps.generateId);
    if (!isApplicationRequestId(applicationRequestId)) {
      return unavailableResponse();
    }

    const runtime = await deps.loadRuntime();
    const invocation = runtime.createDiagnosticInvocation();

    const startedAt = deps.now();
    const start = deps.monotonic();
    const result = await invocation.invokeOnce();
    const end = deps.monotonic();
    const endedAt = deps.now();

    const success = readSuccess(result);
    const observed = invocation.observation();
    if (
      success === null ||
      observed.sends !== 1 ||
      !isAcceptedMetadata(observed.metadata)
    ) {
      return unavailableResponse();
    }
    const durationMs = Math.round(end - start);
    if (!isCount(durationMs) || !(endedAt >= startedAt)) {
      return unavailableResponse();
    }
    const metadata = observed.metadata;
    const response = {
      applicationRequestId,
      providerRequestId: success.providerRequestId,
      invocationStartedAt: new Date(startedAt).toISOString(),
      invocationEndedAt: new Date(endedAt).toISOString(),
      durationMs,
      inputTokens: success.inputTokens,
      outputTokens: success.outputTokens,
      stopReason: success.stopReason,
      blocks: {
        total: metadata.total,
        kinds: [...metadata.kinds],
        reasoningContent: metadata.reasoningContent,
        text: metadata.text,
      },
    };
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: HEADERS,
    });
  } catch {
    return unavailableResponse();
  }
}
