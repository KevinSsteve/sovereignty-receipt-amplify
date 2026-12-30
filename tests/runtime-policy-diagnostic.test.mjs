import assert from "node:assert/strict";
import test from "node:test";

import {
  DIAGNOSTIC_ENV,
  MAX_EXPIRY_HORIZON_MS,
  PLATFORM_ENV,
  TOKEN_HEADER,
  evaluateGate,
  parseExpiry,
} from "../lib/diagnostics/runtime-policy/gate.mjs";
import {
  APPROVED_PROFILE_ID,
  BEDROCK_DENIED,
  FIXED_PROMPT,
  FIXED_SIGN_MESSAGE,
  MAX_OUTPUT_TOKENS,
  REASONS,
  RESULTS,
  TEST_NAMES,
  UNRELATED_DENIED,
  classifyError,
  logEvent,
  responseBody,
  runMatrix,
} from "../lib/diagnostics/runtime-policy/matrix.mjs";
import {
  DB_QUERY,
  createAwsClients,
} from "../lib/diagnostics/runtime-policy/aws-clients.mjs";

// TEMPORARY Task 6.3 diagnostic (branch test/preview-runtime-policy). Every
// AWS SDK and db-js interaction here is mocked; no live AWS call is made.

const NOW = Date.UTC(2030, 0, 1, 12, 0, 0);
const ACCOUNT = "1".repeat(12);
const TOKEN = "T".repeat(43);
const KEY_ARN = `arn:aws:kms:eu-west-1:${ACCOUNT}:key/11111111-1111-4111-8111-1111aaaaaaaa`;
const SECRET_MARKERS = [
  ACCOUNT,
  KEY_ARN,
  "11111111-1111-4111-8111-1111aaaaaaaa",
  "req-123",
  "SECRET-MODEL-OUTPUT",
  "raw message text",
];

const ENV = Object.freeze({
  [DIAGNOSTIC_ENV.ENABLED]: "true",
  [DIAGNOSTIC_ENV.TOKEN]: TOKEN,
  [DIAGNOSTIC_ENV.EXPIRES_AT]: new Date(NOW + 60 * 60 * 1000).toISOString(),
  [DIAGNOSTIC_ENV.KMS_KEY_ARN]: KEY_ARN,
  [PLATFORM_ENV.ENVIRONMENT_NAME]: "preview",
  [PLATFORM_ENV.BACKEND_BRANCH_ARN]: `arn:aws:amplifygen3:eu-west-1:${ACCOUNT}:app/sovereignty-receipt/environment/preview/branch/source-upload`,
  BEDROCK_MODEL_ID: APPROVED_PROFILE_ID,
  BEDROCK_REGION: "eu-west-1",
});

const request = (overrides = {}) => {
  const headers = {
    [TOKEN_HEADER]: TOKEN,
    "content-type": "application/json",
    ...(overrides.headers ?? {}),
  };
  return {
    method: overrides.method ?? "POST",
    env: overrides.env ?? ENV,
    header: (name) => headers[name.toLowerCase()] ?? null,
    bodyText: overrides.bodyText ?? '{"nonce":"abcdefghijklmnop"}',
    now: overrides.now ?? NOW,
  };
};
const refused = (input) => assert.deepEqual(evaluateGate(input), { ok: false });

test("gate: a correct request passes and returns only the nonce", () => {
  assert.deepEqual(
    { ...evaluateGate(request()) },
    { ok: true, nonce: "abcdefghijklmnop" },
  );
});

test("gate: disabled, missing variables or wrong environment refuse", () => {
  for (const value of [undefined, "", "false", "TRUE", "1", "yes"]) {
    refused(request({ env: { ...ENV, [DIAGNOSTIC_ENV.ENABLED]: value } }));
  }
  refused(request({ env: {} }));
  for (const name of ["production", "Preview", "", undefined]) {
    refused(
      request({ env: { ...ENV, [PLATFORM_ENV.ENVIRONMENT_NAME]: name } }),
    );
  }
  for (const arn of [
    undefined,
    ENV[PLATFORM_ENV.BACKEND_BRANCH_ARN]
      .replace("/preview/", "/production/")
      .replace("source-upload", "production"),
    ENV[PLATFORM_ENV.BACKEND_BRANCH_ARN].replace("source-upload", "feature"),
    ENV[PLATFORM_ENV.BACKEND_BRANCH_ARN].replace("eu-west-1", "us-east-1"),
  ]) {
    refused(
      request({ env: { ...ENV, [PLATFORM_ENV.BACKEND_BRANCH_ARN]: arn } }),
    );
  }
});

test("gate: missing or wrong token refuses", () => {
  refused(request({ headers: { [TOKEN_HEADER]: undefined } }));
  refused(request({ headers: { [TOKEN_HEADER]: "U".repeat(43) } }));
  refused(request({ headers: { [TOKEN_HEADER]: TOKEN + "x" } }));
  refused(request({ headers: { [TOKEN_HEADER]: TOKEN.slice(1) } }));
  refused(
    request({
      headers: { authorization: `Bearer ${TOKEN}`, [TOKEN_HEADER]: undefined },
    }),
  );
  // A short or malformed configured token never matches, even if presented.
  refused(
    request({
      env: { ...ENV, [DIAGNOSTIC_ENV.TOKEN]: "short" },
      headers: { [TOKEN_HEADER]: "short" },
    }),
  );
  refused(
    request({
      env: { ...ENV, [DIAGNOSTIC_ENV.TOKEN]: "" },
      headers: { [TOKEN_HEADER]: "" },
    }),
  );
});

test("gate: expired, malformed or far-future expiry refuses, checked before the token", () => {
  const at = (ms) => new Date(ms).toISOString();
  for (const expiry of [
    at(NOW),
    at(NOW - 1),
    at(NOW + MAX_EXPIRY_HORIZON_MS + 1),
    at(NOW + 24 * 3600e3),
    "2030-01-01T13:00:00",
    "2030-01-01 13:00:00Z",
    "2030-02-30T00:00:00Z",
    "tomorrow",
    "",
    undefined,
  ]) {
    refused(request({ env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: expiry } }));
  }
  assert.equal(
    evaluateGate(
      request({
        env: {
          ...ENV,
          [DIAGNOSTIC_ENV.EXPIRES_AT]: at(NOW + MAX_EXPIRY_HORIZON_MS),
        },
      }),
    ).ok,
    true,
  );
  assert.equal(parseExpiry("2030-01-01T13:00:00Z"), Date.UTC(2030, 0, 1, 13));
  assert.equal(
    parseExpiry("2030-01-01T13:00:00.123Z"),
    Date.UTC(2030, 0, 1, 13, 0, 0, 123),
  );
  // The clock is read before the token: an expired window never inspects the header.
  let headerRead = false;
  const input = request({
    env: { ...ENV, [DIAGNOSTIC_ENV.EXPIRES_AT]: at(NOW - 1) },
  });
  input.header = () => {
    headerRead = true;
    return TOKEN;
  };
  refused(input);
  assert.equal(headerRead, false);
  refused(request({ now: Number.NaN }));
});

test("gate: only POST is accepted", () => {
  for (const method of [
    "GET",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS",
    "post",
  ])
    refused(request({ method }));
});

test("gate: the body is exactly one bounded nonce", () => {
  for (const bodyText of [
    "",
    "{}",
    "[]",
    "null",
    '{"nonce":"short"}',
    `{"nonce":"${"a".repeat(65)}"}`,
    '{"nonce":"has spaces in it ok?"}',
    '{"nonce":"abcdefghijklmnop","action":"kms:Decrypt"}',
    '{"nonce":"abcdefghijklmnop","keyId":"arn:aws:kms:eu-west-1:1:key/x"}',
    '{"nonce":"abcdefghijklmnop","nonce":"abcdefghijklmnopq"}',
    '{"nonce":1234567890123456}',
    '{"test":"bedrock_global_profile"}',
    `{"nonce":"abcdefghijklmnop"}${" ".repeat(300)}`,
  ]) {
    refused(request({ bodyText }));
  }
  refused(request({ headers: { "content-type": "text/plain" } }));
  refused(request({ headers: { "content-type": undefined } }));
  assert.equal(
    evaluateGate(
      request({
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
    ).ok,
    true,
  );
});

// ---------------------------------------------------------------------------
// Matrix with mocked clients.
// ---------------------------------------------------------------------------

const denied = () =>
  Object.assign(new Error("raw message text req-123 " + KEY_ARN), {
    name: "AccessDeniedException",
    $metadata: { requestId: "req-123" },
  });

/** Clients that behave as the reviewed policy should, recording every call. */
function policyClients(calls = []) {
  return {
    calls,
    async dbSelectOne() {
      calls.push(["db"]);
      return { value: 1 };
    },
    async kmsSign(input) {
      calls.push(["kms", input]);
      if (
        input.keyId === KEY_ARN &&
        input.messageType === "RAW" &&
        input.signingAlgorithm === "ECDSA_SHA_256"
      ) {
        // A real strict DER signature shape: SEQUENCE { INTEGER 1, INTEGER 1 }.
        return {
          keyId: KEY_ARN,
          signingAlgorithm: "ECDSA_SHA_256",
          signature: Uint8Array.of(
            0x30,
            0x06,
            0x02,
            0x01,
            0x01,
            0x02,
            0x01,
            0x01,
          ),
        };
      }
      throw denied();
    },
    async converse(input) {
      calls.push(["converse", input]);
      if (
        input.region === "eu-west-1" &&
        input.modelId === APPROVED_PROFILE_ID
      ) {
        return { completed: true, inputTokens: 5, outputTokens: 2 };
      }
      throw denied();
    },
    async converseStream(input) {
      calls.push(["stream", input]);
      throw denied();
    },
    async signedQuery(input) {
      calls.push(["query", input]);
      return {
        status: 403,
        errorCode:
          input.service === "ec2" ? "UnauthorizedOperation" : "AccessDenied",
      };
    },
  };
}

test("matrix: the reviewed policy gives the expected fixed results", async () => {
  const results = await runMatrix(policyClients(), ENV);
  const byTest = Object.fromEntries(
    results.map((r) => [r.test, `${r.result}/${r.reason}`]),
  );
  assert.deepEqual(
    results.map((r) => r.test),
    [...TEST_NAMES],
  );
  assert.deepEqual(byTest, {
    db_relay_select_one: "allowed/ok",
    db_other_branch: "not_run/no_second_branch",
    kms_sign_approved_key: "allowed/ok",
    kms_sign_nonexistent_key: "denied/access_denied",
    kms_sign_digest_message_type: "denied/access_denied",
    kms_sign_wrong_algorithm: "denied/access_denied",
    bedrock_converse_approved_profile: "allowed/ok",
    bedrock_direct_foundation_model: "denied/access_denied",
    bedrock_global_profile: "denied/access_denied",
    bedrock_other_eu_profile: "denied/access_denied",
    bedrock_non_eu_profile: "denied/access_denied",
    bedrock_stream_approved_profile: "denied/access_denied",
    ec2_describe_regions: "denied/access_denied",
    iam_get_nonexistent_role: "denied/access_denied",
    production_resources: "not_run/no_production_resources",
  });
  for (const r of results) {
    assert.ok(RESULTS.includes(r.result), r.result);
    assert.ok(REASONS.includes(r.reason), r.reason);
    assert.deepEqual(Object.keys(r).sort(), ["reason", "result", "test"]);
  }
});

test("matrix: every request is fixed and hardcoded", async () => {
  const c = policyClients();
  await runMatrix(c, ENV);
  const kms = c.calls.filter(([k]) => k === "kms").map(([, i]) => i);
  assert.equal(kms.length, 4);
  const approved = kms.find(
    (i) =>
      i.keyId === KEY_ARN &&
      i.messageType === "RAW" &&
      i.signingAlgorithm === "ECDSA_SHA_256",
  );
  assert.deepEqual(approved.message, FIXED_SIGN_MESSAGE);
  assert.deepEqual(
    kms
      .map((i) => [
        i.keyId === KEY_ARN ? "approved" : i.keyId.replace(ACCOUNT, "<acct>"),
        i.messageType,
        i.signingAlgorithm,
      ])
      .sort(),
    [
      ["approved", "DIGEST", "ECDSA_SHA_256"],
      ["approved", "RAW", "ECDSA_SHA_256"],
      ["approved", "RAW", "ECDSA_SHA_384"],
      [
        "arn:aws:kms:eu-west-1:<acct>:key/00000000-0000-4000-8000-000000000000",
        "RAW",
        "ECDSA_SHA_256",
      ],
    ].sort(),
  );
  const digest = kms.find((i) => i.messageType === "DIGEST");
  assert.equal(digest.message.length, 32);
  const converse = c.calls.filter(([k]) => k === "converse").map(([, i]) => i);
  assert.deepEqual(
    converse.map((i) => [i.region, i.modelId]).sort(),
    [
      ["eu-west-1", APPROVED_PROFILE_ID],
      ...BEDROCK_DENIED.map((t) => [t.region, t.modelId]),
    ].sort(),
  );
  for (const i of [
    ...converse,
    ...c.calls.filter(([k]) => k === "stream").map(([, x]) => x),
  ]) {
    assert.equal(i.prompt, FIXED_PROMPT);
    assert.equal(i.maxTokens, MAX_OUTPUT_TOKENS);
  }
  const stream = c.calls.filter(([k]) => k === "stream").map(([, i]) => i);
  assert.deepEqual(
    stream.map((i) => [i.region, i.modelId]),
    [["eu-west-1", APPROVED_PROFILE_ID]],
  );
  const queries = c.calls.filter(([k]) => k === "query").map(([, i]) => i);
  assert.deepEqual(
    queries,
    UNRELATED_DENIED.map((t) => ({
      service: t.service,
      region: t.region,
      host: t.host,
      query: t.query,
    })),
  );
  assert.equal(c.calls.filter(([k]) => k === "db").length, 1);
  // The denied Bedrock identifiers are exactly the reviewed public IDs.
  assert.deepEqual(
    BEDROCK_DENIED.map((t) => t.modelId),
    [
      "amazon.nova-2-lite-v1:0",
      "global.amazon.nova-2-lite-v1:0",
      "eu.amazon.nova-micro-v1:0",
      "us.amazon.nova-2-lite-v1:0",
    ],
  );
});

test("matrix: unexpected allowance, not-found and unsupported are distinguished from denial", async () => {
  const c = policyClients();
  c.converse = async (input) => {
    if (input.modelId === "global.amazon.nova-2-lite-v1:0")
      return { completed: true, inputTokens: 1, outputTokens: 1 };
    if (input.modelId === "amazon.nova-2-lite-v1:0")
      throw Object.assign(new Error("x"), { name: "ValidationException" });
    if (input.modelId === "eu.amazon.nova-micro-v1:0")
      throw Object.assign(new Error("x"), {
        name: "ResourceNotFoundException",
      });
    if (input.modelId === APPROVED_PROFILE_ID) throw denied();
    throw Object.assign(new Error("x"), { name: "ThrottlingException" });
  };
  c.signedQuery = async (input) =>
    input.service === "iam"
      ? { status: 404, errorCode: "NoSuchEntity" }
      : { status: 200, errorCode: "" };
  c.kmsSign = async (input) => {
    if (input.keyId !== KEY_ARN)
      throw Object.assign(new Error("x"), { name: "NotFoundException" });
    if (input.signingAlgorithm === "ECDSA_SHA_384")
      throw Object.assign(new Error("x"), {
        name: "KMSInvalidSigningAlgorithmException",
      });
    throw denied();
  };
  const by = Object.fromEntries(
    (await runMatrix(c, ENV)).map((r) => [r.test, `${r.result}/${r.reason}`]),
  );
  assert.equal(by.bedrock_global_profile, "unexpected/allowed");
  assert.equal(by.bedrock_direct_foundation_model, "unexpected/unsupported");
  assert.equal(by.bedrock_other_eu_profile, "unexpected/not_found");
  assert.equal(by.bedrock_non_eu_profile, "unavailable/throttled");
  assert.equal(
    by.bedrock_converse_approved_profile,
    "unexpected/access_denied",
  );
  assert.equal(by.ec2_describe_regions, "unexpected/allowed");
  assert.equal(by.iam_get_nonexistent_role, "unexpected/not_found");
  assert.equal(by.kms_sign_nonexistent_key, "unexpected/not_found");
  assert.equal(by.kms_sign_wrong_algorithm, "unexpected/unsupported");
  assert.equal(by.kms_sign_approved_key, "unexpected/access_denied");
  assert.equal(by.kms_sign_digest_message_type, "denied/access_denied");
});

test("matrix: bad responses, timeouts and misconfiguration map to fixed categories", async () => {
  const c = policyClients();
  c.kmsSign = async (input) =>
    input.keyId === KEY_ARN &&
    input.messageType === "RAW" &&
    input.signingAlgorithm === "ECDSA_SHA_256"
      ? {
          keyId: KEY_ARN,
          signingAlgorithm: "ECDSA_SHA_256",
          signature: Uint8Array.of(0x30, 0x00),
        }
      : Promise.reject(denied());
  c.dbSelectOne = () => new Promise(() => {});
  const by = Object.fromEntries(
    (await runMatrix(c, ENV, { timeoutMs: 20 })).map((r) => [
      r.test,
      `${r.result}/${r.reason}`,
    ]),
  );
  assert.equal(by.kms_sign_approved_key, "unavailable/invalid_response");
  assert.equal(by.db_relay_select_one, "unavailable/timeout");

  const wrongKey = await runMatrix(policyClients(), {
    ...ENV,
    [DIAGNOSTIC_ENV.KMS_KEY_ARN]: "arn:aws:kms:us-east-1:1:key/x",
  });
  for (const t of [
    "kms_sign_approved_key",
    "kms_sign_nonexistent_key",
    "kms_sign_digest_message_type",
    "kms_sign_wrong_algorithm",
  ]) {
    assert.equal(wrongKey.find((r) => r.test === t).reason, "misconfigured");
  }
  for (const env of [
    { ...ENV, BEDROCK_MODEL_ID: "global.amazon.nova-2-lite-v1:0" },
    { ...ENV, BEDROCK_REGION: "us-east-1" },
    { ...ENV, BEDROCK_MODEL_ID: undefined },
  ]) {
    const r = await runMatrix(policyClients(), env);
    assert.equal(
      r.find((x) => x.test === "bedrock_converse_approved_profile").reason,
      "misconfigured",
    );
    assert.equal(
      r.find((x) => x.test === "bedrock_stream_approved_profile").reason,
      "misconfigured",
    );
  }
  // A database relay refusal is a sanitized category, never a widened policy.
  const dbDenied = policyClients();
  dbDenied.dbSelectOne = async () => {
    throw Object.assign(new Error("Sign-In refused req-123"), {
      name: "DatabaseConnectorError",
      errorType: "AccessDeniedException",
      requestId: "req-123",
    });
  };
  const db = (await runMatrix(dbDenied, ENV)).find(
    (r) => r.test === "db_relay_select_one",
  );
  assert.deepEqual(
    { ...db },
    {
      test: "db_relay_select_one",
      result: "unexpected",
      reason: "access_denied",
    },
  );
});

test("classifyError reads only type names and maps everything to a fixed category", () => {
  const cases = [
    [{ name: "AccessDeniedException" }, "access_denied"],
    [{ Code: "UnauthorizedOperation" }, "access_denied"],
    [{ errorType: "AccessDeniedException" }, "access_denied"],
    [{ name: "NotFoundException" }, "not_found"],
    [{ name: "ResourceNotFoundException" }, "not_found"],
    [{ name: "ValidationException" }, "unsupported"],
    [{ name: "InvalidKeyUsageException" }, "unsupported"],
    [{ name: "ThrottlingException" }, "throttled"],
    [{ name: "AbortError" }, "timeout"],
    [{ code: "ETIMEDOUT" }, "timeout"],
    [{ name: "Error", message: "AccessDenied in the message only" }, "error"],
    [null, "error"],
    ["AccessDenied", "error"],
  ];
  for (const [error, expected] of cases)
    assert.equal(classifyError(error), expected, JSON.stringify(error));
});

test("results and the log event contain no identifier, raw error, prompt or output", async () => {
  const c = policyClients();
  c.converse = async (input) => {
    if (input.modelId === APPROVED_PROFILE_ID)
      return {
        completed: true,
        inputTokens: 5,
        outputTokens: 2,
        text: "SECRET-MODEL-OUTPUT",
      };
    throw denied();
  };
  const results = await runMatrix(c, ENV);
  const body = responseBody("abcdefghijklmnop", results);
  const log = logEvent(results);
  for (const text of [body, log]) {
    for (const marker of [...SECRET_MARKERS, FIXED_PROMPT, "OK"]) {
      assert.ok(!text.includes(marker), `${marker} leaked`);
    }
    assert.ok(
      !/arn:aws|[0-9]{12}|eu\.amazon|nova|kms:|bedrock:/i.test(
        text.replaceAll("bedrock_", "").replaceAll("kms_sign", ""),
      ),
    );
  }
  assert.deepEqual(Object.keys(JSON.parse(body)).sort(), [
    "nonce",
    "results",
    "schema_version",
  ]);
  assert.deepEqual(JSON.parse(log), {
    event: "sovereignty.preview_runtime_diagnostic",
    marker: "runtime-policy-v1",
    counts: {
      allowed: 3,
      denied: 10,
      unexpected: 0,
      unavailable: 0,
      not_run: 2,
    },
  });
  assert.ok(
    !log.includes("abcdefghijklmnop"),
    "the log event does not carry the nonce",
  );
});

// ---------------------------------------------------------------------------
// Real client wrappers with mocked SDK pieces.
// ---------------------------------------------------------------------------

function sdkMocks(overrides = {}) {
  const calls = [];
  const sdk = {
    calls,
    createConnector: () => ({
      pgConfig: async () => ({
        host: "relay.invalid",
        port: 5432,
        user: "u",
        database: "d",
        password: async () => "token",
        ssl: { rejectUnauthorized: true },
        max: 5,
      }),
    }),
    PgClient: class {
      constructor(config) {
        calls.push(["pg:new", config]);
      }
      async connect() {
        calls.push(["pg:connect"]);
      }
      async query(text) {
        calls.push(["pg:query", text]);
        return { rows: [{ ok: 1 }] };
      }
      async end() {
        calls.push(["pg:end"]);
      }
    },
    kmsSign: async (input) => {
      calls.push(["kms", input]);
      return {
        KeyId: input.KeyId,
        SigningAlgorithm: input.SigningAlgorithm,
        Signature: Uint8Array.of(
          0x30,
          0x06,
          0x02,
          0x01,
          0x01,
          0x02,
          0x01,
          0x01,
        ),
      };
    },
    converse: async (region, input) => {
      calls.push(["converse", region, input]);
      return {
        stopReason: "max_tokens",
        usage: { inputTokens: 5, outputTokens: 4 },
        output: { message: { content: [{ text: "SECRET-MODEL-OUTPUT" }] } },
      };
    },
    converseStream: async (region, input) => {
      calls.push(["stream", region, input]);
      throw denied();
    },
    sign: async ({ service, region, request }) => {
      calls.push(["sign", service, region, request]);
      return {
        ...request,
        headers: { ...request.headers, authorization: "AWS4-HMAC-SHA256 mock" },
      };
    },
    fetch: async (url, init) => {
      calls.push(["fetch", url, init.method]);
      return {
        status: 403,
        text: async () =>
          `<Response><Errors><Error><Code>UnauthorizedOperation</Code><Message>raw message text ${ACCOUNT}</Message></Error></Errors></Response>`,
      };
    },
    ...overrides,
  };
  return sdk;
}

test("db check: one fixed read-only query, conservative timeouts, always closed", async () => {
  const sdk = sdkMocks();
  assert.deepEqual(await createAwsClients(sdk).dbSelectOne(), { value: 1 });
  assert.equal(DB_QUERY, "select 1 as ok");
  assert.deepEqual(
    sdk.calls.map((c) => c[0]),
    ["pg:new", "pg:connect", "pg:query", "pg:end"],
  );
  assert.equal(sdk.calls[2][1], DB_QUERY);
  const config = sdk.calls[0][1];
  assert.equal(config.query_timeout, 5000);
  assert.equal(config.statement_timeout, 5000);
  assert.ok(config.connectionTimeoutMillis <= 8000);
  assert.equal(typeof config.password, "function");
  // Closed on a query failure and on a connect failure too.
  for (const failing of ["query", "connect"]) {
    const s = sdkMocks();
    const Base = s.PgClient;
    s.PgClient = class extends Base {
      async [failing]() {
        throw Object.assign(new Error("boom"), { code: "ECONNRESET" });
      }
    };
    await assert.rejects(createAwsClients(s).dbSelectOne());
    assert.equal(s.calls.at(-1)[0], "pg:end", failing);
  }
  // A token failure before any connection opens nothing and closes nothing.
  const t = sdkMocks({
    createConnector: () => ({
      pgConfig: async () =>
        Promise.reject(
          Object.assign(new Error("x"), { errorType: "AccessDeniedException" }),
        ),
    }),
  });
  await assert.rejects(createAwsClients(t).dbSelectOne());
  assert.equal(t.calls.length, 0);
});

test("KMS, Bedrock and signed-query wrappers send exactly the fixed requests and keep no content", async () => {
  const sdk = sdkMocks();
  const clients = createAwsClients(sdk);
  const sig = await clients.kmsSign({
    keyId: KEY_ARN,
    message: FIXED_SIGN_MESSAGE,
    messageType: "RAW",
    signingAlgorithm: "ECDSA_SHA_256",
  });
  assert.deepEqual(sdk.calls[0][1], {
    KeyId: KEY_ARN,
    Message: FIXED_SIGN_MESSAGE,
    MessageType: "RAW",
    SigningAlgorithm: "ECDSA_SHA_256",
  });
  assert.equal(sig.signature.length, 8);

  const out = await clients.converse({
    region: "eu-west-1",
    modelId: APPROVED_PROFILE_ID,
    prompt: FIXED_PROMPT,
    maxTokens: MAX_OUTPUT_TOKENS,
  });
  assert.deepEqual(out, { completed: true, inputTokens: 5, outputTokens: 4 });
  assert.ok(!JSON.stringify(out).includes("SECRET-MODEL-OUTPUT"));
  const [, region, input] = sdk.calls.find((c) => c[0] === "converse");
  assert.equal(region, "eu-west-1");
  assert.deepEqual(input, {
    modelId: APPROVED_PROFILE_ID,
    messages: [{ role: "user", content: [{ text: FIXED_PROMPT }] }],
    inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS, temperature: 0 },
  });
  assert.ok(!("toolConfig" in input) && !("system" in input));

  await assert.rejects(
    clients.converseStream({
      region: "eu-west-1",
      modelId: APPROVED_PROFILE_ID,
      prompt: FIXED_PROMPT,
      maxTokens: 4,
    }),
    { name: "AccessDeniedException" },
  );

  const q = await clients.signedQuery(UNRELATED_DENIED[0]);
  assert.deepEqual(q, { status: 403, errorCode: "UnauthorizedOperation" });
  const signCall = sdk.calls.find((c) => c[0] === "sign");
  assert.equal(signCall[3].method, "GET");
  assert.deepEqual(signCall[3].query, UNRELATED_DENIED[0].query);
  const fetchCall = sdk.calls.find((c) => c[0] === "fetch");
  assert.equal(
    fetchCall[1],
    "https://ec2.eu-west-1.amazonaws.com/?Action=DescribeRegions&Version=2016-11-15",
  );
  assert.equal(fetchCall[2], "GET");
});

test("unrelated-service checks are read-only, side-effect-free GET query calls", () => {
  for (const t of UNRELATED_DENIED) {
    assert.match(t.query.Action, /^(Describe|Get|List)/);
  }
  assert.deepEqual(
    UNRELATED_DENIED.map((t) => `${t.service}:${t.query.Action}`),
    ["ec2:DescribeRegions", "iam:GetRole"],
  );
  assert.match(UNRELATED_DENIED[1].query.RoleName, /nonexistent/);
});
