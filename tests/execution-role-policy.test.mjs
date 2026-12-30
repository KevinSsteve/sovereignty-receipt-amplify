import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  ALLOWED_ACTIONS,
  APPROVED_BACKEND_BRANCH,
  checkExecutionRolePolicy,
  checkTrustPolicy,
  compareEnvironments,
  renderEnvironment,
  renderTemplate,
  validateBedrockProfile,
  validateParameters,
} from "../lib/security/execution-role-policy.mjs";

// Synthetic, runtime-generated identifiers only. No real account, key, role,
// branch or URL appears in this file or in the templates.

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");

const ROLE = read("infra/iam/execution-role-policy.template.json");
const TRUST = read("infra/iam/execution-role-trust.template.json");
const PROFILE = JSON.parse(read("infra/iam/bedrock-profile.json"));
const ALLOWLIST = JSON.parse(read("infra/iam/substitution-allowlist.json"));
const TEMPLATES = Object.freeze({
  role: ROLE,
  trust: TRUST,
  profile: PROFILE,
  allowlist: ALLOWLIST,
});

/** Golden hashes of the normalized documents (account- and environment-independent). */
const EXPECTED_ROLE_HASH =
  "bdb7e6ac4437101ae9a3ccacbf5e7f7a30ff9a523275840b29575fb37aca5111";
const EXPECTED_TRUST_HASH =
  "52510448d7f8ac24299d2e24e191579dbd1041331eb4940a6c192a660d0b8cb4";

const syntheticAccount = (digit) => String(digit).repeat(12);
const syntheticKey = (digit) => {
  const d = String(digit);
  return `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
};
const params = (environment, overrides = {}) => ({
  account: syntheticAccount(1),
  region: "eu-west-1",
  app_name: "sovereignty-receipt",
  environment,
  backend_branch: APPROVED_BACKEND_BRANCH[environment],
  kms_key_id: syntheticKey(environment === "preview" ? 2 : 3),
  ...overrides,
});
const PREVIEW = params("preview");
const PRODUCTION = params("production");

/** Templates with a structurally edited role or trust document. */
const withRole = (edit) => {
  const doc = JSON.parse(ROLE);
  edit(doc);
  return { ...TEMPLATES, role: JSON.stringify(doc) };
};
const withTrust = (edit) => {
  const doc = JSON.parse(TRUST);
  edit(doc);
  return { ...TEMPLATES, trust: JSON.stringify(doc) };
};
const sid = (doc, name) => doc.Statement.find((s) => s.Sid === name);
const compare = (templates = TEMPLATES, p = PREVIEW, q = PRODUCTION) =>
  compareEnvironments(p, q, templates);

test("preview and production render to the same normalized structure and hash", async () => {
  const result = await compare();
  assert.deepEqual(result.violations, []);
  assert.equal(result.ok, true);
  assert.equal(result.role.equal, true);
  assert.equal(result.trust.equal, true);
  assert.equal(result.role.hashA, result.role.hashB);
  assert.equal(result.trust.hashA, result.trust.hashB);
  assert.equal(result.role.hashA, EXPECTED_ROLE_HASH);
  assert.equal(result.trust.hashA, EXPECTED_TRUST_HASH);
  // The environment-specific values really were different before substitution.
  assert.notEqual(result.preview.role, result.production.role);
  assert.notEqual(result.preview.trust, result.production.trust);
});

test("the published hash does not depend on the account and reveals no account ID", async () => {
  const other = syntheticAccount(7);
  const result = await compare(
    TEMPLATES,
    params("preview", { account: other }),
    params("production", { account: other }),
  );
  assert.equal(result.ok, true);
  assert.equal(result.role.hashA, EXPECTED_ROLE_HASH);
  assert.equal(result.trust.hashA, EXPECTED_TRUST_HASH);
  assert.ok(!result.role.canonicalA.includes(other));
  assert.ok(!result.trust.canonicalA.includes(other));
  assert.ok(
    !/[0-9]{12}/.test(result.role.canonicalA + result.trust.canonicalA),
  );
});

test("a different account between the environments fails", async () => {
  const result = await compare(
    TEMPLATES,
    PREVIEW,
    params("production", { account: syntheticAccount(4) }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.violations.includes("ACCOUNT_DIFFERS"));
});

test("reordered statements, actions and resources still normalize identically", async () => {
  const templates = withRole((doc) => {
    doc.Statement.reverse();
    for (const s of doc.Statement) {
      if (Array.isArray(s.Action)) s.Action.reverse();
      if (Array.isArray(s.Resource)) s.Resource.reverse();
    }
  });
  const result = await compare(templates);
  assert.equal(result.ok, true);
  assert.equal(result.role.hashA, EXPECTED_ROLE_HASH);
});

test("a broadened action changes the hash and fails comparison", async () => {
  const templates = withRole(
    (doc) =>
      (sid(doc, "KmsSignEnvironmentKey").Action = ["kms:Sign", "kms:Verify"]),
  );
  const result = await compare(templates);
  assert.equal(result.ok, false);
  assert.notEqual(result.role.hashA, EXPECTED_ROLE_HASH);
  assert.ok(result.violations.includes("preview:UNAPPROVED_ACTION"));
  assert.ok(
    result.violations.includes("preview:PROHIBITED_KMS_OTHER_THAN_SIGN"),
  );
});

test("a wildcard resource fails", async () => {
  for (const [name, resource, code] of [
    ["BackendConnectExactBranch", "*", "ALLOW_RESOURCE_STAR"],
    [
      "BedrockInvokeDestinationModelsViaProfile",
      "arn:aws:bedrock:*::foundation-model/*",
      "UNAPPROVED_RESOURCE_WILDCARD",
    ],
    [
      "BedrockInvokeApprovedProfile",
      "arn:aws:bedrock:eu-west-1:{{account}}:inference-profile/*",
      "UNAPPROVED_RESOURCE_WILDCARD",
    ],
    [
      "KmsSignEnvironmentKey",
      "arn:aws:kms:{{region}}:{{account}}:key/*",
      "UNAPPROVED_RESOURCE_WILDCARD",
    ],
    [
      "BackendConnectExactBranch",
      "{{environment_arn}}/branch/*",
      "UNAPPROVED_RESOURCE_WILDCARD",
    ],
  ]) {
    const result = await compare(
      withRole((doc) => (sid(doc, name).Resource = resource)),
    );
    assert.equal(result.ok, false, name);
    assert.ok(
      result.violations.includes(`preview:${code}`),
      `${name}: ${result.violations}`,
    );
    assert.notEqual(result.role.hashA, EXPECTED_ROLE_HASH);
  }
});

test("removing a required condition fails", async () => {
  for (const [name, code] of [
    [
      "BedrockInvokeDestinationModelsViaProfile",
      "BEDROCK_FOUNDATION_MODEL_WITHOUT_PROFILE_CONDITION",
    ],
    ["KmsSignEnvironmentKey", "KMS_SIGN_CONDITION_MISMATCH"],
    ["BackendConnectExactBranch", "BACKEND_ACCOUNT_CONDITION_MISMATCH"],
  ]) {
    const result = await compare(
      withRole((doc) => delete sid(doc, name).Condition),
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.violations.includes(`preview:${code}`),
      `${name}: ${result.violations}`,
    );
  }
  const weakerKms = await compare(
    withRole(
      (doc) =>
        delete sid(doc, "KmsSignEnvironmentKey").Condition.StringEquals[
          "kms:SigningAlgorithm"
        ],
    ),
  );
  assert.ok(
    weakerKms.violations.includes("preview:KMS_SIGN_CONDITION_MISMATCH"),
  );
  const likeProfile = await compare(
    withRole((doc) => {
      const s = sid(doc, "BedrockInvokeDestinationModelsViaProfile");
      s.Condition = {
        StringLike: { "bedrock:InferenceProfileArn": "arn:aws:bedrock:*" },
      };
    }),
  );
  assert.ok(
    likeProfile.violations.includes(
      "preview:BEDROCK_FOUNDATION_MODEL_WITHOUT_PROFILE_CONDITION",
    ),
  );
});

test("a changed Bedrock profile fails", async () => {
  for (const profile_id of [
    "global.amazon.nova-2-lite-v1:0",
    "us.amazon.nova-2-lite-v1:0",
    "apac.amazon.nova-2-lite-v1:0",
  ]) {
    assert.throws(
      () => validateBedrockProfile({ ...PROFILE, profile_id }),
      /INVALID_PROFILE/,
    );
  }
  // Another EU profile is valid data but changes the reviewed policy hash.
  const micro = {
    ...PROFILE,
    profile_id: "eu.amazon.nova-micro-v1:0",
    foundation_model_id: "amazon.nova-micro-v1:0",
  };
  const result = await compare({ ...TEMPLATES, profile: micro });
  assert.notEqual(result.role.hashA, EXPECTED_ROLE_HASH);
  // A non-EU profile written straight into the template is caught by the checks.
  const literal = await compare(
    withRole(
      (doc) =>
        (sid(doc, "BedrockInvokeApprovedProfile").Resource =
          "arn:aws:bedrock:us-east-1:{{account}}:inference-profile/us.amazon.nova-2-lite-v1:0"),
    ),
  );
  assert.ok(literal.violations.includes("preview:NON_EU_INFERENCE_PROFILE"));
  assert.ok(literal.violations.includes("preview:NON_EU_BEDROCK_REGION"));
});

test("an extra destination model fails", async () => {
  const extraRegion = {
    ...PROFILE,
    destination_regions: [...PROFILE.destination_regions, "eu-west-9"].sort(),
  };
  const result = await compare({ ...TEMPLATES, profile: extraRegion });
  assert.notEqual(result.role.hashA, EXPECTED_ROLE_HASH);
  assert.throws(
    () =>
      validateBedrockProfile({
        ...PROFILE,
        destination_regions: [
          ...PROFILE.destination_regions,
          "us-east-1",
        ].sort(),
      }),
    /INVALID_PROFILE/,
  );
  const literal = await compare(
    withRole((doc) =>
      sid(doc, "BedrockInvokeDestinationModelsViaProfile").Resource.push(
        "arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-2-lite-v1:0",
      ),
    ),
  );
  assert.equal(literal.ok, false);
  assert.ok(literal.violations.includes("preview:NON_EU_BEDROCK_REGION"));
  assert.ok(literal.violations.includes("preview:ACTION_RESOURCE_MISMATCH"));
});

test("a cross-environment KMS key fails", async () => {
  const shared = await compare(
    TEMPLATES,
    PREVIEW,
    params("production", { kms_key_id: PREVIEW.kms_key_id }),
  );
  assert.equal(shared.ok, false);
  assert.ok(shared.violations.includes("SHARED_KMS_KEY"));
  // The other environment's key written into the template is caught too.
  const literal = await compare(
    withRole(
      (doc) =>
        (sid(doc, "KmsSignEnvironmentKey").Resource = [
          "{{kms_key_arn}}",
          `arn:aws:kms:eu-west-1:{{account}}:key/${PRODUCTION.kms_key_id}`,
        ]),
    ),
  );
  assert.equal(literal.ok, false);
  assert.ok(literal.violations.includes("CROSS_ENVIRONMENT_RESOURCE"));
  assert.ok(literal.violations.includes("preview:ACTION_RESOURCE_MISMATCH"));
});

test("preview renders no production resource and production renders no preview resource", () => {
  const preview = renderEnvironment(PREVIEW, TEMPLATES);
  const production = renderEnvironment(PRODUCTION, TEMPLATES);
  assert.ok(!/production/.test(preview.role + preview.trust));
  assert.ok(!/preview|source-upload/.test(production.role + production.trust));
  assert.ok(!(preview.role + preview.trust).includes(PRODUCTION.kms_key_id));
  assert.ok(!(production.role + production.trust).includes(PREVIEW.kms_key_id));
  assert.ok(preview.role.includes("/environment/preview/branch/source-upload"));
  assert.ok(
    production.role.includes("/environment/production/branch/production"),
  );
});

test("duplicate JSON keys and unknown policy fields fail", async () => {
  const dup = ROLE.replace(
    '"Sid": "PushLogs",',
    '"Sid": "PushLogs", "Sid": "PushLogs2",',
  );
  assert.notEqual(dup, ROLE);
  await assert.rejects(
    compare({ ...TEMPLATES, role: dup }),
    /INVALID_TEMPLATE/,
  );
  const unknown = await compare(
    withRole((doc) => (sid(doc, "PushLogs").Resources = ["*"])),
  );
  assert.ok(unknown.violations.includes("preview:NORMALIZE_UNKNOWN_KEY"));
  const topLevel = await compare(withRole((doc) => (doc.Id = "x")));
  assert.ok(topLevel.violations.includes("preview:NORMALIZE_UNKNOWN_KEY"));
});

test("NotAction, NotResource and NotPrincipal changes fail", async () => {
  const notAction = await compare(
    withRole((doc) => {
      const s = sid(doc, "KmsSignEnvironmentKey");
      s.NotAction = s.Action;
      delete s.Action;
    }),
  );
  assert.ok(notAction.violations.includes("preview:ALLOW_WITH_NOT_ACTION"));
  assert.notEqual(notAction.role.hashA, EXPECTED_ROLE_HASH);

  const notResource = await compare(
    withRole((doc) => {
      const s = sid(doc, "KmsSignEnvironmentKey");
      s.NotResource = s.Resource;
      delete s.Resource;
    }),
  );
  assert.ok(notResource.violations.includes("preview:ALLOW_WITH_NOT_RESOURCE"));

  const denyFlipped = await compare(
    withRole((doc) => {
      const s = sid(doc, "DenyKmsSignOtherKeys");
      s.Resource = s.NotResource;
      delete s.NotResource;
    }),
  );
  assert.ok(denyFlipped.violations.includes("preview:DENY_SET_MISMATCH"));
  assert.notEqual(denyFlipped.role.hashA, EXPECTED_ROLE_HASH);

  const notPrincipal = await compare(
    withTrust((doc) => {
      doc.Statement[0].NotPrincipal = doc.Statement[0].Principal;
      delete doc.Statement[0].Principal;
    }),
  );
  assert.ok(notPrincipal.violations.includes("preview:TRUST_NEGATED_ELEMENT"));
  assert.notEqual(notPrincipal.trust.hashA, EXPECTED_TRUST_HASH);
});

test("the role allows exactly the reviewed actions and nothing prohibited", () => {
  for (const p of [PREVIEW, PRODUCTION]) {
    const rendered = renderEnvironment(p, TEMPLATES);
    assert.deepEqual(checkExecutionRolePolicy(rendered), []);
    const doc = JSON.parse(rendered.role);
    const allowed = new Set(
      doc.Statement.filter((s) => s.Effect === "Allow").flatMap((s) =>
        [].concat(s.Action),
      ),
    );
    assert.deepEqual([...allowed].sort(), [...ALLOWED_ACTIONS].sort());
    for (const s of doc.Statement.filter((x) => x.Effect === "Allow")) {
      assert.ok(!("NotAction" in s) && !("NotResource" in s));
      for (const r of [].concat(s.Resource)) assert.notEqual(r, "*");
    }
    // No Region-wide deny that could break cross-Region inference routing.
    assert.ok(!rendered.role.includes("aws:RequestedRegion"));
    // Streaming, model management and the setup identity's GetPublicKey are absent.
    for (const absent of [
      'InvokeModelWithResponseStream"',
      "kms:GetPublicKey",
      "kms:Verify",
      "bedrock:GetInferenceProfile",
      "amplifygen3:GetBranch",
      "logs:DescribeLogGroups",
    ]) {
      assert.ok(!rendered.role.includes(absent), absent);
    }
  }
});

test("each prohibited permission is detected when added", async () => {
  const prohibited = [
    "iam:PassRole",
    "iam:CreateRole",
    "iam:PutRolePolicy",
    "iam:*",
    "sts:AssumeRole",
    "kms:*",
    "kms:CreateKey",
    "kms:CreateGrant",
    "kms:PutKeyPolicy",
    "kms:ScheduleKeyDeletion",
    "kms:Decrypt",
    "kms:Encrypt",
    "kms:GenerateDataKey",
    "kms:GetPublicKey",
    "kms:Verify",
    "s3:*",
    "s3:GetObject",
    "secretsmanager:ListSecrets",
    "secretsmanager:GetSecretValue",
    "dynamodb:Query",
    "lambda:UpdateFunctionCode",
    "ec2:RunInstances",
    "ecr:PutImage",
    "amplifygen3:DeleteApp",
    "amplifygen3:DeleteEnvironment",
    "amplifygen3:DeleteBranch",
    "amplifygen3:CreateBranch",
    "amplifygen3:GetBranch",
    "amplifygen3:DisableAccessControl",
    "bedrock:InvokeModelWithResponseStream",
    "bedrock:CreateModelCustomizationJob",
    "bedrock:InvokeAgent",
    "bedrock:*",
    "logs:GetLogEvents",
    "logs:DeleteLogGroup",
    "logs:PutRetentionPolicy",
    "*",
  ];
  for (const action of prohibited) {
    const result = await compare(
      withRole((doc) =>
        doc.Statement.push({
          Sid: "Injected",
          Effect: "Allow",
          Action: action,
          Resource: "arn:aws:kms:eu-west-1:{{account}}:key/{{region}}",
        }),
      ),
    );
    assert.equal(result.ok, false, action);
    assert.ok(
      result.violations.includes("preview:UNAPPROVED_ACTION"),
      `${action}: ${result.violations}`,
    );
  }
  const managed = await compare(
    withRole((doc) =>
      sid(doc, "PushLogs").Resource.push(
        "arn:aws:iam::aws:policy/PowerUserAccess",
      ),
    ),
  );
  assert.ok(managed.violations.includes("preview:MANAGED_POLICY_REFERENCE"));
  const admin = await compare(
    withRole((doc) =>
      sid(doc, "PushLogs").Resource.push(
        "arn:aws:iam::aws:policy/AdministratorAccess",
      ),
    ),
  );
  assert.ok(admin.violations.includes("preview:MANAGED_POLICY_REFERENCE"));
});

test("unconditional foundation-model invocation and a missing deny are detected", async () => {
  const direct = await compare(
    withRole((doc) =>
      doc.Statement.push({
        Sid: "Direct",
        Effect: "Allow",
        Action: "bedrock:InvokeModel",
        Resource:
          "arn:aws:bedrock:eu-west-1::foundation-model/amazon.nova-2-lite-v1:0",
      }),
    ),
  );
  assert.ok(
    direct.violations.includes(
      "preview:BEDROCK_FOUNDATION_MODEL_WITHOUT_PROFILE_CONDITION",
    ),
  );
  for (const name of [
    "DenyBedrockOutsideApprovedRoute",
    "DenyFoundationModelWithoutApprovedProfile",
    "DenyKmsSignOtherKeys",
  ]) {
    const result = await compare(
      withRole(
        (doc) => (doc.Statement = doc.Statement.filter((s) => s.Sid !== name)),
      ),
    );
    assert.ok(result.violations.includes("preview:DENY_SET_MISMATCH"), name);
  }
});

test("trust policy: one exact service principal, AssumeRole only, exact account and environment", async () => {
  for (const p of [PREVIEW, PRODUCTION]) {
    const rendered = renderEnvironment(p, TEMPLATES);
    assert.deepEqual(checkTrustPolicy(rendered), []);
    const doc = JSON.parse(rendered.trust);
    assert.equal(doc.Statement.length, 1);
    assert.deepEqual(doc.Statement[0].Principal, {
      Service: "amplifygen3.amazonaws.com",
    });
    assert.equal(doc.Statement[0].Action, "sts:AssumeRole");
    assert.equal(
      doc.Statement[0].Condition.ArnEquals["aws:SourceArn"],
      rendered.values.environment_arn,
    );
    assert.equal(
      doc.Statement[0].Condition.StringEquals["aws:SourceAccount"],
      p.account,
    );
  }
  const cases = [
    [
      "extra AWS principal",
      (d) => (d.Statement[0].Principal.AWS = "arn:aws:iam::{{account}}:root"),
      "TRUST_PRINCIPAL",
    ],
    [
      "wildcard principal",
      (d) => (d.Statement[0].Principal = "*"),
      "TRUST_PRINCIPAL",
    ],
    [
      "federated principal",
      (d) =>
        (d.Statement[0].Principal = {
          Federated: "cognito-identity.amazonaws.com",
        }),
      "TRUST_PRINCIPAL",
    ],
    [
      "other service",
      (d) =>
        (d.Statement[0].Principal.Service = [
          "amplifygen3.amazonaws.com",
          "lambda.amazonaws.com",
        ]),
      "TRUST_PRINCIPAL",
    ],
    [
      "extra action",
      (d) => (d.Statement[0].Action = ["sts:AssumeRole", "sts:TagSession"]),
      "TRUST_ACTION",
    ],
    [
      "broadened SourceArn",
      (d) =>
        (d.Statement[0].Condition.ArnEquals["aws:SourceArn"] =
          "{{environment_arn}}/*"),
      "TRUST_WILDCARD",
    ],
    [
      "app-wide SourceArn",
      (d) =>
        (d.Statement[0].Condition = {
          StringEquals: { "aws:SourceAccount": "{{account}}" },
          ArnLike: {
            "aws:SourceArn":
              "arn:aws:amplifygen3:{{region}}:{{account}}:app/sovereignty-receipt/environment/*",
          },
        }),
      "TRUST_CONDITION",
    ],
    [
      "missing SourceAccount",
      (d) => delete d.Statement[0].Condition.StringEquals,
      "TRUST_CONDITION",
    ],
    [
      "external ID",
      (d) => (d.Statement[0].Condition.StringEquals["sts:ExternalId"] = "x"),
      "TRUST_EXTERNAL_ID",
    ],
    [
      "second statement",
      (d) => d.Statement.push({ ...d.Statement[0], Sid: "Second" }),
      "TRUST_STATEMENT_COUNT",
    ],
    ["deny effect", (d) => (d.Statement[0].Effect = "Deny"), "TRUST_EFFECT"],
  ];
  for (const [name, edit, code] of cases) {
    const result = await compare(withTrust(edit));
    assert.equal(result.ok, false, name);
    assert.ok(
      result.violations.includes(`preview:${code}`),
      `${name}: ${result.violations}`,
    );
    assert.notEqual(result.trust.hashA, EXPECTED_TRUST_HASH, name);
  }
});

test("the preview trust policy cannot be used for production and vice versa", () => {
  const preview = renderEnvironment(PREVIEW, TEMPLATES);
  const production = renderEnvironment(PRODUCTION, TEMPLATES);
  const arn = (r) =>
    JSON.parse(r.trust).Statement[0].Condition.ArnEquals["aws:SourceArn"];
  assert.ok(arn(preview).endsWith("/environment/preview"));
  assert.ok(arn(production).endsWith("/environment/production"));
  assert.notEqual(arn(preview), arn(production));
  assert.ok(!/[*?]/.test(arn(preview) + arn(production)));
});

test("parameters follow the strict contract", () => {
  assert.equal(validateParameters(PREVIEW).environment, "preview");
  for (const bad of [
    { ...PREVIEW, region: "eu-central-1" },
    { ...PREVIEW, region: "us-east-1" },
    { ...PREVIEW, account: "12345" },
    { ...PREVIEW, kms_key_id: `mrk-${"a".repeat(32)}` },
    { ...PREVIEW, kms_key_id: "alias/receipts" },
    { ...PREVIEW, backend_branch: "production" },
    { ...PRODUCTION, backend_branch: "source-upload" },
    { ...PREVIEW, environment: "staging" },
    { ...PREVIEW, app_name: "App Name" },
    { ...PREVIEW, extra: "x" },
    Object.fromEntries(
      Object.entries(PREVIEW).filter(([k]) => k !== "kms_key_id"),
    ),
    null,
  ]) {
    assert.throws(() => validateParameters(bad), /INVALID_PARAMETERS/);
  }
});

test("rendering uses explicit named placeholders only", () => {
  const values = { a: "x", list: ["p", "q"] };
  assert.equal(
    JSON.parse(renderTemplate('{"k":"{{a}}-y","l":["{{list}}","z"]}', values))
      .k,
    "x-y",
  );
  assert.deepEqual(
    JSON.parse(renderTemplate('{"l":["{{list}}","z"]}', values)).l,
    ["p", "q", "z"],
  );
  assert.throws(
    () => renderTemplate('{"k":"{{unknown}}"}', values),
    /UNKNOWN_PLACEHOLDER/,
  );
  assert.throws(
    () => renderTemplate('{"k":"{{list}}-suffix"}', values),
    /UNKNOWN_PLACEHOLDER/,
  );
  assert.throws(
    () => renderTemplate('{"k":"{{A}}"}', values),
    /UNKNOWN_PLACEHOLDER/,
  );
  assert.throws(
    () => renderTemplate('{"k":"{{a}"}', values),
    /UNKNOWN_PLACEHOLDER/,
  );
  assert.throws(
    () => renderTemplate('{"{{a}}":"v"}', values),
    /INVALID_TEMPLATE/,
  );
  assert.throws(() => renderTemplate('{"k":1}', values), /INVALID_TEMPLATE/);
  assert.throws(
    () => renderTemplate('{"k":"a","k":"b"}', values),
    /INVALID_TEMPLATE/,
  );
});

test("committed templates and data contain placeholders only, no real identifiers", () => {
  for (const file of [
    "infra/iam/execution-role-policy.template.json",
    "infra/iam/execution-role-trust.template.json",
    "infra/iam/bedrock-profile.json",
    "infra/iam/substitution-allowlist.json",
  ]) {
    const text = read(file);
    assert.ok(!/[0-9]{12}/.test(text), file);
    assert.ok(!/arn:aws:iam::/.test(text), file);
    assert.ok(!/https?:\/\//.test(text), file);
    assert.ok(!/key\/[0-9a-f]{8}-/.test(text), file);
  }
  assert.ok(ROLE.includes("{{account}}") && TRUST.includes("{{account}}"));
});

test("the substitution allowlist is exactly the approved set", () => {
  const symbols = ALLOWLIST.substitutions.map((s) => s.symbol).sort();
  assert.deepEqual(symbols, [
    "<<ACCOUNT:BEDROCK_PROFILE_ARN>>",
    "<<ACCOUNT:BUILD_LOG_GROUP>>",
    "<<ACCOUNT:BUILD_LOG_STREAMS>>",
    "<<ACCOUNT:ID>>",
    "<<ACCOUNT:SIGNIN_SERVICE_PRINCIPAL_ARN>>",
    "<<ENV:BACKEND_BRANCH_ARN>>",
    "<<ENV:DEPLOYMENT_ARNS>>",
    "<<ENV:ENVIRONMENT_ARN>>",
    "<<ENV:KMS_KEY_ARN>>",
    "<<ENV:RUNTIME_LOG_GROUP>>",
    "<<ENV:RUNTIME_LOG_STREAMS>>",
  ]);
  // ACCOUNT symbols render identically for both environments; ENV symbols differ.
  const preview = renderEnvironment(PREVIEW, TEMPLATES).substitutions;
  const production = renderEnvironment(PRODUCTION, TEMPLATES).substitutions;
  const bySymbol = (m) => Object.fromEntries([...m].map(([v, s]) => [s, v]));
  const p = bySymbol(preview);
  const q = bySymbol(production);
  for (const s of symbols) {
    if (s.startsWith("<<ACCOUNT:")) assert.equal(p[s], q[s], s);
    else assert.notEqual(p[s], q[s], s);
  }
});

test("the Bedrock data matches the recorded EU-only destination set", () => {
  const profile = validateBedrockProfile(PROFILE);
  assert.equal(profile.profile_id, "eu.amazon.nova-2-lite-v1:0");
  assert.deepEqual(profile.destination_regions, [
    "eu-central-1",
    "eu-north-1",
    "eu-south-1",
    "eu-south-2",
    "eu-west-1",
    "eu-west-3",
  ]);
  const preflight = read("docs/evidence/preflight/bedrock-profile.md");
  for (const region of profile.destination_regions)
    assert.ok(preflight.includes(`\`${region}\``), region);
  const values = renderEnvironment(PREVIEW, TEMPLATES).values;
  assert.equal(values.bedrock_destination_model_arns.length, 6);
  for (const arn of values.bedrock_destination_model_arns) {
    assert.match(
      arn,
      /^arn:aws:bedrock:eu-[a-z]+-[0-9]::foundation-model\/amazon\.nova-2-lite-v1:0$/,
    );
  }
});
