// Receipt runtime composition for POST /api/infer (Task 8.2). Server-only.
//
//   receiptRuntimeConfigFrom(env)      -> { ok: true, value } | { ok: false }
//   createReceiptRuntime({ env, manifest, createStore?, createSigner?,
//     importKey? })                    -> Promise<frozen { isReady, create }>
//   serverReceiptRuntime               one async lazy value per instance
//
// Exactly two environment variables are read, by name, and nothing else:
//   SOVEREIGNTY_KMS_KEY_ARN          the exact shape isApprovedKeyArn accepts
//                                    (key/<UUID> in eu-west-1; no alias, no
//                                    multi-Region key, no other partition)
//   SOVEREIGNTY_APPLICATION_VERSION  exactly 40 lowercase hex characters, not
//                                    the all-zero sentinel. This is a
//                                    SHA-shaped check only: nothing here
//                                    proves that the value is a Git commit.
// There is no fallback: no package version, deployment ID, branch,
// timestamp, placeholder or platform variable. Neither value is ever logged
// or returned; the ARN goes only into the KMS signer.
//
// Limitation: a syntactically valid ARN of the wrong key cannot be detected
// here. Such a key's signature fails the post-signature verification against
// the manifest, so no receipt and no answer is released (NO_RECEIPT), but
// admission and Bedrock have already run for that request. A live preflight
// must compare the key's GetPublicKey SPKI fingerprint with the active
// manifest key before any deployment.
//
// The key manifest is the committed public/keys/v1.json, imported statically
// on the server and never fetched over HTTP. It must validate, hold exactly
// one active key, and that key must pass importManifestKey: its key_id is
// the SPKI fingerprint, the SPKI is canonical P-256, and Web Crypto imports
// it. The validated manifest copy goes to the receipt service, and the key's
// key_id configures the signer.
//
// When any check fails, the runtime is "not ready": it builds no store, no
// signer and no service, isReady() is false, and the authenticated pipeline
// refuses with 503 SERVICE_UNAVAILABLE before admission and Bedrock. When all
// pass, building creates the store, the signer factory and the receipt
// service, which open no database connection, create no KMS client and sign
// nothing until the first create(). Nothing runs at import time.

import KEY_MANIFEST_V1 from "../../public/keys/v1.json" with { type: "json" };

import {
  RECEIPT_FAILURES,
  createAuthenticatedReceiptService,
} from "./authenticated-receipt.mjs";
import { isApplicationVersion } from "./authenticated-receipt-payload.mjs";
import { importManifestKey } from "../crypto/key-manifest.mjs";
import {
  createKmsReceiptSigner,
  isApprovedKeyArn,
} from "./kms-receipt-signer.mjs";
import { createAsyncLazyValue } from "./lazy-value.mjs";
import { createReceiptStore } from "./receipt-store.mjs";
import { selectActiveSigningKey } from "./receipt-signing-key.mjs";

export const KMS_KEY_ARN_ENV = "SOVEREIGNTY_KMS_KEY_ARN";
export const APPLICATION_VERSION_ENV = "SOVEREIGNTY_APPLICATION_VERSION";

const NOT_CONFIGURED = Object.freeze({ ok: false });

/** The all-zero sentinel: SHA-shaped but never a real version. */
const ALL_ZERO_VERSION = "0".repeat(40);

/**
 * A SHA-shaped application version: exactly 40 lowercase hex characters,
 * and not the all-zero sentinel. This is a local shape check only; it does
 * not prove that the value is a Git commit, let alone the reviewed one.
 *
 * @param {unknown} value
 */
export function isDeployableApplicationVersion(value) {
  return isApplicationVersion(value) && value !== ALL_ZERO_VERSION;
}

/**
 * Own data property `name` of `env`, read through its descriptor so a getter
 * never runs. Anything else is undefined.
 *
 * @param {unknown} env
 * @param {string} name
 */
function readVariable(env, name) {
  try {
    if (typeof env !== "object" || env === null) {
      return undefined;
    }
    const descriptor = Object.getOwnPropertyDescriptor(env, name);
    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read and validate the two runtime variables. Never throws and never
 * reports which value failed.
 *
 * @param {unknown} env
 */
export function receiptRuntimeConfigFrom(env) {
  const keyArn = readVariable(env, KMS_KEY_ARN_ENV);
  const applicationVersion = readVariable(env, APPLICATION_VERSION_ENV);
  if (
    !isApprovedKeyArn(keyArn) ||
    !isDeployableApplicationVersion(applicationVersion)
  ) {
    return NOT_CONFIGURED;
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      keyArn: /** @type {string} */ (keyArn),
      applicationVersion: /** @type {string} */ (applicationVersion),
    }),
  });
}

const NOT_READY = Object.freeze({
  isReady: () => false,
  async create() {
    return Object.freeze({
      ok: false,
      error: RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
    });
  },
});

/**
 * Build the runtime once. Invalid configuration, an invalid manifest or an
 * active key that fails importManifestKey returns the not-ready runtime
 * without building anything. Never rejects.
 *
 * @param {{
 *   env: unknown,
 *   manifest: unknown,
 *   createStore?: () => { readLatest(ownerId: string): Promise<unknown>, insertComplete(row: object): Promise<unknown> },
 *   createSigner?: (options: { keyArn: string, keyId: string }) => { sign(input: object): Promise<unknown> },
 *   importKey?: typeof importManifestKey,
 * }} options
 */
export async function createReceiptRuntime({
  env,
  manifest,
  createStore = createReceiptStore,
  createSigner = createKmsReceiptSigner,
  importKey = importManifestKey,
}) {
  try {
    const config = receiptRuntimeConfigFrom(env);
    const signingKey = selectActiveSigningKey(manifest);
    if (!config.ok || !signingKey.ok) {
      return NOT_READY;
    }
    const validated = signingKey.value.manifest;
    const keyId = signingKey.value.keyId;
    // Fingerprint, canonical P-256 SPKI and Web Crypto import of the active
    // key, before anything is built.
    const imported = await importKey(
      /** @type {Parameters<typeof importManifestKey>[0]} */ (validated),
      keyId,
    );
    if (
      typeof imported !== "object" ||
      imported === null ||
      imported.ok !== true
    ) {
      return NOT_READY;
    }
    const { keyArn, applicationVersion } = config.value;
    const service = createAuthenticatedReceiptService({
      store: createStore(),
      createSigner: (activeKeyId) =>
        createSigner({ keyArn, keyId: activeKeyId }),
      manifest: validated,
      applicationVersion,
    });
    return Object.freeze({
      isReady: () => true,
      /** @param {unknown} input */
      create: (input) => service.create(input),
    });
  } catch {
    return NOT_READY;
  }
}

/**
 * The one receipt runtime per server instance. The first get() reads the
 * two variables, checks the manifest key and builds the runtime; concurrent
 * first requests share that one initialization, and every later request
 * reuses the result.
 */
export const serverReceiptRuntime = createAsyncLazyValue(() =>
  createReceiptRuntime({ env: process.env, manifest: KEY_MANIFEST_V1 }),
);
