// The one allowlisted structured logger (Task 7.3). Server-only.
//
// Only the fields in LOG_FIELDS can ever appear, each with a strict value
// check. The input object is never enumerated: only allowlisted names are
// read, through their property descriptors, so getters are never invoked
// and unknown fields are never seen. A field that fails its check is
// omitted. One JSON line goes to an injected sink; the default sink is
// console.info with the already-sanitized line. Logging never throws.

import {
  INFERENCE_FAILURE_CATEGORIES,
  PIPELINE_FAILURES,
} from "../inference/pipeline.mjs";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The receipt failure codes are the design's stable public errors (Task 8.2,
// design section 4.2). They are listed literally so the logger never imports
// the receipt modules; a test keeps them equal to RECEIPT_FAILURES.
const RECEIPT_RESULT_CODES = Object.freeze([
  "NO_RECEIPT",
  "RECEIPT_PERSISTENCE_FAILED",
]);
const RESULT_CODES = Object.freeze([
  "OK",
  ...Object.values(PIPELINE_FAILURES).map((entry) => entry.error),
  ...RECEIPT_RESULT_CODES,
]);
// Task 11.1 adds the health route and its one failure event.
const ROUTES = Object.freeze(["/api/infer", "/api/health"]);
const EVENTS = Object.freeze(["inference.request", "health.check"]);
const POLICY_IDS = Object.freeze(["eu-in-region-v1"]);
// Task 8.2 adds the three coarse dependency names used by /api/infer:
// bedrock (inference), kms (signing) and database (admission, receipts).
const DEPENDENCY_CATEGORIES = Object.freeze([
  ...INFERENCE_FAILURE_CATEGORIES,
  "admission_unavailable",
  "bedrock",
  "kms",
  "database",
]);
const MAX_DURATION_MS = 10 * 60 * 1000;
const MAX_TOKENS = 1_000_000;

/** @param {readonly string[]} allowed */
const oneOf = (allowed) => (/** @type {unknown} */ value) =>
  typeof value === "string" && allowed.includes(value);
const boundedInt =
  (/** @type {number} */ max) => (/** @type {unknown} */ value) =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= max;
const uuid = (/** @type {unknown} */ value) =>
  typeof value === "string" && UUID_V4.test(value);

/** The complete allowlist, in output order. Nothing else is ever logged. */
export const LOG_FIELDS = Object.freeze({
  event: oneOf(EVENTS),
  requestId: uuid,
  route: oneOf(ROUTES),
  result: oneOf(RESULT_CODES),
  durationMs: boundedInt(MAX_DURATION_MS),
  inputTokens: boundedInt(MAX_TOKENS),
  outputTokens: boundedInt(MAX_TOKENS),
  policyId: oneOf(POLICY_IDS),
  receiptId: uuid,
  dependency: oneOf(DEPENDENCY_CATEGORIES),
});

/** @param {string} line */
function defaultSink(line) {
  console.info(line);
}

/**
 * Build the one sanitized log line, or null when nothing is loggable.
 *
 * @param {unknown} fields
 * @param {Date} now
 */
export function formatLogLine(fields, now) {
  if (typeof fields !== "object" || fields === null) {
    return null;
  }
  /** @type {Record<string, unknown>} */
  const line = { timestamp: now.toISOString() };
  for (const [name, check] of Object.entries(LOG_FIELDS)) {
    let descriptor;
    try {
      descriptor = Object.getOwnPropertyDescriptor(fields, name);
    } catch {
      return null;
    }
    if (descriptor && "value" in descriptor && check(descriptor.value)) {
      line[name] = descriptor.value;
    }
  }
  return JSON.stringify(line);
}

/**
 * @param {{ sink?: (line: string) => void, clock?: () => Date }} [options]
 */
export function createLogger({
  sink = defaultSink,
  clock = () => new Date(),
} = {}) {
  return Object.freeze({
    /** @param {unknown} fields @returns {boolean} whether a line was written */
    log(fields) {
      try {
        const now = clock();
        if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
          return false;
        }
        const line = formatLogLine(fields, now);
        if (line === null) {
          return false;
        }
        sink(line);
        return true;
      } catch {
        return false;
      }
    },
  });
}
