// Shared synthetic fixtures for the Task 8.2 tests. No real ARN, account,
// key, request ID or content. No network.

import { p256 } from "@noble/curves/nist.js";

import { encodeBase64 } from "../../lib/crypto/base64.mjs";
import { spkiFingerprint } from "../../lib/crypto/key-manifest.mjs";
import { createKmsReceiptSigner } from "../../lib/server/kms-receipt-signer.mjs";

export const ACCOUNT = "9".repeat(12);
export const KEY_ARN = `arn:aws:kms:eu-west-1:${ACCOUNT}:key/00000000-0000-4000-8000-0000000000a1`;
export const OWNER = "user-CANARY-owner-0001";
export const PROMPT =
  "PROMPT-CANARY what is the capital of the synthetic test country?";
export const ANSWER =
  "ANSWER-CANARY the capital of the synthetic test country is Testville.";
export const APP_VERSION = "a".repeat(40);
export const PROVIDER_REQUEST_ID = "synthetic-provider-request-0001";

const SPKI_PREFIX = Uint8Array.from(
  "3059301306072a8648ce3d020106082a8648ce3d030107034200"
    .match(/../g)
    .map((x) => parseInt(x, 16)),
);

/** A local P-256 key pair standing in for one KMS key. */
export async function makeKey(
  status = "active",
  validFrom = "2030-01-01T00:00:00.000Z",
) {
  const secretKey = p256.utils.randomSecretKey();
  const spki = new Uint8Array([
    ...SPKI_PREFIX,
    ...p256.getPublicKey(secretKey, false),
  ]);
  const keyId = await spkiFingerprint(spki);
  return {
    secretKey,
    keyId,
    entry: {
      key_id: keyId,
      key_spec: "ECC_NIST_P256",
      key_usage: "SIGN_VERIFY",
      algorithm: "ECDSA_SHA_256",
      spki_der: encodeBase64(spki),
      status,
      valid_from: validFrom,
    },
  };
}

export const manifestOf = (...keys) => ({
  schema_version: "1.0",
  keys: keys.map((key) => ({ ...key.entry })),
});

/** RAW + ECDSA_SHA_256 over the message, as KMS does (SHA-256 inside). */
export const signRaw = (message, secretKey) =>
  p256.Signature.fromBytes(
    p256.sign(message, secretKey, { lowS: true }),
    "compact",
  ).toBytes("der");

/**
 * A mocked KMS client. `signWith` is the key that really signs (the key the
 * ARN points to). Records every send.
 */
export function mockKms(signWith, { fail = null } = {}) {
  const log = { sends: [] };
  const createClient = () => ({
    async send(command) {
      log.sends.push(command);
      if (fail) throw Object.assign(new Error("SECRET"), { name: fail });
      return {
        $metadata: { requestId: "req-SECRET" },
        KeyId: KEY_ARN,
        SigningAlgorithm: "ECDSA_SHA_256",
        Signature: signRaw(command.input.Message, signWith.secretKey),
      };
    },
  });
  const timers = { setTimeout: () => 0, clearTimeout: () => {} };
  return {
    log,
    createSigner: (keyId) =>
      createKmsReceiptSigner({ keyArn: KEY_ARN, keyId, createClient, timers }),
  };
}

export const actor = (userId = OWNER) =>
  Object.freeze({ type: "authenticated", userId });

export const inferenceResult = (overrides = {}) =>
  Object.freeze({
    answer: ANSWER,
    providerRequestId: PROVIDER_REQUEST_ID,
    inputTokens: 12,
    outputTokens: 9,
    stopReason: "end_turn",
    ...overrides,
  });

/** Deterministic seams: distinct UUIDs and salts per call. */
export function seams() {
  let n = 0;
  return {
    clock: () => new Date(Date.UTC(2030, 0, 1, 0, 0, 0, 0)),
    generateReceiptId: () => {
      n += 1;
      return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
    },
    randomBytes: (length) => {
      const bytes = new Uint8Array(length);
      bytes[0] = n & 0xff;
      bytes[1] = (n >> 8) & 0xff;
      bytes[2] = 0x5a;
      return bytes;
    },
  };
}

/**
 * In-memory receipts table with the real unique (owner_id, sequence) rule.
 * `barrier` makes the first `barrier` reads wait for each other, so
 * concurrent callers deterministically see the same chain state.
 */
export function memoryStore({ barrier = 0, conflictAlways = false } = {}) {
  const rows = [];
  const log = { reads: 0, inserts: 0, conflicts: 0 };
  let waiting = [];
  return {
    rows,
    log,
    async readLatest(ownerId) {
      log.reads += 1;
      if (log.reads <= barrier) {
        await new Promise((resolve) => {
          waiting.push(resolve);
          if (waiting.length === barrier) {
            for (const release of waiting) release();
            waiting = [];
          }
        });
      }
      const own = rows
        .filter((row) => row.owner_id === ownerId)
        .sort((a, b) => b.sequence - a.sequence);
      return own.length === 0
        ? { ok: true, value: null }
        : {
            ok: true,
            value: {
              sequence: own[0].sequence,
              payloadHash: own[0].payload_hash,
            },
          };
    },
    async insertComplete(row) {
      log.inserts += 1;
      // Yield so concurrent attempts interleave like real round trips.
      await Promise.resolve();
      if (
        conflictAlways ||
        rows.some(
          (r) => r.owner_id === row.owner_id && r.sequence === row.sequence,
        )
      ) {
        log.conflicts += 1;
        return "conflict";
      }
      rows.push({ ...row });
      return "inserted";
    },
  };
}
