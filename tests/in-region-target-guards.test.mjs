// Source guards for the Task 7.M M4 In-Region target (gpt-oss-20b in
// eu-west-1, no inference profile). They tie every layer to one value set.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { INFERENCE_POLICY } from "../lib/inference/policy.mjs";
import { RECEIPT_V2 } from "../lib/schema/receipt.mjs";
import { RECEIPT_PAYLOAD_CONSTANTS } from "../lib/server/authenticated-receipt-payload.mjs";
import { BEDROCK_SETTINGS } from "../lib/server/bedrock-inference.mjs";
import { APPROVED_MODEL_ID } from "../lib/security/execution-role-policy.mjs";
// TEMPORARY (branch test/at4-gpt-oss-runtime-policy only, DO NOT MERGE).
import { notAt4Harness } from "./helpers/at4-harness.mjs";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
function walk(directory) {
  const out = [];
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory()) out.push(...walk(path));
    else if (/\.(ts|tsx|mjs|js|jsx)$/.test(name)) out.push(path);
  }
  return out;
}
const APP_AND_LIB = [...walk("app"), ...walk("lib")];
const MODEL = "openai.gpt-oss-20b-1:0";

test("every layer names the same model, Region, routing and policy", () => {
  const record = JSON.parse(read("infra/iam/bedrock-model.json"));
  for (const [label, value] of [
    ["policy", INFERENCE_POLICY.modelId],
    ["adapter", BEDROCK_SETTINGS.modelId],
    ["receipt v2", RECEIPT_V2.modelId],
    ["payload builder", RECEIPT_PAYLOAD_CONSTANTS.modelId],
    ["IAM generator", APPROVED_MODEL_ID],
    ["IAM model record", record.model_id],
  ]) {
    assert.equal(value, MODEL, label);
  }
  for (const value of [
    INFERENCE_POLICY.sourceRegion,
    BEDROCK_SETTINGS.region,
    RECEIPT_V2.sourceRegion,
    RECEIPT_PAYLOAD_CONSTANTS.sourceRegion,
    record.source_region,
  ]) {
    assert.equal(value, "eu-west-1");
  }
  assert.equal(INFERENCE_POLICY.routingMode, "in-region");
  assert.equal(RECEIPT_V2.routingMode, "in-region");
  assert.equal(RECEIPT_PAYLOAD_CONSTANTS.routingMode, "in-region");
  assert.equal(record.routing_mode, "in-region");
  assert.equal(INFERENCE_POLICY.profileId, null);
  assert.equal(RECEIPT_PAYLOAD_CONSTANTS.profileId, null);
  assert.equal(INFERENCE_POLICY.policyId, "eu-in-region-v1");
  assert.equal(RECEIPT_V2.policyId, "eu-in-region-v1");
  assert.equal(RECEIPT_PAYLOAD_CONSTANTS.policyId, "eu-in-region-v1");
  assert.equal(RECEIPT_PAYLOAD_CONSTANTS.schemaVersion, "2.0");
  assert.equal(BEDROCK_SETTINGS.maxOutputTokens, 512);
  assert.equal(BEDROCK_SETTINGS.temperature, 0);
  assert.equal(INFERENCE_POLICY.streaming, false);
});

test("no inference profile, destination list or Nova target remains in active code", () => {
  const profile =
    /["'`]((?:global|eu|us|apac|jp|au|ca|us-gov)\.[a-z0-9.-]+:\d+)["'`]/;
  for (const path of APP_AND_LIB.filter(notAt4Harness)) {
    const text = code(path);
    // The v1 schema keeps validating historical `eu.*` profile receipts.
    if (path !== "lib/schema/receipt.mjs") {
      assert.doesNotMatch(text, profile, path);
    }
    assert.doesNotMatch(text, /nova/i, path);
    assert.doesNotMatch(
      text,
      /destinationRegions|foundationModelId|bedrock_profile_arn|destination_model_arns/,
      path,
    );
  }
  const models = new Set(
    APP_AND_LIB.filter(notAt4Harness)
      .flatMap((path) => [
        ...code(path).matchAll(
          /["'`]((?:amazon|anthropic|meta|mistral|cohere|ai21|deepseek|openai|qwen|writer)\.[a-z0-9.-]+:\d+)["'`]/g,
        ),
      ])
      .map((m) => m[1]),
  );
  assert.deepEqual([...models], [MODEL]);
  assert.equal(existsSync(join(root, "infra/iam/bedrock-model.json")), true);
  assert.doesNotMatch(
    read("infra/iam/execution-role-policy.template.json"),
    /inference-profile|nova|destination/i,
  );
});

test("the logger accepts exactly the new policy ID", () => {
  assert.match(
    code("lib/server/structured-log.mjs"),
    /const POLICY_IDS = Object\.freeze\(\["eu-in-region-v1"\]\);/,
  );
});

test("project and routing overrides are refused like model, profile and Region", () => {
  const request = code("lib/schema/inference-request.mjs");
  for (const name of [
    "model",
    "modelid",
    "profile",
    "profileid",
    "inferenceprofile",
    "region",
    "sourceregion",
    "project",
    "projectid",
    "projectidentifier",
    "routing",
    "routingmode",
    "owner",
    "ownerid",
  ]) {
    assert.match(request, new RegExp(`"${name}",`), name);
  }
});

test("reasoning is validated and dropped; only text feeds the answer", () => {
  const adapter = code("lib/server/bedrock-inference.mjs");
  assert.equal(adapter.match(/answer \+= /g).length, 1);
  assert.match(adapter, /answer \+= text;/);
  const size = adapter.slice(
    adapter.indexOf("export function reasoningSize"),
    adapter.indexOf("export function parseConverseOutput"),
  );
  assert.doesNotMatch(
    size,
    /\banswer\b|log|console|push\(|return text\b|return block/,
  );
  assert.match(
    adapter,
    /const size = reasoningSize\(reasoningValues\.reasoningContent\);/,
  );
  assert.doesNotMatch(
    adapter,
    /additionalModelRequestFields:|reasoningConfig|reasoning_effort/,
  );
  assert.match(
    adapter,
    /value: Object\.freeze\(\{\s*answer,\s*providerRequestId: requestId,\s*inputTokens,\s*outputTokens,\s*stopReason,\s*\}\),/,
  );
});

test("new receipts are signed as 2.0 only; the verifier reads both versions", () => {
  assert.match(
    code("lib/server/kms-receipt-signer.mjs"),
    /prepareUnsignedReceiptV2\(/,
  );
  assert.doesNotMatch(
    code("lib/server/kms-receipt-signer.mjs"),
    /prepareUnsignedReceipt\(|EnvelopeV1/,
  );
  assert.match(
    code("lib/server/receipt-signing-key.mjs"),
    /validateReceiptEnvelopeV2\(envelope\)/,
  );
  assert.doesNotMatch(code("lib/server/authenticated-receipt.mjs"), /V1\(/);
  assert.match(
    code("lib/server/authenticated-receipt-payload.mjs"),
    /validateReceiptPayloadV2\(/,
  );
  for (const path of APP_AND_LIB.filter((p) => p.startsWith("lib/server/"))) {
    assert.doesNotMatch(
      code(path),
      /ReceiptPayloadV1|ReceiptEnvelopeV1|prepareUnsignedReceipt\(/,
      path,
    );
  }
  const verifier = code("lib/crypto/receipt-verifier.mjs");
  assert.match(verifier, /parseReceiptEnvelope\(envelopeInput\)/);
  assert.match(verifier, /validateReceiptEnvelope\(envelopeInput\)/);
  assert.match(verifier, /canonicalizeReceiptPayload\(receipt\.payload\)/);
});

test("historical v1 material is unchanged in the repository", () => {
  const kms = JSON.parse(read("tests/vectors/kms/preview-kms-vector-v1.json"));
  assert.equal(kms.envelope.payload.schema_version, "1.0");
  assert.equal(kms.envelope.payload.policy.id, "eu-only-v1");
  assert.equal(
    JSON.parse(read("tests/vectors/p256/local-receipts-v1.json")).receipts.first
      .envelope.payload.schema_version,
    "1.0",
  );
  // The earlier profile observation stays as a dated record only.
  assert.equal(
    JSON.parse(read("infra/iam/bedrock-profile.json")).profile_id,
    "eu.amazon.nova-2-lite-v1:0",
  );
  for (const path of APP_AND_LIB) {
    assert.doesNotMatch(read(path), /bedrock-profile\.json/, path);
  }
});

test("/api/infer exists; Task 7.M complete with M5-E evidence; Tasks 8.2 and 8.3 complete; Task 7.4 superseded; Tasks 8.4, 9.1, 10.1 and 10.2 are complete (Release 1 preview gate)", () => {
  const tasks = read(".kiro/specs/sovereignty-receipt-mvp/tasks.md");
  assert.match(tasks, /^- \[x\] \*\*7\.M /m, "7.M");
  for (const id of ["8.2", "8.3"]) {
    assert.match(
      tasks,
      new RegExp(`^- \\[x\\] \\*\\*${id.replace(".", "\\.")} `, "m"),
      `${id} complete`,
    );
  }
  assert.match(tasks, /^- \[x\] \*\*7\.4 /m, "7.4 superseded");
  assert.match(tasks, /\*\*Superseded \(2026-12-31\):\*\*/, "7.4 note");
  for (const id of ["8.4", "9.1", "10.1", "10.2"]) {
    assert.match(
      tasks,
      new RegExp(`^- \\[x\\] \\*\\*${id.replace(".", "\\.")} `, "m"),
      id,
    );
  }
  for (const doc of [
    "docs/release/production-readiness-plan.md",
    "docs/security/production-dependency-risk-review.md",
  ]) {
    assert.ok(tasks.includes(doc), doc);
    assert.equal(existsSync(join(root, doc)), true, doc);
  }
  assert.match(
    read("docs/security/production-dependency-risk-review.md"),
    /^\*\*Status:\*\* accepted for production with the six conditions in section 4, by Product Owner decision of 2027-01-01, recorded in Task 14\.1$/m,
  );
  assert.equal(existsSync(join(root, "app/api/infer/route.ts")), true);
  for (const doc of [
    "docs/evidence/receipts/authenticated-infer-route-live.md",
    "docs/evidence/receipts/receipt-chain-order-defect.md",
    "docs/evidence/receipts/receipt-failure-and-latency-live.md",
  ]) {
    assert.ok(tasks.includes(doc), doc);
    assert.equal(existsSync(join(root, doc)), true, doc);
  }
  assert.match(
    read("docs/evidence/receipts/receipt-failure-and-latency-live.md"),
    /\*\*Task 8\.3 live acceptance passes\.\*\*/,
  );
  assert.match(
    read("docs/evidence/receipts/receipt-chain-order-defect.md"),
    /\*\*Live validation passed\.\*\*/,
  );
  assert.match(
    tasks,
    /\*\*Reopened \(2026-12-31\): the chain stops at 10 receipts\.\*\*/,
  );
  assert.match(
    tasks,
    /\*\*Closed again \(2026-12-31\): the chain continues past 10 receipts\.\*\*/,
  );
  const EVIDENCE =
    "docs/evidence/inference/in-region-gpt-oss-m5e-runtime-acceptance.md";
  assert.ok(tasks.includes(EVIDENCE), "tasks.md references the M5-E evidence");
  assert.equal(existsSync(join(root, EVIDENCE)), true);
  assert.match(read(EVIDENCE), /\*\*M5-E passes, so M5 passes\.\*\*/);
});

test("export foundations: receipt JSON is read only through the strict generic parsers", () => {
  // Native JSON.parse appears only behind the strict scanner.
  const users = APP_AND_LIB.filter((path) =>
    /\bJSON\.parse\s*\(/.test(code(path)),
  );
  assert.deepEqual(users, ["lib/schema/strict-json.mjs"]);
  // The verifier reads raw receipts through the version-dispatching parser,
  // never a version-specific one.
  const verifier = code("lib/crypto/receipt-verifier.mjs");
  assert.match(verifier, /\bparseReceiptEnvelope\(/);
  assert.doesNotMatch(verifier, /parseReceipt(?:Envelope|Payload)V[12]\b/);
  // The generic raw parsers exist and reuse the one strict entry point.
  const schema = code("lib/schema/receipt.mjs");
  for (const name of ["parseReceiptPayload", "parseReceiptEnvelope"]) {
    assert.match(
      schema,
      new RegExp(
        `export function ${name}\\(raw\\) \\{\\s*return parseThen\\(build(?:Payload|Envelope)AnyVersion, raw\\);`,
      ),
      name,
    );
  }
});
