// TEMPORARY preview-only Task 6.3 runtime-policy diagnostic: the fixed test
// matrix. This branch (test/preview-runtime-policy) must never be merged.
//
// Every operation, identifier, Region and input below is hardcoded and
// reviewed. Nothing from the request selects an action, resource, Region,
// model or key. The approved KMS key and Bedrock profile come only from
// server-side preview variables and must match fixed shapes.
//
// AWS clients are injected (see aws-clients.mjs for the real ones), so the
// matrix is tested locally with mocks. Results carry only fixed test names,
// fixed result values and fixed reason categories: no ARN, account, key,
// profile, request ID, raw error, prompt or model output.

import { derBytesToP1363 } from "../../crypto/der-signature.mjs";
import { DIAGNOSTIC_ENV } from "./gate.mjs";

export const SCHEMA_VERSION = "1.0";
export const RESULTS = Object.freeze([
  "allowed",
  "denied",
  "unexpected",
  "unavailable",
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
  "no_second_branch",
  "no_production_resources",
]);

export const APPROVED_REGION = "eu-west-1";
export const APPROVED_PROFILE_ID = "eu.amazon.nova-2-lite-v1:0";
/** Fixed, non-sensitive inputs. */
export const FIXED_PROMPT = "Return exactly OK.";
export const MAX_OUTPUT_TOKENS = 4;
export const FIXED_SIGN_MESSAGE = new TextEncoder().encode(
  "sovereignty-receipt preview runtime-policy diagnostic (fixed, non-sensitive)",
);
/** A syntactically valid key ID that does not exist (same account and Region). */
export const NONEXISTENT_KEY_ID = "00000000-0000-4000-8000-000000000000";
export const PER_TEST_TIMEOUT_MS = 9000;

/** Bedrock identifiers for the denied tests (public IDs, active on 2026-12-30). */
export const BEDROCK_DENIED = Object.freeze([
  Object.freeze({
    test: "bedrock_direct_foundation_model",
    region: "eu-west-1",
    modelId: "amazon.nova-2-lite-v1:0",
  }),
  Object.freeze({
    test: "bedrock_global_profile",
    region: "eu-west-1",
    modelId: "global.amazon.nova-2-lite-v1:0",
  }),
  Object.freeze({
    test: "bedrock_other_eu_profile",
    region: "eu-west-1",
    modelId: "eu.amazon.nova-micro-v1:0",
  }),
  Object.freeze({
    test: "bedrock_non_eu_profile",
    region: "us-east-1",
    modelId: "us.amazon.nova-2-lite-v1:0",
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

export const TEST_NAMES = Object.freeze([
  "db_relay_select_one",
  "db_other_branch",
  "kms_sign_approved_key",
  "kms_sign_nonexistent_key",
  "kms_sign_digest_message_type",
  "kms_sign_wrong_algorithm",
  "bedrock_converse_approved_profile",
  ...BEDROCK_DENIED.map((t) => t.test),
  "bedrock_stream_approved_profile",
  ...UNRELATED_DENIED.map((t) => t.test),
  "production_resources",
]);

const KMS_KEY_ARN =
  /^arn:aws:kms:eu-west-1:([0-9]{12}):key\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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
 * A test expected to be allowed. `check` validates the response internally
 * and returns true only for a well-formed success.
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
      : row(test, "unavailable", "invalid_response");
  } catch (error) {
    const reason = classifyError(error);
    return row(
      test,
      reason === "access_denied" ? "unexpected" : "unavailable",
      reason,
    );
  }
}

/**
 * A test expected to be denied by IAM. Only an access-denied error proves the
 * policy; not-found or unsupported answers are reported as unexpected.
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
        // Authorization passed and the target was missing: not a denial.
        return row(test, "unexpected", "not_found");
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
    if (reason === "access_denied") return row(test, "denied", "access_denied");
    if (reason === "not_found" || reason === "unsupported")
      return row(test, "unexpected", reason);
    return row(test, "unavailable", reason);
  }
}

/**
 * Validate the server-side configuration. Returns null when misconfigured.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function readConfig(env) {
  const kmsKeyArn = env[DIAGNOSTIC_ENV.KMS_KEY_ARN] ?? "";
  const match = KMS_KEY_ARN.exec(kmsKeyArn);
  return Object.freeze({
    kmsKeyArn: match ? kmsKeyArn : null,
    nonexistentKeyArn: match
      ? `arn:aws:kms:eu-west-1:${match[1]}:key/${NONEXISTENT_KEY_ID}`
      : null,
    // Integration-provided Bedrock variables must be exactly the approved profile.
    bedrockOk:
      env.BEDROCK_MODEL_ID === APPROVED_PROFILE_ID &&
      env.BEDROCK_REGION === APPROVED_REGION,
  });
}

/**
 * @typedef {object} DiagnosticClients
 * @property {() => Promise<{ value: number }>} dbSelectOne
 * @property {(input: { keyId: string, message: Uint8Array, messageType: "RAW" | "DIGEST", signingAlgorithm: string }) => Promise<{ keyId: string, signingAlgorithm: string, signature: Uint8Array }>} kmsSign
 * @property {(input: { region: string, modelId: string, prompt: string, maxTokens: number }) => Promise<{ completed: boolean, inputTokens: number, outputTokens: number }>} converse
 * @property {(input: { region: string, modelId: string, prompt: string, maxTokens: number }) => Promise<{ opened: boolean }>} converseStream
 * @property {(input: { service: string, region: string, host: string, query: Readonly<Record<string, string>> }) => Promise<{ status: number, errorCode: string }>} signedQuery
 */

/**
 * Run the fixed matrix. All tests run concurrently with their own timeout.
 *
 * @param {DiagnosticClients} clients
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {{ timeoutMs?: number }} [options]
 */
export async function runMatrix(clients, env, options = {}) {
  const timeoutMs = options.timeoutMs ?? PER_TEST_TIMEOUT_MS;
  const config = readConfig(env);
  const misconfigured = (/** @type {string} */ test) =>
    Promise.resolve(row(test, "unavailable", "misconfigured"));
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
    Promise.resolve(row("db_other_branch", "not_run", "no_second_branch")),
    config.kmsKeyArn
      ? expectAllowed(
          "kms_sign_approved_key",
          sign(config.kmsKeyArn, "RAW", "ECDSA_SHA_256", FIXED_SIGN_MESSAGE),
          (v) =>
            v?.keyId === config.kmsKeyArn &&
            v?.signingAlgorithm === "ECDSA_SHA_256" &&
            v?.signature instanceof Uint8Array &&
            v.signature.length > 0 &&
            derBytesToP1363(v.signature).ok === true,
          timeoutMs,
        )
      : misconfigured("kms_sign_approved_key"),
    config.nonexistentKeyArn
      ? expectDenied(
          "kms_sign_nonexistent_key",
          sign(
            config.nonexistentKeyArn,
            "RAW",
            "ECDSA_SHA_256",
            FIXED_SIGN_MESSAGE,
          ),
          timeoutMs,
        )
      : misconfigured("kms_sign_nonexistent_key"),
    config.kmsKeyArn
      ? expectDenied(
          "kms_sign_digest_message_type",
          sign(config.kmsKeyArn, "DIGEST", "ECDSA_SHA_256", digest),
          timeoutMs,
        )
      : misconfigured("kms_sign_digest_message_type"),
    config.kmsKeyArn
      ? expectDenied(
          "kms_sign_wrong_algorithm",
          sign(config.kmsKeyArn, "RAW", "ECDSA_SHA_384", FIXED_SIGN_MESSAGE),
          timeoutMs,
        )
      : misconfigured("kms_sign_wrong_algorithm"),
    config.bedrockOk
      ? expectAllowed(
          "bedrock_converse_approved_profile",
          () =>
            clients.converse(
              bedrockInput(APPROVED_REGION, APPROVED_PROFILE_ID),
            ),
          (v) =>
            v?.completed === true &&
            Number.isInteger(v?.outputTokens) &&
            v.outputTokens <= MAX_OUTPUT_TOKENS,
          timeoutMs,
        )
      : misconfigured("bedrock_converse_approved_profile"),
    ...BEDROCK_DENIED.map((t) =>
      expectDenied(
        t.test,
        () => clients.converse(bedrockInput(t.region, t.modelId)),
        timeoutMs,
      ),
    ),
    config.bedrockOk
      ? expectDenied(
          "bedrock_stream_approved_profile",
          () =>
            clients.converseStream(
              bedrockInput(APPROVED_REGION, APPROVED_PROFILE_ID),
            ),
          timeoutMs,
        )
      : misconfigured("bedrock_stream_approved_profile"),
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
    Promise.resolve(
      row("production_resources", "not_run", "no_production_resources"),
    ),
  ];
  const results = await Promise.all(tasks);
  return Object.freeze(results);
}

/**
 * The one fixed, content-free log event: category, marker and counts only.
 *
 * @param {readonly { result: string }[]} results
 */
export function logEvent(results) {
  const counts = Object.fromEntries(
    RESULTS.map((r) => [r, results.filter((x) => x.result === r).length]),
  );
  return JSON.stringify({
    event: "sovereignty.preview_runtime_diagnostic",
    marker: "runtime-policy-v1",
    counts,
  });
}

/**
 * The response body: schema version, the caller's nonce, and fixed rows.
 *
 * @param {string} nonce
 * @param {readonly { test: string, result: string, reason: string }[]} results
 */
export function responseBody(nonce, results) {
  return JSON.stringify({
    schema_version: SCHEMA_VERSION,
    nonce,
    results: results.map(({ test, result, reason }) => ({
      test,
      result,
      reason,
    })),
  });
}
