// KMS receipt signing adapter (Task 8.1). Server-only.
//
//   createKmsReceiptSigner({ keyArn, keyId, createClient?, timers? })
//     -> frozen { sign({ payload, prompt, response }) }
//   sign(...) -> { ok: true, value: <strict deeply frozen receipt envelope v1> }
//              | { ok: false, category }
//
// One SignCommand per call: KeyId = the configured key ARN, Message = the
// exact JCS canonical payload bytes, MessageType RAW, ECDSA_SHA_256. KMS
// applies SHA-256 itself; the payload hash is never the message and the
// canonical bytes are never pre-hashed. One SDK attempt, one AbortController
// per call (5 s), no retry, no fallback, no other KMS operation.
//
// The returned DER is validated with the strict P-256 parser and then stored
// exactly as KMS returned it: no low-S normalization, no re-encoding.
//
// keyArn and keyId are server-owned values injected by the caller; nothing
// here reads the environment. The key ARN is never returned. Nothing here
// logs. Errors are reduced to a fixed internal category using only the
// error's `name`; message, stack, cause, metadata and request IDs are never
// read. The prompt and response stay in the call's memory only.
//
// The categories are internal. The route (Task 8.2) maps every signing
// failure to NO_RECEIPT; there is no answer without a receipt.

import { KMSClient, SignCommand } from "@aws-sdk/client-kms";

import { prepareUnsignedReceiptV2 } from "../crypto/canonical-payload.mjs";
import { derBytesToP1363 } from "../crypto/der-signature.mjs";
import { encodeBase64Url, isBase64Url32 } from "../schema/primitives.mjs";
import { validateReceiptEnvelopeV2 } from "../schema/receipt.mjs";

export const KMS_SIGNING_SETTINGS = Object.freeze({
  region: "eu-west-1",
  maxAttempts: 1,
  timeoutMs: 5_000,
  messageType: "RAW",
  signingAlgorithm: "ECDSA_SHA_256",
});

export const SIGNING_FAILURE_CATEGORIES = Object.freeze([
  "access_denied",
  "throttled",
  "timeout",
  "service_unavailable",
  "misconfigured",
  "invalid_input",
  "invalid_response",
  "error",
]);

/** Same bounds as the receipt envelope schema's signature value. */
const MAX_SIGNATURE_BYTES = 80;
const MAX_KEY_ARN_LENGTH = 128;
// Commercial partition, KMS, eu-west-1, 12-digit account, key/<UUID>.
// Aliases, multi-Region (mrk-) IDs and other partitions are refused.
const KEY_ARN =
  /^arn:aws:kms:eu-west-1:[0-9]{12}:key\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const INPUT_KEYS = Object.freeze(["payload", "prompt", "response"]);

const ERROR_CATEGORIES = Object.freeze({
  AccessDeniedException: "access_denied",
  ThrottlingException: "throttled",
  LimitExceededException: "throttled",
  AbortError: "timeout",
  TimeoutError: "timeout",
  DependencyTimeoutException: "timeout",
  KMSInternalException: "service_unavailable",
  ServiceUnavailableException: "service_unavailable",
  DisabledException: "misconfigured",
  KMSInvalidStateException: "misconfigured",
  NotFoundException: "misconfigured",
  InvalidKeyUsageException: "misconfigured",
  ValidationException: "misconfigured",
});

// %TypedArray%.prototype getters read internal slots: they never run user
// code and return undefined (or throw) for anything that is not a real
// typed array, including a Proxy around one.
const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayTag = /** @type {(this: unknown) => unknown} */ (
  /** @type {PropertyDescriptor} */ (
    Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, Symbol.toStringTag)
  ).get
);

/** @param {string} category */
function failure(category) {
  return Object.freeze({
    ok: false,
    category: SIGNING_FAILURE_CATEGORIES.includes(category)
      ? category
      : "error",
  });
}

/**
 * A KMS key ARN accepted by this adapter. Bounded ASCII, checked before the
 * pattern.
 *
 * @param {unknown} value
 */
export function isApprovedKeyArn(value) {
  return (
    typeof value === "string" &&
    value.length <= MAX_KEY_ARN_LENGTH &&
    KEY_ARN.test(value)
  );
}

/**
 * Own enumerable data-property values for exactly `keys` (string keys
 * only), or null. A symbol or any extra own key refuses; an accessor or a
 * non-enumerable expected key refuses. Getters are never run, each value is
 * read once, and any reflection failure (for example a hostile or revoked
 * Proxy) returns null.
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
 * The value of one own enumerable data property, or undefined. Never runs a
 * getter and never enumerates the target.
 *
 * @param {object} target
 * @param {string} key
 */
function ownDataValue(target, key) {
  const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
    return undefined;
  }
  return descriptor.value;
}

/**
 * Strict revalidation of the sign() input: a plain object with exactly
 * `payload`, `prompt` and `response` as own enumerable data properties.
 *
 * @param {unknown} input
 * @returns {{ payload: unknown, prompt: string, response: string } | null}
 */
export function validateSignInput(input) {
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
  if (
    values === null ||
    typeof values.prompt !== "string" ||
    typeof values.response !== "string"
  ) {
    return null;
  }
  return {
    payload: values.payload,
    prompt: values.prompt,
    response: values.response,
  };
}

/**
 * The exact Sign request. `message` is copied, so the command owns its bytes.
 *
 * @param {string} keyArn
 * @param {Uint8Array} canonicalPayloadBytes
 */
export function buildSignInput(keyArn, canonicalPayloadBytes) {
  return {
    KeyId: keyArn,
    Message: new Uint8Array(canonicalPayloadBytes),
    MessageType: /** @type {const} */ ("RAW"),
    SigningAlgorithm: /** @type {const} */ ("ECDSA_SHA_256"),
  };
}

/**
 * Validate a Sign response and return a private copy of the DER bytes
 * exactly as KMS returned them. Total: never throws. Reads only KeyId,
 * SigningAlgorithm and Signature, through own data descriptors; never reads
 * $metadata or any other field and never enumerates the response.
 *
 * @param {unknown} output
 * @param {string} keyArn
 * @returns {Readonly<{ ok: true, value: Uint8Array } | { ok: false, category: string }>}
 */
export function parseSignOutput(output, keyArn) {
  try {
    if (typeof output !== "object" || output === null) {
      return failure("invalid_response");
    }
    if (ownDataValue(output, "KeyId") !== keyArn) {
      return failure("invalid_response");
    }
    if (
      ownDataValue(output, "SigningAlgorithm") !==
      KMS_SIGNING_SETTINGS.signingAlgorithm
    ) {
      return failure("invalid_response");
    }
    const signature = ownDataValue(output, "Signature");
    if (
      !(signature instanceof Uint8Array) ||
      typedArrayTag.call(signature) !== "Uint8Array"
    ) {
      return failure("invalid_response");
    }
    // Copy through the internal slots: no iterator or user code runs.
    const der = new Uint8Array(signature);
    if (der.length < 1 || der.length > MAX_SIGNATURE_BYTES) {
      return failure("invalid_response");
    }
    // Validation only: the parser re-encodes internally and requires
    // byte-identical DER. Its P1363 output is discarded.
    if (!derBytesToP1363(der).ok) {
      return failure("invalid_response");
    }
    return Object.freeze({ ok: true, value: der });
  } catch {
    return failure("invalid_response");
  }
}

/**
 * Fixed category for a thrown error, using its `name` only.
 *
 * @param {unknown} error
 */
export function categorizeSigningError(error) {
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

/** The real client: eu-west-1, one attempt. Never created at import. */
export function createDefaultKmsClient() {
  return new KMSClient({
    region: KMS_SIGNING_SETTINGS.region,
    maxAttempts: KMS_SIGNING_SETTINGS.maxAttempts,
  });
}

/**
 * The adapter. The KMS client is created lazily on the first call that
 * reaches KMS and reused afterwards; a failed creation is not cached.
 * Invalid configuration never throws: every sign() returns misconfigured
 * without creating a client.
 *
 * @param {{
 *   keyArn: unknown,
 *   keyId: unknown,
 *   createClient?: () => { send(command: unknown, options: { abortSignal: AbortSignal }): Promise<unknown> },
 *   timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 * }} options
 */
export function createKmsReceiptSigner({
  keyArn,
  keyId,
  createClient = createDefaultKmsClient,
  timers = { setTimeout, clearTimeout },
}) {
  const configured = isApprovedKeyArn(keyArn) && isBase64Url32(keyId);
  const arn = /** @type {string} */ (keyArn);
  /** @type {ReturnType<typeof createClient> | null} */
  let client = null;

  /** @param {unknown} input */
  async function signOnce(input) {
    if (!configured) {
      return failure("misconfigured");
    }
    const fields = validateSignInput(input);
    if (fields === null) {
      return failure("invalid_input");
    }
    let prepared;
    try {
      prepared = await prepareUnsignedReceiptV2({
        payload: fields.payload,
        prompt: fields.prompt,
        response: fields.response,
      });
    } catch {
      return failure("invalid_input");
    }
    if (!prepared.ok) {
      return failure("invalid_input");
    }
    const unsigned = prepared.value;
    if (unsigned.payload.signing.key_id !== keyId) {
      return failure("invalid_input");
    }

    const controller = new AbortController();
    const timer = timers.setTimeout(
      () => controller.abort(),
      KMS_SIGNING_SETTINGS.timeoutMs,
    );
    let der;
    try {
      client ??= createClient();
      const output = await client.send(
        new SignCommand(buildSignInput(arn, unsigned.canonical_payload_bytes)),
        { abortSignal: controller.signal },
      );
      if (controller.signal.aborted) {
        return failure("timeout");
      }
      const parsed = parseSignOutput(output, arn);
      if (!parsed.ok) {
        return parsed;
      }
      der = parsed.value;
    } catch (error) {
      return failure(
        controller.signal.aborted ? "timeout" : categorizeSigningError(error),
      );
    } finally {
      timers.clearTimeout(timer);
    }

    const envelope = validateReceiptEnvelopeV2({
      payload: unsigned.payload,
      receipt_hash: unsigned.payload_hash,
      signature: {
        algorithm: "ECDSA_SHA_256",
        encoding: "DER",
        value: encodeBase64Url(der),
        key_id: keyId,
      },
    });
    if (!envelope.ok) {
      return failure("invalid_response");
    }
    return Object.freeze({ ok: true, value: envelope.value });
  }

  return Object.freeze({
    /** @param {unknown} input */
    async sign(input) {
      try {
        return await signOnce(input);
      } catch {
        return failure("error");
      }
    },
  });
}
