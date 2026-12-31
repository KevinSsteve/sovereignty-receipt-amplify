// Receipt runtime composition for POST /api/infer (Task 8.2). Server-only.
//
//   receiptRuntimeConfigFrom(env)      -> { ok: true, value } | { ok: false }
//   createReceiptRuntime({ env, manifest, createStore?, createSigner? })
//     -> frozen { isReady(), create({ actor, prompt, result }) }
//   serverReceiptRuntime               one lazy value per server instance
//
// Exactly two environment variables are read, by name, and nothing else:
//   SOVEREIGNTY_KMS_KEY_ARN          the exact shape isApprovedKeyArn accepts
//                                    (key/<UUID> in eu-west-1; no alias, no
//                                    multi-Region key, no other partition)
//   SOVEREIGNTY_APPLICATION_VERSION  exactly 40 lowercase hex characters, not
//                                    one repeated character (so not all-zero)
// There is no fallback: no package version, deployment ID, branch,
// timestamp, placeholder or platform variable. Neither value is ever logged
// or returned; the ARN goes only into the KMS signer.
//
// The key manifest is the committed public/keys/v1.json, imported statically
// on the server and never fetched over HTTP. It must validate and hold
// exactly one active key, whose key_id configures the signer.
//
// When any of the three is invalid, the runtime is built "not ready": it
// builds no store, no signer and no service, isReady() is false, and the
// authenticated pipeline refuses with 503 SERVICE_UNAVAILABLE before
// admission and Bedrock. When all are valid, building creates the store, the
// signer factory and the receipt service, which open no database connection,
// create no KMS client and sign nothing until the first create(). Nothing
// runs at import time.

import KEY_MANIFEST_V1 from "../../public/keys/v1.json" with { type: "json" };

import {
  RECEIPT_FAILURES,
  createAuthenticatedReceiptService,
} from "./authenticated-receipt.mjs";
import { isApplicationVersion } from "./authenticated-receipt-payload.mjs";
import {
  createKmsReceiptSigner,
  isApprovedKeyArn,
} from "./kms-receipt-signer.mjs";
import { createLazyValue } from "./lazy-value.mjs";
import { createReceiptStore } from "./receipt-store.mjs";
import { selectActiveSigningKey } from "./receipt-signing-key.mjs";

export const KMS_KEY_ARN_ENV = "SOVEREIGNTY_KMS_KEY_ARN";
export const APPLICATION_VERSION_ENV = "SOVEREIGNTY_APPLICATION_VERSION";

const NOT_CONFIGURED = Object.freeze({ ok: false });

/**
 * A deployable application version: 40 lowercase hex characters (a full Git
 * commit SHA) that is not one character repeated, so all-zero and similar
 * placeholders are refused.
 *
 * @param {unknown} value
 */
export function isDeployableApplicationVersion(value) {
  return (
    isApplicationVersion(value) &&
    !/^(.)\1*$/.test(/** @type {string} */ (value))
  );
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
 * Build the runtime once. Invalid configuration or manifest returns the
 * not-ready runtime without building anything.
 *
 * @param {{
 *   env: unknown,
 *   manifest: unknown,
 *   createStore?: () => { readLatest(ownerId: string): Promise<unknown>, insertComplete(row: object): Promise<unknown> },
 *   createSigner?: (options: { keyArn: string, keyId: string }) => { sign(input: object): Promise<unknown> },
 * }} options
 */
export function createReceiptRuntime({
  env,
  manifest,
  createStore = createReceiptStore,
  createSigner = createKmsReceiptSigner,
}) {
  try {
    const config = receiptRuntimeConfigFrom(env);
    const signingKey = selectActiveSigningKey(manifest);
    if (!config.ok || !signingKey.ok) {
      return NOT_READY;
    }
    const { keyArn, applicationVersion } = config.value;
    const service = createAuthenticatedReceiptService({
      store: createStore(),
      createSigner: (keyId) => createSigner({ keyArn, keyId }),
      manifest,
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
 * two variables and builds the runtime; every later request reuses it.
 */
export const serverReceiptRuntime = createLazyValue(() =>
  createReceiptRuntime({ env: process.env, manifest: KEY_MANIFEST_V1 }),
);
