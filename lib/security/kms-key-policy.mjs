// Preview KMS key-policy model for the Task 6.2 plan: strict principal
// parameters, bootstrap and final key-policy rendering, a published
// principal-independent hash, least-privilege checks, and the exact
// bootstrap -> final transition (one statement removed, nothing else).
//
// In a KMS key policy, "Resource": "*" means "the KMS key this policy is
// attached to". It is accepted here and only here; execution-role identity
// policies keep their exact-ARN rule (execution-role-policy.mjs).
//
// Pure: callers pass template text in. No I/O, no logging, no AWS calls.

import {
  POLICY_KINDS,
  normalizePolicy,
  policyHash,
} from "./policy-normalizer.mjs";
import canonicalize from "canonicalize";
import { renderTemplate } from "./execution-role-policy.mjs";

export const KMS_PHASES = Object.freeze(["bootstrap", "final"]);

/** The reviewed name of the future custom preview execution role. */
export const PREVIEW_EXECUTION_ROLE_NAME =
  "sovereignty-receipt-preview-execution";

export const KMS_PRINCIPAL_PARAMETERS = Object.freeze([
  "key_admin_principal",
  "setup_reader_principal",
  "vector_signer_principal",
  "preview_execution_role_principal",
]);

/** Exactly these keys; principals are IAM role ARNs in the approved account. */
export const KMS_PARAMETER_CONTRACT = Object.freeze({
  account: /^[0-9]{12}$/,
  region: /^eu-west-1$/,
  key_admin_principal:
    /^arn:aws:iam::[0-9]{12}:role\/(?:[\w+=,.@-]+\/)*[\w+=,.@-]{1,64}$/,
  setup_reader_principal:
    /^arn:aws:iam::[0-9]{12}:role\/(?:[\w+=,.@-]+\/)*[\w+=,.@-]{1,64}$/,
  vector_signer_principal:
    /^arn:aws:iam::[0-9]{12}:role\/(?:[\w+=,.@-]+\/)*[\w+=,.@-]{1,64}$/,
  preview_execution_role_principal:
    /^arn:aws:iam::[0-9]{12}:role\/[\w+=,.@-]{1,64}$/,
});

/**
 * The account-root principal, derived only from the validated account. In a
 * key policy's Principal element this ARN means "the account" (it would
 * delegate to IAM policies), so every statement naming it must also carry
 * an exact `ArnEquals aws:PrincipalArn` condition on the same ARN, which
 * matches only requests made with the root user's own credentials.
 *
 * @param {string} account validated 12-digit account ID
 */
export function accountRootArn(account) {
  if (typeof account !== "string" || !/^[0-9]{12}$/.test(account)) {
    throw new KmsPolicyError(KMS_ERRORS.INVALID_PARAMETERS);
  }
  return `arn:aws:iam::${account}:root`;
}

/** Sids of the emergency root-recovery statements (identical in both phases). */
export const ROOT_RECOVERY_SIDS = Object.freeze([
  "RootRecoveryAdministration",
  "RootRecoveryPolicyUpdate",
]);

export const KMS_ADMIN_ACTIONS = Object.freeze([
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
export const KMS_SETUP_ACTIONS = Object.freeze([
  "kms:DescribeKey",
  "kms:GetPublicKey",
]);

/** Cryptographic operations: never granted to the admin or setup statements. */
const CRYPTO_ACTION =
  /^kms:(Sign|Verify|Decrypt|Encrypt|ReEncrypt|GenerateDataKey|GenerateMac|VerifyMac|DeriveSharedSecret|Encapsulate|Decapsulate|GenerateRandom)/i;
const GRANT_ACTION = /^kms:(CreateGrant|RetireGrant|RevokeGrant)$/i;
/** Never allowed to the root-recovery path. */
const ROOT_PROHIBITED =
  /^kms:(\*|ScheduleKeyDeletion|CreateGrant|RetireGrant|RevokeGrant|CreateAlias|UpdateAlias|DeleteAlias|ReplicateKey|UpdatePrimaryRegion|ImportKeyMaterial|DeleteImportedKeyMaterial)$/i;

/**
 * True only for a root-recovery statement whose sole principal is the
 * account root and whose condition is exactly `ArnEquals aws:PrincipalArn =
 * <root>` (plus, for the policy-update statement, the lockout-bypass
 * refusal). Any other operator (ArnLike, StringLike, IfExists), a wildcard,
 * another ARN or a missing condition makes it a general account delegation.
 *
 * @param {Record<string, any>} statement normalized statement
 * @param {string} root
 */
function isExactRootRecovery(statement, root) {
  if (!ROOT_RECOVERY_SIDS.includes(statement.Sid)) return false;
  if (JSON.stringify(statement.Principal) !== JSON.stringify({ AWS: [root] })) {
    return false;
  }
  const expected =
    statement.Sid === "RootRecoveryPolicyUpdate"
      ? {
          ArnEquals: { "aws:PrincipalArn": [root] },
          BoolIfExists: { "kms:BypassPolicyLockoutSafetyCheck": ["false"] },
        }
      : { ArnEquals: { "aws:PrincipalArn": [root] } };
  return (
    JSON.stringify(sortDeep(statement.Condition ?? {})) ===
    JSON.stringify(sortDeep(expected))
  );
}

/**
 * A model of the documented aws:PrincipalArn semantics for review tests:
 * does a statement's exact `ArnEquals aws:PrincipalArn` condition match a
 * request whose aws:PrincipalArn is `principalArn`? Per the IAM reference,
 * a role session's aws:PrincipalArn is the role ARN and the root user's is
 * arn:aws:iam::<account>:root. Anything other than one exact ArnEquals value
 * returns false. This is not AWS policy evaluation.
 *
 * @param {Record<string, any>} statement normalized statement
 * @param {string} principalArn
 */
export function rootConditionMatches(statement, principalArn) {
  const values = statement?.Condition?.ArnEquals?.["aws:PrincipalArn"];
  return (
    Array.isArray(values) &&
    values.length === 1 &&
    !/[*?]/.test(values[0]) &&
    values[0] === principalArn
  );
}

export const SIGN_CONDITION = Object.freeze({
  StringEquals: Object.freeze({
    "kms:KeySpec": Object.freeze(["ECC_NIST_P256"]),
    "kms:KeyUsage": Object.freeze(["SIGN_VERIFY"]),
    "kms:MessageType": Object.freeze(["RAW"]),
    "kms:SigningAlgorithm": Object.freeze(["ECDSA_SHA_256"]),
  }),
});

/** Symbols used for the published, principal-independent hash. */
const SYMBOLIC_VALUES = Object.freeze({
  account_root_principal: "<<KMS:ACCOUNT_ROOT_PRINCIPAL>>",
  key_admin_principal: "<<KMS:KEY_ADMIN_PRINCIPAL>>",
  setup_reader_principal: "<<KMS:SETUP_READER_PRINCIPAL>>",
  vector_signer_principal: "<<KMS:VECTOR_SIGNER_PRINCIPAL>>",
  preview_execution_role_principal: "<<KMS:PREVIEW_EXECUTION_ROLE_PRINCIPAL>>",
});

export const KMS_ERRORS = Object.freeze({
  INVALID_PARAMETERS: "INVALID_KMS_PARAMETERS",
  INVALID_PHASE: "INVALID_KMS_PHASE",
});

class KmsPolicyError extends Error {
  /** @param {string} category */
  constructor(category) {
    super(category);
    this.category = category;
  }
}

/** @param {unknown} value */
function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * @typedef {object} KmsParameters
 * @property {string} account
 * @property {string} region
 * @property {string} key_admin_principal
 * @property {string} setup_reader_principal
 * @property {string} vector_signer_principal
 * @property {string} preview_execution_role_principal
 */

/**
 * @param {unknown} value
 * @returns {KmsParameters}
 */
export function validateKmsParameters(value) {
  const fail = () => {
    throw new KmsPolicyError(KMS_ERRORS.INVALID_PARAMETERS);
  };
  if (!isPlainObject(value)) fail();
  const p = /** @type {Record<string, unknown>} */ (value);
  const expected = Object.keys(KMS_PARAMETER_CONTRACT).sort().join(",");
  if (Object.keys(p).sort().join(",") !== expected) fail();
  for (const [key, rule] of Object.entries(KMS_PARAMETER_CONTRACT)) {
    if (typeof p[key] !== "string" || !rule.test(p[key])) fail();
  }
  const params = /** @type {KmsParameters} */ (/** @type {unknown} */ (p));
  for (const key of KMS_PRINCIPAL_PARAMETERS) {
    const arn = /** @type {string} */ (
      params[/** @type {keyof KmsParameters} */ (key)]
    );
    // Every principal must be in the approved account and carry no
    // production marker (this is the preview key).
    if (arn.split(":")[4] !== params.account) fail();
    if (/production/i.test(arn)) fail();
  }
  const runtime = params.preview_execution_role_principal;
  if (
    runtime !==
    `arn:aws:iam::${params.account}:role/${PREVIEW_EXECUTION_ROLE_NAME}`
  ) {
    fail();
  }
  // The runtime role is a service role; it is never an operator identity.
  for (const key of [
    "key_admin_principal",
    "setup_reader_principal",
    "vector_signer_principal",
  ]) {
    if (params[/** @type {keyof KmsParameters} */ (key)] === runtime) fail();
  }
  return Object.freeze({ ...params });
}

/**
 * @typedef {object} KmsTemplates
 * @property {string} bootstrap
 * @property {string} final
 */

/**
 * @param {KmsTemplates} templates
 * @param {string} phase
 */
function templateFor(templates, phase) {
  if (phase === "bootstrap") return templates.bootstrap;
  if (phase === "final") return templates.final;
  throw new KmsPolicyError(KMS_ERRORS.INVALID_PHASE);
}

/**
 * Render one phase's key policy with real (validated) principals.
 *
 * @param {unknown} rawParams
 * @param {KmsTemplates} templates
 * @param {"bootstrap" | "final"} phase
 */
export function renderKmsKeyPolicy(rawParams, templates, phase) {
  const params = validateKmsParameters(rawParams);
  const values = {
    ...Object.fromEntries(
      KMS_PRINCIPAL_PARAMETERS.map((k) => [
        k,
        params[/** @type {keyof KmsParameters} */ (k)],
      ]),
    ),
    // Derived only from the validated account; never a caller parameter.
    account_root_principal: accountRootArn(params.account),
  };
  return {
    params,
    text: renderTemplate(templateFor(templates, phase), values),
  };
}

/**
 * The published hash of one phase: the template rendered with category
 * symbols instead of principals, normalized (JCS) and SHA-256 hex. It is
 * independent of the real ARNs, so it reveals none and is reproducible.
 *
 * @param {KmsTemplates} templates
 * @param {"bootstrap" | "final"} phase
 */
export async function symbolicKmsPolicyHash(templates, phase) {
  const text = renderTemplate(templateFor(templates, phase), SYMBOLIC_VALUES);
  const normalized = normalizePolicy(text, { kind: POLICY_KINDS.RESOURCE });
  if (!normalized.ok) {
    return { ok: false, error: normalized.error };
  }
  return {
    ok: true,
    canonical: normalized.canonical,
    hash: await policyHash(normalized.canonical),
  };
}

/** @param {unknown} v */
const asList = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** @param {unknown} v @returns {unknown} */
function sortDeep(v) {
  if (Array.isArray(v)) return [...v].map(sortDeep).sort();
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortDeep(/** @type {any} */ (v)[k])]),
    );
  }
  return v;
}

/**
 * The exact expected normalized statements for a phase.
 *
 * @param {KmsParameters} params
 * @param {"bootstrap" | "final"} phase
 */
export function expectedKmsStatements(params, phase) {
  const principal = (/** @type {string} */ arn) => ({ AWS: [arn] });
  const root = accountRootArn(params.account);
  const statements = [
    {
      Sid: "RootRecoveryAdministration",
      Effect: "Allow",
      Principal: principal(root),
      Action: [...KMS_ADMIN_ACTIONS],
      Resource: ["*"],
      Condition: { ArnEquals: { "aws:PrincipalArn": [root] } },
    },
    {
      Sid: "RootRecoveryPolicyUpdate",
      Effect: "Allow",
      Principal: principal(root),
      Action: ["kms:PutKeyPolicy"],
      Resource: ["*"],
      Condition: {
        ArnEquals: { "aws:PrincipalArn": [root] },
        BoolIfExists: { "kms:BypassPolicyLockoutSafetyCheck": ["false"] },
      },
    },
    {
      Sid: "KeyAdministration",
      Effect: "Allow",
      Principal: principal(params.key_admin_principal),
      Action: [...KMS_ADMIN_ACTIONS],
      Resource: ["*"],
    },
    {
      Sid: "KeyPolicyUpdateWithLockoutSafetyCheck",
      Effect: "Allow",
      Principal: principal(params.key_admin_principal),
      Action: ["kms:PutKeyPolicy"],
      Resource: ["*"],
      Condition: {
        BoolIfExists: { "kms:BypassPolicyLockoutSafetyCheck": ["false"] },
      },
    },
    {
      Sid: "SetupPublicKeyRead",
      Effect: "Allow",
      Principal: principal(params.setup_reader_principal),
      Action: [...KMS_SETUP_ACTIONS],
      Resource: ["*"],
    },
    {
      Sid: "PreviewRuntimeSigner",
      Effect: "Allow",
      Principal: principal(params.preview_execution_role_principal),
      Action: ["kms:Sign"],
      Resource: ["*"],
      Condition: SIGN_CONDITION,
    },
  ];
  if (phase === "bootstrap") {
    statements.push({
      Sid: "TemporaryVectorSigner",
      Effect: "Allow",
      Principal: principal(params.vector_signer_principal),
      Action: ["kms:Sign"],
      Resource: ["*"],
      Condition: SIGN_CONDITION,
    });
  }
  return statements;
}

/**
 * Check a key-policy document (rendered, or read back with GetKeyPolicy)
 * against the reviewed model for one phase. Returns sorted violation codes.
 *
 * @param {string} text
 * @param {unknown} rawParams
 * @param {"bootstrap" | "final"} phase
 * @returns {string[]}
 */
export function checkKmsKeyPolicy(text, rawParams, phase) {
  if (!KMS_PHASES.includes(phase)) return ["INVALID_PHASE"];
  const params = validateKmsParameters(rawParams);
  const normalized = normalizePolicy(text, { kind: POLICY_KINDS.RESOURCE });
  if (!normalized.ok) return [`NORMALIZE_${normalized.error}`];
  const out = new Set();
  const statements = /** @type {Record<string, any>[]} */ (
    normalized.value.Statement
  );
  const root = accountRootArn(params.account);
  const approved = new Set([
    ...KMS_PRINCIPAL_PARAMETERS.map(
      (k) => params[/** @type {keyof KmsParameters} */ (k)],
    ),
    root,
  ]);
  const bySid = new Map(statements.map((s) => [s.Sid, s]));

  for (const s of statements) {
    if (s.Effect !== "Allow") out.add("UNEXPECTED_EFFECT");
    if ("NotPrincipal" in s) out.add("NOT_PRINCIPAL");
    if ("NotAction" in s) out.add("NOT_ACTION");
    if ("NotResource" in s) out.add("NOT_RESOURCE");
    if (JSON.stringify(s.Resource) !== JSON.stringify(["*"]))
      out.add("RESOURCE_NOT_THIS_KEY");
    const principal = s.Principal ?? s.NotPrincipal;
    if (principal === "*") out.add("WILDCARD_PRINCIPAL");
    else if (principal && typeof principal === "object") {
      for (const [type, ids] of Object.entries(principal)) {
        if (type !== "AWS") out.add("NON_IAM_PRINCIPAL");
        for (const id of asList(ids)) {
          if (/[*?]/.test(id)) out.add("WILDCARD_PRINCIPAL");
          if (/^[0-9]{12}$/.test(id)) out.add("ACCOUNT_ROOT_DELEGATION");
          if (/:root$/.test(id) && !isExactRootRecovery(s, root)) {
            // An account principal without the exact root-only condition
            // would let IAM policies in the account delegate key access.
            out.add("ACCOUNT_ROOT_DELEGATION");
          }
          if (/^arn:aws:sts::/.test(id) || /:assumed-role\//.test(id))
            out.add("STS_SESSION_PRINCIPAL");
          if (/^arn:aws:iam::[0-9]{12}:user\//.test(id))
            out.add("IAM_USER_PRINCIPAL");
          if (/production/i.test(id)) out.add("PRODUCTION_PRINCIPAL");
          const account = id.split(":")[4];
          if (id.startsWith("arn:") && account !== params.account)
            out.add("ACCOUNT_MISMATCH");
          if (!approved.has(id)) out.add("UNAPPROVED_PRINCIPAL");
        }
      }
    }
    for (const action of asList(s.Action)) {
      if (/[*?]/.test(action)) out.add("KMS_WILDCARD_ACTION");
      if (GRANT_ACTION.test(action)) out.add("PROHIBITED_GRANT");
      if (!/^kms:/.test(action)) out.add("NON_KMS_ACTION");
    }
  }

  const actionsOf = (/** @type {string} */ sid) =>
    asList(bySid.get(sid)?.Action);
  for (const sid of ROOT_RECOVERY_SIDS) {
    const s = bySid.get(sid);
    if (!s) {
      out.add("ROOT_RECOVERY_MISSING");
      continue;
    }
    const actions = asList(s.Action);
    if (
      actions.some((a) => CRYPTO_ACTION.test(a) || a === "kms:GetPublicKey")
    ) {
      out.add("ROOT_HAS_KEY_USE");
    }
    if (actions.some((a) => ROOT_PROHIBITED.test(a))) {
      out.add("ROOT_PROHIBITED_ACTION");
    }
    if (!isExactRootRecovery(s, root)) out.add("ROOT_CONDITION_MISMATCH");
  }
  for (const sid of [
    "KeyAdministration",
    "KeyPolicyUpdateWithLockoutSafetyCheck",
  ]) {
    if (
      actionsOf(sid).some(
        (a) => CRYPTO_ACTION.test(a) || a === "kms:GetPublicKey",
      )
    ) {
      out.add("ADMIN_HAS_KEY_USE");
    }
  }
  if (actionsOf("SetupPublicKeyRead").some((a) => CRYPTO_ACTION.test(a))) {
    out.add("SETUP_HAS_CRYPTO");
  }
  const runtime = bySid.get("PreviewRuntimeSigner");
  if (!runtime) out.add("RUNTIME_SIGNER_MISSING");
  else {
    if (JSON.stringify(runtime.Action) !== JSON.stringify(["kms:Sign"])) {
      out.add("RUNTIME_EXTRA_ACTION");
    }
    if (
      JSON.stringify(sortDeep(runtime.Condition ?? {})) !==
      JSON.stringify(sortDeep(SIGN_CONDITION))
    ) {
      out.add("RUNTIME_SIGN_CONDITION_MISMATCH");
    }
    if (
      JSON.stringify(runtime.Principal) !==
      JSON.stringify({ AWS: [params.preview_execution_role_principal] })
    ) {
      out.add("RUNTIME_PRINCIPAL_MISMATCH");
    }
  }
  const vector = bySid.get("TemporaryVectorSigner");
  if (phase === "final" && vector) out.add("TEMPORARY_SIGNER_IN_FINAL");
  if (phase === "bootstrap" && !vector) out.add("TEMPORARY_SIGNER_MISSING");
  // Any principal other than the runtime role (and, in bootstrap only, the
  // vector signer statement) that can Sign is a violation.
  for (const s of statements) {
    if (
      asList(s.Action).some(
        (a) => /^kms:Sign$/i.test(a) || /^kms:\*$/.test(a),
      ) &&
      s.Sid !== "PreviewRuntimeSigner" &&
      !(phase === "bootstrap" && s.Sid === "TemporaryVectorSigner")
    ) {
      out.add("UNEXPECTED_SIGNER");
    }
  }

  const want = expectedKmsStatements(params, phase).map((s) =>
    JSON.stringify(sortDeep(s)),
  );
  const got = statements.map((s) => JSON.stringify(sortDeep(s)));
  if (want.sort().join("\n") !== got.sort().join("\n"))
    out.add("STATEMENT_SET_MISMATCH");
  return [...out].sort();
}

/**
 * The bootstrap -> final transition: the final policy must equal the
 * bootstrap policy with exactly the TemporaryVectorSigner statement removed.
 *
 * @param {string} bootstrapText
 * @param {string} finalText
 */
export function checkKmsTransition(bootstrapText, finalText) {
  const b = normalizePolicy(bootstrapText, { kind: POLICY_KINDS.RESOURCE });
  const f = normalizePolicy(finalText, { kind: POLICY_KINDS.RESOURCE });
  if (!b.ok || !f.ok) return { ok: false, violations: ["NORMALIZE_FAILED"] };
  // Compare statements by their RFC 8785 text: object key order (which KMS
  // does not preserve on read-back) must not matter.
  const key = (/** @type {object} */ s) => canonicalize(s) ?? "";
  const bs = /** @type {Record<string, any>[]} */ (b.value.Statement);
  const fs = new Set(/** @type {object[]} */ (f.value.Statement).map(key));
  const removed = bs.filter((s) => !fs.has(key(s)));
  const added = [...fs].filter((k) => !bs.some((s) => key(s) === k));
  const violations = [];
  if (added.length > 0) violations.push("FINAL_ADDS_OR_CHANGES_STATEMENT");
  if (removed.length !== 1 || removed[0].Sid !== "TemporaryVectorSigner") {
    violations.push("TRANSITION_NOT_EXACTLY_TEMPORARY_SIGNER_REMOVAL");
  }
  return {
    ok: violations.length === 0,
    violations,
    removed: removed.map((s) => s.Sid),
  };
}
