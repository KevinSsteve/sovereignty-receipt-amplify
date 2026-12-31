// Authenticated receipt-or-nothing orchestration (Task 8.2). Server-only.
//
//   createAuthenticatedReceiptService({ store, createSigner, manifest,
//     applicationVersion, seams? }) -> frozen { create }
//   create({ actor, prompt, inferenceResult })
//     -> { ok: true, value: { answer, envelope } }   only after "inserted"
//      | { ok: false, error: "NO_RECEIPT" | "RECEIPT_PERSISTENCE_FAILED"
//                           | "SERVICE_UNAVAILABLE" }
//
// One attempt: read the owner's latest receipt, derive the next chain
// position, build a fresh payload (new receipt ID, issued_at and salt), sign
// it through the KMS adapter, verify the envelope against the manifest,
// derive the row from the verified envelope only, and insert it. A unique
// conflict discards everything from that attempt and starts again from the
// read. At most MAX_RECEIPT_ATTEMPTS attempts in total (1 + 2 conflict
// retries). Any other failure stops at once, with no retry.
//
// The answer exists in a result only after the database confirmed the
// insert. No failure carries the answer, prompt, owner ID, an envelope, a row
// or a raw error. Results are internal: this module creates no HTTP response,
// does not refund admission, and never logs. The owner is the authoritative
// actor's userId and nothing else.

import {
  canonicalizeReceiptPayloadV1,
  payloadHashFromCanonicalBytes,
} from "../crypto/canonical-payload.mjs";
import {
  buildAuthenticatedReceiptPayload,
  exactPlainData,
  isApplicationVersion,
  isChainPosition,
  validateReceiptSource,
} from "./authenticated-receipt-payload.mjs";
import { INSERT_RESULTS } from "./receipt-store.mjs";
import {
  selectActiveSigningKey,
  verifySignedEnvelope,
} from "./receipt-signing-key.mjs";

/** Total attempts: the first one plus at most two conflict retries. */
export const MAX_RECEIPT_ATTEMPTS = 3;

export const RECEIPT_FAILURES = Object.freeze({
  NO_RECEIPT: "NO_RECEIPT",
  RECEIPT_PERSISTENCE_FAILED: "RECEIPT_PERSISTENCE_FAILED",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
});

/**
 * Texts at least this long are also searched for in the canonical payload
 * and row as a defense-in-depth canary. The primary guarantee is structural:
 * the strict payload schema has no field that can hold the prompt or answer.
 * Shorter texts can coincide with fixed field text (for example "user").
 */
export const CONTENT_CANARY_MIN_LENGTH = 32;

const CREATE_KEYS = Object.freeze(["actor", "inferenceResult", "prompt"]);

/** @param {string} error */
function failure(error) {
  return Object.freeze({ ok: false, error });
}

/**
 * The next chain position after `latest` (null for an empty chain), or null
 * when the predecessor is invalid or the sequence would overflow.
 *
 * @param {unknown} latest
 */
export function nextChainPosition(latest) {
  if (latest === null) {
    return Object.freeze({ sequence: 1, previousReceiptHash: null });
  }
  const record = exactPlainData(latest, ["payloadHash", "sequence"]);
  if (record === null || typeof record.sequence !== "number") {
    return null;
  }
  const sequence = record.sequence + 1;
  if (!isChainPosition(sequence, record.payloadHash)) {
    return null;
  }
  return Object.freeze({
    sequence,
    previousReceiptHash: /** @type {string} */ (record.payloadHash),
  });
}

/**
 * @param {string} haystack
 * @param {string} text
 */
function containsContent(haystack, text) {
  return text.length >= CONTENT_CANARY_MIN_LENGTH && haystack.includes(text);
}

/**
 * Derive the complete row from a verified envelope, re-checking every
 * duplicated value against this attempt. Returns null on any mismatch.
 *
 * @param {{
 *   envelope: any,
 *   builtPayload: object,
 *   ownerId: string,
 *   position: { sequence: number, previousReceiptHash: string | null },
 *   prompt: string,
 *   answer: string,
 * }} attempt
 */
export async function deriveReceiptRow({
  envelope,
  builtPayload,
  ownerId,
  position,
  prompt,
  answer,
}) {
  const payload = envelope.payload;
  const canonical = canonicalizeReceiptPayloadV1(payload);
  const built = canonicalizeReceiptPayloadV1(builtPayload);
  if (!canonical.ok || !built.ok) {
    return null;
  }
  // The envelope signs exactly the payload built in this attempt: never a
  // stale envelope from an earlier attempt.
  if (canonical.value.text !== built.value.text) {
    return null;
  }
  if (
    payload.chain_scope !== "user" ||
    payload.sequence !== position.sequence ||
    payload.previous_receipt_hash !== position.previousReceiptHash ||
    envelope.signature.key_id !== payload.signing.key_id ||
    (await payloadHashFromCanonicalBytes(canonical.value.bytes)) !==
      envelope.receipt_hash
  ) {
    return null;
  }
  const row = Object.freeze({
    receipt_id: payload.receipt_id,
    owner_id: ownerId,
    sequence: payload.sequence,
    previous_receipt_hash: payload.previous_receipt_hash,
    canonical_payload: canonical.value.text,
    payload_hash: envelope.receipt_hash,
    signature_der: envelope.signature.value,
    key_id: envelope.signature.key_id,
  });
  for (const value of Object.values(row)) {
    if (
      typeof value === "string" &&
      (containsContent(value, prompt) || containsContent(value, answer))
    ) {
      return null;
    }
  }
  return row;
}

/**
 * @param {{
 *   store: { readLatest(ownerId: string): Promise<unknown>, insertComplete(row: object): Promise<unknown> },
 *   createSigner: (keyId: string) => { sign(input: object): Promise<unknown> },
 *   manifest: unknown,
 *   applicationVersion: unknown,
 *   seams?: {
 *     clock?: () => Date | number,
 *     generateReceiptId?: () => string,
 *     randomBytes?: (length: number) => Uint8Array,
 *   },
 * }} dependencies
 */
export function createAuthenticatedReceiptService({
  store,
  createSigner,
  manifest,
  applicationVersion,
  seams = {},
}) {
  const signingKey = selectActiveSigningKey(manifest);
  /** @type {{ sign(input: object): Promise<unknown> } | null} */
  let signer = null;
  if (signingKey.ok && isApplicationVersion(applicationVersion)) {
    try {
      const candidate = createSigner(signingKey.value.keyId);
      signer =
        candidate !== null &&
        typeof candidate === "object" &&
        typeof candidate.sign === "function"
          ? candidate
          : null;
    } catch {
      signer = null;
    }
  }

  /** @param {unknown} input */
  async function createOnce(input) {
    const top = exactPlainData(input, CREATE_KEYS);
    const source = top === null ? null : validateReceiptSource(top);
    if (source === null) {
      return failure(RECEIPT_FAILURES.SERVICE_UNAVAILABLE);
    }
    if (signer === null || !signingKey.ok) {
      return failure(RECEIPT_FAILURES.NO_RECEIPT);
    }
    const key = signingKey.value;
    const ownerId = source.ownerId;
    const actor = Object.freeze({ type: "authenticated", userId: ownerId });

    for (let attempt = 1; attempt <= MAX_RECEIPT_ATTEMPTS; attempt += 1) {
      // 1. The predecessor, read again on every attempt.
      let latest;
      try {
        latest = await store.readLatest(ownerId);
      } catch {
        return failure(RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED);
      }
      const read = /** @type {{ ok?: unknown, value?: unknown }} */ (latest);
      if (typeof latest !== "object" || latest === null || read.ok !== true) {
        return failure(RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED);
      }
      // 2. The next position; an invalid predecessor or overflow stops.
      const position = nextChainPosition(read.value ?? null);
      if (position === null) {
        return failure(RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED);
      }
      // 3. A fresh payload for this attempt only.
      const built = await buildAuthenticatedReceiptPayload(
        {
          actor,
          prompt: source.prompt,
          inferenceResult: source.inferenceResult,
          applicationVersion,
          sequence: position.sequence,
          previousReceiptHash: position.previousReceiptHash,
          keyId: key.keyId,
        },
        seams,
      );
      if (!built.ok) {
        return failure(RECEIPT_FAILURES.NO_RECEIPT);
      }
      // 4–5. Sign. Any signer failure: no receipt, no insert, no answer.
      let signed;
      try {
        signed = await signer.sign({
          payload: built.value.payload,
          prompt: built.value.prompt,
          response: built.value.answer,
        });
      } catch {
        return failure(RECEIPT_FAILURES.NO_RECEIPT);
      }
      const signedResult = /** @type {{ ok?: unknown, value?: unknown }} */ (
        signed
      );
      if (
        typeof signed !== "object" ||
        signed === null ||
        signedResult.ok !== true
      ) {
        return failure(RECEIPT_FAILURES.NO_RECEIPT);
      }
      const envelope = signedResult.value;
      // 6. The envelope must verify against the manifest's active key.
      if (!(await verifySignedEnvelope(envelope, key))) {
        return failure(RECEIPT_FAILURES.NO_RECEIPT);
      }
      // 7. The row comes only from the verified envelope.
      const row = await deriveReceiptRow({
        envelope,
        builtPayload: built.value.payload,
        ownerId,
        position,
        prompt: built.value.prompt,
        answer: built.value.answer,
      });
      if (row === null) {
        return failure(RECEIPT_FAILURES.NO_RECEIPT);
      }
      // 8. Insert.
      let inserted;
      try {
        inserted = await store.insertComplete(row);
      } catch {
        return failure(RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED);
      }
      // 9. Only now does the answer leave this module.
      if (inserted === INSERT_RESULTS.INSERTED) {
        return Object.freeze({
          ok: true,
          value: Object.freeze({ answer: built.value.answer, envelope }),
        });
      }
      // 10. Conflict: discard this attempt entirely and read again.
      if (inserted === INSERT_RESULTS.CONFLICT) {
        continue;
      }
      // 11. Anything else: no retry.
      return failure(RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED);
    }
    // 12. Conflicts exhausted.
    return failure(RECEIPT_FAILURES.RECEIPT_PERSISTENCE_FAILED);
  }

  return Object.freeze({
    /** @param {unknown} input */
    async create(input) {
      try {
        return await createOnce(input);
      } catch {
        return failure(RECEIPT_FAILURES.SERVICE_UNAVAILABLE);
      }
    },
  });
}
