// Receipt runtime composition for POST /api/infer (Tasks 8.2, 8.4, 10.1).
// Server-only.
//
//   receiptRuntimeConfigFrom(env)      -> { ok: true, value } | { ok: false }
//   createReceiptRuntime({ env, manifest, createStore?, createSigner?,
//     importKey? })     -> Promise<frozen { isReady, create, createGuest }>
//   serverReceiptRuntime               one async lazy value per instance
//
// create() is the authenticated receipt service (sign, verify, persist);
// createGuest() is the guest receipt service (sign, verify, never store).
// Both use the same signer, bound to the environment's signing key.
//
// Exactly three environment variables are read, by name, and nothing else:
//   SOVEREIGNTY_KMS_KEY_ARN          the exact shape isApprovedKeyArn accepts
//                                    (key/<UUID> in eu-west-1; no alias, no
//                                    multi-Region key, no other partition)
//   SOVEREIGNTY_APPLICATION_VERSION  exactly 40 lowercase hex characters, not
//                                    the all-zero sentinel. This is a
//                                    SHA-shaped check only: nothing here
//                                    proves that the value is a Git commit.
//   SOVEREIGNTY_SIGNING_KEY_ID       the public key ID of this environment's
//                                    signing key: a strict 32-byte base64url
//                                    SPKI fingerprint (design section 6.5).
// There is no fallback: no package version, deployment ID, branch,
// timestamp, placeholder or platform variable. Neither value is ever logged
// or returned; the ARN goes only into the KMS signer.
//
// Limitation: a syntactically valid ARN of the wrong key cannot be detected
// here, and neither can a valid key ID paired with another environment's
// ARN. Such a signature fails the post-signature verification against the
// selected key, so no receipt and no answer is released (NO_RECEIPT), but
// admission and Bedrock have already run for that request. A live preflight
// must compare the key's GetPublicKey SPKI fingerprint with the selected
// manifest key before any deployment.
//
// The key manifest is the committed public/keys/v1.json, imported statically
// on the server and never fetched over HTTP. It may hold several active
// keys (one per environment). It must validate, hold exactly one key with
// the configured key ID, that key must be active, and it must pass
// importManifestKey: its key_id is the SPKI fingerprint, the SPKI is
// canonical P-256, and Web Crypto imports it. A missing, malformed, unknown
// or retired key ID is not ready; no other key is ever tried. The validated
// manifest copy goes to both receipt services, and the selected key_id
// configures the signer.
//
// The runtime reports ready only after, in this order:
//   1. environment shape validation;
//   2. manifest structural validation;
//   3. signing-key selection by the configured key ID;
//   4. importManifestKey, and a complete result: exactly { ok: true, value }
//      with a real, non-extractable public ECDSA P-256 CryptoKey whose only
//      usage is "verify";
//   5. createStore() once, and a narrow store: exactly readLatest and
//      insertComplete, both functions;
//   6. createSigner() once with the validated key ARN and selected key ID,
//      and a narrow signer: exactly sign, a function;
//   7. construction of the authenticated receipt service with that store,
//      and of the guest receipt service without any store, each with a
//      signer factory that returns that signer only for the exact selected
//      key ID.
// Any failure returns the not-ready runtime: isReady() is false and the
// pipeline refuses with 503 SERVICE_UNAVAILABLE before
// admission and Bedrock. Validating the store and signer wrappers opens no
// database connection and creates no KMS client; both are created lazily on
// first use. Nothing runs at import time.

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
import { createGuestReceiptService } from "./guest-receipt.mjs";
import { createAsyncLazyValue } from "./lazy-value.mjs";
import { createReceiptStore } from "./receipt-store.mjs";
import { selectSigningKey } from "./receipt-signing-key.mjs";
import { isBase64Url32 } from "../schema/primitives.mjs";
import { readStrictData } from "./strict-data.mjs";

export const KMS_KEY_ARN_ENV = "SOVEREIGNTY_KMS_KEY_ARN";
export const APPLICATION_VERSION_ENV = "SOVEREIGNTY_APPLICATION_VERSION";
export const SIGNING_KEY_ID_ENV = "SOVEREIGNTY_SIGNING_KEY_ID";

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
 * Read and validate the three runtime variables. Never throws and never
 * reports which value failed.
 *
 * @param {unknown} env
 */
export function receiptRuntimeConfigFrom(env) {
  const keyArn = readVariable(env, KMS_KEY_ARN_ENV);
  const applicationVersion = readVariable(env, APPLICATION_VERSION_ENV);
  const signingKeyId = readVariable(env, SIGNING_KEY_ID_ENV);
  if (
    !isApprovedKeyArn(keyArn) ||
    !isDeployableApplicationVersion(applicationVersion) ||
    !isBase64Url32(signingKeyId)
  ) {
    return NOT_CONFIGURED;
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      keyArn: /** @type {string} */ (keyArn),
      applicationVersion: /** @type {string} */ (applicationVersion),
      signingKeyId: /** @type {string} */ (signingKeyId),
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
  async createGuest() {
    return Object.freeze({
      ok: false,
      error: RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
    });
  },
});

const IMPORT_RESULT_KEYS = Object.freeze(["ok", "value"]);
const STORE_KEYS = Object.freeze(["insertComplete", "readLatest"]);
const SIGNER_KEYS = Object.freeze(["sign"]);
const SERVICE_KEYS = Object.freeze(["create"]);

/**
 * True only for a real Web Crypto public ECDSA P-256 verification key that
 * is not extractable. The CryptoKey getters are brand-checked, so a fake
 * object (even one with CryptoKey.prototype) throws and is refused.
 *
 * @param {unknown} key
 */
export function isVerificationCryptoKey(key) {
  try {
    if (!(key instanceof globalThis.CryptoKey)) {
      return false;
    }
    const algorithm = /** @type {EcKeyAlgorithm} */ (key.algorithm);
    const usages = key.usages;
    return (
      key.type === "public" &&
      key.extractable === false &&
      algorithm.name === "ECDSA" &&
      algorithm.namedCurve === "P-256" &&
      Array.isArray(usages) &&
      usages.length === 1 &&
      usages[0] === "verify"
    );
  } catch {
    return false;
  }
}

/**
 * The importManifestKey result is exactly { ok: true, value: CryptoKey }.
 *
 * @param {unknown} imported
 */
function isImportedVerificationKey(imported) {
  const result = readStrictData(imported, IMPORT_RESULT_KEYS);
  return (
    result !== null &&
    result.ok === true &&
    isVerificationCryptoKey(result.value)
  );
}

/**
 * The narrow product of a factory: exactly `keys`, each a function, or
 * null. Never calls the functions.
 *
 * @param {unknown} product
 * @param {readonly string[]} keys
 */
function narrowFunctions(product, keys) {
  const record = readStrictData(product, keys);
  if (
    record === null ||
    keys.some((key) => typeof record[key] !== "function")
  ) {
    return null;
  }
  return record;
}

/**
 * Build the runtime once, in the order listed at the top of this module.
 * Any failed step returns the not-ready runtime. Never rejects.
 * `createService` is a test seam; production uses the receipt service.
 *
 * @param {{
 *   env: unknown,
 *   manifest: unknown,
 *   createStore?: () => { readLatest(ownerId: string): Promise<unknown>, insertComplete(row: object): Promise<unknown> },
 *   createSigner?: (options: { keyArn: string, keyId: string }) => { sign(input: object): Promise<unknown> },
 *   importKey?: typeof importManifestKey,
 *   createService?: typeof createAuthenticatedReceiptService,
 *   createGuestService?: typeof createGuestReceiptService,
 * }} options
 */
export async function createReceiptRuntime({
  env,
  manifest,
  createStore = createReceiptStore,
  createSigner = createKmsReceiptSigner,
  importKey = importManifestKey,
  createService = createAuthenticatedReceiptService,
  createGuestService = createGuestReceiptService,
}) {
  try {
    const config = receiptRuntimeConfigFrom(env);
    if (!config.ok) {
      return NOT_READY;
    }
    const { signingKeyId } = config.value;
    const signingKey = selectSigningKey(manifest, signingKeyId);
    if (!signingKey.ok) {
      return NOT_READY;
    }
    const validated = signingKey.value.manifest;
    const keyId = signingKey.value.keyId;
    // 4. Fingerprint, canonical P-256 SPKI and Web Crypto import of the
    //    selected key, and a complete import result.
    const imported = await importKey(
      /** @type {Parameters<typeof importManifestKey>[0]} */ (validated),
      keyId,
    );
    if (!isImportedVerificationKey(imported)) {
      return NOT_READY;
    }
    const { keyArn, applicationVersion } = config.value;
    // 5. The store wrapper, created once; nothing connects yet.
    const store = narrowFunctions(createStore(), STORE_KEYS);
    if (store === null) {
      return NOT_READY;
    }
    // 6. The signer wrapper, created once for the selected key; no KMS
    //    client exists yet.
    const signer = narrowFunctions(
      createSigner({ keyArn, keyId }),
      SIGNER_KEYS,
    );
    if (signer === null) {
      return NOT_READY;
    }
    const validatedStore = Object.freeze({
      readLatest: /** @type {(ownerId: string) => Promise<unknown>} */ (
        store.readLatest
      ),
      insertComplete: /** @type {(row: object) => Promise<unknown>} */ (
        store.insertComplete
      ),
    });
    const validatedSigner = Object.freeze({
      sign: /** @type {(input: object) => Promise<unknown>} */ (signer.sign),
    });
    // 7. The services. Their signer factory returns the validated signer
    //    only for the exact selected key ID; any other ID gets an invalid
    //    candidate. Only the authenticated service receives the store.
    /** @param {unknown} requestedKeyId */
    const signerFor = (requestedKeyId) =>
      requestedKeyId === keyId ? validatedSigner : null;
    const service = narrowFunctions(
      createService({
        store: validatedStore,
        createSigner: signerFor,
        manifest: validated,
        keyId,
        applicationVersion,
      }),
      SERVICE_KEYS,
    );
    const guestService = narrowFunctions(
      createGuestService({
        createSigner: signerFor,
        manifest: validated,
        keyId,
        applicationVersion,
      }),
      SERVICE_KEYS,
    );
    if (service === null || guestService === null) {
      return NOT_READY;
    }
    const create = /** @type {(input: unknown) => Promise<unknown>} */ (
      service.create
    );
    const createGuest = /** @type {(input: unknown) => Promise<unknown>} */ (
      guestService.create
    );
    return Object.freeze({
      isReady: () => true,
      /** @param {unknown} input */
      create: (input) => create(input),
      /** @param {unknown} input */
      createGuest: (input) => createGuest(input),
    });
  } catch {
    return NOT_READY;
  }
}

/**
 * The one receipt runtime per server instance. The first get() reads the
 * three variables, checks the manifest key and builds the runtime; concurrent
 * first requests share that one initialization, and every later request
 * reuses the result.
 */
export const serverReceiptRuntime = createAsyncLazyValue(() =>
  createReceiptRuntime({ env: process.env, manifest: KEY_MANIFEST_V1 }),
);
