// Guest receipt-or-nothing orchestration (Task 10.1). Server-only.
//
//   createGuestReceiptService({ createSigner, manifest, keyId,
//     applicationVersion, seams? }) -> frozen { create }
//   create({ actor, prompt, result })   exactly the pipeline success fields,
//                                       with actor exactly { type: "guest" }
//     -> { ok: true, value: { answer, envelope } }   only after verification
//      | { ok: false, error: "NO_RECEIPT" | "SERVICE_UNAVAILABLE" }
//
// One attempt, no retry: build a fresh schema 2.0 guest payload
// (chain_scope "none", sequence null, previous_receipt_hash null), sign it
// through the KMS adapter, verify the envelope against the manifest and the
// environment's signing key, and check that the verified copy signs exactly
// the payload built here. Only then does the answer leave this module.
//
// A guest receipt is never stored. This module has no store, imports no
// database module and never reads or writes a receipt row; the only
// database work for a guest is the admission that already ran in the
// pipeline. It creates no HTTP response, does not refund admission and never
// logs. No identity, address or pseudonym enters the payload.

import {
  canonicalizeReceiptPayloadV2,
  payloadHashFromCanonicalBytes,
} from "../crypto/canonical-payload.mjs";
import {
  GUEST_CHAIN_SCOPE,
  buildGuestReceiptPayload,
  exactPlainData,
  isApplicationVersion,
  validateGuestReceiptSource,
} from "./authenticated-receipt-payload.mjs";
import {
  selectSigningKey,
  verifySignedEnvelope,
} from "./receipt-signing-key.mjs";

export const GUEST_RECEIPT_FAILURES = Object.freeze({
  NO_RECEIPT: "NO_RECEIPT",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
});

const CREATE_KEYS = Object.freeze(["actor", "prompt", "result"]);

/** @param {string} error */
function failure(error) {
  return Object.freeze({ ok: false, error });
}

/**
 * True only when the verified envelope signs exactly the payload built in
 * this attempt, has no chain position, and its receipt hash is the hash of
 * its canonical payload bytes.
 *
 * @param {any} envelope the verified, strict, frozen copy
 * @param {object} builtPayload
 */
export async function isExactGuestEnvelope(envelope, builtPayload) {
  try {
    const payload = envelope.payload;
    const canonical = canonicalizeReceiptPayloadV2(payload);
    const built = canonicalizeReceiptPayloadV2(builtPayload);
    if (!canonical.ok || !built.ok) {
      return false;
    }
    return (
      canonical.value.text === built.value.text &&
      payload.chain_scope === GUEST_CHAIN_SCOPE &&
      payload.sequence === null &&
      payload.previous_receipt_hash === null &&
      envelope.signature.key_id === payload.signing.key_id &&
      (await payloadHashFromCanonicalBytes(canonical.value.bytes)) ===
        envelope.receipt_hash
    );
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   createSigner: (keyId: string) => { sign(input: object): Promise<unknown> },
 *   manifest: unknown,
 *   keyId: unknown,
 *   applicationVersion: unknown,
 *   seams?: {
 *     clock?: () => Date | number,
 *     generateReceiptId?: () => string,
 *     randomBytes?: (length: number) => Uint8Array,
 *   },
 * }} dependencies
 */
export function createGuestReceiptService({
  createSigner,
  manifest,
  keyId,
  applicationVersion,
  seams = {},
}) {
  const signingKey = selectSigningKey(manifest, keyId);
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
    const source = top === null ? null : validateGuestReceiptSource(top);
    if (source === null) {
      return failure(GUEST_RECEIPT_FAILURES.SERVICE_UNAVAILABLE);
    }
    if (signer === null || !signingKey.ok) {
      return failure(GUEST_RECEIPT_FAILURES.NO_RECEIPT);
    }
    const key = signingKey.value;

    // 1. A fresh guest payload: no chain, no identity.
    const built = await buildGuestReceiptPayload(
      {
        actor: Object.freeze({ type: "guest" }),
        prompt: source.prompt,
        result: source.result,
        applicationVersion,
        keyId: key.keyId,
      },
      seams,
    );
    if (!built.ok) {
      return failure(GUEST_RECEIPT_FAILURES.NO_RECEIPT);
    }
    // 2. Sign. Any signer failure: no receipt, no answer.
    let signed;
    try {
      signed = await signer.sign({
        payload: built.value.payload,
        prompt: built.value.prompt,
        response: built.value.answer,
      });
    } catch {
      return failure(GUEST_RECEIPT_FAILURES.NO_RECEIPT);
    }
    const signedResult = /** @type {{ ok?: unknown, value?: unknown }} */ (
      signed
    );
    if (
      typeof signed !== "object" ||
      signed === null ||
      signedResult.ok !== true
    ) {
      return failure(GUEST_RECEIPT_FAILURES.NO_RECEIPT);
    }
    // 3. One strict, deeply frozen copy, fully verified against the
    //    manifest and the selected signing key. The signer's own object is
    //    never used again.
    const envelope = await verifySignedEnvelope(signedResult.value, key);
    if (envelope === null) {
      return failure(GUEST_RECEIPT_FAILURES.NO_RECEIPT);
    }
    // 4. The verified copy signs exactly this attempt's guest payload.
    if (!(await isExactGuestEnvelope(envelope, built.value.payload))) {
      return failure(GUEST_RECEIPT_FAILURES.NO_RECEIPT);
    }
    // 5. Only now does the answer leave this module. Nothing is stored.
    return Object.freeze({
      ok: true,
      value: Object.freeze({ answer: built.value.answer, envelope }),
    });
  }

  return Object.freeze({
    /** @param {unknown} input */
    async create(input) {
      try {
        return await createOnce(input);
      } catch {
        return failure(GUEST_RECEIPT_FAILURES.SERVICE_UNAVAILABLE);
      }
    },
  });
}
