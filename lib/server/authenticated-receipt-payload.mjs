// Authenticated receipt payload v1 builder (Task 8.2). Server-only.
//
//   validateReceiptSource({ actor, prompt, result })
//     -> { ownerId, prompt, result } | null
//   buildAuthenticatedReceiptPayload({ actor, prompt, result,
//     applicationVersion, sequence, previousReceiptHash, keyId }, seams?)
//     -> { ok: true, value: { payload, ownerId, prompt, answer } }
//      | { ok: false, category: "invalid_input" }
//
// Every input is server-owned: the actor comes from the authoritative
// verified session (pipeline stage 5), the prompt is the parser-validated
// string, and the inference result is the Bedrock adapter's typed value.
// Nothing here reads a request, a header, the environment or a clock other
// than the injected one. Nothing here logs.
//
// Each call generates a fresh receipt ID, issued_at and content-binding salt.
// The prompt, answer and owner ID are returned only on success, for the next
// internal stage (signing, then persistence); a failure carries only a fixed
// category.

import { createContentBinding } from "../crypto/content-binding.mjs";
import { isProviderRequestId } from "../inference/provider-request-id.mjs";
import {
  isBase64Url32,
  isBoundedUtf8String,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
  isRfc3339UtcMillis,
  isUuidV4,
} from "../schema/primitives.mjs";
import { validateReceiptPayloadV2 } from "../schema/receipt.mjs";

/** Fixed, server-owned payload values (receipt schema 2.0, Task 7.M M4). */
export const RECEIPT_PAYLOAD_CONSTANTS = Object.freeze({
  schemaVersion: "2.0",
  applicationName: "Sovereignty Receipt",
  applicationRegion: "eu-west-1",
  provider: "amazon-bedrock",
  routingMode: "in-region",
  sourceRegion: "eu-west-1",
  profileId: null,
  modelId: "openai.gpt-oss-20b-1:0",
  requestedGeography: "EU",
  policyId: "eu-in-region-v1",
  policyDecision: "allow",
  signingAlgorithm: "ECDSA_SHA_256",
  chainScope: "user",
});

export const RECEIPT_SOURCE_LIMITS = Object.freeze({
  maxOwnerIdBytes: 512,
  minPromptBytes: 1,
  maxPromptBytes: 4000,
  // The adapter already requires a non-empty text answer for this model;
  // the receipt layer refuses an empty one too (Task 7.M M4).
  minAnswerBytes: 1,
  maxAnswerBytes: 16 * 1024,
  maxOutputTokens: 512,
});

const ACCEPTED_STOP_REASONS = Object.freeze(["end_turn", "max_tokens"]);
const APPLICATION_VERSION = /^[0-9a-f]{40}$/;

const SOURCE_KEYS = Object.freeze(["actor", "prompt", "result"]);
const BUILD_KEYS = Object.freeze([
  "actor",
  "applicationVersion",
  "keyId",
  "previousReceiptHash",
  "prompt",
  "result",
  "sequence",
]);
const ACTOR_KEYS = Object.freeze(["type", "userId"]);
const RESULT_KEYS = Object.freeze([
  "answer",
  "inputTokens",
  "outputTokens",
  "providerRequestId",
  "stopReason",
]);

const INVALID = Object.freeze({ ok: false, category: "invalid_input" });

/**
 * Own enumerable data-property values of a plain object for exactly `keys`
 * (string keys only), or null. Getters are never run; any reflection
 * failure, including a hostile or revoked Proxy, returns null.
 *
 * @param {unknown} target
 * @param {readonly string[]} keys sorted
 * @returns {Record<string, unknown> | null}
 */
export function exactPlainData(target, keys) {
  try {
    if (
      typeof target !== "object" ||
      target === null ||
      Array.isArray(target) ||
      Object.getPrototypeOf(target) !== Object.prototype
    ) {
      return null;
    }
    const own = Reflect.ownKeys(target);
    if (
      own.length !== keys.length ||
      own.some((key) => typeof key !== "string") ||
      ![.../** @type {string[]} */ (own)]
        .sort()
        .every((key, index) => key === keys[index])
    ) {
      return null;
    }
    /** @type {Record<string, unknown>} */
    const values = {};
    for (const key of keys) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        return null;
      }
      values[key] = descriptor.value;
    }
    return values;
  } catch {
    return null;
  }
}

/** @param {unknown} value */
export function isOwnerId(value) {
  return isBoundedUtf8String(value, 1, RECEIPT_SOURCE_LIMITS.maxOwnerIdBytes);
}

/**
 * Strict revalidation of the pipeline's authenticated outcome values.
 * The owner is the authenticated actor's userId, unchanged (no trim, no
 * normalization). Returns fresh frozen values, or null.
 *
 * @param {unknown} source
 */
export function validateReceiptSource(source) {
  const top = exactPlainData(source, SOURCE_KEYS);
  if (top === null) {
    return null;
  }
  const actor = exactPlainData(top.actor, ACTOR_KEYS);
  if (actor === null || actor.type !== "authenticated") {
    return null;
  }
  if (!isOwnerId(actor.userId)) {
    return null;
  }
  if (
    !isBoundedUtf8String(
      top.prompt,
      RECEIPT_SOURCE_LIMITS.minPromptBytes,
      RECEIPT_SOURCE_LIMITS.maxPromptBytes,
    )
  ) {
    return null;
  }
  const values = exactPlainData(top.result, RESULT_KEYS);
  if (
    values === null ||
    !isBoundedUtf8String(
      values.answer,
      RECEIPT_SOURCE_LIMITS.minAnswerBytes,
      RECEIPT_SOURCE_LIMITS.maxAnswerBytes,
    ) ||
    !isProviderRequestId(values.providerRequestId) ||
    !isNonNegativeSafeInteger(values.inputTokens) ||
    !isNonNegativeSafeInteger(values.outputTokens) ||
    /** @type {number} */ (values.outputTokens) >
      RECEIPT_SOURCE_LIMITS.maxOutputTokens ||
    typeof values.stopReason !== "string" ||
    !ACCEPTED_STOP_REASONS.includes(values.stopReason)
  ) {
    return null;
  }
  return Object.freeze({
    ownerId: /** @type {string} */ (actor.userId),
    prompt: /** @type {string} */ (top.prompt),
    result: Object.freeze({
      answer: /** @type {string} */ (values.answer),
      providerRequestId: /** @type {string} */ (values.providerRequestId),
      inputTokens: /** @type {number} */ (values.inputTokens),
      outputTokens: /** @type {number} */ (values.outputTokens),
      stopReason: /** @type {string} */ (values.stopReason),
    }),
  });
}

/** @param {unknown} value */
export function isApplicationVersion(value) {
  return typeof value === "string" && APPLICATION_VERSION.test(value);
}

/**
 * The chain position is valid: sequence 1 with no predecessor, or a later
 * sequence with a strict 32-byte base64url predecessor hash.
 *
 * @param {unknown} sequence
 * @param {unknown} previousReceiptHash
 */
export function isChainPosition(sequence, previousReceiptHash) {
  if (!isPositiveSafeInteger(sequence)) {
    return false;
  }
  return sequence === 1
    ? previousReceiptHash === null
    : isBase64Url32(previousReceiptHash);
}

/** @param {() => Date | number} clock */
function issuedAt(clock) {
  const now = clock();
  const date = now instanceof Date ? now : new Date(now);
  const text = date.toISOString();
  return isRfc3339UtcMillis(text) ? text : null;
}

/**
 * Build one fresh authenticated payload v1.
 *
 * @param {unknown} input
 * @param {{
 *   clock?: () => Date | number,
 *   generateReceiptId?: () => string,
 *   randomBytes?: (length: number) => Uint8Array,
 * }} [seams] test seams only
 */
export async function buildAuthenticatedReceiptPayload(input, seams = {}) {
  try {
    const top = exactPlainData(input, BUILD_KEYS);
    if (top === null) {
      return INVALID;
    }
    const source = validateReceiptSource({
      actor: top.actor,
      prompt: top.prompt,
      result: top.result,
    });
    if (
      source === null ||
      !isApplicationVersion(top.applicationVersion) ||
      !isChainPosition(top.sequence, top.previousReceiptHash) ||
      !isBase64Url32(top.keyId)
    ) {
      return INVALID;
    }
    const clock = seams.clock ?? (() => new Date());
    const generateReceiptId =
      seams.generateReceiptId ?? (() => crypto.randomUUID());

    const receiptId = generateReceiptId();
    const issued = issuedAt(clock);
    if (!isUuidV4(receiptId) || issued === null) {
      return INVALID;
    }
    const binding = await createContentBinding(
      { prompt: source.prompt, response: source.result.answer },
      seams.randomBytes ? { randomBytes: seams.randomBytes } : {},
    );
    if (!binding.ok) {
      return INVALID;
    }

    const C = RECEIPT_PAYLOAD_CONSTANTS;
    const validated = validateReceiptPayloadV2({
      schema_version: C.schemaVersion,
      receipt_id: receiptId,
      issued_at: issued,
      chain_scope: C.chainScope,
      sequence: top.sequence,
      previous_receipt_hash: top.previousReceiptHash,
      application: {
        name: C.applicationName,
        version: top.applicationVersion,
        region: C.applicationRegion,
      },
      inference: {
        provider: C.provider,
        routing_mode: C.routingMode,
        source_region: C.sourceRegion,
        profile_id: C.profileId,
        model_id: C.modelId,
        requested_geography: C.requestedGeography,
        provider_request_id: source.result.providerRequestId,
      },
      policy: { id: C.policyId, decision: C.policyDecision },
      usage: {
        input_tokens: source.result.inputTokens,
        output_tokens: source.result.outputTokens,
      },
      content_binding: {
        algorithm: binding.value.algorithm,
        text_encoding: binding.value.text_encoding,
        salt: binding.value.salt,
        input_hash: binding.value.input_hash,
        output_hash: binding.value.output_hash,
      },
      signing: { algorithm: C.signingAlgorithm, key_id: top.keyId },
    });
    if (!validated.ok) {
      return INVALID;
    }
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        payload: validated.value,
        ownerId: source.ownerId,
        prompt: source.prompt,
        answer: source.result.answer,
      }),
    });
  } catch {
    return INVALID;
  }
}
