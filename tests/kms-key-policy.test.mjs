import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  KMS_ADMIN_ACTIONS,
  KMS_PHASES,
  PREVIEW_EXECUTION_ROLE_NAME,
  ROOT_RECOVERY_SIDS,
  accountRootArn,
  rootConditionMatches,
  checkKmsKeyPolicy,
  checkKmsTransition,
  renderKmsKeyPolicy,
  symbolicKmsPolicyHash,
  validateKmsParameters,
} from "../lib/security/kms-key-policy.mjs";
import {
  APPROVED_BACKEND_BRANCH,
  checkExecutionRolePolicy,
  renderEnvironment,
} from "../lib/security/execution-role-policy.mjs";
import {
  POLICY_KINDS,
  normalizePolicy,
} from "../lib/security/policy-normalizer.mjs";
import { validateReceiptPayloadV1 } from "../lib/schema/receipt.mjs";
import { canonicalizeReceiptPayloadV1 } from "../lib/crypto/canonical-payload.mjs";

// Synthetic, runtime-generated principals only. No real account or role ARN
// appears in this file or in the templates.

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");

const TEMPLATES = Object.freeze({
  bootstrap: read("infra/iam/kms-key-policy-bootstrap.template.json"),
  final: read("infra/iam/kms-key-policy-final.template.json"),
});

/** Published, principal-independent hashes of the two phases. */
const EXPECTED_BOOTSTRAP_HASH =
  "45b1e6044a593485bd5ad03dd41bc841603d5427de575c5e1a5c5fcec0ada80d";
const EXPECTED_FINAL_HASH =
  "15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa";

const ACCOUNT = "1".repeat(12);
const OTHER_ACCOUNT = "2".repeat(12);
const role = (name, account = ACCOUNT) =>
  `arn:aws:iam::${account}:role/${name}`;
const RUNTIME = role(PREVIEW_EXECUTION_ROLE_NAME);

/** One operator role in all three operator categories (the expected setup). */
const SHARED = Object.freeze({
  account: ACCOUNT,
  region: "eu-west-1",
  key_admin_principal: role("synthetic-operator"),
  setup_reader_principal: role("synthetic-operator"),
  vector_signer_principal: role("synthetic-operator"),
  preview_execution_role_principal: RUNTIME,
});
/** Three distinct operator roles. */
const DISTINCT = Object.freeze({
  ...SHARED,
  key_admin_principal: role("synthetic-key-admin"),
  setup_reader_principal: role("synthetic-setup-reader"),
  vector_signer_principal: role("synthetic-vector-signer"),
});

const render = (phase, params = SHARED, templates = TEMPLATES) =>
  renderKmsKeyPolicy(params, templates, phase).text;
const check = (text, phase, params = SHARED) =>
  checkKmsKeyPolicy(text, params, phase);
/** Edit a rendered policy structurally and return its text. */
const edit = (phase, fn, params = SHARED) => {
  const doc = JSON.parse(render(phase, params));
  fn(doc);
  return JSON.stringify(doc);
};
const sid = (doc, name) => doc.Statement.find((s) => s.Sid === name);

test("valid bootstrap and final policies pass, for shared and distinct operator roles", () => {
  for (const params of [SHARED, DISTINCT]) {
    for (const phase of KMS_PHASES) {
      assert.deepEqual(
        check(render(phase, params), phase, params),
        [],
        `${phase}`,
      );
    }
  }
});

test("published hashes are stable, principal-independent and differ between phases", async () => {
  const bootstrap = await symbolicKmsPolicyHash(TEMPLATES, "bootstrap");
  const final = await symbolicKmsPolicyHash(TEMPLATES, "final");
  assert.equal(bootstrap.hash, EXPECTED_BOOTSTRAP_HASH);
  assert.equal(final.hash, EXPECTED_FINAL_HASH);
  assert.notEqual(bootstrap.hash, final.hash);
  assert.ok(
    !/[0-9]{12}|arn:aws:iam/.test(bootstrap.canonical + final.canonical),
  );
});

test("the final policy is the bootstrap policy minus exactly the temporary signer", () => {
  for (const params of [SHARED, DISTINCT]) {
    const result = checkKmsTransition(
      render("bootstrap", params),
      render("final", params),
    );
    assert.deepEqual(result, {
      ok: true,
      violations: [],
      removed: ["TemporaryVectorSigner"],
    });
  }
  // The committed templates themselves differ only by that statement.
  const b = JSON.parse(TEMPLATES.bootstrap);
  const f = JSON.parse(TEMPLATES.final);
  assert.deepEqual(
    b.Statement.filter((s) => s.Sid !== "TemporaryVectorSigner"),
    f.Statement,
  );
  // Any other change in the final policy fails the transition.
  const changed = edit("final", (d) =>
    sid(d, "SetupPublicKeyRead").Action.push("kms:ListGrants"),
  );
  assert.equal(checkKmsTransition(render("bootstrap"), changed).ok, false);
  const kept = render("bootstrap");
  assert.equal(checkKmsTransition(render("bootstrap"), kept).ok, false);
  const twoRemoved = edit(
    "final",
    (d) =>
      (d.Statement = d.Statement.filter((s) => s.Sid !== "SetupPublicKeyRead")),
  );
  assert.equal(checkKmsTransition(render("bootstrap"), twoRemoved).ok, false);
});

test("a shared operator role in admin, setup and vector categories loses Sign in the final policy", () => {
  const doc = JSON.parse(render("final", SHARED));
  const signers = doc.Statement.filter((s) =>
    [].concat(s.Action).includes("kms:Sign"),
  );
  assert.deepEqual(
    signers.map((s) => s.Principal.AWS),
    [RUNTIME],
  );
  const operatorActions = doc.Statement.filter(
    (s) => s.Principal.AWS === SHARED.key_admin_principal,
  ).flatMap((s) => [].concat(s.Action));
  assert.ok(!operatorActions.includes("kms:Sign"));
  assert.ok(operatorActions.includes("kms:GetPublicKey"));
  assert.ok(operatorActions.includes("kms:PutKeyPolicy"));
  // In bootstrap the same role can Sign, through the temporary statement only.
  const boot = JSON.parse(render("bootstrap", SHARED));
  assert.deepEqual(
    boot.Statement.filter((s) => [].concat(s.Action).includes("kms:Sign"))
      .map((s) => s.Sid)
      .sort(),
    ["PreviewRuntimeSigner", "TemporaryVectorSigner"],
  );
});

test("leaving the temporary signer in the final policy fails", () => {
  const leaked = render("bootstrap");
  assert.ok(check(leaked, "final").includes("TEMPORARY_SIGNER_IN_FINAL"));
  const missing = render("final");
  assert.ok(check(missing, "bootstrap").includes("TEMPORARY_SIGNER_MISSING"));
});

test("parameters follow the strict contract", () => {
  assert.equal(validateKmsParameters(SHARED).account, ACCOUNT);
  const bad = [
    { ...SHARED, account: OTHER_ACCOUNT },
    {
      ...SHARED,
      key_admin_principal: role("synthetic-operator", OTHER_ACCOUNT),
    },
    {
      ...SHARED,
      setup_reader_principal: `arn:aws:sts::${ACCOUNT}:assumed-role/synthetic-operator/session`,
    },
    {
      ...SHARED,
      vector_signer_principal: `arn:aws:iam::${ACCOUNT}:user/someone`,
    },
    { ...SHARED, key_admin_principal: `arn:aws:iam::${ACCOUNT}:root` },
    { ...SHARED, key_admin_principal: "*" },
    {
      ...SHARED,
      preview_execution_role_principal: role(
        "sovereignty-receipt-production-execution",
      ),
    },
    { ...SHARED, preview_execution_role_principal: role("some-other-role") },
    {
      ...SHARED,
      preview_execution_role_principal: role(
        `path/${PREVIEW_EXECUTION_ROLE_NAME}`,
      ),
    },
    { ...SHARED, key_admin_principal: RUNTIME },
    { ...SHARED, vector_signer_principal: RUNTIME },
    { ...SHARED, setup_reader_principal: role("production-operator") },
    { ...SHARED, region: "eu-central-1" },
    { ...SHARED, extra: "x" },
    Object.fromEntries(
      Object.entries(SHARED).filter(([k]) => k !== "setup_reader_principal"),
    ),
    null,
  ];
  for (const params of bad) {
    assert.throws(
      () => validateKmsParameters(params),
      /INVALID_KMS_PARAMETERS/,
      JSON.stringify(params),
    );
  }
});

test("wrong account, STS session, wildcard, root delegation and production principals are rejected", () => {
  const cases = [
    [
      "wrong account",
      (d) =>
        (sid(d, "SetupPublicKeyRead").Principal.AWS = role(
          "synthetic-operator",
          OTHER_ACCOUNT,
        )),
      "ACCOUNT_MISMATCH",
    ],
    [
      "STS session",
      (d) =>
        (sid(d, "SetupPublicKeyRead").Principal.AWS =
          `arn:aws:sts::${ACCOUNT}:assumed-role/synthetic-operator/s`),
      "STS_SESSION_PRINCIPAL",
    ],
    [
      "IAM user",
      (d) =>
        (sid(d, "SetupPublicKeyRead").Principal.AWS =
          `arn:aws:iam::${ACCOUNT}:user/someone`),
      "IAM_USER_PRINCIPAL",
    ],
    [
      "wildcard principal",
      (d) => (sid(d, "PreviewRuntimeSigner").Principal = "*"),
      "WILDCARD_PRINCIPAL",
    ],
    [
      "wildcard AWS principal",
      (d) => (sid(d, "PreviewRuntimeSigner").Principal = { AWS: "*" }),
      "WILDCARD_PRINCIPAL",
    ],
    [
      "service principal",
      (d) =>
        (sid(d, "PreviewRuntimeSigner").Principal = {
          Service: "amplifygen3.amazonaws.com",
        }),
      "NON_IAM_PRINCIPAL",
    ],
    [
      "production role",
      (d) =>
        (sid(d, "PreviewRuntimeSigner").Principal.AWS = role(
          "sovereignty-receipt-production-execution",
        )),
      "PRODUCTION_PRINCIPAL",
    ],
    [
      "account-root delegation",
      (d) =>
        d.Statement.push({
          Sid: "EnableIamPolicies",
          Effect: "Allow",
          Principal: { AWS: `arn:aws:iam::${ACCOUNT}:root` },
          Action: "kms:DescribeKey",
          Resource: "*",
        }),
      "ACCOUNT_ROOT_DELEGATION",
    ],
    [
      "bare account delegation",
      (d) =>
        d.Statement.push({
          Sid: "EnableIamPolicies",
          Effect: "Allow",
          Principal: { AWS: ACCOUNT },
          Action: "kms:DescribeKey",
          Resource: "*",
        }),
      "ACCOUNT_ROOT_DELEGATION",
    ],
  ];
  for (const phase of KMS_PHASES) {
    for (const [name, fn, code] of cases) {
      const result = check(edit(phase, fn), phase);
      assert.ok(result.includes(code), `${phase} ${name}: ${result}`);
      assert.ok(result.includes("STATEMENT_SET_MISMATCH"), `${phase} ${name}`);
    }
  }
});

test("administrator and setup statements cannot use the key; the runtime role can only Sign", () => {
  const cases = [
    [
      "admin with Sign",
      (d) => sid(d, "KeyAdministration").Action.push("kms:Sign"),
      "ADMIN_HAS_KEY_USE",
    ],
    [
      "admin with kms:*",
      (d) => (sid(d, "KeyAdministration").Action = ["kms:*"]),
      "KMS_WILDCARD_ACTION",
    ],
    [
      "admin with GetPublicKey",
      (d) => sid(d, "KeyAdministration").Action.push("kms:GetPublicKey"),
      "ADMIN_HAS_KEY_USE",
    ],
    [
      "admin with ScheduleKeyDeletion",
      (d) => sid(d, "KeyAdministration").Action.push("kms:ScheduleKeyDeletion"),
      "STATEMENT_SET_MISMATCH",
    ],
    [
      "admin with CreateGrant",
      (d) => sid(d, "KeyAdministration").Action.push("kms:CreateGrant"),
      "PROHIBITED_GRANT",
    ],
    [
      "setup with Sign",
      (d) => sid(d, "SetupPublicKeyRead").Action.push("kms:Sign"),
      "SETUP_HAS_CRYPTO",
    ],
    [
      "setup with Verify",
      (d) => sid(d, "SetupPublicKeyRead").Action.push("kms:Verify"),
      "SETUP_HAS_CRYPTO",
    ],
    [
      "setup with PutKeyPolicy",
      (d) => sid(d, "SetupPublicKeyRead").Action.push("kms:PutKeyPolicy"),
      "STATEMENT_SET_MISMATCH",
    ],
    [
      "runtime with GetPublicKey",
      (d) =>
        (sid(d, "PreviewRuntimeSigner").Action = [
          "kms:Sign",
          "kms:GetPublicKey",
        ]),
      "RUNTIME_EXTRA_ACTION",
    ],
    [
      "runtime with Decrypt",
      (d) =>
        (sid(d, "PreviewRuntimeSigner").Action = ["kms:Sign", "kms:Decrypt"]),
      "RUNTIME_EXTRA_ACTION",
    ],
    [
      "runtime with CreateGrant",
      (d) =>
        (sid(d, "PreviewRuntimeSigner").Action = [
          "kms:Sign",
          "kms:CreateGrant",
        ]),
      "PROHIBITED_GRANT",
    ],
    [
      "kms:* for runtime",
      (d) => (sid(d, "PreviewRuntimeSigner").Action = "kms:*"),
      "KMS_WILDCARD_ACTION",
    ],
    [
      "non-KMS action",
      (d) => sid(d, "KeyAdministration").Action.push("iam:PassRole"),
      "NON_KMS_ACTION",
    ],
    [
      "Sign for another statement",
      (d) =>
        (sid(d, "KeyPolicyUpdateWithLockoutSafetyCheck").Action = [
          "kms:PutKeyPolicy",
          "kms:Sign",
        ]),
      "UNEXPECTED_SIGNER",
    ],
  ];
  for (const phase of KMS_PHASES) {
    for (const [name, fn, code] of cases) {
      const result = check(edit(phase, fn), phase);
      assert.ok(result.includes(code), `${phase} ${name}: ${result}`);
      assert.ok(result.includes("STATEMENT_SET_MISMATCH"), `${phase} ${name}`);
    }
  }
});

test("each runtime Sign condition is required", () => {
  for (const key of [
    "kms:SigningAlgorithm",
    "kms:MessageType",
    "kms:KeySpec",
    "kms:KeyUsage",
  ]) {
    for (const phase of KMS_PHASES) {
      const result = check(
        edit(
          phase,
          (d) =>
            delete sid(d, "PreviewRuntimeSigner").Condition.StringEquals[key],
        ),
        phase,
      );
      assert.ok(
        result.includes("RUNTIME_SIGN_CONDITION_MISMATCH"),
        `${phase} ${key}`,
      );
    }
  }
  const noCondition = check(
    edit("final", (d) => delete sid(d, "PreviewRuntimeSigner").Condition),
    "final",
  );
  assert.ok(noCondition.includes("RUNTIME_SIGN_CONDITION_MISMATCH"));
  const digest = check(
    edit(
      "final",
      (d) =>
        (sid(d, "PreviewRuntimeSigner").Condition.StringEquals[
          "kms:MessageType"
        ] = "DIGEST"),
    ),
    "final",
  );
  assert.ok(digest.includes("RUNTIME_SIGN_CONDITION_MISMATCH"));
  const vector = check(
    edit("bootstrap", (d) => delete sid(d, "TemporaryVectorSigner").Condition),
    "bootstrap",
  );
  assert.ok(vector.includes("STATEMENT_SET_MISMATCH"));
  const lockout = check(
    edit(
      "final",
      (d) => delete sid(d, "KeyPolicyUpdateWithLockoutSafetyCheck").Condition,
    ),
    "final",
  );
  assert.ok(lockout.includes("STATEMENT_SET_MISMATCH"));
});

test("an extra statement, a changed Effect, Not* elements and a non-key resource fail", () => {
  for (const phase of KMS_PHASES) {
    const extra = check(
      edit(phase, (d) =>
        d.Statement.push({
          Sid: "Extra",
          Effect: "Allow",
          Principal: { AWS: SHARED.setup_reader_principal },
          Action: "kms:ListResourceTags",
          Resource: "*",
        }),
      ),
      phase,
    );
    assert.ok(extra.includes("STATEMENT_SET_MISMATCH"), phase);
    const deny = check(
      edit(phase, (d) => (sid(d, "SetupPublicKeyRead").Effect = "Deny")),
      phase,
    );
    assert.ok(deny.includes("UNEXPECTED_EFFECT"), phase);
    const notPrincipal = check(
      edit(phase, (d) => {
        const s = sid(d, "SetupPublicKeyRead");
        s.NotPrincipal = s.Principal;
        delete s.Principal;
      }),
      phase,
    );
    assert.ok(notPrincipal.includes("NOT_PRINCIPAL"), phase);
    const notAction = check(
      edit(phase, (d) => {
        const s = sid(d, "SetupPublicKeyRead");
        s.NotAction = s.Action;
        delete s.Action;
      }),
      phase,
    );
    assert.ok(notAction.includes("NOT_ACTION"), phase);
    const resource = check(
      edit(
        phase,
        (d) =>
          (sid(d, "SetupPublicKeyRead").Resource =
            `arn:aws:kms:eu-west-1:${ACCOUNT}:key/*`),
      ),
      phase,
    );
    assert.ok(resource.includes("RESOURCE_NOT_THIS_KEY"), phase);
  }
});

test("malformed or duplicate-key JSON fails and reordered input normalizes identically", () => {
  const text = render("final");
  assert.deepEqual(check(text + "x", "final"), ["NORMALIZE_MALFORMED_JSON"]);
  const dup = text.replace(
    '"Sid": "SetupPublicKeyRead",',
    '"Sid": "SetupPublicKeyRead", "Sid": "Other",',
  );
  assert.notEqual(dup, text);
  assert.deepEqual(check(dup, "final"), ["NORMALIZE_MALFORMED_JSON"]);
  const doc = JSON.parse(text);
  doc.Statement.reverse();
  for (const s of doc.Statement)
    if (Array.isArray(s.Action)) s.Action.reverse();
  const reordered = JSON.stringify(doc);
  assert.deepEqual(check(reordered, "final"), []);
  const a = normalizePolicy(text, { kind: POLICY_KINDS.RESOURCE });
  const b = normalizePolicy(reordered, { kind: POLICY_KINDS.RESOURCE });
  assert.equal(a.canonical, b.canonical);
});

test("key policies have the resource-policy structure Access Analyzer expects", () => {
  for (const phase of KMS_PHASES) {
    const doc = JSON.parse(render(phase));
    assert.deepEqual(Object.keys(doc).sort(), ["Statement", "Version"]);
    assert.equal(doc.Version, "2012-10-17");
    for (const s of doc.Statement) {
      for (const key of ["Sid", "Effect", "Principal", "Action", "Resource"])
        assert.ok(key in s, `${phase} ${s.Sid} ${key}`);
      assert.match(s.Sid, /^[A-Za-z0-9]+$/);
      assert.equal(s.Resource, "*");
    }
    // KMS key policies allow only printable Basic Latin / Latin-1 text, up to 32 KiB.
    const text = render(phase);
    assert.ok(/^[\t\n\r\u0020-\u00ff]+$/.test(text));
    assert.ok(Buffer.byteLength(text) < 32768);
    // Identity-policy kinds refuse a principal; the resource kind requires one.
    assert.equal(
      normalizePolicy(text, { kind: POLICY_KINDS.IDENTITY }).ok,
      false,
    );
    assert.equal(
      normalizePolicy(text, { kind: POLICY_KINDS.RESOURCE }).ok,
      true,
    );
  }
});

test("Resource '*' is accepted only in key policies; the execution role still rejects it", () => {
  for (const phase of KMS_PHASES) {
    assert.deepEqual(check(render(phase), phase), []);
  }
  const roleTemplates = {
    role: read("infra/iam/execution-role-policy.template.json"),
    trust: read("infra/iam/execution-role-trust.template.json"),
    profile: JSON.parse(read("infra/iam/bedrock-profile.json")),
    allowlist: JSON.parse(read("infra/iam/substitution-allowlist.json")),
  };
  const doc = JSON.parse(roleTemplates.role);
  doc.Statement.find((s) => s.Sid === "KmsSignEnvironmentKey").Resource = "*";
  const rendered = renderEnvironment(
    {
      account: ACCOUNT,
      region: "eu-west-1",
      app_name: "sovereignty-receipt",
      environment: "preview",
      backend_branch: APPROVED_BACKEND_BRANCH.preview,
      kms_key_id: "33333333-3333-4333-8333-333333333333",
    },
    { ...roleTemplates, role: JSON.stringify(doc) },
  );
  const violations = checkExecutionRolePolicy(rendered);
  assert.ok(violations.includes("ALLOW_RESOURCE_STAR"));
});

test("administrator actions are exactly the reviewed management set", () => {
  assert.deepEqual([...KMS_ADMIN_ACTIONS].sort(), [
    "kms:CancelKeyDeletion",
    "kms:DescribeKey",
    "kms:DisableKey",
    "kms:EnableKey",
    "kms:GetKeyPolicy",
    "kms:ListGrants",
    "kms:ListResourceTags",
    "kms:TagResource",
    "kms:UntagResource",
  ]);
  // Every action the administrator principal holds, across its statements.
  const admin = JSON.parse(TEMPLATES.bootstrap)
    .Statement.filter((st) => st.Principal.AWS === "{{key_admin_principal}}")
    .flatMap((st) => [].concat(st.Action));
  assert.deepEqual(
    admin.sort(),
    [...KMS_ADMIN_ACTIONS, "kms:PutKeyPolicy"].sort(),
  );
  for (const absent of [
    "kms:ScheduleKeyDeletion",
    "kms:CreateGrant",
    "kms:CreateAlias",
    "kms:Sign",
    "kms:*",
  ]) {
    assert.ok(!admin.includes(absent), absent);
  }
  // Neither template grants deletion, grants, aliases or a wildcard to anyone.
  for (const absent of [
    "kms:ScheduleKeyDeletion",
    "kms:CreateGrant",
    "kms:CreateAlias",
    "kms:*",
  ]) {
    assert.ok(
      !TEMPLATES.bootstrap.includes(`"${absent}"`) &&
        !TEMPLATES.final.includes(`"${absent}"`),
      absent,
    );
  }
});

test("committed KMS templates contain placeholders only", () => {
  for (const text of Object.values(TEMPLATES)) {
    assert.ok(!/[0-9]{12}/.test(text));
    assert.ok(!/arn:aws:/.test(text));
    for (const name of [
      "key_admin_principal",
      "setup_reader_principal",
      "preview_execution_role_principal",
    ]) {
      assert.ok(text.includes(`{{${name}}}`), name);
    }
  }
  assert.ok(TEMPLATES.bootstrap.includes("{{vector_signer_principal}}"));
  assert.ok(!TEMPLATES.final.includes("{{vector_signer_principal}}"));
});

test("the fixed KMS vector payload is valid, non-production and content-free", () => {
  const text = read(
    "tests/vectors/kms/preview-kms-vector-payload.template.json",
  );
  assert.ok(
    !/@|[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}|owner|prompt|answer|arn:aws/i.test(
      text,
    ),
  );
  const payload = JSON.parse(text);
  assert.equal(payload.signing.key_id, "{{kms_spki_fingerprint}}");
  for (const field of ["profile_id", "model_id", "provider_request_id"]) {
    assert.match(
      payload.inference[field],
      /synthetic-kms-vector-not-production/,
    );
  }
  assert.ok(!payload.inference.profile_id.includes("nova"));
  // Task 6.2 fills key_id with the real SPKI fingerprint before signing.
  payload.signing.key_id = "A".repeat(43);
  assert.equal(validateReceiptPayloadV1(payload).ok, true);
  const canonical = canonicalizeReceiptPayloadV1(payload);
  assert.equal(canonical.ok, true);
  assert.ok(canonical.value.bytes.length <= 4096);
});

// ---------------------------------------------------------------------------
// Root recovery (Product Owner decision): an exact account-root principal
// restricted by ArnEquals aws:PrincipalArn to the same root ARN.
// ---------------------------------------------------------------------------

const ROOT = `arn:aws:iam::${ACCOUNT}:root`;
const ROOT_ADMIN_ACTIONS = [...KMS_ADMIN_ACTIONS].sort();

test("root recovery is accepted exactly and the root ARN is derived from the account", () => {
  assert.equal(accountRootArn(ACCOUNT), ROOT);
  assert.throws(() => accountRootArn("123"), /INVALID_KMS_PARAMETERS/);
  assert.throws(() => accountRootArn(undefined), /INVALID_KMS_PARAMETERS/);
  for (const phase of KMS_PHASES) {
    const doc = JSON.parse(render(phase));
    const admin = sid(doc, "RootRecoveryAdministration");
    const update = sid(doc, "RootRecoveryPolicyUpdate");
    assert.deepEqual(admin.Principal, { AWS: ROOT });
    assert.deepEqual(admin.Condition, {
      ArnEquals: { "aws:PrincipalArn": ROOT },
    });
    assert.deepEqual([...admin.Action].sort(), ROOT_ADMIN_ACTIONS);
    assert.equal(admin.Resource, "*");
    assert.deepEqual(update.Principal, { AWS: ROOT });
    assert.equal(update.Action, "kms:PutKeyPolicy");
    assert.deepEqual(update.Condition, {
      ArnEquals: { "aws:PrincipalArn": ROOT },
      BoolIfExists: { "kms:BypassPolicyLockoutSafetyCheck": "false" },
    });
    assert.deepEqual(check(render(phase), phase), []);
  }
  // There is no caller-controlled root parameter.
  assert.throws(
    () => validateKmsParameters({ ...SHARED, account_root_principal: ROOT }),
    /INVALID_KMS_PARAMETERS/,
  );
  for (const text of Object.values(TEMPLATES)) {
    assert.ok(text.includes("{{account_root_principal}}"));
    assert.ok(!/:root/.test(text));
  }
});

test("only the root user's own requests match the root-only condition (documented semantics)", () => {
  const n = (text) =>
    normalizePolicy(text, { kind: POLICY_KINDS.RESOURCE }).value;
  for (const phase of KMS_PHASES) {
    const statements = n(render(phase)).Statement.filter((s) =>
      ROOT_RECOVERY_SIDS.includes(s.Sid),
    );
    assert.equal(statements.length, 2);
    for (const s of statements) {
      assert.equal(rootConditionMatches(s, ROOT), true);
      // aws:PrincipalArn of a role session is the role ARN, never the root ARN.
      for (const other of [
        SHARED.key_admin_principal,
        RUNTIME,
        role("any-other-role"),
        `arn:aws:iam::${ACCOUNT}:user/someone`,
        `arn:aws:iam::${OTHER_ACCOUNT}:root`,
      ]) {
        assert.equal(rootConditionMatches(s, other), false, other);
      }
    }
  }
  // The model refuses anything but one exact ArnEquals value.
  assert.equal(
    rootConditionMatches(
      { Condition: { ArnLike: { "aws:PrincipalArn": [ROOT] } } },
      ROOT,
    ),
    false,
  );
  assert.equal(
    rootConditionMatches(
      {
        Condition: {
          ArnEquals: { "aws:PrincipalArn": ["arn:aws:iam::*:root"] },
        },
      },
      ROOT,
    ),
    false,
  );
  assert.equal(rootConditionMatches({}, ROOT), false);
});

test("broad or malformed root delegation is rejected", () => {
  const cases = [
    [
      "no condition",
      (d) => delete sid(d, "RootRecoveryAdministration").Condition,
      ["ACCOUNT_ROOT_DELEGATION", "ROOT_CONDITION_MISMATCH"],
    ],
    [
      "another PrincipalArn",
      (d) =>
        (sid(d, "RootRecoveryAdministration").Condition.ArnEquals[
          "aws:PrincipalArn"
        ] = SHARED.key_admin_principal),
      ["ACCOUNT_ROOT_DELEGATION", "ROOT_CONDITION_MISMATCH"],
    ],
    [
      "wildcard PrincipalArn",
      (d) =>
        (sid(d, "RootRecoveryAdministration").Condition.ArnEquals[
          "aws:PrincipalArn"
        ] = "arn:aws:iam::*:root"),
      ["ACCOUNT_ROOT_DELEGATION", "ROOT_CONDITION_MISMATCH"],
    ],
    [
      "ArnLike wildcard",
      (d) =>
        (sid(d, "RootRecoveryPolicyUpdate").Condition = {
          ArnLike: { "aws:PrincipalArn": `arn:aws:iam::${ACCOUNT}:*` },
          BoolIfExists: { "kms:BypassPolicyLockoutSafetyCheck": "false" },
        }),
      ["ACCOUNT_ROOT_DELEGATION", "ROOT_CONDITION_MISMATCH"],
    ],
    [
      "ArnLike exact",
      (d) =>
        (sid(d, "RootRecoveryAdministration").Condition = {
          ArnLike: { "aws:PrincipalArn": ROOT },
        }),
      ["ROOT_CONDITION_MISMATCH"],
    ],
    [
      "IfExists",
      (d) =>
        (sid(d, "RootRecoveryAdministration").Condition = {
          ArnEqualsIfExists: { "aws:PrincipalArn": ROOT },
        }),
      ["ROOT_CONDITION_MISMATCH"],
    ],
    [
      "lockout refusal removed",
      (d) => delete sid(d, "RootRecoveryPolicyUpdate").Condition.BoolIfExists,
      ["ROOT_CONDITION_MISMATCH"],
    ],
    [
      "root Sign",
      (d) => sid(d, "RootRecoveryAdministration").Action.push("kms:Sign"),
      ["ROOT_HAS_KEY_USE", "UNEXPECTED_SIGNER"],
    ],
    [
      "root GetPublicKey",
      (d) =>
        sid(d, "RootRecoveryAdministration").Action.push("kms:GetPublicKey"),
      ["ROOT_HAS_KEY_USE"],
    ],
    [
      "root Decrypt",
      (d) => sid(d, "RootRecoveryAdministration").Action.push("kms:Decrypt"),
      ["ROOT_HAS_KEY_USE"],
    ],
    [
      "root CreateGrant",
      (d) =>
        sid(d, "RootRecoveryAdministration").Action.push("kms:CreateGrant"),
      ["ROOT_PROHIBITED_ACTION", "PROHIBITED_GRANT"],
    ],
    [
      "root ScheduleKeyDeletion",
      (d) =>
        sid(d, "RootRecoveryAdministration").Action.push(
          "kms:ScheduleKeyDeletion",
        ),
      ["ROOT_PROHIBITED_ACTION"],
    ],
    [
      "root CreateAlias",
      (d) =>
        sid(d, "RootRecoveryAdministration").Action.push("kms:CreateAlias"),
      ["ROOT_PROHIBITED_ACTION"],
    ],
    [
      "root kms:*",
      (d) => (sid(d, "RootRecoveryAdministration").Action = "kms:*"),
      ["ROOT_PROHIBITED_ACTION", "KMS_WILDCARD_ACTION", "UNEXPECTED_SIGNER"],
    ],
    [
      "root extra action on policy update",
      (d) =>
        (sid(d, "RootRecoveryPolicyUpdate").Action = [
          "kms:PutKeyPolicy",
          "kms:DescribeKey",
        ]),
      [],
    ],
    [
      "another account's root",
      (d) => {
        const other = `arn:aws:iam::${OTHER_ACCOUNT}:root`;
        sid(d, "RootRecoveryAdministration").Principal.AWS = other;
        sid(d, "RootRecoveryAdministration").Condition.ArnEquals[
          "aws:PrincipalArn"
        ] = other;
      },
      [
        "ACCOUNT_MISMATCH",
        "ACCOUNT_ROOT_DELEGATION",
        "ROOT_CONDITION_MISMATCH",
        "UNAPPROVED_PRINCIPAL",
      ],
    ],
    [
      "IAM user as recovery principal",
      (d) =>
        (sid(d, "RootRecoveryAdministration").Principal.AWS =
          `arn:aws:iam::${ACCOUNT}:user/recovery`),
      ["IAM_USER_PRINCIPAL", "ROOT_CONDITION_MISMATCH", "UNAPPROVED_PRINCIPAL"],
    ],
    [
      "production principal",
      (d) =>
        (sid(d, "RootRecoveryAdministration").Principal.AWS = role(
          "production-recovery",
        )),
      ["PRODUCTION_PRINCIPAL", "ROOT_CONDITION_MISMATCH"],
    ],
    [
      "wildcard principal",
      (d) => (sid(d, "RootRecoveryAdministration").Principal = "*"),
      ["WILDCARD_PRINCIPAL", "ROOT_CONDITION_MISMATCH"],
    ],
    [
      "general account delegation",
      (d) =>
        d.Statement.push({
          Sid: "EnableIamPolicies",
          Effect: "Allow",
          Principal: { AWS: ROOT },
          Action: ["kms:DescribeKey", "kms:GetKeyPolicy"],
          Resource: "*",
        }),
      ["ACCOUNT_ROOT_DELEGATION"],
    ],
    [
      "root statement under an unreviewed Sid",
      (d) =>
        d.Statement.push({
          ...structuredClone(sid(d, "RootRecoveryAdministration")),
          Sid: "RootRecoveryExtra",
        }),
      ["ACCOUNT_ROOT_DELEGATION"],
    ],
  ];
  for (const phase of KMS_PHASES) {
    for (const [name, fn, codes] of cases) {
      const result = check(edit(phase, fn), phase);
      for (const code of [...codes, "STATEMENT_SET_MISMATCH"]) {
        assert.ok(
          result.includes(code),
          `${phase} ${name}: missing ${code} in ${result}`,
        );
      }
    }
  }
});

test("root recovery must be present and identical in both phases", () => {
  for (const name of ROOT_RECOVERY_SIDS) {
    for (const phase of KMS_PHASES) {
      const result = check(
        edit(
          phase,
          (d) => (d.Statement = d.Statement.filter((s) => s.Sid !== name)),
        ),
        phase,
      );
      assert.ok(result.includes("ROOT_RECOVERY_MISSING"), `${phase} ${name}`);
    }
  }
  const pick = (phase) =>
    JSON.parse(render(phase)).Statement.filter((s) =>
      ROOT_RECOVERY_SIDS.includes(s.Sid),
    );
  assert.deepEqual(pick("bootstrap"), pick("final"));
  // Root recovery removed or changed during the transition fails it.
  const removed = edit(
    "final",
    (d) =>
      (d.Statement = d.Statement.filter(
        (s) => s.Sid !== "RootRecoveryPolicyUpdate",
      )),
  );
  assert.equal(checkKmsTransition(render("bootstrap"), removed).ok, false);
  const changed = edit(
    "final",
    (d) =>
      (sid(d, "RootRecoveryAdministration").Action = sid(
        d,
        "RootRecoveryAdministration",
      ).Action.filter((a) => a !== "kms:DisableKey")),
  );
  const t = checkKmsTransition(render("bootstrap"), changed);
  assert.equal(t.ok, false);
  assert.ok(t.violations.includes("FINAL_ADDS_OR_CHANGES_STATEMENT"));
  // The valid transition still removes only TemporaryVectorSigner.
  assert.deepEqual(
    checkKmsTransition(render("bootstrap"), render("final")).removed,
    ["TemporaryVectorSigner"],
  );
});

test("named administrator and runtime permissions are unchanged by root recovery", () => {
  for (const phase of KMS_PHASES) {
    const doc = JSON.parse(render(phase, DISTINCT));
    assert.deepEqual(sid(doc, "KeyAdministration").Principal, {
      AWS: DISTINCT.key_admin_principal,
    });
    assert.deepEqual(
      [...sid(doc, "KeyAdministration").Action].sort(),
      ROOT_ADMIN_ACTIONS,
    );
    assert.equal(sid(doc, "KeyAdministration").Condition, undefined);
    assert.equal(
      sid(doc, "KeyPolicyUpdateWithLockoutSafetyCheck").Action,
      "kms:PutKeyPolicy",
    );
    assert.deepEqual(sid(doc, "PreviewRuntimeSigner").Principal, {
      AWS: RUNTIME,
    });
    assert.equal(sid(doc, "PreviewRuntimeSigner").Action, "kms:Sign");
    assert.deepEqual([...sid(doc, "SetupPublicKeyRead").Action].sort(), [
      "kms:DescribeKey",
      "kms:GetPublicKey",
    ]);
    // Root never signs; only the runtime role (and, in bootstrap, the vector signer) can.
    const signers = doc.Statement.filter((s) =>
      [].concat(s.Action).includes("kms:Sign"),
    )
      .map((s) => s.Sid)
      .sort();
    assert.deepEqual(
      signers,
      phase === "bootstrap"
        ? ["PreviewRuntimeSigner", "TemporaryVectorSigner"]
        : ["PreviewRuntimeSigner"],
    );
    assert.equal(doc.Statement.length, phase === "bootstrap" ? 7 : 6);
  }
});

test("the transition ignores object key order (KMS read-back reorders condition keys)", () => {
  // Reverse the key order of every object in the bootstrap read-back.
  const reorder = (v) =>
    Array.isArray(v)
      ? v.map(reorder)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .reverse()
              .map(([k, x]) => [k, reorder(x)]),
          )
        : v;
  const readBack = JSON.stringify(reorder(JSON.parse(render("bootstrap"))));
  assert.notEqual(readBack, JSON.stringify(JSON.parse(render("bootstrap"))));
  assert.deepEqual(checkKmsTransition(readBack, render("final")), {
    ok: true,
    violations: [],
    removed: ["TemporaryVectorSigner"],
  });
  assert.deepEqual(check(readBack, "bootstrap"), []);
  // A real change is still caught after reordering.
  const changed = edit(
    "final",
    (d) =>
      (sid(d, "RootRecoveryPolicyUpdate").Condition.BoolIfExists[
        "kms:BypassPolicyLockoutSafetyCheck"
      ] = "true"),
  );
  assert.equal(checkKmsTransition(readBack, changed).ok, false);
});
