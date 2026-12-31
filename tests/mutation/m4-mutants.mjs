// Local mutation run for Task 7.M M4. NOT a CI check and not part of
// `npm test`: an author-run tool whose output is recorded, as reported by
// the author, in docs/evidence/inference/in-region-gpt-oss-m4-mutations.txt.
//
// For each mutant it replaces an exact source snippet (the expected number
// of occurrences must match), runs the full suite with
// `node --test tests/*.test.mjs`, restores the original bytes and checks
// their SHA-256. A mutant is killed when at least one test fails. The run
// exits 1 if the baseline fails, a snippet is missing, a mutant survives or
// a restore does not match.
//
// Usage (repository root): node tests/mutation/m4-mutants.mjs [ID ...]
// No network, no AWS, no database.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const B = "lib/server/bedrock-inference.mjs";
const P = "lib/inference/policy.mjs";
const S = "lib/schema/receipt.mjs";
const K = "lib/server/kms-receipt-signer.mjs";
const V = "lib/crypto/receipt-verifier.mjs";
const I = "lib/security/execution-role-policy.mjs";
const T = "infra/iam/execution-role-policy.template.json";
const L = "lib/server/structured-log.mjs";
const Q = "lib/schema/inference-request.mjs";
const A = "lib/server/authenticated-receipt-payload.mjs";

/** @type {Record<string, [string, string, [string, string, number][]]>} */
const MUTANTS = {
  A1: [
    "adapter calls the old Nova profile",
    B,
    [
      [
        '  modelId: "openai.gpt-oss-20b-1:0",',
        '  modelId: "eu.amazon.nova-2-lite-v1:0",',
        1,
      ],
    ],
  ],
  A2: [
    "reasoning text appended to the answer",
    B,
    [
      [
        "    // Validated, counted and dropped: nothing from it is kept.\n    reasoningBytes += size;",
        '    // Validated, counted and dropped: nothing from it is kept.\n    reasoningBytes += size;\n    answer += reasoningValues.reasoningContent?.reasoningText?.text ?? "";',
        1,
      ],
    ],
  ],
  A3: [
    "unknown blocks accepted",
    B,
    [
      [
        '    const reasoningValues = exactOwnDataValues(block, REASONING_BLOCK_KEYS);\n    if (reasoningValues === null) {\n      return failure("invalid_response");\n    }',
        "    const reasoningValues = exactOwnDataValues(block, REASONING_BLOCK_KEYS);\n    if (reasoningValues === null) {\n      continue;\n    }",
        1,
      ],
    ],
  ],
  A4: [
    "both reasoning union members accepted",
    B,
    [
      [
        '    const textMember = exactOwnDataValues(value, ["reasoningText"]);',
        '    const textMember =\n      exactOwnDataValues(value, ["reasoningText"]) ??\n      exactOwnDataValues(value, ["reasoningText", "redactedContent"]);',
        1,
      ],
    ],
  ],
  A5: [
    "reasoning-only accepted (a reasoning block counts as a text block)",
    B,
    [
      [
        "    // Validated, counted and dropped: nothing from it is kept.\n    reasoningBytes += size;",
        "    // Validated, counted and dropped: nothing from it is kept.\n    reasoningBytes += size;\n    textBlocks += 1;",
        1,
      ],
    ],
  ],
  A6: [
    "reasoning bound removed",
    B,
    [
      [
        "  maxTextBytes: 64 * 1024,",
        "  maxTextBytes: Number.MAX_SAFE_INTEGER,",
        1,
      ],
    ],
  ],
  A7: [
    "additional model request fields sent",
    B,
    [
      [
        "    inferenceConfig: {\n      maxTokens: BEDROCK_SETTINGS.maxOutputTokens,",
        '    additionalModelRequestFields: { reasoning_effort: "low" },\n    inferenceConfig: {\n      maxTokens: BEDROCK_SETTINGS.maxOutputTokens,',
        1,
      ],
    ],
  ],
  A8: [
    "zero text blocks accepted (text-block check removed)",
    B,
    [["  if (textBlocks === 0) {", "  if (textBlocks < 0) {", 1]],
  ],
  E1: [
    "adapter refuses an empty answer (D5 broken)",
    B,
    [
      [
        "  if (textBlocks === 0) {",
        "  if (textBlocks === 0 || answer.length === 0) {",
        1,
      ],
    ],
  ],
  E2: [
    "receipt layer refuses an empty answer (D5 broken)",
    A,
    [["  minAnswerBytes: 0,", "  minAnswerBytes: 1,", 1]],
  ],
  P1: [
    "policy accepts a profile",
    P,
    [
      [
        "      record.profileId === null &&",
        '      (record.profileId === null || typeof record.profileId === "string") &&',
        1,
      ],
    ],
  ],
  P2: [
    "policy accepts a second processing Region",
    P,
    [
      [
        'const APPROVED_PROCESSING_REGIONS = Object.freeze(["eu-west-1"]);',
        'const APPROVED_PROCESSING_REGIONS = Object.freeze(["eu-west-1", "eu-central-1"]);',
        1,
      ],
      [
        '  processingRegions: Object.freeze(["eu-west-1"]),',
        '  processingRegions: Object.freeze(["eu-west-1", "eu-central-1"]),',
        1,
      ],
    ],
  ],
  P3: [
    "integration config falls back to a profile",
    P,
    [
      [
        "    modelId === policy.modelId &&",
        "    (modelId === policy.modelId || modelId === `eu.${policy.modelId}`) &&",
        1,
      ],
    ],
  ],
  S1: [
    "v2 accepts a non-null profile",
    S,
    [
      [
        "  check(inference.profile_id === null);",
        '  check(inference.profile_id === null || typeof inference.profile_id === "string");',
        1,
      ],
    ],
  ],
  S2: [
    "dispatch accepts an unknown version",
    S,
    [
      [
        '  if (top.schema_version === "2.0") return buildPayloadV2(input);\n  throw new Invalid();',
        '  if (top.schema_version === "2.0") return buildPayloadV2(input);\n  return buildPayload({ ...input, schema_version: "1.0" });',
        1,
      ],
    ],
  ],
  S3: [
    "v2 accepts the old policy ID",
    S,
    [
      [
        "  check(policy.id === RECEIPT_V2.policyId);",
        '  check(policy.id === RECEIPT_V2.policyId || policy.id === "eu-only-v1");',
        1,
      ],
    ],
  ],
  S4: [
    "v2 accepts any model ID",
    S,
    [
      [
        "  check(inference.model_id === RECEIPT_V2.modelId);",
        '  check(typeof inference.model_id === "string");',
        1,
      ],
    ],
  ],
  S5: [
    "v2 provider request ID not validated",
    S,
    [
      [
        "  check(isProviderRequestId(inference.provider_request_id));",
        '  check(typeof inference.provider_request_id === "string");',
        1,
      ],
    ],
  ],
  S6: [
    "generic raw payload parser reads v1 only",
    S,
    [
      [
        "export function parseReceiptPayload(raw) {\n  return parseThen(buildPayloadAnyVersion, raw);",
        "export function parseReceiptPayload(raw) {\n  return parseThen(buildPayload, raw);",
        1,
      ],
    ],
  ],
  S7: [
    "v2 raw payload parser accepts v1",
    S,
    [
      [
        "export function parseReceiptPayloadV2(raw) {\n  return parseThen(buildPayloadV2, raw);",
        "export function parseReceiptPayloadV2(raw) {\n  return parseThen(buildPayloadAnyVersion, raw);",
        1,
      ],
    ],
  ],
  S8: [
    "generic raw payload parser bypasses the strict JSON scanner",
    S,
    [
      [
        "export function parseReceiptPayload(raw) {\n  return parseThen(buildPayloadAnyVersion, raw);",
        'export function parseReceiptPayload(raw) {\n  try {\n    return run(\n      buildPayloadAnyVersion,\n      JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)),\n    );\n  } catch {\n    return Object.freeze({ ok: false, error: RECEIPT_ERRORS.MALFORMED_JSON });\n  }',
        1,
      ],
    ],
  ],
  K1: [
    "signer signs v1 payloads",
    K,
    [
      [
        'import { prepareUnsignedReceiptV2 } from "../crypto/canonical-payload.mjs";',
        'import { prepareUnsignedReceipt as prepareUnsignedReceiptV2 } from "../crypto/canonical-payload.mjs";',
        1,
      ],
    ],
  ],
  V1: [
    "verifier reads v1 only",
    V,
    [
      [
        "      ? parseReceiptEnvelope(envelopeInput)\n      : validateReceiptEnvelope(envelopeInput);",
        "      ? parseReceiptEnvelopeV1(envelopeInput)\n      : validateReceiptEnvelopeV1(envelopeInput);",
        1,
      ],
      [
        'import {\n  parseReceiptEnvelope,\n  validateReceiptEnvelope,\n} from "../schema/receipt.mjs";',
        'import {\n  parseReceiptEnvelopeV1,\n  validateReceiptEnvelopeV1,\n} from "../schema/receipt.mjs";',
        1,
      ],
    ],
  ],
  V2: [
    "chain link refuses a predecessor of another schema version",
    V,
    [
      [
        "    prior.payloadHash === payload.previous_receipt_hash;",
        "    prior.payloadHash === payload.previous_receipt_hash &&\n    prior.envelope.payload.schema_version === payload.schema_version;",
        1,
      ],
    ],
  ],
  I1: [
    "IAM allows every model in the Region",
    T,
    [
      [
        '      "Resource": "{{bedrock_model_arn}}"\n    },',
        '      "Resource": "arn:aws:bedrock:eu-west-1::foundation-model/*"\n    },',
        1,
      ],
    ],
  ],
  I2: [
    "IAM streaming deny removed",
    T,
    [
      [
        '    {\n      "Sid": "DenyBedrockStreaming",\n      "Effect": "Deny",\n      "Action": "bedrock:InvokeModelWithResponseStream",\n      "Resource": "*"\n    },\n',
        "",
        1,
      ],
    ],
  ],
  I3: [
    "IAM profile deny removed",
    T,
    [
      [
        '    {\n      "Sid": "DenyAnyInferenceProfile",\n      "Effect": "Deny",\n      "Action": "bedrock:InvokeModel*",\n      "Resource": "*",\n      "Condition": {\n        "Null": { "bedrock:InferenceProfileArn": "false" }\n      }\n    },\n',
        "",
        1,
      ],
    ],
  ],
  I4: [
    "IAM checker accepts conditions on the Bedrock grant",
    I,
    [['      if (!only({})) out.add("BEDROCK_UNEXPECTED_CONDITION");', "", 1]],
  ],
  L1: [
    "logger accepts the old policy ID",
    L,
    [
      [
        'const POLICY_IDS = Object.freeze(["eu-in-region-v1"]);',
        'const POLICY_IDS = Object.freeze(["eu-in-region-v1", "eu-only-v1"]);',
        1,
      ],
    ],
  ],
  O1: [
    "project and routing overrides no longer refused",
    Q,
    [
      [
        '    "project",\n    "projectid",\n    "projectidentifier",\n    "routing",\n    "routingmode",\n',
        "",
        1,
      ],
    ],
  ],
  R1: [
    "payload builder emits a profile",
    A,
    [
      [
        '  profileId: null,\n  modelId: "openai.gpt-oss-20b-1:0",',
        '  profileId: "eu.amazon.nova-2-lite-v1:0",\n  modelId: "openai.gpt-oss-20b-1:0",',
        1,
      ],
    ],
  ],
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const count = (text, part) => text.split(part).length - 1;
const TEST_FILES = readdirSync("tests")
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => `tests/${name}`);

function runSuite() {
  const run = spawnSync(process.execPath, ["--test", ...TEST_FILES], {
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const failed = /^ℹ fail (\d+)$/m.exec(run.stdout ?? "");
  const total = /^ℹ tests (\d+)$/m.exec(run.stdout ?? "");
  return {
    failed: failed ? Number(failed[1]) : null,
    total: total ? Number(total[1]) : null,
  };
}

const ids = process.argv.slice(2);
const selected = ids.length === 0 ? Object.keys(MUTANTS) : ids;
for (const id of selected) {
  if (!Object.hasOwn(MUTANTS, id)) {
    console.error(`unknown mutant ${id}`);
    process.exit(1);
  }
}

const baseline = runSuite();
console.log(
  `baseline: ${baseline.total} tests, ${baseline.failed} failing (${TEST_FILES.length} files)`,
);
if (baseline.failed !== 0) process.exit(1);

let bad = 0;
for (const id of selected) {
  const [label, file, edits] = MUTANTS[id];
  const original = readFileSync(file);
  const before = sha256(original);
  let text = original.toString("utf8");
  for (const [from, to, expected] of edits) {
    if (count(text, from) !== expected) {
      console.log(`${id} | ${label} | ${file} | SNIPPET NOT FOUND`);
      bad += 1;
      text = null;
      break;
    }
    text = text.split(from).join(to);
  }
  if (text === null) continue;
  let result;
  try {
    writeFileSync(file, text);
    result = runSuite();
  } finally {
    writeFileSync(file, original);
  }
  const restored = sha256(readFileSync(file)) === before;
  const killed = result.failed !== null && result.failed > 0;
  if (!killed || !restored) bad += 1;
  console.log(
    `${id} | ${label} | ${file} | failing=${result.failed} | ${killed ? "killed" : "SURVIVED"} | restore sha256 ${restored ? "ok" : "MISMATCH"}`,
  );
}
console.log(
  `summary: ${selected.length - bad}/${selected.length} killed and restored`,
);
process.exit(bad === 0 ? 0 : 1);
