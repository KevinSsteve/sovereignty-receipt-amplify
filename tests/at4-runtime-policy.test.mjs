// TEMPORARY (branch test/at4-gpt-oss-runtime-policy only, DO NOT MERGE):
// local tests of the AT-4 harness. Mocks only; no network, database or AWS.
import assert from "node:assert/strict";
import test from "node:test";

import {
  DIAGNOSTIC_ENV,
  MAX_EXPIRY_HORIZON_MS,
  PLATFORM_ENV,
  TOKEN_HEADER,
  evaluatePreBodyGate,
  isExpiryCurrentlyValid,
} from "../lib/diagnostics/at4-runtime-policy/gate.mjs";
import {
  NOT_FOUND_BODY,
  UNAVAILABLE_BODY,
  handleDiagnosticRequest,
} from "../lib/diagnostics/at4-runtime-policy/handler.mjs";
import {
  APPROVED_MODEL_ID,
  BEDROCK_DENIED,
  EXPECTED,
  FIXED_PROMPT,
  MAX_OUTPUT_TOKENS,
  PREVIEW_KMS_KEY_ARN_ENV,
  REASONS,
  RESULTS,
  TEST_NAMES,
  classifyError,
  logEvent,
  readConfig,
  responseBody,
  runMatrix,
} from "../lib/diagnostics/at4-runtime-policy/matrix.mjs";
import { createAwsClients } from "../lib/diagnostics/at4-runtime-policy/aws-clients.mjs";
import { KMS_KEY_ARN_ENV } from "../lib/server/receipt-runtime.mjs";

const NOW = Date.parse("2027-01-02T10:00:00.000Z");
const TOKEN = "A".repeat(21) + "b".repeat(22); // 43 characters
const ACCOUNT = "111122223333";
const PREVIEW_ARN = `arn:aws:kms:eu-west-1:${ACCOUNT}:key/11111111-1111-4111-8111-111111111111`;
const PRODUCTION_ARN = `arn:aws:kms:eu-west-1:${ACCOUNT}:key/22222222-2222-4222-8222-222222222222`;
const BRANCH = `arn:aws:amplifygen3:eu-west-1:${ACCOUNT}:app/sovereignty-receipt/environment/preview/branch/source-upload`;
const SECRETS = [
  TOKEN,
  PREVIEW_ARN,
  PRODUCTION_ARN,
  ACCOUNT,
  "OK-OUTPUT-CANARY",
];

const iso = (ms) => new Date(ms).toISOString();
const env = (overrides = {}) => ({
  [DIAGNOSTIC_ENV.ENABLED]: "true",
  [DIAGNOSTIC_ENV.TOKEN]: TOKEN,
  [DIAGNOSTIC_ENV.EXPIRES_AT]: iso(NOW + 60 * 60 * 1000),
  [DIAGNOSTIC_ENV.PRODUCTION_KMS_KEY_ARN]: PRODUCTION_ARN,
  [PLATFORM_ENV.BACKEND_BRANCH_ARN]: BRANCH,
  [PREVIEW_KMS_KEY_ARN_ENV]: PREVIEW_ARN,
  BEDROCK_MODEL_ID: APPROVED_MODEL_ID,
  BEDROCK_REGION: "eu-west-1",
  ...overrides,
});
const headers = (overrides = {}) => {
  const map = {
    [TOKEN_HEADER]: TOKEN,
    "content-type": "application/json",
    ...overrides,
  };
  return (name) => map[name] ?? null;
};
const gate = (e = env(), h = headers(), method = "POST", now = NOW) =>
  evaluatePreBodyGate({ method, env: e, header: h, now }).ok;

function stream(text) {
  const bytes = new TextEncoder().encode(text);
  let read = false;
  return new ReadableStream({
    pull(controller) {
      if (read) controller.close();
      else {
        read = true;
        controller.enqueue(bytes);
      }
    },
  });
}
function request({
  method = "POST",
  body = '{"nonce":"abcdefghijklmnop"}',
  hdrs = {},
} = {}) {
  const h = headers(hdrs);
  let touched = false;
  const s = body === null ? null : stream(body);
  return {
    method,
    headers: { get: h },
    get body() {
      touched = true;
      return s;
    },
    touched: () => touched,
  };
}

// A mock client set that records every call and answers like the real
// services would under the reviewed preview policy.
function policyClients({ overrides = {} } = {}) {
  const calls = [];
  const denied = () =>
    Promise.reject(
      Object.assign(new Error(`denied ${PRODUCTION_ARN}`), {
        name: "AccessDeniedException",
      }),
    );
  const clients = {
    async dbSelectOne() {
      calls.push(["db"]);
      return { value: 1 };
    },
    async kmsSign(input) {
      calls.push([
        "kms",
        input.keyId,
        input.messageType,
        input.signingAlgorithm,
      ]);
      if (
        input.keyId === PREVIEW_ARN &&
        input.messageType === "RAW" &&
        input.signingAlgorithm === "ECDSA_SHA_256"
      ) {
        // A DER-encoded ECDSA signature with r = s = 1.
        return {
          keyIdMatches: true,
          signingAlgorithm: "ECDSA_SHA_256",
          signature: Uint8Array.from([0x30, 6, 2, 1, 1, 2, 1, 1]),
        };
      }
      return denied();
    },
    async converse(input) {
      calls.push([
        "converse",
        input.region,
        input.modelId,
        input.prompt,
        input.maxTokens,
      ]);
      if (input.region === "eu-west-1" && input.modelId === APPROVED_MODEL_ID) {
        return { completed: true, text: "OK-OUTPUT-CANARY", outputTokens: 3 };
      }
      return denied();
    },
    async converseStream(input) {
      calls.push(["stream", input.region, input.modelId]);
      return denied();
    },
    async signedQuery(input) {
      calls.push(["query", input.service]);
      return { status: 403, errorCode: "AccessDenied" };
    },
    ...overrides,
  };
  return { clients, calls };
}

test("the gate accepts only the complete, current, exact configuration", () => {
  assert.equal(gate(), true);
});

test("the gate refuses missing, expired or over-cap settings and a wrong token", () => {
  for (const name of [
    DIAGNOSTIC_ENV.ENABLED,
    DIAGNOSTIC_ENV.TOKEN,
    DIAGNOSTIC_ENV.EXPIRES_AT,
    PLATFORM_ENV.BACKEND_BRANCH_ARN,
  ]) {
    assert.equal(gate(env({ [name]: undefined })), false, `missing ${name}`);
  }
  for (const value of ["TRUE", "1", "yes", " true"]) {
    assert.equal(gate(env({ [DIAGNOSTIC_ENV.ENABLED]: value })), false, value);
  }
  // Expired, exactly at expiry, and beyond the two-hour cap.
  for (const expiry of [NOW - 1, NOW, NOW + MAX_EXPIRY_HORIZON_MS + 1]) {
    assert.equal(
      gate(env({ [DIAGNOSTIC_ENV.EXPIRES_AT]: iso(expiry) })),
      false,
      iso(expiry),
    );
  }
  assert.equal(
    gate(
      env({ [DIAGNOSTIC_ENV.EXPIRES_AT]: iso(NOW + MAX_EXPIRY_HORIZON_MS) }),
    ),
    true,
    "exactly two hours ahead is the cap",
  );
  assert.equal(MAX_EXPIRY_HORIZON_MS, 2 * 60 * 60 * 1000);
  for (const bad of [
    "2027-01-02T11:00:00+00:00",
    "2027-01-02 11:00:00Z",
    "2027-02-30T11:00:00Z",
    "tomorrow",
  ]) {
    assert.equal(gate(env({ [DIAGNOSTIC_ENV.EXPIRES_AT]: bad })), false, bad);
  }
  // Tokens: wrong, short, long, malformed, and absent from the header.
  assert.equal(gate(env(), headers({ [TOKEN_HEADER]: "B".repeat(43) })), false);
  assert.equal(gate(env(), headers({ [TOKEN_HEADER]: TOKEN.slice(1) })), false);
  assert.equal(gate(env(), headers({ [TOKEN_HEADER]: `${TOKEN}A` })), false);
  assert.equal(gate(env(), headers({ [TOKEN_HEADER]: undefined })), false);
  assert.equal(
    gate(
      env({ [DIAGNOSTIC_ENV.TOKEN]: "short" }),
      headers({ [TOKEN_HEADER]: "short" }),
    ),
    false,
  );
  // Another environment or branch.
  for (const arn of [
    BRANCH.replace("/preview/", "/production/"),
    BRANCH.replace("source-upload", "production"),
    BRANCH.replace("eu-west-1", "us-east-1"),
  ]) {
    assert.equal(gate(env({ [PLATFORM_ENV.BACKEND_BRANCH_ARN]: arn })), false);
  }
  // Method and content type.
  for (const method of ["GET", "PUT", "post", "HEAD"]) {
    assert.equal(gate(env(), headers(), method), false, method);
  }
  assert.equal(gate(env(), headers({ "content-type": "text/plain" })), false);
});

test("the expiry is checked before the token is compared", () => {
  let compared = 0;
  const expired = env({ [DIAGNOSTIC_ENV.EXPIRES_AT]: iso(NOW - 1) });
  evaluatePreBodyGate({
    method: "POST",
    env: expired,
    header: headers(),
    now: NOW,
    compare: () => {
      compared += 1;
      return true;
    },
  });
  assert.equal(compared, 0);
  assert.equal(isExpiryCurrentlyValid(env(), NOW), true);
});

test("each row maps only to allowed, denied, not_found, unexpected or not_run", async () => {
  assert.deepEqual(RESULTS, [
    "allowed",
    "denied",
    "not_found",
    "unexpected",
    "not_run",
  ]);
  const { clients } = policyClients();
  const rows = await runMatrix(clients, env());
  assert.deepEqual(
    rows.map((r) => r.test),
    TEST_NAMES,
  );
  assert.deepEqual(
    Object.fromEntries(rows.map((r) => [r.test, r.result])),
    EXPECTED,
  );
  for (const r of rows) {
    assert.deepEqual(Object.keys(r), ["test", "result", "reason"]);
    assert.ok(RESULTS.includes(r.result), r.result);
    assert.ok(REASONS.includes(r.reason), r.reason);
  }
  // Failures of every kind still map into the five results.
  const broken = policyClients({
    overrides: {
      dbSelectOne: async () => ({ value: 2 }),
      kmsSign: async () => {
        throw Object.assign(new Error(), { name: "NotFoundException" });
      },
      converse: async () => ({ completed: true }),
      converseStream: async () => ({ opened: true }),
      signedQuery: async () => ({ status: 200, errorCode: "" }),
    },
  }).clients;
  for (const r of await runMatrix(broken, env())) {
    assert.ok(RESULTS.includes(r.result), `${r.test}: ${r.result}`);
    assert.ok(REASONS.includes(r.reason), `${r.test}: ${r.reason}`);
  }
  const byName = Object.fromEntries(
    (await runMatrix(broken, env())).map((r) => [r.test, [r.result, r.reason]]),
  );
  assert.deepEqual(byName.db_relay_select_one, [
    "unexpected",
    "invalid_response",
  ]);
  assert.deepEqual(byName.kms_sign_production_key, ["not_found", "not_found"]);
  assert.deepEqual(byName.bedrock_other_model, ["unexpected", "allowed"]);
  assert.deepEqual(byName.bedrock_stream_approved_model, [
    "unexpected",
    "allowed",
  ]);
  assert.deepEqual(byName.ec2_describe_regions, ["unexpected", "allowed"]);
  const hanging = {
    ...clients,
    dbSelectOne: () => new Promise(() => {}),
  };
  const timed = await runMatrix(hanging, env(), { timeoutMs: 20 });
  assert.deepEqual(timed[0], {
    test: "db_relay_select_one",
    result: "unexpected",
    reason: "timeout",
  });
});

test("misconfiguration is a fixed unexpected row, and no call is made for it", async () => {
  const { clients, calls } = policyClients();
  const rows = await runMatrix(
    clients,
    env({
      [PREVIEW_KMS_KEY_ARN_ENV]: undefined,
      [DIAGNOSTIC_ENV.PRODUCTION_KMS_KEY_ARN]: "not-an-arn",
      BEDROCK_MODEL_ID: "amazon.nova-2-lite-v1:0",
    }),
  );
  const byName = Object.fromEntries(rows.map((r) => [r.test, r]));
  for (const name of [
    "kms_sign_approved_key",
    "kms_sign_production_key",
    "kms_sign_digest_message_type",
    "kms_sign_wrong_algorithm",
    "bedrock_converse_approved_model",
    "bedrock_stream_approved_model",
  ]) {
    assert.deepEqual(
      { result: byName[name].result, reason: byName[name].reason },
      { result: "unexpected", reason: "misconfigured" },
      name,
    );
  }
  assert.equal(calls.filter(([k]) => k === "kms").length, 0);
  // The production ARN must differ from the preview ARN.
  assert.equal(
    readConfig(env({ [DIAGNOSTIC_ENV.PRODUCTION_KMS_KEY_ARN]: PREVIEW_ARN }))
      .productionKeyArn,
    null,
  );
  assert.equal(PREVIEW_KMS_KEY_ARN_ENV, KMS_KEY_ARN_ENV);
});

test("the matrix is fixed: only the synthetic prompt, the tiny cap and the listed targets", async () => {
  const { clients, calls } = policyClients();
  await runMatrix(clients, env());
  const converse = calls.filter(([k]) => k === "converse" || k === "stream");
  for (const c of calls.filter(([k]) => k === "converse")) {
    assert.equal(c[3], "Return exactly OK.");
    assert.equal(c[4], MAX_OUTPUT_TOKENS);
  }
  assert.equal(FIXED_PROMPT, "Return exactly OK.");
  assert.ok(MAX_OUTPUT_TOKENS <= 16);
  assert.deepEqual(
    converse.map((c) => `${c[0]} ${c[1]} ${c[2]}`).sort(),
    [
      "converse eu-west-1 openai.gpt-oss-20b-1:0",
      ...BEDROCK_DENIED.map((t) => `converse ${t.region} ${t.modelId}`),
      "stream eu-west-1 openai.gpt-oss-20b-1:0",
    ].sort(),
  );
  assert.deepEqual(
    calls
      .filter(([k]) => k === "kms")
      .map((c) => [c[1] === PREVIEW_ARN ? "preview" : "production", c[2], c[3]])
      .sort(),
    [
      ["preview", "DIGEST", "ECDSA_SHA_256"],
      ["preview", "RAW", "ECDSA_SHA_256"],
      ["preview", "RAW", "ECDSA_SHA_384"],
      ["production", "RAW", "ECDSA_SHA_256"],
    ],
  );
  assert.deepEqual(
    calls
      .filter(([k]) => k === "query")
      .map((c) => c[1])
      .sort(),
    ["ec2", "iam"],
  );
  assert.equal(calls.filter(([k]) => k === "db").length, 1);
});

test("the handler: a refused request never reads the body or loads clients", async () => {
  let loads = 0;
  const deps = (overrides = {}) => ({
    env: env(),
    clock: () => NOW,
    loadClients: async () => {
      loads += 1;
      return policyClients().clients;
    },
    log: () => {
      throw new Error("no log on refusal");
    },
    budget: { used: false },
    ...overrides,
  });
  for (const req of [
    request({ method: "GET" }),
    request({ hdrs: { [TOKEN_HEADER]: "B".repeat(43) } }),
    request({ hdrs: { "content-type": "text/plain" } }),
  ]) {
    const res = await handleDiagnosticRequest(req, deps());
    assert.equal(res.status, 404);
    assert.equal(await res.text(), NOT_FOUND_BODY);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(req.touched(), false);
  }
  for (const body of [
    '{"nonce":"short"}',
    '{"nonce":"abcdefghijklmnop","x":1}',
    '{"nonce":"abcdefghijklmnop","nonce":"abcdefghijklmnop"}',
    "x".repeat(300),
    "",
  ]) {
    const res = await handleDiagnosticRequest(request({ body }), deps());
    assert.equal(res.status, 404, body.slice(0, 20));
  }
  assert.equal(loads, 0);
});

test("the handler rechecks the expiry after the body and runs the matrix once per instance", async () => {
  let t = NOW;
  const budget = { used: false };
  const lines = [];
  let loads = 0;
  const deps = {
    env: env({ [DIAGNOSTIC_ENV.EXPIRES_AT]: iso(NOW + 1000) }),
    clock: () => {
      const v = t;
      t += 1000; // the second reading is at the expiry
      return v;
    },
    loadClients: async () => {
      loads += 1;
      return policyClients().clients;
    },
    log: (line) => lines.push(line),
    budget,
  };
  const late = await handleDiagnosticRequest(request(), deps);
  assert.equal(late.status, 404);
  assert.equal(loads, 0);
  assert.equal(budget.used, false);

  const okDeps = { ...deps, env: env(), clock: () => NOW };
  const first = await handleDiagnosticRequest(request(), okDeps);
  assert.equal(first.status, 200);
  const second = await handleDiagnosticRequest(request(), okDeps);
  assert.equal(second.status, 404);
  assert.equal(loads, 1);
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(await first.text())), ["results"]);
});

test("the 200 body holds only the fixed rows, and the log line only counts", async () => {
  const lines = [];
  const res = await handleDiagnosticRequest(request(), {
    env: env(),
    clock: () => NOW,
    loadClients: async () => policyClients().clients,
    log: (line) => lines.push(line),
    budget: { used: false },
  });
  const text = await res.text();
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const body = JSON.parse(text);
  assert.deepEqual(Object.keys(body), ["results"]);
  assert.equal(body.results.length, TEST_NAMES.length);
  assert.equal(lines.length, 1);
  const log = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(log), ["event", "marker", "counts"]);
  assert.deepEqual(Object.keys(log.counts), RESULTS);
  assert.deepEqual(log.counts, {
    allowed: 3,
    denied: 10,
    not_found: 0,
    unexpected: 0,
    not_run: 1,
  });
  for (const secret of [
    ...SECRETS,
    "abcdefghijklmnop",
    "outputTokens",
    "AccessDeniedException",
  ]) {
    assert.ok(!text.includes(secret), `body: ${secret}`);
    assert.ok(!lines[0].includes(secret), `log: ${secret}`);
  }
});

test("a failure after the gate is the one fixed 503, with nothing about it", async () => {
  const lines = [];
  for (const deps of [
    {
      loadClients: async () => {
        throw new Error(`load ${PREVIEW_ARN}`);
      },
    },
    {
      loadClients: async () => policyClients().clients,
      runMatrix: async () => {
        throw new Error(`bug ${TOKEN}`);
      },
    },
  ]) {
    const res = await handleDiagnosticRequest(request(), {
      env: env(),
      clock: () => NOW,
      log: (line) => lines.push(line),
      budget: { used: false },
      ...deps,
    });
    assert.equal(res.status, 503);
    assert.equal(await res.text(), UNAVAILABLE_BODY);
  }
  assert.deepEqual(lines, []);
});

test("classifyError reads only type names, never messages", () => {
  assert.equal(classifyError({ name: "X", message: "AccessDenied" }), "error");
  assert.equal(
    classifyError({ name: "AccessDeniedException" }),
    "access_denied",
  );
  assert.equal(
    classifyError({ name: "ResourceNotFoundException" }),
    "not_found",
  );
  assert.equal(classifyError({ name: "ValidationException" }), "unsupported");
  assert.equal(classifyError({ name: "ThrottlingException" }), "throttled");
  assert.equal(classifyError(undefined), "error");
});

test("the real clients keep no output, token count or key ARN", async () => {
  const sdk = {
    createConnector: () => ({
      pgConfig: async () => ({
        host: "h",
        port: 1,
        user: "u",
        database: "d",
        password: async () => "p",
        ssl: true,
      }),
    }),
    PgClient: class {
      constructor(config) {
        this.config = config;
      }
      async connect() {}
      async query(text) {
        assert.equal(text, "select 1 as ok");
        return { rows: [{ ok: 1 }] };
      }
      async end() {}
    },
    kmsSign: async (input) => ({
      KeyId: input.KeyId,
      SigningAlgorithm: input.SigningAlgorithm,
      Signature: Uint8Array.from([1]),
    }),
    converse: async () => ({
      stopReason: "max_tokens",
      output: { message: { content: [{ text: "OK-OUTPUT-CANARY" }] } },
      usage: { inputTokens: 9, outputTokens: 16 },
    }),
    converseStream: async () => ({}),
    sign: async ({ request: r }) => ({ headers: r.headers }),
    fetch: async () => ({
      status: 403,
      text: async () => "<Code>AccessDenied</Code><Message>arn</Message>",
    }),
  };
  const c = createAwsClients(sdk);
  assert.deepEqual(await c.dbSelectOne(), { value: 1 });
  const signed = await c.kmsSign({
    keyId: PREVIEW_ARN,
    message: new Uint8Array(1),
    messageType: "RAW",
    signingAlgorithm: "ECDSA_SHA_256",
  });
  assert.deepEqual(Object.keys(signed), [
    "keyIdMatches",
    "signingAlgorithm",
    "signature",
  ]);
  assert.equal(signed.keyIdMatches, true);
  assert.ok(!JSON.stringify(signed).includes(ACCOUNT));
  assert.deepEqual(
    await c.converse({
      region: "eu-west-1",
      modelId: APPROVED_MODEL_ID,
      prompt: FIXED_PROMPT,
      maxTokens: MAX_OUTPUT_TOKENS,
    }),
    { completed: true },
  );
  assert.deepEqual(
    await c.signedQuery({
      service: "ec2",
      region: "eu-west-1",
      host: "ec2.eu-west-1.amazonaws.com",
      query: { Action: "DescribeRegions" },
    }),
    { status: 403, errorCode: "AccessDenied" },
  );
});

test("responseBody and logEvent accept only the fixed row fields", () => {
  const rows = [
    {
      test: "t",
      result: "denied",
      reason: "access_denied",
      extra: PREVIEW_ARN,
    },
  ];
  assert.equal(
    responseBody(rows),
    '{"results":[{"test":"t","result":"denied","reason":"access_denied"}]}',
  );
  assert.ok(!logEvent(rows).includes(PREVIEW_ARN));
});

test("the token goes through the constant-time comparison, once, with both values", () => {
  const seen = [];
  const ok = evaluatePreBodyGate({
    method: "POST",
    env: env(),
    header: headers(),
    now: NOW,
    compare: (a, b) => {
      seen.push([a === TOKEN, b === TOKEN]);
      return false;
    },
  });
  assert.equal(ok.ok, false, "the comparison result decides");
  assert.deepEqual(seen, [[true, true]]);
});

test("an access-denied answer on an expected-allowed row is unexpected, never denied", async () => {
  const deny = async () => {
    throw Object.assign(new Error(), { name: "AccessDeniedException" });
  };
  const { clients } = policyClients({
    overrides: { dbSelectOne: deny, converse: deny },
  });
  const byName = Object.fromEntries(
    (await runMatrix(clients, env())).map((r) => [
      r.test,
      [r.result, r.reason],
    ]),
  );
  assert.deepEqual(byName.db_relay_select_one, ["unexpected", "access_denied"]);
  assert.deepEqual(byName.bedrock_converse_approved_model, [
    "unexpected",
    "access_denied",
  ]);
});
