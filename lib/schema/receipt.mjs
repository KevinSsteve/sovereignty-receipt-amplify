// Strict receipt payload and envelope schemas (design.md 6.1, 6.4).
// Pure: no I/O, no logging, no environment access.
//
// Versions (Task 7.M M4):
//   - 1.0: historical receipts and vectors only (Nova `eu.*` profile,
//     policy `eu-only-v1`). Its validators are unchanged.
//   - 2.0: every new receipt. Direct In-Region model `openai.gpt-oss-20b-1:0`
//     in `eu-west-1`, `profile_id: null`, policy `eu-in-region-v1`.
// The version-dispatching validators accept exactly these two versions.
//
// Not implemented here (Tasks 5.2, 5.3): canonicalization, hashing,
// receipt_hash comparison, DER parsing and signature verification.
//
// Defensive isolation: validators read each property once through its data
// descriptor (accessors are refused, never invoked) and return a NEW deeply
// frozen object built only from validated primitives. Later mutation of the
// caller's input cannot change the returned value.

import {
  decodeStrictBase64Url,
  isBase64Url32,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
  isPrintableAscii,
  isRfc3339UtcMillis,
  isUuidV4,
  readExactObject,
} from "./primitives.mjs";
import { isProviderRequestId } from "../inference/provider-request-id.mjs";
import { STRICT_JSON_ERRORS, parseStrictJson } from "./strict-json.mjs";

export const RECEIPT_ERRORS = Object.freeze({
  MALFORMED_JSON: "MALFORMED_JSON",
  DUPLICATE_KEY: "DUPLICATE_KEY",
  INVALID_UNICODE: "INVALID_UNICODE",
  RECEIPT_TOO_LARGE: "RECEIPT_TOO_LARGE",
  INVALID_RECEIPT: "INVALID_RECEIPT",
});

export const RECEIPT_LIMITS = Object.freeze({
  maxBytes: 32 * 1024,
  maxDepth: 8,
  maxKeys: 64,
  maxKeyScalars: 128,
  // The only numbers in v1 are integers (sequence, token counts).
  integersOnly: true,
});

const PARSER_TO_RECEIPT = Object.freeze({
  [STRICT_JSON_ERRORS.MALFORMED]: RECEIPT_ERRORS.MALFORMED_JSON,
  [STRICT_JSON_ERRORS.DUPLICATE_KEY]: RECEIPT_ERRORS.DUPLICATE_KEY,
  [STRICT_JSON_ERRORS.INVALID_UNICODE]: RECEIPT_ERRORS.INVALID_UNICODE,
  [STRICT_JSON_ERRORS.TOO_LARGE]: RECEIPT_ERRORS.RECEIPT_TOO_LARGE,
  [STRICT_JSON_ERRORS.LIMIT_EXCEEDED]: RECEIPT_ERRORS.INVALID_RECEIPT,
  [STRICT_JSON_ERRORS.NUMBER_NOT_ALLOWED]: RECEIPT_ERRORS.INVALID_RECEIPT,
});

const PAYLOAD_KEYS = Object.freeze([
  "schema_version",
  "receipt_id",
  "issued_at",
  "chain_scope",
  "sequence",
  "previous_receipt_hash",
  "application",
  "inference",
  "policy",
  "usage",
  "content_binding",
  "signing",
]);
const APPLICATION_KEYS = Object.freeze(["name", "version", "region"]);
const INFERENCE_KEYS = Object.freeze([
  "provider",
  "profile_id",
  "model_id",
  "requested_geography",
  "provider_request_id",
]);
const POLICY_KEYS = Object.freeze(["id", "decision"]);
const USAGE_KEYS = Object.freeze(["input_tokens", "output_tokens"]);
const CONTENT_BINDING_KEYS = Object.freeze([
  "algorithm",
  "text_encoding",
  "salt",
  "input_hash",
  "output_hash",
]);
const SIGNING_KEYS = Object.freeze(["algorithm", "key_id"]);
const INFERENCE_KEYS_V2 = Object.freeze([
  "provider",
  "routing_mode",
  "source_region",
  "profile_id",
  "model_id",
  "requested_geography",
  "provider_request_id",
]);

/** Fixed values of receipt schema 2.0. */
export const RECEIPT_V2 = Object.freeze({
  schemaVersion: "2.0",
  provider: "amazon-bedrock",
  routingMode: "in-region",
  sourceRegion: "eu-west-1",
  modelId: "openai.gpt-oss-20b-1:0",
  requestedGeography: "EU",
  policyId: "eu-in-region-v1",
});
const ENVELOPE_KEYS = Object.freeze(["payload", "receipt_hash", "signature"]);
const SIGNATURE_KEYS = Object.freeze([
  "algorithm",
  "encoding",
  "value",
  "key_id",
]);

const SIGNATURE_VALUE_BOUNDS = Object.freeze({
  maxEncodedLength: 128,
  minBytes: 1,
  maxBytes: 80,
});

class Invalid {}

function check(condition) {
  if (!condition) {
    throw new Invalid();
  }
}

function exact(value, keys) {
  const record = readExactObject(value, keys);
  check(record !== null);
  return /** @type {Record<string, unknown>} */ (record);
}

/** @param {Record<string, unknown>} input */
function buildPayload(input) {
  const top = exact(input, PAYLOAD_KEYS);

  check(top.schema_version === "1.0");
  check(isUuidV4(top.receipt_id));
  check(isRfc3339UtcMillis(top.issued_at));

  check(top.chain_scope === "user" || top.chain_scope === "none");
  if (top.chain_scope === "none") {
    check(top.sequence === null);
    check(top.previous_receipt_hash === null);
  } else {
    check(isPositiveSafeInteger(top.sequence));
    if (top.sequence === 1) {
      check(top.previous_receipt_hash === null);
    } else {
      check(isBase64Url32(top.previous_receipt_hash));
    }
  }

  const application = exact(top.application, APPLICATION_KEYS);
  check(application.name === "Sovereignty Receipt");
  check(
    typeof application.version === "string" &&
      /^[0-9a-f]{40}$/.test(application.version),
  );
  check(application.region === "eu-west-1");

  const inference = exact(top.inference, INFERENCE_KEYS);
  check(inference.provider === "amazon-bedrock");
  check(
    isPrintableAscii(inference.profile_id, 4, 256) &&
      /** @type {string} */ (inference.profile_id).startsWith("eu."),
  );
  check(isPrintableAscii(inference.model_id, 1, 256));
  check(inference.requested_geography === "EU");
  check(isPrintableAscii(inference.provider_request_id, 1, 512));

  const policy = exact(top.policy, POLICY_KEYS);
  check(policy.id === "eu-only-v1");
  check(policy.decision === "allow");

  const usage = exact(top.usage, USAGE_KEYS);
  check(isNonNegativeSafeInteger(usage.input_tokens));
  check(isNonNegativeSafeInteger(usage.output_tokens));

  const binding = exact(top.content_binding, CONTENT_BINDING_KEYS);
  check(binding.algorithm === "SHA-256");
  check(binding.text_encoding === "UTF-8");
  check(isBase64Url32(binding.salt));
  check(isBase64Url32(binding.input_hash));
  check(isBase64Url32(binding.output_hash));

  const signing = exact(top.signing, SIGNING_KEYS);
  check(signing.algorithm === "ECDSA_SHA_256");
  check(isBase64Url32(signing.key_id));

  return Object.freeze({
    schema_version: "1.0",
    receipt_id: /** @type {string} */ (top.receipt_id),
    issued_at: /** @type {string} */ (top.issued_at),
    chain_scope: /** @type {"user" | "none"} */ (top.chain_scope),
    sequence: /** @type {number | null} */ (top.sequence),
    previous_receipt_hash: /** @type {string | null} */ (
      top.previous_receipt_hash
    ),
    application: Object.freeze({
      name: "Sovereignty Receipt",
      version: /** @type {string} */ (application.version),
      region: "eu-west-1",
    }),
    inference: Object.freeze({
      provider: "amazon-bedrock",
      profile_id: /** @type {string} */ (inference.profile_id),
      model_id: /** @type {string} */ (inference.model_id),
      requested_geography: "EU",
      provider_request_id: /** @type {string} */ (
        inference.provider_request_id
      ),
    }),
    policy: Object.freeze({ id: "eu-only-v1", decision: "allow" }),
    usage: Object.freeze({
      input_tokens: /** @type {number} */ (usage.input_tokens),
      output_tokens: /** @type {number} */ (usage.output_tokens),
    }),
    content_binding: Object.freeze({
      algorithm: "SHA-256",
      text_encoding: "UTF-8",
      salt: /** @type {string} */ (binding.salt),
      input_hash: /** @type {string} */ (binding.input_hash),
      output_hash: /** @type {string} */ (binding.output_hash),
    }),
    signing: Object.freeze({
      algorithm: "ECDSA_SHA_256",
      key_id: /** @type {string} */ (signing.key_id),
    }),
  });
}

/**
 * Fields shared by every version, built exactly as v1 builds them.
 *
 * @param {Record<string, unknown>} top
 */
function buildShared(top) {
  check(isUuidV4(top.receipt_id));
  check(isRfc3339UtcMillis(top.issued_at));

  check(top.chain_scope === "user" || top.chain_scope === "none");
  if (top.chain_scope === "none") {
    check(top.sequence === null);
    check(top.previous_receipt_hash === null);
  } else {
    check(isPositiveSafeInteger(top.sequence));
    if (top.sequence === 1) {
      check(top.previous_receipt_hash === null);
    } else {
      check(isBase64Url32(top.previous_receipt_hash));
    }
  }

  const application = exact(top.application, APPLICATION_KEYS);
  check(application.name === "Sovereignty Receipt");
  check(
    typeof application.version === "string" &&
      /^[0-9a-f]{40}$/.test(application.version),
  );
  check(application.region === "eu-west-1");

  const usage = exact(top.usage, USAGE_KEYS);
  check(isNonNegativeSafeInteger(usage.input_tokens));
  check(isNonNegativeSafeInteger(usage.output_tokens));

  const binding = exact(top.content_binding, CONTENT_BINDING_KEYS);
  check(binding.algorithm === "SHA-256");
  check(binding.text_encoding === "UTF-8");
  check(isBase64Url32(binding.salt));
  check(isBase64Url32(binding.input_hash));
  check(isBase64Url32(binding.output_hash));

  const signing = exact(top.signing, SIGNING_KEYS);
  check(signing.algorithm === "ECDSA_SHA_256");
  check(isBase64Url32(signing.key_id));

  return { application, usage, binding, signing };
}

/** @param {Record<string, unknown>} input */
function buildPayloadV2(input) {
  const top = exact(input, PAYLOAD_KEYS);
  check(top.schema_version === RECEIPT_V2.schemaVersion);
  const { application, usage, binding, signing } = buildShared(top);

  const inference = exact(top.inference, INFERENCE_KEYS_V2);
  check(inference.provider === RECEIPT_V2.provider);
  check(inference.routing_mode === RECEIPT_V2.routingMode);
  check(inference.source_region === RECEIPT_V2.sourceRegion);
  check(inference.profile_id === null);
  check(inference.model_id === RECEIPT_V2.modelId);
  check(inference.requested_geography === RECEIPT_V2.requestedGeography);
  check(isProviderRequestId(inference.provider_request_id));

  const policy = exact(top.policy, POLICY_KEYS);
  check(policy.id === RECEIPT_V2.policyId);
  check(policy.decision === "allow");

  return Object.freeze({
    schema_version: "2.0",
    receipt_id: /** @type {string} */ (top.receipt_id),
    issued_at: /** @type {string} */ (top.issued_at),
    chain_scope: /** @type {"user" | "none"} */ (top.chain_scope),
    sequence: /** @type {number | null} */ (top.sequence),
    previous_receipt_hash: /** @type {string | null} */ (
      top.previous_receipt_hash
    ),
    application: Object.freeze({
      name: "Sovereignty Receipt",
      version: /** @type {string} */ (application.version),
      region: "eu-west-1",
    }),
    inference: Object.freeze({
      provider: "amazon-bedrock",
      routing_mode: "in-region",
      source_region: "eu-west-1",
      profile_id: null,
      model_id: "openai.gpt-oss-20b-1:0",
      requested_geography: "EU",
      provider_request_id: /** @type {string} */ (
        inference.provider_request_id
      ),
    }),
    policy: Object.freeze({ id: "eu-in-region-v1", decision: "allow" }),
    usage: Object.freeze({
      input_tokens: /** @type {number} */ (usage.input_tokens),
      output_tokens: /** @type {number} */ (usage.output_tokens),
    }),
    content_binding: Object.freeze({
      algorithm: "SHA-256",
      text_encoding: "UTF-8",
      salt: /** @type {string} */ (binding.salt),
      input_hash: /** @type {string} */ (binding.input_hash),
      output_hash: /** @type {string} */ (binding.output_hash),
    }),
    signing: Object.freeze({
      algorithm: "ECDSA_SHA_256",
      key_id: /** @type {string} */ (signing.key_id),
    }),
  });
}

/**
 * Select the payload builder by `schema_version`, read through its data
 * descriptor. Only "1.0" and "2.0" exist.
 *
 * @param {Record<string, unknown>} input
 */
function buildPayloadAnyVersion(input) {
  const top = exact(input, PAYLOAD_KEYS);
  if (top.schema_version === "1.0") return buildPayload(input);
  if (top.schema_version === "2.0") return buildPayloadV2(input);
  throw new Invalid();
}

function buildEnvelope(input, payloadBuilder = buildPayload) {
  const top = exact(input, ENVELOPE_KEYS);
  const payload = payloadBuilder(
    /** @type {Record<string, unknown>} */ (top.payload),
  );
  check(isBase64Url32(top.receipt_hash));
  const signature = exact(top.signature, SIGNATURE_KEYS);
  check(signature.algorithm === "ECDSA_SHA_256");
  check(signature.encoding === "DER");
  check(
    decodeStrictBase64Url(signature.value, SIGNATURE_VALUE_BOUNDS) !== null,
  );
  check(isBase64Url32(signature.key_id));
  check(signature.key_id === payload.signing.key_id);
  return Object.freeze({
    payload,
    receipt_hash: /** @type {string} */ (top.receipt_hash),
    signature: Object.freeze({
      algorithm: "ECDSA_SHA_256",
      encoding: "DER",
      value: /** @type {string} */ (signature.value),
      key_id: /** @type {string} */ (signature.key_id),
    }),
  });
}

function run(builder, value) {
  try {
    return Object.freeze({ ok: true, value: builder(value) });
  } catch {
    return Object.freeze({ ok: false, error: RECEIPT_ERRORS.INVALID_RECEIPT });
  }
}

function parseThen(builder, raw) {
  const parsed = parseStrictJson(raw, RECEIPT_LIMITS);
  if (!parsed.ok) {
    return Object.freeze({
      ok: false,
      error: PARSER_TO_RECEIPT[parsed.error] ?? RECEIPT_ERRORS.MALFORMED_JSON,
    });
  }
  return run(builder, parsed.value);
}

/** Validate an in-memory payload object (for example one built by server code). */
export function validateReceiptPayloadV1(value) {
  return run(buildPayload, value);
}

/** Validate an in-memory envelope object. */
export function validateReceiptEnvelopeV1(value) {
  return run(buildEnvelope, value);
}

/** Parse raw JSON (string or UTF-8 bytes) as a payload v1. */
export function parseReceiptPayloadV1(raw) {
  return parseThen(buildPayload, raw);
}

/** Parse raw JSON (string or UTF-8 bytes) as an envelope v1. */
export function parseReceiptEnvelopeV1(raw) {
  return parseThen(buildEnvelope, raw);
}

const buildEnvelopeV2 = (value) => buildEnvelope(value, buildPayloadV2);
const buildEnvelopeAnyVersion = (value) =>
  buildEnvelope(value, buildPayloadAnyVersion);

/** Validate an in-memory payload of schema 2.0 only. */
export function validateReceiptPayloadV2(value) {
  return run(buildPayloadV2, value);
}

/** Validate an in-memory envelope of schema 2.0 only. */
export function validateReceiptEnvelopeV2(value) {
  return run(buildEnvelopeV2, value);
}

/** Parse raw JSON (string or UTF-8 bytes) as a payload of schema 2.0 only. */
export function parseReceiptPayloadV2(raw) {
  return parseThen(buildPayloadV2, raw);
}

/** Parse raw JSON (string or UTF-8 bytes) as an envelope of schema 2.0 only. */
export function parseReceiptEnvelopeV2(raw) {
  return parseThen(buildEnvelopeV2, raw);
}

/** Validate an in-memory payload of schema 1.0 or 2.0, by `schema_version`. */
export function validateReceiptPayload(value) {
  return run(buildPayloadAnyVersion, value);
}

/** Validate an in-memory envelope of schema 1.0 or 2.0, by `schema_version`. */
export function validateReceiptEnvelope(value) {
  return run(buildEnvelopeAnyVersion, value);
}

/**
 * Parse raw JSON (string or UTF-8 bytes) as a payload of schema 1.0 or 2.0,
 * by `schema_version`. Same strict parser and limits as every other raw
 * entry point; any other version is refused.
 */
export function parseReceiptPayload(raw) {
  return parseThen(buildPayloadAnyVersion, raw);
}

/** Parse raw JSON as an envelope of schema 1.0 or 2.0, by `schema_version`. */
export function parseReceiptEnvelope(raw) {
  return parseThen(buildEnvelopeAnyVersion, raw);
}
