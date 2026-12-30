// TEMPORARY preview-only Task 7.2 usage-admission diagnostic: fixed phases.
// DO NOT MERGE. Branch test/preview-usage-admission must never be merged.
//
// Every phase is fixed server-side. No count, key, address, SQL, window,
// limit or actor ID comes from the client. Admission requests are built here
// from fixed literals plus the request's own CloudFront-Viewer-Address, and
// go only to the permanent admission adapter. Results are reduced to counts
// and a latency summary; nothing else leaves this module.

export const SCHEMA_VERSION = "sovereignty.preview_admission_diagnostic.v1";
/**
 * Concurrent guest admissions in `guest_burst`: a fixed 10, at most 10
 * simultaneous relay connections. More than 5 is needed to show the sixth
 * request refused; a clean actor-hour window gives 5 admitted, 5 refused.
 */
export const GUEST_BURST_SIZE = 10;
/** Sequential authenticated admissions in `authenticated_batch`. */
export const AUTHENTICATED_BATCH_SIZE = 20;

const RESULT_NAMES = Object.freeze([
  "admitted",
  "rate_limited",
  "unavailable",
  "invalid_guest_source",
]);

const AUTHENTICATED = Object.freeze({
  actorType: "authenticated",
  scope: "deployment_day",
});

/** @param {string | null} source */
function guestRequest(source) {
  return Object.freeze({
    actorType: "guest",
    cloudFrontViewerAddress: source ?? "",
  });
}

/** @param {unknown} value */
function bucket(value) {
  return typeof value === "string" && RESULT_NAMES.includes(value)
    ? value
    : "unavailable";
}

/** @param {number[]} values */
function latency(values, wall) {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return Object.freeze({
    calls: sorted.length,
    min_ms: sorted.length ? Math.round(sorted[0]) : 0,
    p50_ms: sorted.length ? Math.round(pick(0.5)) : 0,
    max_ms: sorted.length ? Math.round(sorted[sorted.length - 1]) : 0,
    wall_ms: Math.round(wall),
  });
}

/**
 * @param {{ admit(request: unknown): Promise<unknown> }} admission
 * @param {unknown} request
 * @param {() => number} clock
 */
async function timedAdmit(admission, request, clock) {
  const start = clock();
  let result;
  try {
    result = bucket(await admission.admit(request));
  } catch {
    result = "unavailable";
  }
  return { result, ms: clock() - start };
}

/**
 * @param {{ result: string, ms: number }[]} calls
 * @param {number} wall
 * @param {string} status
 */
function summary(calls, wall, status) {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries(RESULT_NAMES.map((name) => [name, 0]));
  for (const call of calls) {
    counts[call.result] += 1;
  }
  return Object.freeze({
    status,
    counts: Object.freeze(counts),
    latency: latency(
      calls.map((call) => call.ms),
      wall,
    ),
  });
}

/**
 * Run one admission phase.
 *
 * @param {string} phase allow-listed by the gate
 * @param {{
 *   admission: { admit(request: unknown): Promise<unknown> },
 *   guestSource: () => string | null,
 *   clock: () => number,
 * }} context
 */
export async function runAdmissionPhase(
  phase,
  { admission, guestSource, clock },
) {
  const start = clock();
  if (phase === "guest_burst") {
    const request = guestRequest(guestSource());
    const calls = await Promise.all(
      Array.from({ length: GUEST_BURST_SIZE }, () =>
        timedAdmit(admission, request, clock),
      ),
    );
    return summary(calls, clock() - start, "completed");
  }
  if (phase === "guest_once" || phase === "guest_at_daily_limit") {
    const call = await timedAdmit(
      admission,
      guestRequest(guestSource()),
      clock,
    );
    return summary([call], clock() - start, "completed");
  }
  if (phase === "authenticated_once") {
    const call = await timedAdmit(admission, AUTHENTICATED, clock);
    return summary([call], clock() - start, "completed");
  }
  if (phase === "authenticated_batch") {
    const calls = [];
    let status = "completed";
    for (let index = 0; index < AUTHENTICATED_BATCH_SIZE; index += 1) {
      const call = await timedAdmit(admission, AUTHENTICATED, clock);
      calls.push(call);
      if (call.result !== "admitted") {
        status = "stopped";
        break;
      }
    }
    return summary(calls, clock() - start, status);
  }
  throw new TypeError("not an admission phase");
}

/**
 * Build the only response body. Fixed keys; the nonce and phase are already
 * validated by the gate.
 *
 * @param {string} nonce
 * @param {string} phase
 * @param {{ status: string, counts: Record<string, number>, latency: Record<string, number>, connection_closed?: boolean }} result
 */
export function responseBody(nonce, phase, result) {
  /** @type {Record<string, unknown>} */
  const body = {
    schema_version: SCHEMA_VERSION,
    nonce,
    phase,
    status: result.status,
    counts: {
      admitted: result.counts.admitted,
      rate_limited: result.counts.rate_limited,
      unavailable: result.counts.unavailable,
      invalid_guest_source: result.counts.invalid_guest_source,
    },
    latency: {
      calls: result.latency.calls,
      min_ms: result.latency.min_ms,
      p50_ms: result.latency.p50_ms,
      max_ms: result.latency.max_ms,
      wall_ms: result.latency.wall_ms,
    },
  };
  if (typeof result.connection_closed === "boolean") {
    body.connection_closed = result.connection_closed;
  }
  return JSON.stringify(body);
}
