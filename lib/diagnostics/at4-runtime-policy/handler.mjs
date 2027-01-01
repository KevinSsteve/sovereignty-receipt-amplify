// TEMPORARY preview-only AT-4 runtime-policy diagnostic (gpt-oss): request
// handler. DO NOT MERGE. Branch test/at4-gpt-oss-runtime-policy must never
// be merged.
//
// Order: pre-body gate -> bounded body and strict { nonce } -> post-body
// expiry recheck (clock read again) -> per-instance one-run budget -> dynamic
// load of the AWS clients -> the fixed matrix, once -> one content-free log
// line -> the fixed rows.
//
// Every refusal is the same generic no-store 404, and a refused request
// never loads the AWS clients. A request refused before the body never
// touches it. Any failure after the gate is the one fixed no-store 503. The
// thrown value is never inspected, logged or returned. Nothing is retried.
//
// One-run boundary: at most one accepted matrix run per server instance.
// Separate instances are not coordinated; "one matrix run" for the whole
// deployment is an operational control in the gate plan.

import {
  evaluateBody,
  evaluatePreBodyGate,
  isExpiryCurrentlyValid,
} from "./gate.mjs";
import { logEvent, responseBody, runMatrix } from "./matrix.mjs";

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

/**
 * @typedef {object} HandlerDeps
 * @property {Readonly<Record<string, string | undefined>>} env
 * @property {() => number} clock server clock, epoch milliseconds
 * @property {() => Promise<import("./matrix.mjs").DiagnosticClients>} loadClients
 * @property {(line: string) => void} log
 * @property {{ used: boolean }} budget per-instance module state
 * @property {typeof runMatrix} [runMatrix] test seam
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
    now: deps.clock(),
  });
  if (!pre.ok) return notFoundResponse();

  /** @type {{ ok: boolean }} */
  let body;
  try {
    body = await evaluateBody(request.body);
  } catch {
    return notFoundResponse();
  }
  if (!body.ok) return notFoundResponse();
  // A request that started before expiry and finished after it is refused.
  if (!isExpiryCurrentlyValid(deps.env, deps.clock())) {
    return notFoundResponse();
  }
  if (deps.budget.used) return notFoundResponse();
  deps.budget.used = true;

  try {
    const clients = await deps.loadClients();
    const results = await (deps.runMatrix ?? runMatrix)(clients, deps.env);
    deps.log(logEvent(results));
    return new Response(responseBody(results), {
      status: 200,
      headers: HEADERS,
    });
  } catch {
    return unavailableResponse();
  }
}
