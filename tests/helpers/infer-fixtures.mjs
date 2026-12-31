// Shared synthetic fixtures for the Task 8.2 /api/infer tests. Mocks only:
// no real ARN, account, request ID, database endpoint or content, and no
// network.

import { ADMISSION_RESULTS } from "../../lib/inference/pipeline.mjs";
import { INFERENCE_POLICY } from "../../lib/inference/policy.mjs";
import { OWNER, PROMPT, inferenceResult } from "./receipt-fixtures.mjs";

export const GUEST_ADDRESS = "198.51.100.10:46532";
export const ERROR_CANARY = "RAW-ERROR-CANARY";
export const COOKIE_CANARY = "COOKIE-CANARY-value";
/** A synthetic, deployable-shaped application version (not a real commit). */
export const RUNTIME_APP_VERSION = "0123456789abcdef0123456789abcdef01234567";

export const APPROVED_ENV = Object.freeze({
  BEDROCK_MODEL_ID: INFERENCE_POLICY.modelId,
  BEDROCK_REGION: INFERENCE_POLICY.sourceRegion,
});

const encoder = new TextEncoder();

/** A pull-based byte stream recording pulls and cancellation. */
export function byteStream(bytes) {
  const state = { bytesPulled: 0, cancelled: false };
  let offset = 0;
  const stream = new ReadableStream(
    {
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const chunk = bytes.slice(offset, offset + 1024);
        offset += chunk.length;
        state.bytesPulled += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

/** The narrow PreInvocationRequest view, with guest-source read counting. */
export function viewRequest({
  method = "POST",
  contentType = "application/json",
  body = JSON.stringify({ prompt: PROMPT }),
  guestSource = GUEST_ADDRESS,
} = {}) {
  const calls = { guestSourceReads: 0 };
  const { stream, state } = byteStream(encoder.encode(body));
  const request = Object.freeze({
    method,
    contentType,
    body: stream,
    readGuestSource: () => {
      calls.guestSourceReads += 1;
      return guestSource;
    },
  });
  return { request, calls, streamState: state };
}

/** A web Request for the handler, with only synthetic headers. */
export function webRequest({
  method = "POST",
  body = JSON.stringify({ prompt: PROMPT }),
  headers = {},
  url = "https://example.invalid/api/infer",
} = {}) {
  const init = {
    method,
    headers: { "content-type": "application/json", ...headers },
  };
  if (method !== "GET" && method !== "HEAD" && body !== null) {
    init.body = body;
  }
  return new Request(url, init);
}

/**
 * Pre-invocation dependencies with exact call recording.
 * session: "none" | "verified" | "invalid" | "throws" | "cookie-throws"
 * inference: "ok" | "throws" | { ok: false, category } | any raw value
 */
export function fakeDeps({
  session = "verified",
  policy = INFERENCE_POLICY,
  env = APPROVED_ENV,
  admission = ADMISSION_RESULTS.ADMITTED,
  inference = "ok",
  result = inferenceResult(),
  userId = OWNER,
} = {}) {
  const calls = {
    hasSessionCookie: [],
    lookup: [],
    configRead: [],
    admit: [],
    invoke: [],
    order: [],
  };
  const deps = Object.freeze({
    auth: Object.freeze({
      async hasSessionCookie(...args) {
        calls.hasSessionCookie.push(args);
        calls.order.push("hasSessionCookie");
        if (session === "cookie-throws") throw new Error(ERROR_CANARY);
        return session !== "none";
      },
      async lookupVerifiedUser(...args) {
        calls.lookup.push(args);
        calls.order.push("lookup");
        if (session === "verified") return { userId };
        if (session === "throws") throw new Error(ERROR_CANARY);
        return null;
      },
    }),
    policy,
    readIntegrationConfig(...args) {
      calls.configRead.push(args);
      calls.order.push("config");
      return Object.freeze({
        modelId: env.BEDROCK_MODEL_ID,
        region: env.BEDROCK_REGION,
      });
    },
    admission: Object.freeze({
      async admit(request) {
        calls.admit.push(request);
        calls.order.push("admit");
        if (admission === "throws") throw new Error(ERROR_CANARY);
        return admission;
      },
    }),
    inference: Object.freeze({
      async invoke(input) {
        calls.invoke.push(input);
        calls.order.push("invoke");
        if (inference === "throws") throw new Error(ERROR_CANARY);
        if (inference === "ok") return { ok: true, value: result };
        return inference;
      },
    }),
  });
  return { deps, calls };
}

/** A readiness check recording every call and its arguments. */
export function fakeReadiness(answer = true, order = null) {
  const calls = [];
  return {
    calls,
    readiness: Object.freeze({
      isReady(...args) {
        calls.push(args);
        order?.push("readiness");
        if (answer === "throws") throw new Error(ERROR_CANARY);
        return typeof answer === "function" ? answer() : answer;
      },
    }),
  };
}

/** No network: every fetch is recorded and refused. */
export function blockNetwork() {
  const state = { fetchCalls: 0 };
  globalThis.fetch = async () => {
    state.fetchCalls += 1;
    throw new Error("network disabled in tests");
  };
  return state;
}

/** Records every console call so tests can prove nothing else is printed. */
export function captureConsole() {
  const calls = [];
  for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
    console[method] = (...args) => calls.push([method, args]);
  }
  return calls;
}
