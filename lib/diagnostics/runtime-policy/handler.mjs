// TEMPORARY preview-only Task 6.3 runtime-policy diagnostic: request handler.
// This branch (test/preview-runtime-policy) must never be merged.
//
// Order: pre-body gate (headers and server state only) -> bounded body read
// and strict nonce check -> load AWS clients -> fixed matrix -> one log event
// -> sanitized response. Every refusal is the same generic no-store 404, and
// a refused request never touches `request.body` or loads AWS clients. Any
// unexpected failure after the gate is the one fixed no-store 503.
//
// The route injects the client loader (a dynamic import) and the logger, so
// this module is tested locally without AWS and without logging.

import {
  evaluateBody,
  evaluatePreBodyGate,
  readBoundedBytes,
} from "./gate.mjs";
import { logEvent, responseBody, runMatrix } from "./matrix.mjs";

const NO_STORE = Object.freeze({
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
});

/** The one generic refusal. */
export function notFoundResponse() {
  return new Response('{"error":"not_found"}', {
    status: 404,
    headers: NO_STORE,
  });
}

/** The fixed body of the one post-gate failure response. */
export const UNAVAILABLE_BODY = '{"error":"diagnostic_unavailable"}';

/**
 * The one fixed response for an unexpected failure after both gate phases
 * passed (client import or initialization, a matrix programming error, the
 * logger, response building). It carries nothing about the failure.
 */
export function unavailableResponse() {
  return new Response(UNAVAILABLE_BODY, { status: 503, headers: NO_STORE });
}

/**
 * @typedef {object} HandlerDeps
 * @property {Readonly<Record<string, string | undefined>>} env
 * @property {number} now server clock, epoch milliseconds
 * @property {() => Promise<import("./matrix.mjs").DiagnosticClients>} loadClients
 * @property {(line: string) => void} log
 * @property {typeof runMatrix} [runMatrix] test seam; defaults to the real matrix
 * @property {typeof responseBody} [responseBody] test seam; defaults to the real builder
 */

/**
 * @param {{ method: string, headers: { get(name: string): string | null }, body: ReadableStream<Uint8Array> | null }} request
 * @param {HandlerDeps} deps
 * @returns {Promise<Response>}
 */
export async function handleDiagnosticRequest(request, deps) {
  const pre = evaluatePreBodyGate({
    method: request.method,
    env: deps.env,
    header: (name) => request.headers.get(name),
    now: deps.now,
  });
  if (!pre.ok) return notFoundResponse();

  /** @type {Uint8Array | null} */
  let bytes;
  try {
    bytes = await readBoundedBytes(request.body);
  } catch {
    return notFoundResponse();
  }
  const body = evaluateBody(bytes);
  if (!body.ok) return notFoundResponse();

  // One sanitized boundary around everything after the gate. Expected
  // service denials are already fixed matrix rows; this catches only
  // unexpected harness failures. The thrown value is never inspected,
  // logged, serialized or rethrown, and no partial result is returned.
  try {
    // AWS clients are loaded only after both gate phases pass.
    const clients = await deps.loadClients();
    const results = await (deps.runMatrix ?? runMatrix)(clients, deps.env);
    // The one content-free event, only after a complete result set.
    deps.log(logEvent(results));
    const text = (deps.responseBody ?? responseBody)(body.nonce, results);
    return new Response(text, { status: 200, headers: NO_STORE });
  } catch {
    return unavailableResponse();
  }
}
