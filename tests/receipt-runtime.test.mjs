// Tasks 8.2, 8.4 and 10.1: the receipt runtime composition (configuration,
// signing-key selection, manifest and lazy construction). Mocks only: no database, no KMS, no network.

// Tripwires first: installed before any module under test evaluates.
import { consoleCalls, network } from "./helpers/tripwires.mjs";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { encodeBase64 } from "../lib/crypto/base64.mjs";
import {
  importManifestKey,
  spkiFingerprint,
} from "../lib/crypto/key-manifest.mjs";
import { createAsyncLazyValue } from "../lib/server/lazy-value.mjs";

import { RECEIPT_FAILURES } from "../lib/server/authenticated-receipt.mjs";
import { createKmsReceiptSigner } from "../lib/server/kms-receipt-signer.mjs";
import {
  APPLICATION_VERSION_ENV,
  KMS_KEY_ARN_ENV,
  SIGNING_KEY_ID_ENV,
  createReceiptRuntime,
  isDeployableApplicationVersion,
  isVerificationCryptoKey,
  receiptRuntimeConfigFrom,
  serverReceiptRuntime,
} from "../lib/server/receipt-runtime.mjs";
import { createReceiptStore } from "../lib/server/receipt-store.mjs";
import { verifyReceipt } from "../lib/crypto/receipt-verifier.mjs";
import { RUNTIME_APP_VERSION, narrowStore } from "./helpers/infer-fixtures.mjs";
import {
  ACCOUNT,
  ANSWER,
  KEY_ARN,
  PROMPT,
  actor,
  inferenceResult,
  makeKey,
  manifestOf,
  memoryStore,
  mockKms,
} from "./helpers/receipt-fixtures.mjs";

const COMMITTED = JSON.parse(
  readFileSync(new URL("../public/keys/v1.json", import.meta.url), "utf8"),
);
const COMMITTED_KEY_ID = COMMITTED.keys.find(
  (key) => key.status === "active",
).key_id;

const validEnv = (overrides = {}) => ({
  [KMS_KEY_ARN_ENV]: KEY_ARN,
  [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
  [SIGNING_KEY_ID_ENV]: COMMITTED_KEY_ID,
  ...overrides,
});
/** The valid environment for a synthetic manifest key. */
const envFor = (key) => validEnv({ [SIGNING_KEY_ID_ENV]: key.keyId });

/** Spies that prove nothing is built, connected or signed. */
function spies() {
  const calls = { store: 0, signer: [], connector: 0, pgClient: 0, kms: 0 };
  return {
    calls,
    createStore: () => {
      calls.store += 1;
      return createReceiptStore({
        createConnector: () => {
          calls.connector += 1;
          throw new Error("no database in tests");
        },
        PgClient: class {
          constructor() {
            calls.pgClient += 1;
          }
        },
      });
    },
    createSigner: (options) => {
      calls.signer.push(options);
      return createKmsReceiptSigner({
        ...options,
        createClient: () => {
          calls.kms += 1;
          throw new Error("no KMS in tests");
        },
      });
    },
  };
}

test("the three variable names are fixed", () => {
  assert.equal(KMS_KEY_ARN_ENV, "SOVEREIGNTY_KMS_KEY_ARN");
  assert.equal(APPLICATION_VERSION_ENV, "SOVEREIGNTY_APPLICATION_VERSION");
  assert.equal(SIGNING_KEY_ID_ENV, "SOVEREIGNTY_SIGNING_KEY_ID");
});

test("a valid configuration is returned frozen, with all three values exact", () => {
  const config = receiptRuntimeConfigFrom(validEnv());
  assert.equal(config.ok, true);
  assert.deepEqual(config.value, {
    keyArn: KEY_ARN,
    applicationVersion: RUNTIME_APP_VERSION,
    signingKeyId: COMMITTED_KEY_ID,
  });
  assert.ok(Object.isFrozen(config) && Object.isFrozen(config.value));
});

const BAD_ARNS = [
  undefined,
  "",
  42,
  `arn:aws:kms:eu-west-1:${ACCOUNT}:alias/sovereignty-receipt`,
  "alias/sovereignty-receipt",
  "00000000-0000-4000-8000-0000000000a1",
  KEY_ARN.replace("eu-west-1", "eu-central-1"),
  KEY_ARN.replace("arn:aws:", "arn:aws-cn:"),
  KEY_ARN.replace("key/", "key/mrk-"),
  KEY_ARN.toUpperCase(),
  ` ${KEY_ARN}`,
  `${KEY_ARN}\n`,
  KEY_ARN.replace(ACCOUNT, "9".repeat(11)),
];
for (const value of BAD_ARNS) {
  test(`key ARN ${JSON.stringify(value)} is refused with no fallback`, () => {
    const env = validEnv({ [KMS_KEY_ARN_ENV]: value });
    if (value === undefined) delete env[KMS_KEY_ARN_ENV];
    assert.deepEqual(receiptRuntimeConfigFrom(env), { ok: false });
  });
}

const BAD_VERSIONS = [
  undefined,
  "",
  null,
  0,
  "0".repeat(40),
  RUNTIME_APP_VERSION.slice(1),
  `${RUNTIME_APP_VERSION}0`,
  RUNTIME_APP_VERSION.toUpperCase(),
  ` ${RUNTIME_APP_VERSION}`,
  "0.1.0",
  "main",
  "dmi0py8xdf",
  "2026-12-31T00:00:00Z",
  "PLACEHOLDER",
  RUNTIME_APP_VERSION.slice(0, 7),
];
for (const value of BAD_VERSIONS) {
  test(`application version ${JSON.stringify(value)} is refused with no fallback`, () => {
    const env = validEnv({ [APPLICATION_VERSION_ENV]: value });
    if (value === undefined) delete env[APPLICATION_VERSION_ENV];
    assert.deepEqual(receiptRuntimeConfigFrom(env), { ok: false });
    assert.equal(isDeployableApplicationVersion(value), false);
  });
}

const BAD_KEY_IDS = [
  undefined,
  "",
  null,
  0,
  COMMITTED_KEY_ID.slice(1),
  `${COMMITTED_KEY_ID}A`,
  `${COMMITTED_KEY_ID}=`,
  ` ${COMMITTED_KEY_ID}`,
  `${COMMITTED_KEY_ID}\n`,
  COMMITTED_KEY_ID.replace(/_/g, "/"),
  COMMITTED_KEY_ID.replace(/.$/, "5"),
  "preview",
  "default",
  [COMMITTED_KEY_ID],
];
for (const value of BAD_KEY_IDS) {
  test(`signing key ID ${JSON.stringify(value)} is refused with no fallback`, () => {
    const env = validEnv({ [SIGNING_KEY_ID_ENV]: value });
    if (value === undefined) delete env[SIGNING_KEY_ID_ENV];
    assert.deepEqual(receiptRuntimeConfigFrom(env), { ok: false });
  });
}

test("platform and package variables are never a fallback", () => {
  const env = {
    [KMS_KEY_ARN_ENV]: KEY_ARN,
    [SIGNING_KEY_ID_ENV]: COMMITTED_KEY_ID,
    AWS_COMMIT_ID: RUNTIME_APP_VERSION,
    AWS_BRANCH: "main",
    AWS_JOB_ID: "1",
    npm_package_version: "0.1.0",
    VERCEL_GIT_COMMIT_SHA: RUNTIME_APP_VERSION,
    GIT_COMMIT: RUNTIME_APP_VERSION,
  };
  assert.deepEqual(receiptRuntimeConfigFrom(env), { ok: false });
  // No key ID means no key, even with a complete ARN and version and a
  // single active key in the manifest.
  assert.deepEqual(
    receiptRuntimeConfigFrom({
      [KMS_KEY_ARN_ENV]: KEY_ARN,
      [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
      ACTIVE_KEY_ID: COMMITTED_KEY_ID,
      KEY_ID: COMMITTED_KEY_ID,
    }),
    { ok: false },
  );
});

test("exactly the three named variables are read, through descriptors only", () => {
  const touched = [];
  let getterRuns = 0;
  const target = validEnv({ OTHER_SECRET: "OTHER-CANARY" });
  Object.defineProperty(target, "GETTER", {
    get() {
      getterRuns += 1;
      return "x";
    },
    enumerable: true,
  });
  const env = new Proxy(target, {
    get(t, name) {
      touched.push(["get", name]);
      return t[name];
    },
    getOwnPropertyDescriptor(t, name) {
      touched.push(["descriptor", name]);
      return Object.getOwnPropertyDescriptor(t, name);
    },
    ownKeys(t) {
      touched.push(["ownKeys"]);
      return Reflect.ownKeys(t);
    },
    has(t, name) {
      touched.push(["has", name]);
      return name in t;
    },
  });
  assert.equal(receiptRuntimeConfigFrom(env).ok, true);
  assert.deepEqual(touched, [
    ["descriptor", KMS_KEY_ARN_ENV],
    ["descriptor", APPLICATION_VERSION_ENV],
    ["descriptor", SIGNING_KEY_ID_ENV],
  ]);
  assert.equal(getterRuns, 0);
});

test("an accessor variable is refused without running the getter", () => {
  let runs = 0;
  const env = validEnv();
  Object.defineProperty(env, KMS_KEY_ARN_ENV, {
    get() {
      runs += 1;
      return KEY_ARN;
    },
  });
  assert.deepEqual(receiptRuntimeConfigFrom(env), { ok: false });
  assert.equal(runs, 0);
  for (const env of [null, undefined, "x", 1]) {
    assert.deepEqual(receiptRuntimeConfigFrom(env), { ok: false });
  }
});

test("a valid configuration builds once: store, signer factory, service; nothing connects or signs", async () => {
  const { calls, createStore, createSigner } = spies();
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore,
    createSigner,
  });
  assert.equal(runtime.isReady(), true);
  assert.equal(runtime.isReady(), true);
  assert.equal(calls.store, 1);
  assert.deepEqual(calls.signer, [
    { keyArn: KEY_ARN, keyId: COMMITTED_KEY_ID },
  ]);
  assert.equal(calls.connector, 0, "no database connection at build");
  assert.equal(calls.pgClient, 0);
  assert.equal(calls.kms, 0, "no KMS client at build");
  assert.deepEqual(network.attempts, []);
});

test("the runtime exposes only isReady, create and createGuest, and never the ARN or version", async () => {
  const { createStore, createSigner } = spies();
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore,
    createSigner,
  });
  assert.ok(Object.isFrozen(runtime));
  assert.deepEqual(Object.keys(runtime).sort(), [
    "create",
    "createGuest",
    "isReady",
  ]);
  assert.deepEqual(Object.getOwnPropertyNames(runtime).sort(), [
    "create",
    "createGuest",
    "isReady",
  ]);
  const text = JSON.stringify(runtime) ?? "";
  assert.doesNotMatch(text, new RegExp(`${ACCOUNT}|${RUNTIME_APP_VERSION}`));
});

for (const [label, env, manifest] of [
  [
    "a missing key ARN",
    { [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION },
    null,
  ],
  [
    "an all-zero version",
    validEnv({ [APPLICATION_VERSION_ENV]: "0".repeat(40) }),
    null,
  ],
  ["an invalid manifest", validEnv(), { schema_version: "1.0", keys: [] }],
  ["a manifest with an extra field", validEnv(), { ...COMMITTED, extra: 1 }],
  [
    "no active key",
    validEnv(),
    {
      ...COMMITTED,
      keys: COMMITTED.keys.map((k) => ({ ...k, status: "retired" })),
    },
  ],
  [
    "a missing signing key ID",
    {
      [KMS_KEY_ARN_ENV]: KEY_ARN,
      [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
    },
    null,
  ],
  [
    "a malformed signing key ID",
    validEnv({ [SIGNING_KEY_ID_ENV]: `${COMMITTED_KEY_ID}=` }),
    null,
  ],
  [
    "an unknown signing key ID",
    validEnv({ [SIGNING_KEY_ID_ENV]: "A".repeat(43) }),
    null,
  ],
  [
    "a retired signing key ID",
    validEnv(),
    {
      ...COMMITTED,
      keys: COMMITTED.keys.map((k) => ({ ...k, status: "retired" })),
    },
  ],
]) {
  test(`${label} builds a not-ready runtime that builds nothing`, async () => {
    const { calls, createStore, createSigner } = spies();
    const runtime = await createReceiptRuntime({
      env,
      manifest: manifest ?? COMMITTED,
      createStore,
      createSigner,
    });
    assert.equal(runtime.isReady(), false);
    assert.equal(calls.store, 0);
    assert.deepEqual(calls.signer, []);
    const created = await runtime.create({
      actor: actor(),
      prompt: PROMPT,
      result: inferenceResult(),
    });
    assert.deepEqual(created, {
      ok: false,
      error: RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
    });
    const guest = await runtime.createGuest({
      actor: { type: "guest" },
      prompt: PROMPT,
      result: inferenceResult(),
    });
    assert.deepEqual(guest, {
      ok: false,
      error: RECEIPT_FAILURES.SERVICE_UNAVAILABLE,
    });
    assert.doesNotMatch(JSON.stringify(created), /ANSWER-CANARY|arn:/);
  });
}

test("two active keys: each configured key ID selects, imports and signs with its own key", async () => {
  const preview = await makeKey("active");
  const production = await makeKey("active", "2030-06-01T00:00:00.000Z");
  const retired = await makeKey("retired", "2029-01-01T00:00:00.000Z");
  const manifest = manifestOf(preview, retired, production);
  for (const key of [preview, production]) {
    const imports = [];
    const signers = [];
    const store = memoryStore();
    const kms = mockKms(key);
    const runtime = await createReceiptRuntime({
      env: envFor(key),
      manifest,
      createStore: () => narrowStore(store),
      createSigner: (options) => {
        signers.push(options);
        return kms.createSigner(options.keyId);
      },
      importKey: async (validated, keyId) => {
        imports.push(keyId);
        return importManifestKey(validated, keyId);
      },
    });
    assert.equal(runtime.isReady(), true);
    assert.deepEqual(imports, [key.keyId], "readiness imports only that key");
    assert.deepEqual(signers, [{ keyArn: KEY_ARN, keyId: key.keyId }]);
    const created = await runtime.create({
      actor: actor(),
      prompt: PROMPT,
      result: inferenceResult(),
    });
    assert.equal(created.ok, true);
    assert.equal(created.value.envelope.signature.key_id, key.keyId);
    const guest = await runtime.createGuest({
      actor: { type: "guest" },
      prompt: PROMPT,
      result: inferenceResult(),
    });
    assert.equal(guest.ok, true);
    assert.equal(guest.value.envelope.signature.key_id, key.keyId);
    assert.equal(store.rows.length, 1, "only the authenticated receipt");
  }
});

test("two active keys: an unknown, retired or missing key ID is never a fallback", async () => {
  const preview = await makeKey("active");
  const production = await makeKey("active");
  const retired = await makeKey("retired", "2029-01-01T00:00:00.000Z");
  const unknown = await makeKey("active");
  const manifest = manifestOf(preview, retired, production);
  for (const env of [
    envFor(unknown),
    envFor(retired),
    validEnv({ [SIGNING_KEY_ID_ENV]: undefined }),
    validEnv({ [SIGNING_KEY_ID_ENV]: preview.keyId.slice(0, 42) }),
  ]) {
    const { calls, createStore, createSigner } = spies();
    const imports = [];
    const runtime = await createReceiptRuntime({
      env,
      manifest,
      createStore,
      createSigner,
      importKey: async (...args) => {
        imports.push(args);
        return importManifestKey(...args);
      },
    });
    assert.equal(runtime.isReady(), false);
    assert.equal(imports.length, 0);
    assert.equal(calls.store, 0);
    assert.deepEqual(calls.signer, []);
  }
});

test("a throwing store factory builds a not-ready runtime", async () => {
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore: () => {
      throw new Error("RAW-ERROR-CANARY");
    },
  });
  assert.equal(runtime.isReady(), false);
});

test("create() signs with the configured ARN and the manifest key, and persists before answering", async () => {
  const key = await makeKey("active");
  const manifest = manifestOf(key);
  const kms = mockKms(key);
  const store = memoryStore();
  const signers = [];
  const runtime = await createReceiptRuntime({
    env: envFor(key),
    manifest,
    createStore: () => narrowStore(store),
    createSigner: (options) => {
      signers.push(options);
      return kms.createSigner(options.keyId);
    },
  });
  assert.deepEqual(signers, [{ keyArn: KEY_ARN, keyId: key.keyId }]);
  const created = await runtime.create({
    actor: actor(),
    prompt: PROMPT,
    result: inferenceResult(),
  });
  assert.equal(created.ok, true);
  assert.equal(created.value.answer, ANSWER);
  assert.equal(store.rows.length, 1);
  assert.equal(kms.log.sends.length, 1);
  assert.equal(kms.log.sends[0].input.KeyId, KEY_ARN);
  assert.equal(
    created.value.envelope.payload.application.version,
    RUNTIME_APP_VERSION,
  );
  const verdict = await verifyReceipt(created.value.envelope, manifest);
  assert.equal(verdict.verified, true);
});

test("serverReceiptRuntime is one async lazy value: nothing at import, one build per instance", async () => {
  const saved = {
    arn: process.env[KMS_KEY_ARN_ENV],
    version: process.env[APPLICATION_VERSION_ENV],
    keyId: process.env[SIGNING_KEY_ID_ENV],
  };
  delete process.env[KMS_KEY_ARN_ENV];
  delete process.env[APPLICATION_VERSION_ENV];
  delete process.env[SIGNING_KEY_ID_ENV];
  try {
    const pending = serverReceiptRuntime.get();
    assert.ok(pending instanceof Promise);
    assert.equal(serverReceiptRuntime.get(), pending, "one shared promise");
    const first = await pending;
    assert.equal(first.isReady(), false, "fails closed without variables");
    process.env[KMS_KEY_ARN_ENV] = KEY_ARN;
    process.env[APPLICATION_VERSION_ENV] = RUNTIME_APP_VERSION;
    process.env[SIGNING_KEY_ID_ENV] = COMMITTED_KEY_ID;
    assert.equal(await serverReceiptRuntime.get(), first, "built once, reused");
  } finally {
    for (const [name, value] of [
      [KMS_KEY_ARN_ENV, saved.arn],
      [APPLICATION_VERSION_ENV, saved.version],
      [SIGNING_KEY_ID_ENV, saved.keyId],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("the async lazy value shares one initialization between concurrent callers", async () => {
  let runs = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const lazy = createAsyncLazyValue(async () => {
    runs += 1;
    await gate;
    return { value: runs };
  });
  const callers = [lazy.get(), lazy.get(), lazy.get()];
  assert.equal(runs, 1);
  release();
  const values = await Promise.all(callers);
  assert.equal(values[0], values[1]);
  assert.equal(values[1], values[2]);
  assert.equal(await lazy.get(), values[0]);
  assert.equal(runs, 1);
});

test("a rejected initialization is not cached, and a sync throw becomes a rejection", async () => {
  let runs = 0;
  const lazy = createAsyncLazyValue(() => {
    runs += 1;
    if (runs === 1) throw new Error("first fails");
    return Promise.resolve("ok");
  });
  await assert.rejects(lazy.get());
  assert.equal(await lazy.get(), "ok");
  assert.equal(await lazy.get(), "ok");
  assert.equal(runs, 2);
});

// Manifest key import: fingerprint, canonical P-256 SPKI, Web Crypto.

/** A manifest whose single active entry has the given SPKI bytes and ID. */
const manifestWith = (spki, keyId) => ({
  schema_version: "1.0",
  keys: [
    {
      key_id: keyId,
      key_spec: "ECC_NIST_P256",
      key_usage: "SIGN_VERIFY",
      algorithm: "ECDSA_SHA_256",
      spki_der: encodeBase64(spki),
      status: "active",
      valid_from: "2030-01-01T00:00:00.000Z",
    },
  ],
});
const spkiOf = (key) =>
  Uint8Array.from(Buffer.from(key.entry.spki_der, "base64"));
async function exportedSpki(algorithm) {
  const pair = await crypto.subtle.generateKey(algorithm, true, [
    "sign",
    "verify",
  ]);
  return new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
}

test("the committed manifest passes importManifestKey and builds a ready runtime", async () => {
  const imported = await importManifestKey(COMMITTED, COMMITTED_KEY_ID);
  assert.equal(imported.ok, true);
  const seen = [];
  const { createStore, createSigner } = spies();
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore,
    createSigner,
    importKey: async (manifest, keyId) => {
      seen.push([manifest, keyId]);
      return importManifestKey(manifest, keyId);
    },
  });
  assert.equal(runtime.isReady(), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][1], COMMITTED_KEY_ID);
  assert.notEqual(seen[0][0], COMMITTED, "the validated copy, not the input");
  assert.ok(Object.isFrozen(seen[0][0]) && Object.isFrozen(seen[0][0].keys));
  assert.deepEqual(seen[0][0], COMMITTED);
});

const KEY_CASES = [
  [
    "a fingerprint mismatch",
    async () => {
      const key = await makeKey("active");
      return manifestWith(spkiOf(key), "A".repeat(43));
    },
  ],
  [
    "a stale key ID (the previous key's fingerprint over a new SPKI)",
    async () => {
      const previous = await makeKey("active");
      const next = await makeKey("active");
      return manifestWith(spkiOf(next), previous.keyId);
    },
  ],
  [
    "a malformed SPKI with a matching fingerprint",
    async () => {
      const bytes = crypto.getRandomValues(new Uint8Array(91));
      return manifestWith(bytes, await spkiFingerprint(bytes));
    },
  ],
  [
    "a P-384 SPKI with a matching fingerprint",
    async () => {
      const spki = await exportedSpki({ name: "ECDSA", namedCurve: "P-384" });
      return manifestWith(spki, await spkiFingerprint(spki));
    },
  ],
  [
    "an Ed25519 SPKI with a matching fingerprint",
    async () => {
      const spki = await exportedSpki({ name: "Ed25519" });
      return manifestWith(spki, await spkiFingerprint(spki));
    },
  ],
  [
    "a non-canonical P-256 SPKI (trailing byte) with a matching fingerprint",
    async () => {
      const key = await makeKey("active");
      const spki = new Uint8Array([...spkiOf(key), 0]);
      return manifestWith(spki, await spkiFingerprint(spki));
    },
  ],
];
for (const [label, build] of KEY_CASES) {
  test(`${label} builds a not-ready runtime: no store, no signer`, async () => {
    const manifest = await build();
    const keyId = manifest.keys[0].key_id;
    assert.equal((await importManifestKey(manifest, keyId)).ok, false);
    const { calls, createStore, createSigner } = spies();
    const runtime = await createReceiptRuntime({
      env: validEnv({ [SIGNING_KEY_ID_ENV]: keyId }),
      manifest,
      createStore,
      createSigner,
    });
    assert.equal(runtime.isReady(), false);
    assert.equal(calls.store, 0);
    assert.deepEqual(calls.signer, []);
    assert.equal(calls.kms, 0);
  });
}

for (const [label, importKey] of [
  [
    "an import failure result",
    async () => ({ ok: false, error: "INVALID_KEY" }),
  ],
  [
    "a rejected import",
    async () => {
      throw new Error("RAW-ERROR-CANARY");
    },
  ],
  ["a malformed import result", async () => ({ ok: "true" })],
  ["a null import result", async () => null],
]) {
  test(`${label} builds a not-ready runtime: no store, no signer`, async () => {
    const { calls, createStore, createSigner } = spies();
    const runtime = await createReceiptRuntime({
      env: validEnv(),
      manifest: COMMITTED,
      createStore,
      createSigner,
      importKey,
    });
    assert.equal(runtime.isReady(), false);
    assert.equal(calls.store, 0);
    assert.deepEqual(calls.signer, []);
  });
}

test("an invalid manifest never reaches the key import", async () => {
  const seen = [];
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: { schema_version: "1.0", keys: [] },
    importKey: async (...args) => {
      seen.push(args);
      return { ok: true };
    },
  });
  assert.equal(runtime.isReady(), false);
  assert.equal(seen.length, 0);
});

test("the service uses the validated copy: later input mutation has no effect", async () => {
  const key = await makeKey("active");
  const manifest = manifestOf(key);
  const kms = mockKms(key);
  const runtime = await createReceiptRuntime({
    env: envFor(key),
    manifest,
    createStore: () => narrowStore(memoryStore()),
    createSigner: ({ keyId }) => kms.createSigner(keyId),
  });
  const other = await makeKey("active");
  manifest.keys[0].spki_der = other.entry.spki_der;
  manifest.keys[0].key_id = other.keyId;
  const created = await runtime.create({
    actor: actor(),
    prompt: PROMPT,
    result: inferenceResult(),
  });
  assert.equal(created.ok, true);
  assert.equal(created.value.envelope.signature.key_id, key.keyId);
});

test("SHA-shaped values other than all-zero are accepted, repeated characters included", () => {
  for (const value of [
    RUNTIME_APP_VERSION,
    "a".repeat(40),
    "f".repeat(40),
    "1".repeat(40),
    `${"0".repeat(39)}1`,
  ]) {
    assert.equal(isDeployableApplicationVersion(value), true, value);
    const env = validEnv({ [APPLICATION_VERSION_ENV]: value });
    assert.equal(receiptRuntimeConfigFrom(env).ok, true, value);
  }
});

// --- The complete importManifestKey result: a real verification CryptoKey ---

const P256 = { name: "ECDSA", namedCurve: "P-256" };
async function publicKey(
  algorithm = P256,
  { extractable = false, usages = ["verify"], importAs = algorithm } = {},
) {
  const pair = await crypto.subtle.generateKey(algorithm, true, [
    "sign",
    "verify",
  ]);
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  return crypto.subtle.importKey("spki", spki, importAs, extractable, usages);
}

const IMPORT_RESULTS = [
  ["{ ok: true } with no value", async () => ({ ok: true })],
  ["{ ok: true, value: null }", async () => ({ ok: true, value: null })],
  [
    "{ ok: true, value: undefined }",
    async () => ({ ok: true, value: undefined }),
  ],
  [
    "a plain fake key object",
    async () => ({
      ok: true,
      value: {
        type: "public",
        extractable: false,
        algorithm: { name: "ECDSA", namedCurve: "P-256" },
        usages: ["verify"],
      },
    }),
  ],
  [
    "a fake key with the CryptoKey prototype",
    async () => ({ ok: true, value: Object.create(CryptoKey.prototype) }),
  ],
  [
    "a P-384 key",
    async () => ({
      ok: true,
      value: await publicKey({ name: "ECDSA", namedCurve: "P-384" }),
    }),
  ],
  [
    "an extractable P-256 key",
    async () => ({
      ok: true,
      value: await publicKey(P256, { extractable: true }),
    }),
  ],
  [
    "a P-256 key with no usage",
    async () => ({ ok: true, value: await publicKey(P256, { usages: [] }) }),
  ],
  [
    "an ECDH P-256 key",
    async () => ({
      ok: true,
      value: await publicKey(P256, {
        usages: [],
        importAs: { name: "ECDH", namedCurve: "P-256" },
      }),
    }),
  ],
  [
    "a private key",
    async () => {
      const pair = await crypto.subtle.generateKey(P256, false, [
        "sign",
        "verify",
      ]);
      return { ok: true, value: pair.privateKey };
    },
  ],
  [
    "an extra result field",
    async () => ({ ok: true, value: await publicKey(), extra: 1 }),
  ],
  [
    "an accessor value",
    async () => {
      const key = await publicKey();
      const result = { ok: true };
      Object.defineProperty(result, "value", {
        get: () => key,
        enumerable: true,
      });
      return result;
    },
  ],
  [
    "a symbol field",
    async () => ({ ok: true, value: await publicKey(), [Symbol("x")]: 1 }),
  ],
  [
    "a Proxy result",
    async () => new Proxy({ ok: true, value: await publicKey() }, {}),
  ],
  [
    "ok: false with a real key",
    async () => ({ ok: false, value: await publicKey() }),
  ],
];
for (const [label, importKey] of IMPORT_RESULTS) {
  test(`an import result with ${label} builds a not-ready runtime`, async () => {
    const { calls, createStore, createSigner } = spies();
    const runtime = await createReceiptRuntime({
      env: validEnv(),
      manifest: COMMITTED,
      createStore,
      createSigner,
      importKey,
    });
    assert.equal(runtime.isReady(), false);
    assert.equal(calls.store, 0);
    assert.deepEqual(calls.signer, []);
  });
}

test("the real committed-manifest import yields a valid verification CryptoKey", async () => {
  const imported = await importManifestKey(COMMITTED, COMMITTED_KEY_ID);
  assert.equal(isVerificationCryptoKey(imported.value), true);
  assert.equal(isVerificationCryptoKey(await publicKey()), true);
  assert.equal(
    isVerificationCryptoKey(await publicKey(P256, { extractable: true })),
    false,
  );
  const { createStore, createSigner } = spies();
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore,
    createSigner,
  });
  assert.equal(runtime.isReady(), true);
});

// --- Store and signer products are validated before readiness ---

const BAD_PRODUCTS = [
  ["undefined", () => undefined],
  ["null", () => null],
  ["a function", () => () => {}],
  ["an empty object", () => ({})],
  [
    "a throwing factory",
    () => {
      throw new Error("RAW-ERROR-CANARY");
    },
  ],
  ["a Proxy", (valid) => new Proxy(valid, {})],
  ["an extra field", (valid) => ({ ...valid, rows: [] })],
  [
    "a missing method",
    (valid) => Object.fromEntries(Object.entries(valid).slice(1)),
  ],
  [
    "a non-function method",
    (valid) => Object.fromEntries(Object.keys(valid).map((name) => [name, {}])),
  ],
  [
    "an accessor method",
    (valid) => {
      const out = {};
      for (const [name, fn] of Object.entries(valid)) {
        Object.defineProperty(out, name, { get: () => fn, enumerable: true });
      }
      return out;
    },
  ],
  [
    "a class instance",
    (valid) => {
      class Product {}
      return Object.assign(new Product(), valid);
    },
  ],
  ["a symbol field", (valid) => ({ ...valid, [Symbol("x")]: 1 })],
];

const noop = async () => null;
for (const [label, product] of BAD_PRODUCTS) {
  test(`a store product that is ${label} builds a not-ready runtime`, async () => {
    const created = { store: 0, signer: 0, service: 0 };
    const runtime = await createReceiptRuntime({
      env: validEnv(),
      manifest: COMMITTED,
      createStore: () => {
        created.store += 1;
        return product({ readLatest: noop, insertComplete: noop });
      },
      createSigner: () => {
        created.signer += 1;
        return Object.freeze({ sign: noop });
      },
      createService: () => {
        created.service += 1;
        return Object.freeze({ create: noop });
      },
      createGuestService: () => {
        created.service += 1;
        return Object.freeze({ create: noop });
      },
    });
    assert.equal(runtime.isReady(), false);
    assert.deepEqual(created, { store: 1, signer: 0, service: 0 });
  });

  test(`a signer product that is ${label} builds a not-ready runtime`, async () => {
    const created = { store: 0, signer: 0, service: 0 };
    const runtime = await createReceiptRuntime({
      env: validEnv(),
      manifest: COMMITTED,
      createStore: () => {
        created.store += 1;
        return Object.freeze({ readLatest: noop, insertComplete: noop });
      },
      createSigner: () => {
        created.signer += 1;
        return product({ sign: noop });
      },
      createService: () => {
        created.service += 1;
        return Object.freeze({ create: noop });
      },
      createGuestService: () => {
        created.service += 1;
        return Object.freeze({ create: noop });
      },
    });
    assert.equal(runtime.isReady(), false);
    assert.deepEqual(created, { store: 1, signer: 1, service: 0 });
  });
}

test("validating the real store and signer wrappers connects to nothing", async () => {
  const { calls, createStore, createSigner } = spies();
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore,
    createSigner,
  });
  assert.equal(runtime.isReady(), true);
  assert.equal(calls.connector, 0);
  assert.equal(calls.pgClient, 0);
  assert.equal(calls.kms, 0);
  assert.deepEqual(network.attempts, []);
});

test("the services get the validated store (authenticated only) and a factory bound to the selected key ID", async () => {
  const store = Object.freeze({ readLatest: noop, insertComplete: noop });
  const signer = Object.freeze({ sign: noop });
  const seen = [];
  const seenGuest = [];
  const runtime = await createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore: () => store,
    createSigner: () => signer,
    createService: (options) => {
      seen.push(options);
      return Object.freeze({ create: noop });
    },
    createGuestService: (options) => {
      seenGuest.push(options);
      return Object.freeze({ create: noop });
    },
  });
  assert.equal(runtime.isReady(), true);
  assert.equal(seen.length, 1);
  assert.equal(seenGuest.length, 1);
  const guestOptions = seenGuest[0];
  assert.deepEqual(Object.keys(guestOptions).sort(), [
    "applicationVersion",
    "createSigner",
    "keyId",
    "manifest",
  ]);
  assert.equal(guestOptions.keyId, COMMITTED_KEY_ID);
  assert.equal(guestOptions.manifest, seen[0].manifest);
  assert.equal(
    guestOptions.createSigner(COMMITTED_KEY_ID),
    seen[0].createSigner(COMMITTED_KEY_ID),
    "both services share the one signer",
  );
  assert.equal(guestOptions.createSigner("A".repeat(43)), null);
  const options = seen[0];
  assert.deepEqual(Object.keys(options).sort(), [
    "applicationVersion",
    "createSigner",
    "keyId",
    "manifest",
    "store",
  ]);
  assert.equal(options.keyId, COMMITTED_KEY_ID);
  assert.ok(Object.isFrozen(options.store));
  assert.equal(options.store.readLatest, store.readLatest);
  assert.equal(options.store.insertComplete, store.insertComplete);
  assert.deepEqual(Object.keys(options.store).sort(), [
    "insertComplete",
    "readLatest",
  ]);
  const bound = options.createSigner(COMMITTED_KEY_ID);
  assert.ok(Object.isFrozen(bound));
  assert.deepEqual(Object.keys(bound), ["sign"]);
  assert.equal(bound.sign, signer.sign);
  assert.equal(
    options.createSigner(COMMITTED_KEY_ID),
    bound,
    "the same signer",
  );
  for (const other of [
    "A".repeat(43),
    "",
    undefined,
    null,
    ` ${COMMITTED_KEY_ID}`,
  ]) {
    assert.equal(options.createSigner(other), null, String(other));
  }
});

test("a malformed service builds a not-ready runtime", async () => {
  for (const service of [
    undefined,
    {},
    { create: 1 },
    { create: noop, extra: 1 },
  ]) {
    for (const guest of [false, true]) {
      const runtime = await createReceiptRuntime({
        env: validEnv(),
        manifest: COMMITTED,
        createStore: () =>
          Object.freeze({ readLatest: noop, insertComplete: noop }),
        createSigner: () => Object.freeze({ sign: noop }),
        ...(guest
          ? { createGuestService: () => service }
          : { createService: () => service }),
      });
      assert.equal(runtime.isReady(), false);
    }
  }
});

test("each factory runs exactly once during a shared async initialization", async () => {
  const counts = { importKey: 0, store: 0, signer: 0, service: 0 };
  const lazy = createAsyncLazyValue(() =>
    createReceiptRuntime({
      env: validEnv(),
      manifest: COMMITTED,
      importKey: async (...args) => {
        counts.importKey += 1;
        return importManifestKey(...args);
      },
      createStore: () => {
        counts.store += 1;
        return Object.freeze({ readLatest: noop, insertComplete: noop });
      },
      createSigner: () => {
        counts.signer += 1;
        return Object.freeze({ sign: noop });
      },
      createService: (options) => {
        counts.service += 1;
        assert.ok(options);
        return Object.freeze({ create: noop });
      },
    }),
  );
  const runtimes = await Promise.all([lazy.get(), lazy.get(), lazy.get()]);
  assert.equal(runtimes[0].isReady(), true);
  assert.equal(runtimes[0], runtimes[1]);
  assert.equal(runtimes[1], runtimes[2]);
  assert.deepEqual(counts, { importKey: 1, store: 1, signer: 1, service: 1 });
});

test("the committed manifest has two active keys: the preview key first, then the production key (P-2)", () => {
  assert.deepEqual(
    COMMITTED.keys
      .filter((key) => key.status === "active")
      .map((key) => key.key_id),
    [
      "EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4",
      "DxNzaRXOBu6QAvMwJSIdASO8-gRYw9JDXvN1JPjEaEM",
    ],
  );
  assert.equal(COMMITTED_KEY_ID, "EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4");
});

test("nothing logs and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.deepEqual(network.attempts, []);
});
