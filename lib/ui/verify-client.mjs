// Browser-side receipt verification for `/verify` (Task 9.1, design
// section 7.3). Pure and local: no fetch, no storage, no logging. Every
// check runs on the supplied text in memory, against a manifest passed in
// by the caller (the page passes the bundled public/keys/v1.json).
//
// Verdicts are separate: schema, payload hash, key, signature, chain link,
// prompt binding and response binding. A malformed receipt gives a local
// error and is never evaluated as valid.

import { verifyContentBinding } from "../crypto/content-binding.mjs";
import { verifyChainLink, verifyReceipt } from "../crypto/receipt-verifier.mjs";
import { RECEIPT_LIMITS, parseReceiptEnvelope } from "../schema/receipt.mjs";

/** The largest receipt file the page reads (the strict parser's limit). */
export const MAX_RECEIPT_BYTES = RECEIPT_LIMITS.maxBytes;

/** Local errors: fixed messages, never the parser's detail. */
export const LOCAL_ERRORS = Object.freeze({
  NO_RECEIPT: "Paste a receipt or choose a receipt file.",
  MALFORMED_RECEIPT:
    "This is not a valid Sovereignty Receipt (schema 1.0 or 2.0). It was not verified.",
  MALFORMED_PREDECESSOR:
    "The predecessor is not a valid Sovereignty Receipt, so the chain link does not match.",
  FILE_TOO_LARGE: "The file is larger than a receipt can be (32 KiB).",
  FILE_UNREADABLE: "The file could not be read as UTF-8 text.",
});

/** Plain-language labels for each verdict value. */
export const VERDICT_TEXT = Object.freeze({
  schema: Object.freeze({
    valid: "Valid receipt structure",
    invalid: "Invalid receipt structure",
  }),
  payload_hash: Object.freeze({
    match: "The receipt hash matches the signed payload",
    mismatch: "The receipt hash does not match the payload",
    not_checked: "Not checked",
  }),
  key: Object.freeze({
    found: "The signing key is in the public key manifest",
    unknown: "The signing key is not in the public key manifest",
    fingerprint_mismatch: "The manifest key does not match its fingerprint",
    invalid_key: "The manifest key is not a valid P-256 key",
    invalid_manifest: "The public key manifest is invalid",
    not_checked: "Not checked",
  }),
  signature: Object.freeze({
    valid: "The signature is valid",
    invalid: "The signature does not verify",
    malformed: "The signature is malformed",
    not_checked: "Not checked",
  }),
  chain: Object.freeze({
    not_applicable: "No chain: a guest receipt is not stored or chained",
    first: "First receipt of its chain",
    not_supplied: "Predecessor not supplied",
    match: "The supplied predecessor links to this receipt",
    mismatch: "The supplied predecessor does not link to this receipt",
    current_invalid: "Not checked: the receipt itself does not verify",
  }),
  binding: Object.freeze({
    match: "Matches the signed hash",
    mismatch: "Does not match the signed hash",
    not_supplied: "Not supplied",
    not_checked: "Not checked",
  }),
});

const NOT_CHECKED = "not_checked";

/**
 * Decode uploaded file bytes as strict UTF-8 text, refusing files larger
 * than a receipt can be. Returns { ok, text } or { ok: false, error }.
 *
 * @param {ArrayBuffer | Uint8Array} bytes
 */
export function decodeReceiptFile(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength > MAX_RECEIPT_BYTES) {
    return Object.freeze({ ok: false, error: "FILE_TOO_LARGE" });
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(view);
    return Object.freeze({ ok: true, text });
  } catch {
    return Object.freeze({ ok: false, error: "FILE_UNREADABLE" });
  }
}

/**
 * Verify one receipt, with an optional predecessor and optional exact
 * prompt and response text. Empty optional fields count as not supplied.
 *
 * @param {{
 *   receiptText: string,
 *   predecessorText?: string,
 *   prompt?: string,
 *   response?: string,
 *   manifest: unknown,
 * }} input
 */
export async function verifyReceiptInput({
  receiptText,
  predecessorText = "",
  prompt = "",
  response = "",
  manifest,
}) {
  if (typeof receiptText !== "string" || receiptText.trim() === "") {
    return Object.freeze({ ok: false, error: "NO_RECEIPT" });
  }
  // The strict parser: exact schema 1.0 or 2.0, size, depth, duplicate keys
  // and Unicode limits. A malformed receipt is a local error, never a verdict.
  const parsed = parseReceiptEnvelope(receiptText);
  if (!parsed.ok) {
    return Object.freeze({ ok: false, error: "MALFORMED_RECEIPT" });
  }
  const envelope = parsed.value;
  const verdict = await verifyReceipt(receiptText, manifest);

  const hasPredecessor =
    typeof predecessorText === "string" && predecessorText.trim() !== "";
  let predecessorError = null;
  if (hasPredecessor && !parseReceiptEnvelope(predecessorText).ok) {
    predecessorError = "MALFORMED_PREDECESSOR";
  }
  const link = await verifyChainLink(
    receiptText,
    manifest,
    hasPredecessor ? predecessorText : undefined,
  );

  const supplied = {};
  if (typeof prompt === "string" && prompt !== "") {
    supplied.prompt = prompt;
  }
  if (typeof response === "string" && response !== "") {
    supplied.response = response;
  }
  const binding = await verifyContentBinding(
    envelope.payload.content_binding,
    supplied,
  );
  const promptVerdict = binding.ok ? binding.value.input : NOT_CHECKED;
  const responseVerdict = binding.ok ? binding.value.output : NOT_CHECKED;

  return Object.freeze({
    ok: true,
    verified: verdict.verified === true,
    schema: verdict.schema,
    payload_hash: verdict.payload_hash,
    key: verdict.key,
    signature: verdict.signature,
    chain: link.chain,
    prompt: promptVerdict,
    response: responseVerdict,
    predecessorError,
    summary: Object.freeze({
      schemaVersion: envelope.payload.schema_version,
      chainScope: envelope.payload.chain_scope,
      sequence: envelope.payload.sequence,
      policyId: envelope.payload.policy.id,
      keyId: envelope.signature.key_id,
      issuedAt: envelope.payload.issued_at,
    }),
  });
}
