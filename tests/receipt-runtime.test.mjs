// Task 8.2: the receipt runtime composition (configuration, manifest and
// lazy construction). Mocks only: no database, no KMS, no network.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { RECEIPT_FAILURES } from "../lib/server/authenticated-receipt.mjs";
import { createKmsReceiptSigner } from "../lib/server/kms-receipt-signer.mjs";
import {
  APPLICATION_VERSION_ENV,
  KMS_KEY_ARN_ENV,
  createReceiptRuntime,
  isDeployableApplicationVersion,
  receiptRuntimeConfigFrom,
  serverReceiptRuntime,
} from "../lib/server/receipt-runtime.mjs";
import { createReceiptStore } from "../lib/server/receipt-store.mjs";
import { verifyReceipt } from "../lib/crypto/receipt-verifier.mjs";
import {
  RUNTIME_APP_VERSION,
  blockNetwork,
  captureConsole,
} from "./helpers/infer-fixtures.mjs";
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

const network = blockNetwork();
const consoleCalls = captureConsole();
const COMMITTED = JSON.parse(
  readFileSync(new URL("../public/keys/v1.json", import.meta.url), "utf8"),
);
const COMMITTED_KEY_ID = COMMITTED.keys.find(
  (key) => key.status === "active",
).key_id;

const validEnv = (overrides = {}) => ({
  [KMS_KEY_ARN_ENV]: KEY_ARN,
  [APPLICATION_VERSION_ENV]: RUNTIME_APP_VERSION,
  ...overrides,
});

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

test("the two variable names are fixed", () => {
  assert.equal(KMS_KEY_ARN_ENV, "SOVEREIGNTY_KMS_KEY_ARN");
  assert.equal(APPLICATION_VERSION_ENV, "SOVEREIGNTY_APPLICATION_VERSION");
});

test("a valid configuration is returned frozen, with both values exact", () => {
  const config = receiptRuntimeConfigFrom(validEnv());
  assert.equal(config.ok, true);
  assert.deepEqual(config.value, {
    keyArn: KEY_ARN,
    applicationVersion: RUNTIME_APP_VERSION,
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
  "a".repeat(40),
  "f".repeat(40),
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

test("platform and package variables are never a fallback", () => {
  const env = {
    [KMS_KEY_ARN_ENV]: KEY_ARN,
    AWS_COMMIT_ID: RUNTIME_APP_VERSION,
    AWS_BRANCH: "main",
    AWS_JOB_ID: "1",
    npm_package_version: "0.1.0",
    VERCEL_GIT_COMMIT_SHA: RUNTIME_APP_VERSION,
    GIT_COMMIT: RUNTIME_APP_VERSION,
  };
  assert.deepEqual(receiptRuntimeConfigFrom(env), { ok: false });
});

test("exactly the two named variables are read, through descriptors only", () => {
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

test("a valid configuration builds once: store, signer factory, service; nothing connects or signs", () => {
  const { calls, createStore, createSigner } = spies();
  const runtime = createReceiptRuntime({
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
  assert.equal(network.fetchCalls, 0);
});

test("the runtime exposes only isReady and create, and never the ARN or version", () => {
  const { createStore, createSigner } = spies();
  const runtime = createReceiptRuntime({
    env: validEnv(),
    manifest: COMMITTED,
    createStore,
    createSigner,
  });
  assert.ok(Object.isFrozen(runtime));
  assert.deepEqual(Object.keys(runtime).sort(), ["create", "isReady"]);
  assert.deepEqual(Object.getOwnPropertyNames(runtime).sort(), [
    "create",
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
]) {
  test(`${label} builds a not-ready runtime that builds nothing`, async () => {
    const { calls, createStore, createSigner } = spies();
    const runtime = createReceiptRuntime({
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
    assert.doesNotMatch(JSON.stringify(created), /ANSWER-CANARY|arn:/);
  });
}

test("two active keys build a not-ready runtime", async () => {
  const a = await makeKey("active");
  const b = await makeKey("active");
  const { calls, createStore, createSigner } = spies();
  const runtime = createReceiptRuntime({
    env: validEnv(),
    manifest: manifestOf(a, b),
    createStore,
    createSigner,
  });
  assert.equal(runtime.isReady(), false);
  assert.equal(calls.store, 0);
});

test("a throwing store factory builds a not-ready runtime", () => {
  const runtime = createReceiptRuntime({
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
  const runtime = createReceiptRuntime({
    env: validEnv(),
    manifest,
    createStore: () => store,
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

test("serverReceiptRuntime is one lazy value: nothing at import, one build per instance", () => {
  const saved = {
    arn: process.env[KMS_KEY_ARN_ENV],
    version: process.env[APPLICATION_VERSION_ENV],
  };
  delete process.env[KMS_KEY_ARN_ENV];
  delete process.env[APPLICATION_VERSION_ENV];
  try {
    const first = serverReceiptRuntime.get();
    assert.equal(first.isReady(), false, "fails closed without variables");
    process.env[KMS_KEY_ARN_ENV] = KEY_ARN;
    process.env[APPLICATION_VERSION_ENV] = RUNTIME_APP_VERSION;
    assert.equal(serverReceiptRuntime.get(), first, "built once, reused");
  } finally {
    for (const [name, value] of [
      [KMS_KEY_ARN_ENV, saved.arn],
      [APPLICATION_VERSION_ENV, saved.version],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("the committed manifest has exactly one active key and is not modified", () => {
  assert.equal(
    COMMITTED.keys.filter((key) => key.status === "active").length,
    1,
  );
  assert.equal(COMMITTED_KEY_ID, "EhiCSZR9CTun2i4NFE5FwL95ldtNhCUzYLFyzXD_BD4");
});

test("nothing logs and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.equal(network.fetchCalls, 0);
});
