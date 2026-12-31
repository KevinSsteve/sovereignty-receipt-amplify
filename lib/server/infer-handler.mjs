// The POST /api/infer request flow (Task 8.2). Server-only.
//
//   createInferHandler({ preInvocation, receiptRuntime, logger, seams? })
//     -> frozen { handle(request) }
//
// Authenticated-only until Task 10.1, and receipt-or-nothing:
//   1. one application request ID and one monotonic start time;
//   2. the narrow request view (preInvocationRequestFrom);
//   3. runAuthenticatedPreInvocationPipeline, with the receipt runtime's
//      readiness as the only check it receives;
//   4. a pipeline failure returns its fixed status and code plus the request
//      ID, and logs one allowlisted line;
//   5. on success, exactly { actor, prompt, result } goes to the receipt
//      runtime (sign, verify, insert with bounded conflict retry);
//   6. a receipt failure returns 503 with one fixed code plus the request ID;
//   7. only after the database confirmed the insert does the response carry
//      the answer, the strict verified envelope and `persisted: true`.
//
// The request object itself is never passed on: no other header, no cookie
// value, no URL and no query string is read here. The body is never
// streamed back. Failure bodies are exactly {"error","request_id"}; no
// prompt, answer, owner ID, provider detail or exception text is ever
// returned or logged. The two lazy values are read once per request and
// build their dependencies once per server instance.

import { discardBody } from "../http/bounded-body.mjs";
import { INFERENCE_POLICY } from "../inference/policy.mjs";
import {
  PIPELINE_FAILURES,
  runAuthenticatedPreInvocationPipeline,
} from "../inference/pipeline.mjs";
import { preInvocationRequestFrom } from "../inference/request-boundary.mjs";
import { createApplicationRequestId } from "./request-id.mjs";

export const INFER_ROUTE = "/api/infer";
export const INFER_LOG_EVENT = "inference.request";

/**
 * Every public failure of this route: the pipeline catalog plus the two
 * receipt failures of design section 4.2. No other code exists.
 */
export const INFER_FAILURES = Object.freeze({
  ...PIPELINE_FAILURES,
  NO_RECEIPT: Object.freeze({ status: 503, error: "NO_RECEIPT" }),
  RECEIPT_PERSISTENCE_FAILED: Object.freeze({
    status: 503,
    error: "RECEIPT_PERSISTENCE_FAILED",
  }),
});

/** Receipt runtime failure codes and the public entry each maps to. */
const RECEIPT_FAILURE_ENTRIES = Object.freeze({
  NO_RECEIPT: INFER_FAILURES.NO_RECEIPT,
  RECEIPT_PERSISTENCE_FAILED: INFER_FAILURES.RECEIPT_PERSISTENCE_FAILED,
  SERVICE_UNAVAILABLE: INFER_FAILURES.SERVICE_UNAVAILABLE,
});

const FIXED_HEADERS = Object.freeze({
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
});

/** @param {unknown} outcome */
function pipelineEntry(outcome) {
  const record = /** @type {{ error?: unknown, status?: unknown }} */ (outcome);
  return (
    Object.values(PIPELINE_FAILURES).find(
      (entry) =>
        typeof outcome === "object" &&
        outcome !== null &&
        record.error === entry.error &&
        record.status === entry.status,
    ) ?? INFER_FAILURES.SERVICE_UNAVAILABLE
  );
}

/** @param {unknown} created */
function receiptEntry(created) {
  const error =
    typeof created === "object" && created !== null
      ? /** @type {{ error?: unknown }} */ (created).error
      : undefined;
  return typeof error === "string" &&
    Object.hasOwn(RECEIPT_FAILURE_ENTRIES, error)
    ? RECEIPT_FAILURE_ENTRIES[
        /** @type {keyof typeof RECEIPT_FAILURE_ENTRIES} */ (error)
      ]
    : INFER_FAILURES.SERVICE_UNAVAILABLE;
}

/**
 * The fixed public failure response: exactly {"error","request_id"}, or only
 * {"error"} when no valid request ID could be generated.
 *
 * @param {{ status: number, error: string }} entry
 * @param {string | null} requestId
 */
export function inferFailureResponse(entry, requestId) {
  /** @type {Record<string, string>} */
  const headers = { ...FIXED_HEADERS };
  if (entry === INFER_FAILURES.METHOD_NOT_ALLOWED) {
    headers.Allow = "POST";
  }
  const body =
    requestId === null
      ? { error: entry.error }
      : { error: entry.error, request_id: requestId };
  return new Response(JSON.stringify(body), {
    status: entry.status,
    headers,
  });
}

/**
 * The success body, built only from a confirmed receipt runtime result:
 * exactly { answer, receipt, persisted: true }.
 *
 * @param {{ answer: string, envelope: object }} value
 */
function successResponse(value) {
  return new Response(
    JSON.stringify({
      answer: value.answer,
      receipt: value.envelope,
      persisted: true,
    }),
    { status: 200, headers: { ...FIXED_HEADERS } },
  );
}

/** @param {unknown} created */
function isConfirmedReceipt(created) {
  if (typeof created !== "object" || created === null) {
    return false;
  }
  const record = /** @type {{ ok?: unknown, value?: any }} */ (created);
  return (
    record.ok === true &&
    typeof record.value === "object" &&
    record.value !== null &&
    typeof record.value.answer === "string" &&
    typeof record.value.envelope === "object" &&
    record.value.envelope !== null
  );
}

/** @param {unknown} outcome */
function dependencyOf(outcome) {
  if (typeof outcome !== "object" || outcome === null) {
    return undefined;
  }
  const record = /** @type {{ error?: unknown, category?: unknown }} */ (
    outcome
  );
  if (record.error === PIPELINE_FAILURES.ADMISSION_UNAVAILABLE.error) {
    return "admission_unavailable";
  }
  return record.error === PIPELINE_FAILURES.INFERENCE_FAILED.error
    ? record.category
    : undefined;
}

/**
 * @param {{
 *   preInvocation: { get(): import("../inference/pipeline.mjs").PreInvocationDeps },
 *   receiptRuntime: { get(): { isReady(): boolean, create(input: object): Promise<unknown> } },
 *   logger: { log(fields: object): boolean },
 *   seams?: { createRequestId?: () => string | null, now?: () => number },
 * }} options
 */
export function createInferHandler({
  preInvocation,
  receiptRuntime,
  logger,
  seams = {},
}) {
  const createRequestId = seams.createRequestId ?? createApplicationRequestId;
  const now = seams.now ?? (() => performance.now());

  /**
   * One allowlisted line. The logger validates every field again.
   *
   * @param {string | null} requestId
   * @param {number} started
   * @param {Record<string, unknown>} fields
   */
  function logOutcome(requestId, started, fields) {
    let durationMs;
    try {
      durationMs = Math.max(0, Math.round(now() - started));
    } catch {
      durationMs = undefined;
    }
    logger.log({
      event: INFER_LOG_EVENT,
      requestId: requestId ?? undefined,
      route: INFER_ROUTE,
      durationMs,
      policyId: INFERENCE_POLICY.policyId,
      ...fields,
    });
  }

  /**
   * @param {Request} request
   * @param {string} requestId
   * @param {number} started
   */
  async function handleOnce(request, requestId, started) {
    let deps;
    let runtime;
    try {
      deps = preInvocation.get();
      runtime = receiptRuntime.get();
    } catch {
      return unavailable(request, requestId, started);
    }

    // The pipeline sees readiness only: no create(), no request, no content.
    const readiness = Object.freeze({
      isReady: () => runtime.isReady() === true,
    });
    /** @type {any} */
    let outcome = await runAuthenticatedPreInvocationPipeline(
      preInvocationRequestFrom(request),
      deps,
      readiness,
    );
    if (
      typeof outcome !== "object" ||
      outcome === null ||
      outcome.ok !== true
    ) {
      const entry = pipelineEntry(outcome);
      logOutcome(requestId, started, {
        result: entry.error,
        dependency: dependencyOf(outcome),
      });
      return inferFailureResponse(entry, requestId);
    }
    if (outcome.actor?.type !== "authenticated") {
      outcome = null;
      logOutcome(requestId, started, {
        result: INFER_FAILURES.SERVICE_UNAVAILABLE.error,
      });
      return inferFailureResponse(
        INFER_FAILURES.SERVICE_UNAVAILABLE,
        requestId,
      );
    }

    const inputTokens = outcome.result?.inputTokens;
    const outputTokens = outcome.result?.outputTokens;
    /** @type {any} */
    let created = await runtime.create({
      actor: outcome.actor,
      prompt: outcome.prompt,
      result: outcome.result,
    });
    // Content references are dropped as soon as the runtime has answered.
    outcome = null;

    if (!isConfirmedReceipt(created)) {
      const entry = receiptEntry(created);
      created = null;
      logOutcome(requestId, started, {
        result: entry.error,
        inputTokens,
        outputTokens,
      });
      return inferFailureResponse(entry, requestId);
    }

    const response = successResponse(created.value);
    const receiptId = created.value.envelope.payload?.receipt_id;
    created = null;
    logOutcome(requestId, started, {
      result: "OK",
      inputTokens,
      outputTokens,
      receiptId,
    });
    return response;
  }

  /**
   * A failure before or outside the flow: discard the unread body, log one
   * line and return the generic 503. Never throws.
   *
   * @param {Request} request
   * @param {string | null} requestId
   * @param {number} started
   */
  async function unavailable(request, requestId, started) {
    try {
      await discardBody(request.body);
    } catch {
      // The body is already consumed or unreadable; nothing to discard.
    }
    logOutcome(requestId, started, {
      result: INFER_FAILURES.SERVICE_UNAVAILABLE.error,
    });
    return inferFailureResponse(INFER_FAILURES.SERVICE_UNAVAILABLE, requestId);
  }

  return Object.freeze({
    /** @param {Request} request */
    async handle(request) {
      let started = 0;
      /** @type {string | null} */
      let requestId = null;
      try {
        started = now();
        requestId = createRequestId();
      } catch {
        requestId = null;
      }
      if (requestId === null) {
        return unavailable(request, null, started);
      }
      try {
        return await handleOnce(request, requestId, started);
      } catch {
        return unavailable(request, requestId, started);
      }
    },
  });
}
