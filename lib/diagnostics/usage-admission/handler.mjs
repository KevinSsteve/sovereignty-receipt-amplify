// TEMPORARY preview-only Task 7.2 usage-admission diagnostic: request handler.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.
//
// Order: pre-body gate -> bounded body and strict { nonce, phase } -> lazy
// singleton (admission adapter or timeout probe) -> fixed phase -> fixed
// response. Every refusal is the same generic no-store 404; a refused
// request never touches the body or loads a database module. Any unexpected
// failure after the gate is the one fixed no-store 503. Nothing is logged.

import { evaluateBody, evaluatePreBodyGate } from "./gate.mjs";
import { responseBody, runAdmissionPhase } from "./phases.mjs";

/** The only header read as a guest source. */
const GUEST_SOURCE_HEADER = "CloudFront-Viewer-Address";

const NO_STORE = Object.freeze({
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
});

export function notFoundResponse() {
  return new Response('{"error":"not_found"}', {
    status: 404,
    headers: NO_STORE,
  });
}

export const UNAVAILABLE_BODY = '{"error":"diagnostic_unavailable"}';

export function unavailableResponse() {
  return new Response(UNAVAILABLE_BODY, { status: 503, headers: NO_STORE });
}

/**
 * One lazily created value per server instance. The loader runs on the
 * first `get()` only; concurrent first calls share it; a failed load is not
 * cached. This is the reference pattern for the Task 7.3 route.
 *
 * @template T
 * @param {() => Promise<T> | T} load
 */
export function createLazySingleton(load) {
  /** @type {Promise<T> | null} */
  let promise = null;
  return Object.freeze({
    /** @returns {Promise<T>} */
    get() {
      promise ??= Promise.resolve()
        .then(load)
        .catch((error) => {
          promise = null;
          throw error;
        });
      return promise;
    },
  });
}

/**
 * @param {{ method: string, headers: { get(name: string): string | null }, body: ReadableStream<Uint8Array> | null }} request
 * @param {{
 *   env: Readonly<Record<string, string | undefined>>,
 *   now: number,
 *   clock: () => number,
 *   admission: { get(): Promise<{ admit(request: unknown): Promise<unknown> }> },
 *   timeoutProbe: { get(): Promise<{ run(): Promise<any> }> },
 * }} deps
 */
export async function handleAdmissionDiagnostic(request, deps) {
  const pre = evaluatePreBodyGate({
    method: request.method,
    env: deps.env,
    header: (name) => request.headers.get(name),
    now: deps.now,
  });
  if (!pre.ok) return notFoundResponse();

  let body;
  try {
    body = await evaluateBody(request.body);
  } catch {
    return notFoundResponse();
  }
  if (!body.ok) return notFoundResponse();

  try {
    let result;
    if (body.phase === "timeout_probe") {
      const probe = await deps.timeoutProbe.get();
      result = await probe.run();
    } else {
      const admission = await deps.admission.get();
      result = await runAdmissionPhase(body.phase, {
        admission,
        guestSource: () => request.headers.get(GUEST_SOURCE_HEADER),
        clock: deps.clock,
      });
    }
    return new Response(responseBody(body.nonce, body.phase, result), {
      status: 200,
      headers: NO_STORE,
    });
  } catch {
    return unavailableResponse();
  }
}
