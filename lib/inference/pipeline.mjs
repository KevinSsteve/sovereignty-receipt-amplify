// Fail-closed pre-invocation request and policy pipeline (Task 7.1).
// Server-only and pure apart from the injected adapters: no environment
// access, no logging, no network, no AWS SDK, no database connector.
//
// Stage order (no later stage runs when an earlier one fails):
//   1. HTTP method and content type
//   2. bounded raw-body read
//   3. strict request parsing (Task 5.1 parseInferenceRequest)
//   4. policy-override classification
//   5. authoritative Auth classification
//   6. server policy and integration configuration validation
//   7. guest client-address presence boundary (guests only)
//   8. mandatory usage admission
//   9. inference adapter call (only after "admitted")
//
// Three entry points share these stages:
//   - runPreInvocationPipeline(request, deps): guest-capable, no readiness
//     check (Task 7.1). No session cookie means guest.
//   - runAuthenticatedPreInvocationPipeline(request, deps, readiness): the
//     authenticated-only entry point (Task 8.2). No session cookie is refused
//     at stage 5 with 401 INVALID_SESSION, so the guest source, admission and
//     inference are never reached.
//   - runReceiptPreInvocationPipeline(request, deps, readiness): the one
//     entry point of /api/infer since Task 10.1. Guest-capable: no session
//     cookie means guest; a present session that does not verify stays 401
//     and is never downgraded. It runs the readiness check for both actors.
// The two readiness entry points run one narrow receipt-readiness check
// (stage 6a) after stage 6. It receives nothing and answers ready or not
// ready. Its result is awaited; only an exact `true` (returned or resolved)
// passes. Anything else, including a throw or a rejection, is 503
// SERVICE_UNAVAILABLE before the guest source, admission and inference.
//
// Responses carry only a fixed error code. Prompt, answer, user ID, headers,
// addresses, provider detail and exceptions never leave this module.

import {
  discardBody,
  isJsonContentType,
  readBoundedBody,
} from "../http/bounded-body.mjs";
import {
  REQUEST_ERRORS,
  parseInferenceRequest,
} from "../schema/inference-request.mjs";
import { isApprovedIntegrationConfig, isApprovedPolicy } from "./policy.mjs";

/** The only header ever used as the guest client-address source. */
export const GUEST_SOURCE_HEADER = "CloudFront-Viewer-Address";

const MAX_GUEST_SOURCE_LENGTH = 64;

export const ADMISSION_RESULTS = Object.freeze({
  ADMITTED: "admitted",
  RATE_LIMITED: "rate_limited",
  UNAVAILABLE: "unavailable",
  INVALID_GUEST_SOURCE: "invalid_guest_source",
});

/** Fixed failure catalog: HTTP status and public error code. */
export const PIPELINE_FAILURES = Object.freeze({
  METHOD_NOT_ALLOWED: Object.freeze({
    status: 405,
    error: "METHOD_NOT_ALLOWED",
  }),
  INVALID_REQUEST: Object.freeze({ status: 400, error: "INVALID_REQUEST" }),
  POLICY_DENIED: Object.freeze({ status: 403, error: "POLICY_DENIED" }),
  INVALID_SESSION: Object.freeze({ status: 401, error: "INVALID_SESSION" }),
  POLICY_UNAVAILABLE: Object.freeze({
    status: 503,
    error: "POLICY_UNAVAILABLE",
  }),
  GUEST_SOURCE_UNAVAILABLE: Object.freeze({
    status: 503,
    error: "GUEST_SOURCE_UNAVAILABLE",
  }),
  RATE_LIMITED: Object.freeze({ status: 429, error: "RATE_LIMITED" }),
  ADMISSION_UNAVAILABLE: Object.freeze({
    status: 503,
    error: "ADMISSION_UNAVAILABLE",
  }),
  INFERENCE_FAILED: Object.freeze({ status: 503, error: "INFERENCE_FAILED" }),
  SERVICE_UNAVAILABLE: Object.freeze({
    status: 503,
    error: "SERVICE_UNAVAILABLE",
  }),
});

/**
 * @typedef {{
 *   method: string,
 *   contentType: string | null,
 *   body: ReadableStream<Uint8Array> | null,
 *   readGuestSource: () => string | null,
 * }} PreInvocationRequest
 *
 * @typedef {{ actorType: "authenticated", scope: "deployment_day" }
 *   | { actorType: "guest", cloudFrontViewerAddress: string }} AdmissionRequest
 *
 * @typedef {{
 *   modelId: string,
 *   sourceRegion: string,
 *   prompt: string,
 *   maxOutputTokens: number,
 *   stream: false,
 * }} InferenceInput
 *
 * @typedef {{
 *   auth: {
 *     hasSessionCookie(): boolean | Promise<boolean>,
 *     lookupVerifiedUser(): Promise<{ userId: string } | null>,
 *   },
 *   policy: unknown,
 *   readIntegrationConfig(): unknown,
 *   admission: { admit(request: AdmissionRequest): Promise<unknown> },
 *   inference: { invoke(input: InferenceInput): Promise<unknown> },
 * }} PreInvocationDeps
 */

/**
 * Fixed internal inference failure categories (Task 7.3). Never public: the
 * client always receives 503 INFERENCE_FAILED.
 */
export const INFERENCE_FAILURE_CATEGORIES = Object.freeze([
  "access_denied",
  "throttled",
  "timeout",
  "service_unavailable",
  "invalid_response",
  "invalid_input",
  "misconfigured",
  "error",
]);

/** @param {{ status: number, error: string }} entry */
function fail(entry) {
  return Object.freeze({ ok: false, status: entry.status, error: entry.error });
}

/** @param {unknown} value */
function isInferenceSuccess(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    /** @type {{ ok?: unknown }} */ (value).ok === true &&
    typeof (/** @type {{ value?: unknown }} */ (value).value) === "object" &&
    /** @type {{ value?: unknown }} */ (value).value !== null
  );
}

/**
 * INFERENCE_FAILED, carrying the adapter's category only when it is one of
 * the fixed values. Anything else carries no category.
 *
 * @param {unknown} value
 */
function failInference(value) {
  const entry = PIPELINE_FAILURES.INFERENCE_FAILED;
  const category =
    typeof value === "object" && value !== null
      ? /** @type {{ category?: unknown }} */ (value).category
      : undefined;
  if (
    typeof category === "string" &&
    INFERENCE_FAILURE_CATEGORIES.includes(category)
  ) {
    return Object.freeze({
      ok: false,
      status: entry.status,
      error: entry.error,
      category,
    });
  }
  return fail(entry);
}

/**
 * Structural check only. It does not parse or normalize the address (that is
 * Task 7.2). One value, bounded length, address/port characters only, and a
 * port separator. A comma means a repeated header or a list and is refused.
 *
 * @param {unknown} value
 */
export function isStructurallyValidGuestSource(value) {
  return (
    typeof value === "string" &&
    value.length >= 3 &&
    value.length <= MAX_GUEST_SOURCE_LENGTH &&
    /^[0-9A-Fa-f.:[\]]+$/.test(value) &&
    value.includes(":")
  );
}

/**
 * The one receipt-readiness check (stage 6a, readiness entry points only).
 * It is called with no arguments, and its result is awaited: only `true` or
 * a promise resolving to exactly `true` means ready. A throw, a rejection,
 * any other value or a malformed readiness object means not ready.
 *
 * @param {unknown} readiness
 */
async function isReceiptRuntimeReady(readiness) {
  try {
    if (typeof readiness !== "object" || readiness === null) {
      return false;
    }
    const ready = await /** @type {{ isReady(): unknown }} */ (
      readiness
    ).isReady();
    return ready === true;
  } catch {
    return false;
  }
}

/** Stage options for the guest-capable entry point without readiness. */
const GUEST_CAPABLE = Object.freeze({
  allowGuest: true,
  checkReadiness: false,
  readiness: null,
});

/**
 * @param {PreInvocationRequest} request
 * @param {PreInvocationDeps} deps
 * @param {{ allowGuest: boolean, checkReadiness: boolean, readiness: unknown }} mode
 */
async function run(request, deps, mode) {
  // 1. Method and content type. The body is discarded unread on refusal.
  if (request.method !== "POST") {
    await discardBody(request.body);
    return fail(PIPELINE_FAILURES.METHOD_NOT_ALLOWED);
  }
  if (!isJsonContentType(request.contentType)) {
    await discardBody(request.body);
    return fail(PIPELINE_FAILURES.INVALID_REQUEST);
  }

  // 2. Bounded raw-body read.
  const body = await readBoundedBody(request.body);
  if (!body.ok) {
    return fail(PIPELINE_FAILURES.INVALID_REQUEST);
  }

  // 3–4. Strict parsing, then policy-override classification.
  const parsed = parseInferenceRequest(body.bytes);
  if (!parsed.ok) {
    return fail(
      parsed.error === REQUEST_ERRORS.POLICY_DENIED
        ? PIPELINE_FAILURES.POLICY_DENIED
        : PIPELINE_FAILURES.INVALID_REQUEST,
    );
  }
  const prompt = parsed.value.prompt;

  // 5. Authoritative Auth. No session cookie means guest. A present session
  //    that does not resolve to a verified user is refused, never downgraded.
  //    The authenticated-only entry point refuses a missing cookie here.
  let hasSession;
  try {
    // Fail closed: anything other than exactly `false` is a present session,
    // which must then verify.
    hasSession = (await deps.auth.hasSessionCookie()) !== false;
  } catch {
    return fail(PIPELINE_FAILURES.INVALID_SESSION);
  }
  /** @type {Readonly<{ type: "authenticated", userId: string } | { type: "guest" }>} */
  let actor;
  if (hasSession) {
    let user;
    try {
      user = await deps.auth.lookupVerifiedUser();
    } catch {
      user = null;
    }
    if (!user || typeof user.userId !== "string" || user.userId.length === 0) {
      return fail(PIPELINE_FAILURES.INVALID_SESSION);
    }
    actor = Object.freeze({ type: "authenticated", userId: user.userId });
  } else if (mode.allowGuest === true) {
    actor = Object.freeze({ type: "guest" });
  } else {
    return fail(PIPELINE_FAILURES.INVALID_SESSION);
  }

  // 6. Server policy and integration configuration. No fallback.
  const policy = deps.policy;
  if (!isApprovedPolicy(policy)) {
    return fail(PIPELINE_FAILURES.POLICY_UNAVAILABLE);
  }
  const approved =
    /** @type {typeof import("./policy.mjs").INFERENCE_POLICY} */ (policy);
  let config;
  try {
    config = deps.readIntegrationConfig();
  } catch {
    return fail(PIPELINE_FAILURES.POLICY_UNAVAILABLE);
  }
  if (!isApprovedIntegrationConfig(config, approved)) {
    return fail(PIPELINE_FAILURES.POLICY_UNAVAILABLE);
  }

  // 6a. Receipt readiness (both readiness entry points, for every actor),
  //     before the guest source, any admission row or Bedrock call.
  if (
    mode.checkReadiness !== false &&
    !(await isReceiptRuntimeReady(mode.readiness))
  ) {
    return fail(PIPELINE_FAILURES.SERVICE_UNAVAILABLE);
  }

  // 7. Guest client-address presence boundary. Only GUEST_SOURCE_HEADER.
  /** @type {AdmissionRequest} */
  let admissionRequest;
  if (actor.type === "guest") {
    let source;
    try {
      source = request.readGuestSource();
    } catch {
      return fail(PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE);
    }
    if (!isStructurallyValidGuestSource(source)) {
      return fail(PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE);
    }
    admissionRequest = Object.freeze({
      actorType: "guest",
      cloudFrontViewerAddress: /** @type {string} */ (source),
    });
  } else {
    admissionRequest = Object.freeze({
      actorType: "authenticated",
      scope: "deployment_day",
    });
  }

  // 8. Mandatory usage admission. Anything but "admitted" stops here.
  let admission;
  try {
    admission = await deps.admission.admit(admissionRequest);
  } catch {
    return fail(PIPELINE_FAILURES.ADMISSION_UNAVAILABLE);
  }
  if (admission === ADMISSION_RESULTS.RATE_LIMITED) {
    return fail(PIPELINE_FAILURES.RATE_LIMITED);
  }
  if (admission === ADMISSION_RESULTS.INVALID_GUEST_SOURCE) {
    return fail(PIPELINE_FAILURES.GUEST_SOURCE_UNAVAILABLE);
  }
  if (admission !== ADMISSION_RESULTS.ADMITTED) {
    return fail(PIPELINE_FAILURES.ADMISSION_UNAVAILABLE);
  }

  // 9. Inference, with server-owned values only.
  /** @type {InferenceInput} */
  const input = Object.freeze({
    modelId: approved.modelId,
    sourceRegion: approved.sourceRegion,
    prompt,
    maxOutputTokens: approved.maxOutputTokens,
    stream: false,
  });
  let invoked;
  try {
    invoked = await deps.inference.invoke(input);
  } catch {
    return fail(PIPELINE_FAILURES.INFERENCE_FAILED);
  }
  // Typed inference contract (Task 7.3): only { ok: true, value } succeeds.
  // A typed failure keeps only its fixed internal category, for logging.
  if (!isInferenceSuccess(invoked)) {
    return failInference(invoked);
  }
  const result = /** @type {{ value: unknown }} */ (invoked).value;

  // Internal outcome for the next stage (Task 8 signing and persistence).
  // It is never serialized to a client: no public success response exists
  // before a signed receipt and required persistence succeed. The prompt is
  // the exact parser-validated string, carried in server memory only so the
  // receipt's content binding covers it (Task 8.2); it is never logged and
  // never appears in a failure outcome.
  return Object.freeze({ ok: true, actor, prompt, result });
}

/**
 * Run the pipeline. Never throws: any unexpected error becomes a fixed 503.
 *
 * @param {PreInvocationRequest} request
 * @param {PreInvocationDeps} deps
 */
export async function runPreInvocationPipeline(request, deps) {
  try {
    return await run(request, deps, GUEST_CAPABLE);
  } catch {
    return fail(PIPELINE_FAILURES.SERVICE_UNAVAILABLE);
  }
}

/**
 * The authenticated-only entry point (Task 8.2). Same stages
 * as runPreInvocationPipeline, except that a missing session cookie is 401
 * INVALID_SESSION and stage 6a checks receipt readiness. Never throws.
 *
 * @param {PreInvocationRequest} request
 * @param {PreInvocationDeps} deps
 * @param {{ isReady(): boolean | Promise<boolean> }} readiness receives no arguments
 */
export async function runAuthenticatedPreInvocationPipeline(
  request,
  deps,
  readiness,
) {
  try {
    return await run(
      request,
      deps,
      Object.freeze({ allowGuest: false, checkReadiness: true, readiness }),
    );
  } catch {
    return fail(PIPELINE_FAILURES.SERVICE_UNAVAILABLE);
  }
}

/**
 * The guest-capable receipt entry point of /api/infer (Task 10.1). Same
 * stages as runPreInvocationPipeline, plus the stage 6a receipt-readiness
 * check for both actors before the guest source, admission and inference.
 * A present session that does not verify stays 401 INVALID_SESSION. Never
 * throws.
 *
 * @param {PreInvocationRequest} request
 * @param {PreInvocationDeps} deps
 * @param {{ isReady(): boolean | Promise<boolean> }} readiness receives no arguments
 */
export async function runReceiptPreInvocationPipeline(
  request,
  deps,
  readiness,
) {
  try {
    return await run(
      request,
      deps,
      Object.freeze({ allowGuest: true, checkReadiness: true, readiness }),
    );
  } catch {
    return fail(PIPELINE_FAILURES.SERVICE_UNAVAILABLE);
  }
}

const FIXED_HEADERS = Object.freeze({
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
});

/**
 * Build the fixed public response for a failure outcome. Unknown input maps
 * to the generic 503. The body is exactly `{"error":"<CODE>"}`.
 *
 * @param {unknown} outcome
 */
export function failureResponse(outcome) {
  const known = Object.values(PIPELINE_FAILURES).find(
    (entry) =>
      typeof outcome === "object" &&
      outcome !== null &&
      /** @type {{ error?: unknown }} */ (outcome).error === entry.error &&
      /** @type {{ status?: unknown }} */ (outcome).status === entry.status,
  );
  const entry = known ?? PIPELINE_FAILURES.SERVICE_UNAVAILABLE;
  /** @type {Record<string, string>} */
  const headers = { ...FIXED_HEADERS };
  if (entry === PIPELINE_FAILURES.METHOD_NOT_ALLOWED) {
    headers.Allow = "POST";
  }
  return new Response(JSON.stringify({ error: entry.error }), {
    status: entry.status,
    headers,
  });
}
