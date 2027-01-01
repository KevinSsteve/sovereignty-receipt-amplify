// Task 14.2 (P-1): the production KMS key policy. Synthetic principals only;
// no real account or role ARN. Pure: no AWS call, no network.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  PREVIEW_EXECUTION_ROLE_NAME,
  PRODUCTION_EXECUTION_ROLE_NAME,
  accountRootArn,
  checkKmsKeyPolicy,
  checkProductionKmsKeyPolicy,
  compareProductionToPreviewFinal,
  renderKmsKeyPolicy,
  renderProductionKmsKeyPolicy,
  symbolicKmsPolicyHash,
  symbolicProductionKmsPolicyHash,
  validateProductionKmsParameters,
} from "../lib/security/kms-key-policy.mjs";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const sha256 = (path) =>
  createHash("sha256")
    .update(readFileSync(join(root, path)))
    .digest("hex");

const PRODUCTION_TEMPLATE = read(
  "infra/iam/kms-key-policy-production.template.json",
);
const PREVIEW = Object.freeze({
  bootstrap: read("infra/iam/kms-key-policy-bootstrap.template.json"),
  final: read("infra/iam/kms-key-policy-final.template.json"),
});

/** The published, principal-independent hash of the production policy. */
const EXPECTED_PRODUCTION_HASH =
  "91112718a7a7326bc32bb9c39472caa962f5311acfc3c0088b326140cbd90af6";
/** The preview hashes and template bytes must not move. */
const PREVIEW_BOOTSTRAP_HASH =
  "45b1e6044a593485bd5ad03dd41bc841603d5427de575c5e1a5c5fcec0ada80d";
const PREVIEW_FINAL_HASH =
  "15946394a1f53fa63130751211f453d9c15476bcdbade5a8f89dc6aa13c672fa";
const PREVIEW_TEMPLATE_SHA256 = Object.freeze({
  "infra/iam/kms-key-policy-bootstrap.template.json":
    "6a6860df639de1bf7917cc7743ba768a342802736b71ab6fd20a5ed1835dd2ec",
  "infra/iam/kms-key-policy-final.template.json":
    "13fccadb9b42e0914d7e7351208f68e2b7ca0dfe0d6cd1c34f52730148668459",
});

const ACCOUNT = "3".repeat(12);
const OTHER_ACCOUNT = "4".repeat(12);
const role = (name, account = ACCOUNT) =>
  `arn:aws:iam::${account}:role/${name}`;
const RUNTIME = role(PRODUCTION_EXECUTION_ROLE_NAME);
const PARAMS = Object.freeze({
  account: ACCOUNT,
  region: "eu-west-1",
  key_admin_principal: role("synthetic-key-admin"),
  setup_reader_principal: role("synthetic-setup-reader"),
  production_execution_role_principal: RUNTIME,
});
const SHARED = Object.freeze({
  ...PARAMS,
  key_admin_principal: role("synthetic-operator"),
  setup_reader_principal: role("synthetic-operator"),
});

const render = (params = PARAMS, template = PRODUCTION_TEMPLATE) =>
  renderProductionKmsKeyPolicy(params, template).text;
const check = (text, params = PARAMS) =>
  checkProductionKmsKeyPolicy(text, params);
const edit = (fn, params = PARAMS) => {
  const doc = JSON.parse(render(params));
  fn(doc);
  return JSON.stringify(doc);
};
const sid = (doc, name) => doc.Statement.find((s) => s.Sid === name);

test("the preview templates and hashes did not move", async () => {
  for (const [path, hash] of Object.entries(PREVIEW_TEMPLATE_SHA256)) {
    assert.equal(sha256(path), hash, path);
  }
  assert.equal(
    (await symbolicKmsPolicyHash(PREVIEW, "bootstrap")).hash,
    PREVIEW_BOOTSTRAP_HASH,
  );
  assert.equal(
    (await symbolicKmsPolicyHash(PREVIEW, "final")).hash,
    PREVIEW_FINAL_HASH,
  );
});

test("the production policy renders with 0 violations, for distinct and shared operators", () => {
  assert.deepEqual(check(render()), []);
  assert.deepEqual(check(render(SHARED), SHARED), []);
  const text = render();
  assert.doesNotMatch(text, /\{\{|\}\}/, "no placeholder left");
  const doc = JSON.parse(text);
  assert.deepEqual(doc.Statement.map((s) => s.Sid).sort(), [
    "KeyAdministration",
    "KeyPolicyUpdateWithLockoutSafetyCheck",
    "ProductionRuntimeSigner",
    "RootRecoveryAdministration",
    "RootRecoveryPolicyUpdate",
    "SetupPublicKeyRead",
  ]);
  assert.equal(sid(doc, "ProductionRuntimeSigner").Principal.AWS, RUNTIME);
  assert.deepEqual(sid(doc, "ProductionRuntimeSigner").Action, "kms:Sign");
  assert.equal(
    sid(doc, "RootRecoveryAdministration").Principal.AWS,
    accountRootArn(ACCOUNT),
  );
});

test("the production published hash is pinned, and no real principal is in it", async () => {
  const published = await symbolicProductionKmsPolicyHash(PRODUCTION_TEMPLATE);
  assert.equal(published.ok, true);
  assert.equal(published.hash, EXPECTED_PRODUCTION_HASH);
  assert.doesNotMatch(published.canonical, /[0-9]{12}|arn:aws:iam/);
  assert.match(
    published.canonical,
    /<<KMS:PRODUCTION_EXECUTION_ROLE_PRINCIPAL>>/,
  );
  assert.notEqual(published.hash, PREVIEW_FINAL_HASH);
  // The template file itself is pinned too.
  assert.equal(
    sha256("infra/iam/kms-key-policy-production.template.json"),
    "c3cc8319cac89619229489f076850b62e238a307b4a6a7216755dbdd6b0c4d56",
  );
});

test("the production policy equals the preview final policy except the runtime signer's Sid and principal", () => {
  const compared = compareProductionToPreviewFinal(
    PRODUCTION_TEMPLATE,
    PREVIEW.final,
  );
  assert.deepEqual(compared, {
    ok: true,
    differences: [],
    allowed: ["RUNTIME_SIGNER_SID", "RUNTIME_SIGNER_PRINCIPAL"],
  });
  // A further difference anywhere is caught.
  const doc = JSON.parse(PRODUCTION_TEMPLATE);
  sid(doc, "KeyAdministration").Action.push("kms:ScheduleKeyDeletion");
  assert.deepEqual(
    compareProductionToPreviewFinal(JSON.stringify(doc), PREVIEW.final)
      .differences,
    ["OTHER_STATEMENT_DIFFERS"],
  );
  const signer = JSON.parse(PRODUCTION_TEMPLATE);
  sid(signer, "ProductionRuntimeSigner").Action = ["kms:Sign", "kms:Verify"];
  assert.deepEqual(
    compareProductionToPreviewFinal(JSON.stringify(signer), PREVIEW.final)
      .differences,
    ["RUNTIME_SIGNER_BODY_DIFFERS"],
  );
  const extra = JSON.parse(PRODUCTION_TEMPLATE);
  extra.Statement.push({ ...sid(extra, "SetupPublicKeyRead"), Sid: "Extra" });
  assert.equal(
    compareProductionToPreviewFinal(JSON.stringify(extra), PREVIEW.final).ok,
    false,
  );
});

test("there is no vector signer and no bootstrap phase in production", () => {
  // The parameter does not exist.
  assert.throws(() =>
    validateProductionKmsParameters({
      ...PARAMS,
      vector_signer_principal: role("synthetic-operator"),
    }),
  );
  // The preview bootstrap template cannot be rendered as a production policy.
  assert.throws(() => renderProductionKmsKeyPolicy(PARAMS, PREVIEW.bootstrap));
  // The preview final template cannot either: it names the preview principal.
  assert.throws(() => renderProductionKmsKeyPolicy(PARAMS, PREVIEW.final));
  // A temporary signer in a production policy is a violation.
  const withVector = edit((doc) => {
    doc.Statement.push({
      Sid: "TemporaryVectorSigner",
      Effect: "Allow",
      Principal: { AWS: role("synthetic-key-admin") },
      Action: "kms:Sign",
      Resource: "*",
      Condition: sid(doc, "ProductionRuntimeSigner").Condition,
    });
  });
  const violations = check(withVector);
  assert.ok(violations.includes("TEMPORARY_SIGNER_IN_FINAL"));
  assert.ok(violations.includes("UNEXPECTED_SIGNER"));
  assert.ok(violations.includes("STATEMENT_SET_MISMATCH"));
});

test("the preview role, or any preview-marked principal, is refused in production", () => {
  const previewRole = role(PREVIEW_EXECUTION_ROLE_NAME);
  for (const override of [
    { production_execution_role_principal: previewRole },
    { key_admin_principal: role("preview-operator") },
    { setup_reader_principal: role("operator-Preview") },
    { key_admin_principal: previewRole },
  ]) {
    assert.throws(
      () => validateProductionKmsParameters({ ...PARAMS, ...override }),
      /INVALID_KMS_PARAMETERS/,
      JSON.stringify(override),
    );
  }
  // A policy that names the preview runtime signer is flagged by the checker.
  const viaPreview = edit((doc) => {
    sid(doc, "ProductionRuntimeSigner").Principal = {
      AWS: role(PREVIEW_EXECUTION_ROLE_NAME),
    };
  });
  const violations = check(viaPreview);
  assert.ok(violations.includes("PREVIEW_PRINCIPAL"));
  assert.ok(violations.includes("RUNTIME_PRINCIPAL_MISMATCH"));
  assert.ok(violations.includes("UNAPPROVED_PRINCIPAL"));
  // The preview checker still flags a production principal the same way.
  const previewParams = {
    account: ACCOUNT,
    region: "eu-west-1",
    key_admin_principal: role("synthetic-operator"),
    setup_reader_principal: role("synthetic-operator"),
    vector_signer_principal: role("synthetic-operator"),
    preview_execution_role_principal: role(PREVIEW_EXECUTION_ROLE_NAME),
  };
  assert.throws(() =>
    renderKmsKeyPolicy(
      { ...previewParams, preview_execution_role_principal: RUNTIME },
      PREVIEW,
      "final",
    ),
  );
  assert.deepEqual(
    checkKmsKeyPolicy(
      renderKmsKeyPolicy(previewParams, PREVIEW, "final").text,
      previewParams,
      "final",
    ),
    [],
  );
});

test("a wrong production role name, another account and wildcards are refused", () => {
  for (const override of [
    {
      production_execution_role_principal: role(
        "sovereignty-receipt-production-execution-2",
      ),
    },
    {
      production_execution_role_principal: role(
        "sovereignty-receipt-execution",
      ),
    },
    {
      production_execution_role_principal: role(
        PRODUCTION_EXECUTION_ROLE_NAME,
        OTHER_ACCOUNT,
      ),
    },
    {
      production_execution_role_principal: role(
        `path/${PRODUCTION_EXECUTION_ROLE_NAME}`,
      ),
    },
    { production_execution_role_principal: "*" },
    { production_execution_role_principal: role("*") },
    { key_admin_principal: role("synthetic-key-admin", OTHER_ACCOUNT) },
    { key_admin_principal: "*" },
    { setup_reader_principal: role("synthetic-*") },
    { setup_reader_principal: `arn:aws:iam::${ACCOUNT}:user/synthetic-user` },
    { account: "12345" },
    { region: "us-east-1" },
  ]) {
    assert.throws(
      () => validateProductionKmsParameters({ ...PARAMS, ...override }),
      /INVALID_KMS_PARAMETERS/,
      JSON.stringify(override),
    );
  }
  // Missing or extra keys.
  const missing = { ...PARAMS };
  delete missing.account;
  assert.throws(() => validateProductionKmsParameters(missing));
  assert.throws(() =>
    validateProductionKmsParameters({ ...PARAMS, extra: "x" }),
  );
  for (const bad of [null, undefined, [], "x", 1]) {
    assert.throws(() => validateProductionKmsParameters(bad));
  }
});

test("the runtime role is never an operator principal", () => {
  for (const key of ["key_admin_principal", "setup_reader_principal"]) {
    assert.throws(
      () => validateProductionKmsParameters({ ...PARAMS, [key]: RUNTIME }),
      key,
    );
  }
  // A policy that hands the runtime role the administrator or setup actions
  // does not match the reviewed statement set.
  const asAdmin = edit((doc) => {
    sid(doc, "KeyAdministration").Principal = { AWS: RUNTIME };
  });
  assert.ok(check(asAdmin).includes("STATEMENT_SET_MISMATCH"));
  const signerInAdmin = edit((doc) => {
    sid(doc, "KeyAdministration").Action.push("kms:Sign");
  });
  assert.ok(check(signerInAdmin).includes("ADMIN_HAS_KEY_USE"));
});

test("the whole violation catalog still applies to a production policy", () => {
  const cases = [
    [
      "WILDCARD_PRINCIPAL",
      (doc) => (sid(doc, "ProductionRuntimeSigner").Principal = "*"),
    ],
    [
      "RUNTIME_EXTRA_ACTION",
      (doc) =>
        (sid(doc, "ProductionRuntimeSigner").Action = [
          "kms:Sign",
          "kms:Verify",
        ]),
    ],
    [
      "RUNTIME_SIGN_CONDITION_MISMATCH",
      (doc) => delete sid(doc, "ProductionRuntimeSigner").Condition,
    ],
    [
      "RUNTIME_SIGNER_MISSING",
      (doc) =>
        (doc.Statement = doc.Statement.filter(
          (s) => s.Sid !== "ProductionRuntimeSigner",
        )),
    ],
    [
      "ROOT_RECOVERY_MISSING",
      (doc) =>
        (doc.Statement = doc.Statement.filter(
          (s) => s.Sid !== "RootRecoveryPolicyUpdate",
        )),
    ],
    [
      "ROOT_PROHIBITED_ACTION",
      (doc) =>
        sid(doc, "RootRecoveryAdministration").Action.push(
          "kms:ScheduleKeyDeletion",
        ),
    ],
    [
      "PROHIBITED_GRANT",
      (doc) => sid(doc, "KeyAdministration").Action.push("kms:CreateGrant"),
    ],
    [
      "ACCOUNT_MISMATCH",
      (doc) =>
        (sid(doc, "SetupPublicKeyRead").Principal = {
          AWS: role("synthetic-setup-reader", OTHER_ACCOUNT),
        }),
    ],
    [
      "ACCOUNT_ROOT_DELEGATION",
      (doc) =>
        (sid(doc, "SetupPublicKeyRead").Principal = {
          AWS: accountRootArn(ACCOUNT),
        }),
    ],
    [
      "UNEXPECTED_EFFECT",
      (doc) => (sid(doc, "SetupPublicKeyRead").Effect = "Deny"),
    ],
    [
      "RESOURCE_NOT_THIS_KEY",
      (doc) =>
        (sid(doc, "SetupPublicKeyRead").Resource =
          "arn:aws:kms:eu-west-1:3:key/x"),
    ],
  ];
  for (const [code, fn] of cases) {
    assert.ok(check(edit(fn)).includes(code), code);
  }
  // Production marker in a principal is fine here (the runtime role has one),
  // and the same marker is what the preview checker rejects.
  assert.ok(RUNTIME.includes("production"));
  assert.deepEqual(check(render()), []);
});

test("the checker reads the production policy back the same way after key reordering", () => {
  const doc = JSON.parse(render());
  doc.Statement.reverse();
  for (const s of doc.Statement) {
    if (Array.isArray(s.Action)) s.Action.reverse();
  }
  assert.deepEqual(check(JSON.stringify(doc)), []);
});

test("nothing in this module reads the environment, the network or AWS", () => {
  const source = read("lib/security/kms-key-policy.mjs").replace(
    /\/\/.*$/gm,
    "",
  );
  assert.doesNotMatch(
    source,
    /process\.env|fetch\(|client-kms|aws-sdk|node:fs|node:child_process/,
  );
});
