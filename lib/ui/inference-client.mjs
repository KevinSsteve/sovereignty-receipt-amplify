// Browser-safe helpers for the public inference page `/` (Task 10.2,
// design section 4.1). Pure: no DOM, no storage, no network, no
// environment, no server module. The page component owns the single fetch.
//
// The prompt and the answer exist only in component state. This module never
// puts them in a URL, query string, cookie, localStorage, sessionStorage or
// analytics call; it only builds the JSON request body and reads the JSON
// response body.

/** The route the page calls: same origin, POST, JSON body only. */
export const INFER_ENDPOINT = "/api/infer";

/** The response header carrying the application request ID. */
export const APPLICATION_ID_HEADER = "X-Application-Request-Id";

/** The 4,000 UTF-8 byte prompt limit (requirements 4.1, design 4.2). */
export const MAX_PROMPT_BYTES = 4000;

/** The usage limits stated to users (Task 7.2; migration constants). */
export const USAGE_LIMITS = Object.freeze({
  guestPerHour: 5,
  deploymentPerDay: 100,
});

const encoder = new TextEncoder();

/**
 * The UTF-8 byte length of `text`, as the server counts it. A lone surrogate
 * encodes as U+FFFD (3 bytes) here; the server refuses such a prompt, so
 * `isSubmittablePrompt` refuses it too.
 *
 * @param {string} text
 */
export function utf8ByteLength(text) {
  return encoder.encode(text).length;
}

/**
 * True when the prompt can be sent: non-empty, well-formed Unicode, and at
 * most MAX_PROMPT_BYTES of UTF-8.
 *
 * @param {unknown} prompt
 */
export function isSubmittablePrompt(prompt) {
  return (
    typeof prompt === "string" &&
    prompt.length > 0 &&
    prompt.isWellFormed() &&
    utf8ByteLength(prompt) <= MAX_PROMPT_BYTES
  );
}

/**
 * The one request the page sends: POST to the same-origin route with a JSON
 * body of exactly { prompt }. No query string, no custom header carrying
 * content, no credentials beyond the same-origin session cookie, no cache.
 *
 * @param {string} prompt
 */
export function buildInferRequest(prompt) {
  return Object.freeze({
    url: INFER_ENDPOINT,
    init: Object.freeze({
      method: "POST",
      headers: Object.freeze({ "Content-Type": "application/json" }),
      body: JSON.stringify({ prompt }),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    }),
  });
}

/**
 * One fixed message per stable error code of POST /api/infer, plus two
 * client-side codes for a network failure and an unreadable response. No
 * raw error text is ever shown.
 */
export const ERROR_MESSAGES = Object.freeze({
  METHOD_NOT_ALLOWED: "The request could not be sent. Reload the page.",
  INVALID_REQUEST:
    "The prompt could not be accepted. Check that it is not empty and is at most 4,000 bytes.",
  POLICY_DENIED:
    "The request asked to change the model, Region or policy. The application does not allow that.",
  INVALID_SESSION:
    "Your session is no longer valid. Sign in again, or sign out to continue as a guest.",
  POLICY_UNAVAILABLE:
    "The inference policy is not available right now. No prompt was sent to the model.",
  GUEST_SOURCE_UNAVAILABLE:
    "Guest access is not available for this connection. Sign in to continue.",
  RATE_LIMITED:
    "The usage limit is reached. Guests may send 5 prompts per hour, and the service accepts 100 prompts per UTC day in total. Try again later.",
  ADMISSION_UNAVAILABLE:
    "The usage check is not available right now. No prompt was sent to the model. Try again later.",
  INFERENCE_FAILED:
    "The model did not return an answer. No receipt was created. Try again later.",
  SERVICE_UNAVAILABLE:
    "The service is not available right now. Try again later.",
  NO_RECEIPT:
    "The answer could not be signed, so it is not shown. No receipt was created.",
  RECEIPT_PERSISTENCE_FAILED:
    "The receipt could not be stored, so the answer is not shown. Try again.",
  NETWORK_ERROR:
    "The service could not be reached. Check your connection and try again.",
  UNEXPECTED_RESPONSE:
    "The service returned a response this page cannot read. Try again later.",
});

const REQUEST_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** @param {unknown} value */
const isPlainObject = (value) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

/**
 * A fixed error view: the message for a known code, otherwise the
 * UNEXPECTED_RESPONSE message. The request ID is shown only when it has the
 * exact application request ID shape.
 *
 * @param {unknown} code
 * @param {unknown} requestId
 */
export function errorView(code, requestId = null) {
  const known =
    typeof code === "string" && Object.hasOwn(ERROR_MESSAGES, code)
      ? /** @type {keyof typeof ERROR_MESSAGES} */ (code)
      : "UNEXPECTED_RESPONSE";
  return Object.freeze({
    kind: "error",
    code: known,
    message: ERROR_MESSAGES[known],
    requestId:
      typeof requestId === "string" && REQUEST_ID.test(requestId)
        ? requestId
        : null,
  });
}

/**
 * Read the route's JSON response into a success or a fixed error view.
 * Success requires HTTP 200 and exactly { answer, receipt, persisted } with
 * a string answer, a receipt object and a boolean persisted. Anything else
 * is an error view; the server's error body only selects a fixed message.
 *
 * @param {number} status
 * @param {unknown} body the parsed JSON body, or undefined when unreadable
 * @param {string | null} [headerRequestId] X-Application-Request-Id
 */
export function readInferResponse(status, body, headerRequestId = null) {
  if (status === 200) {
    if (
      isPlainObject(body) &&
      Object.keys(/** @type {object} */ (body))
        .sort()
        .join(",") === "answer,persisted,receipt"
    ) {
      const record = /** @type {Record<string, unknown>} */ (body);
      if (
        typeof record.answer === "string" &&
        isPlainObject(record.receipt) &&
        typeof record.persisted === "boolean"
      ) {
        return Object.freeze({
          kind: "success",
          answer: record.answer,
          receipt: record.receipt,
          persisted: record.persisted,
        });
      }
    }
    return errorView("UNEXPECTED_RESPONSE", headerRequestId);
  }
  const record = isPlainObject(body)
    ? /** @type {Record<string, unknown>} */ (body)
    : {};
  return errorView(record.error, record.request_id ?? headerRequestId);
}

/**
 * The receipt summary rows shown on success, read defensively from the
 * envelope. Missing values show as "unavailable"; nothing is computed.
 *
 * @param {unknown} receipt
 */
export function receiptSummary(receipt) {
  /** @param {unknown} value @param {string} key */
  const field = (value, key) =>
    isPlainObject(value)
      ? /** @type {Record<string, unknown>} */ (value)[key]
      : undefined;
  /** @param {unknown} value */
  const text = (value) =>
    typeof value === "string" && value.length > 0 ? value : "unavailable";
  const payload = field(receipt, "payload");
  const sequence = field(payload, "sequence");
  const chainScope = field(payload, "chain_scope");
  return Object.freeze([
    Object.freeze(["Schema", text(field(payload, "schema_version"))]),
    Object.freeze([
      "Declared policy",
      text(field(field(payload, "policy"), "id")),
    ]),
    Object.freeze([
      "Declared model",
      text(field(field(payload, "inference"), "model_id")),
    ]),
    Object.freeze([
      "Declared Region",
      text(field(field(payload, "inference"), "source_region")),
    ]),
    Object.freeze([
      "Sequence",
      chainScope === "none"
        ? "not stored"
        : Number.isSafeInteger(sequence)
          ? String(sequence)
          : "unavailable",
    ]),
    Object.freeze(["Receipt hash", text(field(receipt, "receipt_hash"))]),
    Object.freeze([
      "Key ID",
      text(field(field(receipt, "signature"), "key_id")),
    ]),
  ]);
}

/**
 * The downloadable receipt file: the envelope as JSON, and a file name from
 * the receipt ID only when it is a plain UUID.
 *
 * @param {unknown} receipt
 */
export function receiptDownload(receipt) {
  const payload = isPlainObject(receipt)
    ? /** @type {Record<string, unknown>} */ (receipt).payload
    : undefined;
  const id = isPlainObject(payload)
    ? /** @type {Record<string, unknown>} */ (payload).receipt_id
    : undefined;
  const safeId =
    typeof id === "string" && /^[0-9a-f-]{36}$/.test(id) ? id : "receipt";
  return Object.freeze({
    fileName: `sovereignty-receipt-${safeId}.json`,
    mimeType: "application/json",
    text: `${JSON.stringify(receipt, null, 2)}\n`,
  });
}

/** How long a downloaded receipt's object URL stays valid (Safari on iOS). */
export const DOWNLOAD_URL_LIFETIME_MS = 60_000;

/**
 * The session state the page shows, from the same inputs /signin uses: a
 * backend is configured, the authoritative lookup verified a user, and the
 * number of documented session cookies in the request. A cookie that no
 * longer verifies means the session ended: the route answers 401 for it, so
 * the page must not present it as guest mode. Booleans only.
 *
 * @param {{ configured: boolean, authenticated: boolean, sessionCookieCount: number }} input
 */
export function sessionViewFrom({
  configured,
  authenticated,
  sessionCookieCount,
}) {
  const signedIn = configured === true && authenticated === true;
  return Object.freeze({
    signedIn,
    sessionEnded:
      configured === true &&
      !signedIn &&
      Number.isSafeInteger(sessionCookieCount) &&
      sessionCookieCount > 0,
  });
}

/** The page state before any request. */
export const INITIAL_PAGE_STATE = Object.freeze({
  pending: false,
  success: null,
  failure: null,
});

/**
 * The page state machine. A guest receipt is never stored, so the last
 * success (answer, receipt and the prompt that was sent) stays until a new
 * success replaces it: a submission and a failure never clear it, and a
 * failure is shown next to it.
 *
 * @param {{ pending: boolean, success: object | null, failure: object | null }} state
 * @param {{ type: "submit" } | { type: "success", view: object, prompt: string } | { type: "failure", view: object }} event
 */
export function nextPageState(state, event) {
  switch (event?.type) {
    case "submit":
      return Object.freeze({
        pending: true,
        success: state.success,
        failure: null,
      });
    case "success":
      return Object.freeze({
        pending: false,
        success: Object.freeze({ ...event.view, prompt: event.prompt }),
        failure: null,
      });
    case "failure":
      return Object.freeze({
        pending: false,
        success: state.success,
        failure: event.view,
      });
    default:
      return state;
  }
}
