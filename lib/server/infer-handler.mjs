// The POST /api/infer request flow (Tasks 8.2 and 10.1). Server-only.
//
//   createInferHandler({ preInvocation, receiptRuntime, logger, seams? })
//     -> frozen { handle(request) }
//
// Guest-capable since Task 10.1, and receipt-or-nothing for both actors:
//   1. one application request ID and one monotonic start time;
//   2. the narrow request view (preInvocationRequestFrom);
//   3. runReceiptPreInvocationPipeline, the one entry point. No session
//      cookie means guest; a present session that does not verify is 401 and
//      never downgraded. Its readiness callback is the only place that
//      resolves the receipt runtime (receiptRuntime.get(), once per request),
//      so the runtime is never initialized before parsing, Auth, policy and
//      integration have passed, and it runs before admission for both
//      actors;
//   4. a pipeline failure returns its fixed status and code plus the request
//      ID, and logs one allowlisted line;
//   5. on success, exactly { actor, prompt, result } goes to the runtime that
//      the readiness callback resolved: create() for an authenticated actor
//      (sign, verify, insert with bounded conflict retry), createGuest() for
//      a guest (sign, verify, never stored);
//   6. a receipt failure returns 503 with one fixed code plus the request ID;
//   7. only after the database confirmed the insert does an authenticated
//      response carry the answer, the strict verified envelope and
//      `persisted: true`; only after the envelope verified does a guest
//      response carry the answer, the envelope and `persisted: false`. The
//      envelope's chain scope must match the actor: "user" or "none".
//
// The request object itself is never passed on. This module does not read
// cookie values, arbitrary headers, the URL or the query string; the request
// view exposes the method, Content-Type, body and one guest-source reader.
// The authoritative Auth adapter (lib/auth/server.ts) does read the
// documented session cookies. Query parameters are ignored: they are never
// used as prompt, identity, policy, model, Region or configuration. The body
// is never streamed back. Failure bodies are exactly {"error","request_id"},
// with the same ID in X-Application-Request-Id; no prompt, answer, owner ID,
// provider detail, dependency category or exception text is ever returned.

import { discardBody } from "../http/bounded-body.mjs";
import { INFERENCE_POLICY } from "../inference/policy.mjs";
import {
  PIPELINE_FAILURES,
  runReceiptPreInvocationPipeline,
} from "../inference/pipeline.mjs";
import { preInvocationRequestFrom } from "../inference/request-boundary.mjs";
import { isBoundedUtf8String } from "../schema/primitives.mjs";
import { validateReceiptEnvelopeV2 } from "../schema/receipt.mjs";
import { RECEIPT_SOURCE_LIMITS } from "./authenticated-receipt-payload.mjs";
import {
  createApplicationRequestId,
  isApplicationRequestId,
} from "./request-id.mjs";
import { readStrictData } from "./strict-data.mjs";

export const INFER_ROUTE = "/api/infer";
export const INFER_LOG_EVENT = "inference.request";
/** Carries the application request ID on failures (never a provider ID). */
export const REQUEST_ID_HEADER = "X-Application-Request-Id";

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

/** Internal dependency categories for the log line only, never public. */
const RECEIPT_DEPENDENCIES = Object.freeze({
  NO_RECEIPT: "kms",
  RECEIPT_PERSISTENCE_FAILED: "database",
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

/**
 * The public entry for a receipt runtime failure. Only an exact
 * { ok: false, error } with a known code keeps its code; anything else is
 * SERVICE_UNAVAILABLE.
 *
 * @param {unknown} created
 */
function receiptEntry(created) {
  const failure = readStrictData(created, ["error", "ok"]);
  const error = failure !== null && failure.ok === false ? failure.error : null;
  return typeof error === "string" &&
    Object.hasOwn(RECEIPT_FAILURE_ENTRIES, error)
    ? RECEIPT_FAILURE_ENTRIES[
        /** @type {keyof typeof RECEIPT_FAILURE_ENTRIES} */ (error)
      ]
    : INFER_FAILURES.SERVICE_UNAVAILABLE;
}

/**
 * The fixed public failure response: exactly {"error","request_id"} with the
 * same ID in X-Application-Request-Id, or only {"error"} and no ID header
 * when no valid request ID exists.
 *
 * @param {{ status: number, error: string }} entry
 * @param {string | null} candidate
 */
export function inferFailureResponse(entry, candidate) {
  const requestId = isApplicationRequestId(candidate)
    ? /** @type {string} */ (candidate)
    : null;
  /** @type {Record<string, string>} */
  const headers = { ...FIXED_HEADERS };
  if (entry === INFER_FAILURES.METHOD_NOT_ALLOWED) {
    headers.Allow = "POST";
  }
  if (requestId !== null) {
    headers[REQUEST_ID_HEADER] = requestId;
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
 * exactly { answer, receipt, persisted }. `persisted` is true only for the
 * authenticated path, after the confirmed insert; a guest receipt is never
 * stored, so a guest response always says false.
 *
 * @param {{ answer: string, envelope: object }} value
 * @param {"authenticated" | "guest"} actorType
 */
function successResponse(value, actorType) {
  return new Response(
    JSON.stringify({
      answer: value.answer,
      receipt: value.envelope,
      persisted: actorType === "authenticated" ? true : false,
    }),
    { status: 200, headers: { ...FIXED_HEADERS } },
  );
}

/** The only chain scope each actor's receipt may carry. */
const CHAIN_SCOPES = Object.freeze({ authenticated: "user", guest: "none" });

const RESULT_KEYS = Object.freeze(["ok", "value"]);
const VALUE_KEYS = Object.freeze(["answer", "envelope"]);

/**
 * Strictly read the receipt runtime's success result before anything is
 * serialized. Returns a fresh frozen { answer, envelope } or null.
 *
 * - The result is exactly { ok: true, value } and the value exactly
 *   { answer, envelope }: plain objects, own enumerable data properties
 *   only, no symbols, extras, accessors, arrays, class instances or
 *   Proxies (readStrictData).
 * - The envelope's chain scope is exactly `expectedChainScope` ("user" for
 *   the authenticated path, "none" for a guest).
 * - The answer is well-formed Unicode within the receipt source bounds
 *   (0 to 16 KiB of UTF-8; the empty answer is valid, decision D5).
 * - The envelope passes validateReceiptEnvelopeV2, and only the validator's
 *   strict, deeply frozen copy is used afterwards. The runtime's original
 *   envelope object is never serialized.
 *
 * This checks the shape of a trusted service result. It does not replace
 * the receipt service's signature verification or its confirmed insert,
 * and it does not by itself prove that the row was persisted.
 *
 * @param {unknown} created
 * @param {"user" | "none"} [expectedChainScope]
 */
export function readConfirmedReceipt(created, expectedChainScope = "user") {
  try {
    const top = readStrictData(created, RESULT_KEYS);
    if (top === null || top.ok !== true) {
      return null;
    }
    const value = readStrictData(top.value, VALUE_KEYS);
    if (
      value === null ||
      !isBoundedUtf8String(
        value.answer,
        RECEIPT_SOURCE_LIMITS.minAnswerBytes,
        RECEIPT_SOURCE_LIMITS.maxAnswerBytes,
      )
    ) {
      return null;
    }
    const envelope = validateReceiptEnvelopeV2(value.envelope);
    if (
      !envelope.ok ||
      envelope.value.payload.chain_scope !== expectedChainScope
    ) {
      return null;
    }
    return Object.freeze({
      answer: /** @type {string} */ (value.answer),
      envelope: envelope.value,
    });
  } catch {
    return null;
  }
}

/**
 * The internal dependency category of a public failure entry, for the log
 * line only. SERVICE_UNAVAILABLE (including readiness) has none.
 *
 * @param {{ error: string }} entry
 */
function dependencyOf(entry) {
  if (entry === INFER_FAILURES.INFERENCE_FAILED) {
    return "bedrock";
  }
  if (entry === INFER_FAILURES.ADMISSION_UNAVAILABLE) {
    return "database";
  }
  return Object.hasOwn(RECEIPT_DEPENDENCIES, entry.error)
    ? RECEIPT_DEPENDENCIES[
        /** @type {keyof typeof RECEIPT_DEPENDENCIES} */ (entry.error)
      ]
    : undefined;
}

/** @param {unknown} value */
function isRuntime(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (/** @type {{ isReady?: unknown }} */ (value).isReady) ===
      "function" &&
    typeof (/** @type {{ create?: unknown }} */ (value).create) ===
      "function" &&
    typeof (/** @type {{ createGuest?: unknown }} */ (value).createGuest) ===
      "function"
  );
}

/**
 * @param {{
 *   preInvocation: { get(): import("../inference/pipeline.mjs").PreInvocationDeps },
 *   receiptRuntime: { get(): Promise<{ isReady(): boolean, create(input: object): Promise<unknown>, createGuest(input: object): Promise<unknown> }> | { isReady(): boolean, create(input: object): Promise<unknown>, createGuest(input: object): Promise<unknown> } },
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
    try {
      deps = preInvocation.get();
    } catch {
      return unavailable(request, requestId, started);
    }

    // The receipt runtime is resolved only inside the readiness callback,
    // which the pipeline calls once, after parsing, Auth, policy and
    // integration. The pipeline sees readiness only: no create(), no
    // request, no content. The resolved runtime is retained for create().
    /** @type {{ isReady(): unknown, create(input: object): Promise<unknown>, createGuest(input: object): Promise<unknown> } | null} */
    let runtime = null;
    const readiness = Object.freeze({
      async isReady() {
        const resolved = await receiptRuntime.get();
        if (!isRuntime(resolved) || (await resolved.isReady()) !== true) {
          return false;
        }
        runtime = resolved;
        return true;
      },
    });
    /** @type {any} */
    let outcome = await runReceiptPreInvocationPipeline(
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
        dependency: dependencyOf(entry),
      });
      return inferFailureResponse(entry, requestId);
    }
    const actorType = outcome.actor?.type;
    if (
      (actorType !== "authenticated" && actorType !== "guest") ||
      runtime === null
    ) {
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
    // The authenticated service persists; the guest service never stores.
    /** @type {any} */
    let created =
      actorType === "authenticated"
        ? await runtime.create({
            actor: outcome.actor,
            prompt: outcome.prompt,
            result: outcome.result,
          })
        : await runtime.createGuest({
            actor: outcome.actor,
            prompt: outcome.prompt,
            result: outcome.result,
          });
    // Content references are dropped as soon as the runtime has answered.
    outcome = null;

    const confirmed = readConfirmedReceipt(created, CHAIN_SCOPES[actorType]);
    if (confirmed === null) {
      const entry = receiptEntry(created);
      created = null;
      logOutcome(requestId, started, {
        result: entry.error,
        inputTokens,
        outputTokens,
        dependency: dependencyOf(entry),
      });
      return inferFailureResponse(entry, requestId);
    }

    // Only the strictly validated copy is serialized and logged.
    created = null;
    const response = successResponse(confirmed, actorType);
    const receiptId = confirmed.envelope.payload.receipt_id;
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
        const candidate = createRequestId();
        requestId = isApplicationRequestId(candidate)
          ? /** @type {string} */ (candidate)
          : null;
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
