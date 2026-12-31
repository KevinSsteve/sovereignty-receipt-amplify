// Non-streaming Amazon Bedrock inference adapter (Task 7.3). Server-only.
//
// Implements the Task 7.1 inference interface (target amended by Task 7.M M4):
//   invoke({ modelId, sourceRegion, prompt, maxOutputTokens, stream: false })
//     -> { ok: true, value: { answer, providerRequestId, inputTokens,
//                             outputTokens, stopReason } }
//      | { ok: false, category }
//
// One ConverseCommand per call on the direct In-Region model
// openai.gpt-oss-20b-1:0 in eu-west-1 (no inference profile). One SDK attempt,
// one AbortController per call (45 s), no streaming, no tools, no system
// prompt, no guardrail, no fallback, no retry.
//
// Reasoning: the model returns `reasoningContent` blocks before the text.
// They are validated strictly in memory and discarded at once. Reasoning is
// never part of the answer, the result, an error, a log, a hash or a receipt.
// The input is revalidated here even though the pipeline already checked it.
//
// Nothing here logs. SDK errors are reduced to a fixed category using only
// the error's `name`; the message, stack, metadata and request ID of an error
// are never read. The prompt and answer are held only for the call.

import {
  BedrockRuntimeClient,
  ConverseCommand,
} from "@aws-sdk/client-bedrock-runtime";

import { INFERENCE_FAILURE_CATEGORIES } from "../inference/pipeline.mjs";
import { isProviderRequestId } from "../inference/provider-request-id.mjs";
import {
  isNonNegativeSafeInteger,
  isUnicodeScalarString,
  utf8ByteLength,
} from "../schema/primitives.mjs";

export const BEDROCK_SETTINGS = Object.freeze({
  region: "eu-west-1",
  modelId: "openai.gpt-oss-20b-1:0",
  maxOutputTokens: 512,
  temperature: 0,
  maxAttempts: 1,
  timeoutMs: 45_000,
});

/** Largest accepted prompt, in UTF-8 bytes (the Task 5.1 request bound). */
export const MAX_PROMPT_BYTES = 4000;
/** Largest accepted answer, in UTF-8 bytes. 512 tokens stay far below it. */
export const MAX_ANSWER_BYTES = 16 * 1024;
/** Stop reasons accepted as a completed text answer. */
export const ACCEPTED_STOP_REASONS = Object.freeze(["end_turn", "max_tokens"]);
/** Most content blocks accepted in one response, of any type. */
export const MAX_CONTENT_BLOCKS = 64;
/**
 * Conservative bounds on discarded reasoning. 512 output tokens stay far
 * below them; anything larger is refused as invalid_response.
 */
export const REASONING_LIMITS = Object.freeze({
  maxTextBytes: 64 * 1024,
  maxSignatureLength: 16 * 1024,
  maxRedactedBytes: 64 * 1024,
  maxTotalBytes: 128 * 1024,
});

const INPUT_KEYS = Object.freeze([
  "maxOutputTokens",
  "modelId",
  "prompt",
  "sourceRegion",
  "stream",
]);
const TEXT_BLOCK_KEYS = Object.freeze(["text"]);
const REASONING_BLOCK_KEYS = Object.freeze(["reasoningContent"]);
const REASONING_TEXT_KEYS = Object.freeze(["text"]);
const REASONING_TEXT_SIGNED_KEYS = Object.freeze(["signature", "text"]);

// %TypedArray%.prototype[Symbol.toStringTag] reads an internal slot: it runs
// no user code and is undefined for anything but a real typed array.
const typedArrayTag = /** @type {(this: unknown) => unknown} */ (
  /** @type {PropertyDescriptor} */ (
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(Uint8Array.prototype),
      Symbol.toStringTag,
    )
  ).get
);

const ERROR_CATEGORIES = Object.freeze({
  AccessDeniedException: "access_denied",
  ThrottlingException: "throttled",
  ServiceQuotaExceededException: "throttled",
  AbortError: "timeout",
  TimeoutError: "timeout",
  ModelTimeoutException: "timeout",
  ServiceUnavailableException: "service_unavailable",
  InternalServerException: "service_unavailable",
  ModelNotReadyException: "service_unavailable",
  ValidationException: "misconfigured",
  ResourceNotFoundException: "misconfigured",
});

/** @param {string} category */
function failure(category) {
  return Object.freeze({
    ok: false,
    category: INFERENCE_FAILURE_CATEGORIES.includes(category)
      ? category
      : "error",
  });
}

/**
 * Own enumerable data-property values for exactly `keys` (string keys
 * only), or null. Uses Reflect.ownKeys, so a symbol or any extra own key,
 * enumerable or not, refuses; an expected key that is non-enumerable or an
 * accessor also refuses. Getters are never run, each value is read once, and
 * any reflection failure (for example a hostile or revoked Proxy) returns
 * null.
 *
 * @param {object} target
 * @param {readonly string[]} keys sorted
 * @returns {Record<string, unknown> | null}
 */
function exactOwnDataValues(target, keys) {
  try {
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

/**
 * Strict revalidation of the Task 7.1 InferenceInput. Exact keys, data
 * properties only, approved values only.
 *
 * @param {unknown} input
 * @returns {string | null} the prompt, or null when the input is refused
 */
export function validateInferenceInput(input) {
  try {
    if (
      typeof input !== "object" ||
      input === null ||
      Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Object.prototype
    ) {
      return null;
    }
  } catch {
    return null;
  }
  const values = exactOwnDataValues(input, INPUT_KEYS);
  if (values === null) {
    return null;
  }
  const prompt = values.prompt;
  if (
    values.modelId !== BEDROCK_SETTINGS.modelId ||
    values.sourceRegion !== BEDROCK_SETTINGS.region ||
    values.maxOutputTokens !== BEDROCK_SETTINGS.maxOutputTokens ||
    values.stream !== false ||
    typeof prompt !== "string" ||
    prompt.length === 0 ||
    !isUnicodeScalarString(prompt) ||
    (utf8ByteLength(prompt) ?? Infinity) > MAX_PROMPT_BYTES
  ) {
    return null;
  }
  return prompt;
}

/**
 * The exact Converse request. One user message with one text block.
 *
 * @param {string} prompt
 */
export function buildConverseInput(prompt) {
  return {
    modelId: BEDROCK_SETTINGS.modelId,
    messages: [
      { role: /** @type {const} */ ("user"), content: [{ text: prompt }] },
    ],
    inferenceConfig: {
      maxTokens: BEDROCK_SETTINGS.maxOutputTokens,
      temperature: BEDROCK_SETTINGS.temperature,
    },
  };
}

/**
 * Strict validation of one `reasoningContent` value, which is a union with
 * exactly one member:
 *   - `reasoningText`: a plain object with a required Unicode-scalar `text`
 *     and an optional string `signature`, both bounded;
 *   - `redactedContent`: a real Uint8Array, bounded.
 * Returns the validated size in bytes, or null. The content is only measured
 * in memory; nothing is returned, copied, hashed or logged.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function reasoningSize(value) {
  try {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      return null;
    }
    const textMember = exactOwnDataValues(value, ["reasoningText"]);
    if (textMember !== null) {
      const block = textMember.reasoningText;
      if (
        typeof block !== "object" ||
        block === null ||
        Array.isArray(block) ||
        Object.getPrototypeOf(block) !== Object.prototype
      ) {
        return null;
      }
      const fields =
        exactOwnDataValues(block, REASONING_TEXT_KEYS) ??
        exactOwnDataValues(block, REASONING_TEXT_SIGNED_KEYS);
      if (fields === null) {
        return null;
      }
      const text = fields.text;
      if (typeof text !== "string" || !isUnicodeScalarString(text)) {
        return null;
      }
      const textBytes = utf8ByteLength(text);
      if (textBytes === null || textBytes > REASONING_LIMITS.maxTextBytes) {
        return null;
      }
      let signatureBytes = 0;
      if ("signature" in fields) {
        const signature = fields.signature;
        if (
          typeof signature !== "string" ||
          signature.length > REASONING_LIMITS.maxSignatureLength ||
          !isUnicodeScalarString(signature)
        ) {
          return null;
        }
        signatureBytes = utf8ByteLength(signature) ?? Infinity;
      }
      return textBytes + signatureBytes;
    }
    const redactedMember = exactOwnDataValues(value, ["redactedContent"]);
    if (redactedMember !== null) {
      const bytes = redactedMember.redactedContent;
      if (
        !(bytes instanceof Uint8Array) ||
        typedArrayTag.call(bytes) !== "Uint8Array"
      ) {
        return null;
      }
      const length = bytes.byteLength;
      return length >= 1 && length <= REASONING_LIMITS.maxRedactedBytes
        ? length
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validate a Converse response and reduce it to the internal result.
 * Text blocks are concatenated in order with nothing inserted. A block whose
 * only key is `reasoningContent` is validated strictly and discarded; any
 * other block (tool, image, citation, document, unknown) refuses the whole
 * response. At least one text block is required, so a reasoning-only
 * response is invalid; an empty concatenated answer is structurally valid
 * (decision D5).
 * Total: any hostile reflection or access on the response (for example a
 * revoked Proxy) is invalid_response. The caught value is never read.
 *
 * @param {unknown} output
 */
export function parseConverseOutput(output) {
  try {
    return readConverseOutput(output);
  } catch {
    return failure("invalid_response");
  }
}

/** @param {unknown} output */
function readConverseOutput(output) {
  if (typeof output !== "object" || output === null) {
    return failure("invalid_response");
  }
  const response = /** @type {Record<string, any>} */ (output);
  const requestId = response.$metadata?.requestId;
  if (!isProviderRequestId(requestId)) {
    return failure("invalid_response");
  }
  const message = response.output?.message;
  if (typeof message !== "object" || message === null) {
    return failure("invalid_response");
  }
  if (message.role !== "assistant") {
    return failure("invalid_response");
  }
  const content = message.content;
  if (
    !Array.isArray(content) ||
    content.length === 0 ||
    content.length > MAX_CONTENT_BLOCKS
  ) {
    return failure("invalid_response");
  }
  let answer = "";
  let answerBytes = 0;
  let textBlocks = 0;
  let reasoningBytes = 0;
  for (const block of content) {
    if (typeof block !== "object" || block === null || Array.isArray(block)) {
      return failure("invalid_response");
    }
    // Exactly one own enumerable data property: `text` or
    // `reasoningContent`. No inherited, non-enumerable or accessor member,
    // no symbol or extra key. Each value is read once.
    const textValues = exactOwnDataValues(block, TEXT_BLOCK_KEYS);
    if (textValues !== null) {
      const text = textValues.text;
      if (typeof text !== "string" || !isUnicodeScalarString(text)) {
        return failure("invalid_response");
      }
      const bytes = utf8ByteLength(text);
      if (bytes === null || answerBytes + bytes > MAX_ANSWER_BYTES) {
        return failure("invalid_response");
      }
      answerBytes += bytes;
      answer += text;
      textBlocks += 1;
      continue;
    }
    const reasoningValues = exactOwnDataValues(block, REASONING_BLOCK_KEYS);
    if (reasoningValues === null) {
      return failure("invalid_response");
    }
    const size = reasoningSize(reasoningValues.reasoningContent);
    if (
      size === null ||
      reasoningBytes + size > REASONING_LIMITS.maxTotalBytes
    ) {
      return failure("invalid_response");
    }
    // Validated, counted and dropped: nothing from it is kept.
    reasoningBytes += size;
  }
  // At least one text block is required; reasoning alone is not an answer.
  // An empty text answer stays structurally valid (decision D5): whether
  // repeated empty answers make the model unsuitable is a release-gate
  // decision, not an error of one request.
  if (textBlocks === 0) {
    return failure("invalid_response");
  }
  const usage = response.usage;
  const inputTokens = usage?.inputTokens;
  const outputTokens = usage?.outputTokens;
  if (
    !isNonNegativeSafeInteger(inputTokens) ||
    !isNonNegativeSafeInteger(outputTokens) ||
    /** @type {number} */ (outputTokens) > BEDROCK_SETTINGS.maxOutputTokens
  ) {
    return failure("invalid_response");
  }
  const stopReason = response.stopReason;
  if (
    typeof stopReason !== "string" ||
    !ACCEPTED_STOP_REASONS.includes(stopReason)
  ) {
    return failure("invalid_response");
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      answer,
      providerRequestId: requestId,
      inputTokens,
      outputTokens,
      stopReason,
    }),
  });
}

/**
 * Fixed category for a thrown error, using its `name` only.
 *
 * @param {unknown} error
 */
export function categorizeError(error) {
  let name;
  try {
    name =
      typeof error === "object" && error !== null
        ? /** @type {{ name?: unknown }} */ (error).name
        : undefined;
  } catch {
    return "error";
  }
  return typeof name === "string" && Object.hasOwn(ERROR_CATEGORIES, name)
    ? ERROR_CATEGORIES[/** @type {keyof typeof ERROR_CATEGORIES} */ (name)]
    : "error";
}

/**
 * The adapter. The Bedrock client is created lazily on the first call and
 * reused; build it once per server instance (see lib/server/pre-invocation.ts).
 *
 * @param {{
 *   createClient?: () => { send(command: unknown, options: { abortSignal: AbortSignal }): Promise<unknown> },
 *   timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 * }} [options] test seams only
 */
export function createBedrockInference({
  createClient = () =>
    new BedrockRuntimeClient({
      region: BEDROCK_SETTINGS.region,
      maxAttempts: BEDROCK_SETTINGS.maxAttempts,
    }),
  timers = { setTimeout, clearTimeout },
} = {}) {
  /** @type {ReturnType<typeof createClient> | null} */
  let client = null;
  return Object.freeze({
    /** @param {unknown} input */
    async invoke(input) {
      const prompt = validateInferenceInput(input);
      if (prompt === null) {
        return failure("invalid_input");
      }
      const controller = new AbortController();
      const timer = timers.setTimeout(
        () => controller.abort(),
        BEDROCK_SETTINGS.timeoutMs,
      );
      try {
        client ??= createClient();
        const output = await client.send(
          new ConverseCommand(buildConverseInput(prompt)),
          { abortSignal: controller.signal },
        );
        return parseConverseOutput(output);
      } catch (error) {
        return failure(
          controller.signal.aborted ? "timeout" : categorizeError(error),
        );
      } finally {
        timers.clearTimeout(timer);
      }
    },
  });
}
