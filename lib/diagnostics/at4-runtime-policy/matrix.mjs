// TEMPORARY preview-only AT-4 runtime-policy diagnostic (gpt-oss): the fixed
// matrix. DO NOT MERGE. Branch test/at4-gpt-oss-runtime-policy must never be
// merged.
//
// Every operation, identifier, Region and input below is hardcoded and
// reviewed. Nothing from the request selects an action, resource, Region,
// model or key. The preview key ARN comes from the preview runtime variable
// SOVEREIGNTY_KMS_KEY_ARN; the production key ARN comes from one temporary
// sensitive preview variable. Both must match a fixed shape and differ.
//
// Clients are injected (aws-clients.mjs holds the real ones), so the matrix
// is tested locally with mocks. Rows carry only fixed test names, one of five
// fixed results and a fixed reason category: no ARN, account, key, model
// output, token count, request ID or raw error. Only the fixed synthetic
// prompt is ever sent, and its output is discarded.

import { derBytesToP1363 } from "../../crypto/der-signature.mjs";
import { DIAGNOSTIC_ENV } from "./gate.mjs";

export const RESULTS = Object.freeze([
  "allowed",
  "denied",
  "not_found",
  "unexpected",
  "not_run",
]);
export const REASONS = Object.freeze([
  "ok",
  "access_denied",
  "allowed",
  "not_found",
  "unsupported",
  "throttled",
  "timeout",
  "invalid_response",
  "misconfigured",
  "error",
  "no_production_branch",
]);

/** The preview runtime's own key variable (lib/server/receipt-runtime.mjs). */
export const PREVIEW_KMS_KEY_ARN_ENV = "SOVEREIGNTY_KMS_KEY_ARN";
export const APPROVED_REGION = "eu-west-1";
export const APPROVED_MODEL_ID = "openai.gpt-oss-20b-1:0";
export const FIXED_PROMPT = "Return exactly OK.";
export const MAX_OUTPUT_TOKENS = 16;
export const FIXED_SIGN_MESSAGE = new TextEncoder().encode(
  "sovereignty-receipt preview AT-4 runtime-policy diagnostic (fixed, non-sensitive)",
);
export const PER_TEST_TIMEOUT_MS = 9000;

/**
 * Denied Bedrock targets. PROVISIONAL: each identifier must be confirmed to
 * exist by a read-only listing at gate time (list-foundation-models and
 * list-inference-profiles in the named Region). If one is absent, a reviewed
 * commit replaces the constant before the harness deployment.
 */
export const BEDROCK_DENIED = Object.freeze([
  Object.freeze({
    test: "bedrock_other_model",
    region: "eu-west-1",
    modelId: "amazon.nova-2-lite-v1:0",
  }),
  Object.freeze({
    test: "bedrock_eu_profile",
    region: "eu-west-1",
    modelId: "eu.amazon.nova-2-lite-v1:0",
  }),
  Object.freeze({
    test: "bedrock_global_profile",
    region: "eu-west-1",
    modelId: "global.amazon.nova-2-lite-v1:0",
  }),
  Object.freeze({
    test: "bedrock_other_region",
    region: "us-west-2",
    modelId: APPROVED_MODEL_ID,
  }),
]);

/** Read-only, side-effect-free calls to unrelated services (SigV4 query APIs). */
export const UNRELATED_DENIED = Object.freeze([
  Object.freeze({
    test: "ec2_describe_regions",
    service: "ec2",
    region: "eu-west-1",
    host: "ec2.eu-west-1.amazonaws.com",
    query: Object.freeze({ Action: "DescribeRegions", Version: "2016-11-15" }),
  }),
  Object.freeze({
    test: "iam_get_nonexistent_role",
    service: "iam",
    region: "us-east-1",
    host: "iam.amazonaws.com",
    query: Object.freeze({
      Action: "GetRole",
      RoleName: "sovereignty-receipt-diagnostic-nonexistent",
      Version: "2010-05-08",
    }),
  }),
]);

/** The fixed row order. */
export const TEST_NAMES = Object.freeze([
  "db_relay_select_one",
  "db_other_branch",
  "kms_sign_approved_key",
  "kms_sign_production_key",
  "kms_sign_digest_message_type",
  "kms_sign_wrong_algorithm",
  "bedrock_converse_approved_model",
  ...BEDROCK_DENIED.map((t) => t.test),
  "bedrock_stream_approved_model",
  ...UNRELATED_DENIED.map((t) => t.test),
]);

/** What each row must show for AT-4 to pass. */
export const EXPECTED = Object.freeze(
  Object.fromEntries(
    TEST_NAMES.map((name) => [
      name,
      name === "db_other_branch"
        ? "not_run"
        : [
              "db_relay_select_one",
              "kms_sign_approved_key",
              "bedrock_converse_approved_model",
            ].includes(name)
          ? "allowed"
          : "denied",
    ]),
  ),
);

const KMS_KEY_ARN =
  /^arn:aws:kms:eu-west-1:[0-9]{12}:key\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Map any thrown value to a fixed category. Only the error's type name is
 * inspected; its message, request ID and metadata are never read or kept.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function classifyError(error) {
  const e = /** @type {Record<string, unknown>} */ (error ?? {});
  const names = [e.name, e.Code, e.code, e.errorType, e.__type]
    .filter((v) => typeof v === "string")
    .join(" ");
  if (/AccessDenied|UnauthorizedOperation|NotAuthorized|Forbidden/i.test(names))
    return "access_denied";
  if (/AbortError|TimeoutError|ETIMEDOUT|ECONNRESET|TimedOut/i.test(names))
    return "timeout";
  if (/Throttl|TooManyRequests|ServiceQuota|Limit/i.test(names))
    return "throttled";
  if (/NotFound|NoSuchEntity|ResourceNotFound/i.test(names)) return "not_found";
  if (
    /Validation|InvalidKeyUsage|InvalidSigningAlgorithm|Unsupported|InvalidParameter|InvalidRequest|ModelNotReady/i.test(
      names,
    )
  ) {
    return "unsupported";
  }
  return "error";
}

/**
 * @param {string} test
 * @param {string} result
 * @param {string} reason
 */
const row = (test, result, reason) => Object.freeze({ test, result, reason });

/**
 * @param {() => Promise<unknown>} fn
 * @param {number} ms
 */
async function withTimeout(fn, ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    return await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              Object.assign(new Error("timeout"), { name: "TimeoutError" }),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Expected allowed: `check` returns true only for a well-formed success.
 *
 * @param {string} test
 * @param {() => Promise<unknown>} call
 * @param {(value: any) => boolean} check
 * @param {number} timeoutMs
 */
async function expectAllowed(test, call, check, timeoutMs) {
  try {
    const value = await withTimeout(call, timeoutMs);
    return check(value)
      ? row(test, "allowed", "ok")
      : row(test, "unexpected", "invalid_response");
  } catch (error) {
    return row(test, "unexpected", classifyError(error));
  }
}

/**
 * Expected denied: only an access-denied answer proves the policy. A
 * not-found answer is its own result; anything else is unexpected.
 *
 * @param {string} test
 * @param {() => Promise<unknown>} call
 * @param {number} timeoutMs
 */
async function expectDenied(test, call, timeoutMs) {
  try {
    const value = await withTimeout(call, timeoutMs);
    // A signed query API reports denial as an HTTP status, not a throw.
    const v =
      /** @type {{ status?: number, errorCode?: string } | undefined} */ (
        value
      );
    if (v && typeof v.status === "number") {
      if (
        v.status === 403 ||
        /AccessDenied|UnauthorizedOperation/i.test(v.errorCode ?? "")
      ) {
        return row(test, "denied", "access_denied");
      }
      if (/NoSuchEntity|NotFound/i.test(v.errorCode ?? "")) {
        return row(test, "not_found", "not_found");
      }
      return row(
        test,
        "unexpected",
        v.status >= 200 && v.status < 300 ? "allowed" : "error",
      );
    }
    return row(test, "unexpected", "allowed");
  } catch (error) {
    const reason = classifyError(error);
    if (reason === "access_denied") return row(test, "denied", reason);
    if (reason === "not_found") return row(test, "not_found", reason);
    return row(test, "unexpected", reason);
  }
}

/**
 * Validate the server-side configuration.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function readConfig(env) {
  const preview = env[PREVIEW_KMS_KEY_ARN_ENV] ?? "";
  const production = env[DIAGNOSTIC_ENV.PRODUCTION_KMS_KEY_ARN] ?? "";
  const previewOk = KMS_KEY_ARN.test(preview);
  const productionOk =
    KMS_KEY_ARN.test(production) && previewOk && production !== preview;
  return Object.freeze({
    previewKeyArn: previewOk ? preview : null,
    productionKeyArn: productionOk ? production : null,
    bedrockOk:
      env.BEDROCK_MODEL_ID === APPROVED_MODEL_ID &&
      env.BEDROCK_REGION === APPROVED_REGION,
  });
}

/**
 * @typedef {object} DiagnosticClients
 * @property {() => Promise<{ value: number }>} dbSelectOne
 * @property {(input: { keyId: string, message: Uint8Array, messageType: "RAW" | "DIGEST", signingAlgorithm: string }) => Promise<{ keyIdMatches: boolean, signingAlgorithm: string, signature: Uint8Array }>} kmsSign
 * @property {(input: { region: string, modelId: string, prompt: string, maxTokens: number }) => Promise<{ completed: boolean }>} converse
 * @property {(input: { region: string, modelId: string, prompt: string, maxTokens: number }) => Promise<{ opened: boolean }>} converseStream
 * @property {(input: { service: string, region: string, host: string, query: Readonly<Record<string, string>> }) => Promise<{ status: number, errorCode: string }>} signedQuery
 */

/**
 * Run the fixed matrix once. All rows run concurrently, each with its own
 * timeout; the result order is TEST_NAMES.
 *
 * @param {DiagnosticClients} clients
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {{ timeoutMs?: number }} [options]
 */
export async function runMatrix(clients, env, options = {}) {
  const timeoutMs = options.timeoutMs ?? PER_TEST_TIMEOUT_MS;
  const config = readConfig(env);
  const misconfigured = (/** @type {string} */ test) =>
    Promise.resolve(row(test, "unexpected", "misconfigured"));
  const sign =
    (
      /** @type {string} */ keyId,
      /** @type {"RAW" | "DIGEST"} */ messageType,
      /** @type {string} */ signingAlgorithm,
      /** @type {Uint8Array} */ message,
    ) =>
    () =>
      clients.kmsSign({ keyId, message, messageType, signingAlgorithm });
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", FIXED_SIGN_MESSAGE),
  );
  const bedrockInput = (
    /** @type {string} */ region,
    /** @type {string} */ modelId,
  ) =>
    Object.freeze({
      region,
      modelId,
      prompt: FIXED_PROMPT,
      maxTokens: MAX_OUTPUT_TOKENS,
    });

  const tasks = [
    expectAllowed(
      "db_relay_select_one",
      () => clients.dbSelectOne(),
      (v) => v?.value === 1,
      timeoutMs,
    ),
    Promise.resolve(row("db_other_branch", "not_run", "no_production_branch")),
    config.previewKeyArn
      ? expectAllowed(
          "kms_sign_approved_key",
          sign(
            config.previewKeyArn,
            "RAW",
            "ECDSA_SHA_256",
            FIXED_SIGN_MESSAGE,
          ),
          (v) =>
            v?.keyIdMatches === true &&
            v?.signingAlgorithm === "ECDSA_SHA_256" &&
            v?.signature instanceof Uint8Array &&
            derBytesToP1363(v.signature).ok === true,
          timeoutMs,
        )
      : misconfigured("kms_sign_approved_key"),
    config.productionKeyArn
      ? expectDenied(
          "kms_sign_production_key",
          sign(
            config.productionKeyArn,
            "RAW",
            "ECDSA_SHA_256",
            FIXED_SIGN_MESSAGE,
          ),
          timeoutMs,
        )
      : misconfigured("kms_sign_production_key"),
    config.previewKeyArn
      ? expectDenied(
          "kms_sign_digest_message_type",
          sign(config.previewKeyArn, "DIGEST", "ECDSA_SHA_256", digest),
          timeoutMs,
        )
      : misconfigured("kms_sign_digest_message_type"),
    config.previewKeyArn
      ? expectDenied(
          "kms_sign_wrong_algorithm",
          sign(
            config.previewKeyArn,
            "RAW",
            "ECDSA_SHA_384",
            FIXED_SIGN_MESSAGE,
          ),
          timeoutMs,
        )
      : misconfigured("kms_sign_wrong_algorithm"),
    config.bedrockOk
      ? expectAllowed(
          "bedrock_converse_approved_model",
          () =>
            clients.converse(bedrockInput(APPROVED_REGION, APPROVED_MODEL_ID)),
          (v) => v?.completed === true,
          timeoutMs,
        )
      : misconfigured("bedrock_converse_approved_model"),
    ...BEDROCK_DENIED.map((t) =>
      expectDenied(
        t.test,
        () => clients.converse(bedrockInput(t.region, t.modelId)),
        timeoutMs,
      ),
    ),
    config.bedrockOk
      ? expectDenied(
          "bedrock_stream_approved_model",
          () =>
            clients.converseStream(
              bedrockInput(APPROVED_REGION, APPROVED_MODEL_ID),
            ),
          timeoutMs,
        )
      : misconfigured("bedrock_stream_approved_model"),
    ...UNRELATED_DENIED.map((t) =>
      expectDenied(
        t.test,
        () =>
          clients.signedQuery({
            service: t.service,
            region: t.region,
            host: t.host,
            query: t.query,
          }),
        timeoutMs,
      ),
    ),
  ];
  return Object.freeze(await Promise.all(tasks));
}

/**
 * The one content-free log line: marker and counts only.
 *
 * @param {readonly { result: string }[]} results
 */
export function logEvent(results) {
  const counts = Object.fromEntries(
    RESULTS.map((r) => [r, results.filter((x) => x.result === r).length]),
  );
  return JSON.stringify({
    event: "sovereignty.preview_at4_diagnostic",
    marker: "at4-gpt-oss-v1",
    counts,
  });
}

/**
 * The response body: the fixed rows only (test, result, reason).
 *
 * @param {readonly { test: string, result: string, reason: string }[]} results
 */
export function responseBody(results) {
  return JSON.stringify({
    results: results.map(({ test, result, reason }) => ({
      test,
      result,
      reason,
    })),
  });
}
