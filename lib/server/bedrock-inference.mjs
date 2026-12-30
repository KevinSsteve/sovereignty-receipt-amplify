// Non-streaming Amazon Bedrock inference adapter (Task 7.3). Server-only.
//
// Implements the Task 7.1 inference interface:
//   invoke({ profileId, sourceRegion, prompt, maxOutputTokens, stream: false })
//     -> { ok: true, value: { answer, providerRequestId, inputTokens,
//                             outputTokens, stopReason } }
//      | { ok: false, category }
//
// One ConverseCommand per call through the approved EU inference profile in
// eu-west-1. One SDK attempt, one AbortController per call (45 s), no
// streaming, no tools, no system prompt, no guardrail, no fallback, no retry.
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
import {
  isUnicodeScalarString,
  utf8ByteLength,
} from "../schema/primitives.mjs";

export const BEDROCK_SETTINGS = Object.freeze({
  region: "eu-west-1",
  profileId: "eu.amazon.nova-2-lite-v1:0",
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

const INPUT_KEYS = Object.freeze([
  "maxOutputTokens",
  "profileId",
  "prompt",
  "sourceRegion",
  "stream",
]);
const PROVIDER_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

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

/** @param {unknown} value */
function isSafeCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Strict revalidation of the Task 7.1 InferenceInput. Exact keys, data
 * properties only, approved values only.
 *
 * @param {unknown} input
 * @returns {string | null} the prompt, or null when the input is refused
 */
export function validateInferenceInput(input) {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  ) {
    return null;
  }
  const keys = Object.keys(input).sort();
  if (
    keys.length !== INPUT_KEYS.length ||
    !keys.every((key, index) => key === INPUT_KEYS[index])
  ) {
    return null;
  }
  /** @type {Record<string, unknown>} */
  const values = {};
  for (const key of INPUT_KEYS) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !("value" in descriptor)) {
      return null;
    }
    values[key] = descriptor.value;
  }
  const prompt = values.prompt;
  if (
    values.profileId !== BEDROCK_SETTINGS.profileId ||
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
    modelId: BEDROCK_SETTINGS.profileId,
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
 * Validate a Converse response and reduce it to the internal result.
 * Text blocks are concatenated in order with nothing inserted; any non-text
 * block refuses the whole response. An empty answer is accepted when the
 * structure is otherwise valid (Task 5.2 binds an empty response).
 *
 * @param {unknown} output
 */
export function parseConverseOutput(output) {
  if (typeof output !== "object" || output === null) {
    return failure("invalid_response");
  }
  const response = /** @type {Record<string, any>} */ (output);
  const requestId = response.$metadata?.requestId;
  if (typeof requestId !== "string" || !PROVIDER_REQUEST_ID.test(requestId)) {
    return failure("invalid_response");
  }
  const message = response.output?.message;
  if (typeof message !== "object" || message === null) {
    return failure("invalid_response");
  }
  if (message.role !== undefined && message.role !== "assistant") {
    return failure("invalid_response");
  }
  const content = message.content;
  if (!Array.isArray(content) || content.length === 0 || content.length > 64) {
    return failure("invalid_response");
  }
  let answer = "";
  for (const block of content) {
    if (
      typeof block !== "object" ||
      block === null ||
      Array.isArray(block) ||
      Object.keys(block).length !== 1 ||
      typeof block.text !== "string" ||
      !isUnicodeScalarString(block.text)
    ) {
      return failure("invalid_response");
    }
    answer += block.text;
    if ((utf8ByteLength(answer) ?? Infinity) > MAX_ANSWER_BYTES) {
      return failure("invalid_response");
    }
  }
  const usage = response.usage;
  const inputTokens = usage?.inputTokens;
  const outputTokens = usage?.outputTokens;
  if (
    !isSafeCount(inputTokens) ||
    !isSafeCount(outputTokens) ||
    outputTokens > BEDROCK_SETTINGS.maxOutputTokens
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
  const name =
    typeof error === "object" && error !== null
      ? /** @type {{ name?: unknown }} */ (error).name
      : undefined;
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
