// Execution-role policy model for Task 6.1: strict parameters, named
// placeholder rendering, the approved substitution allowlist, and
// least-privilege checks over the rendered documents.
//
// One template pair (permissions + trust) is rendered once per environment.
// Only the approved environment-specific values may differ; everything else
// (actions, conditions, Bedrock profile and destinations, principals,
// wildcards, structure) must normalize identically.
//
// Pure: callers pass template text and data in. No I/O, no logging, no AWS.

import { parseStrictJson } from "../schema/strict-json.mjs";
import {
  POLICY_KINDS,
  comparePolicies,
  normalizePolicy,
} from "./policy-normalizer.mjs";

export const ENVIRONMENTS = Object.freeze(["preview", "production"]);

/** The backend branch each environment's deployments run against. */
export const APPROVED_BACKEND_BRANCH = Object.freeze({
  preview: "source-upload",
  production: "production",
});

export const APPROVED_REGION = "eu-west-1";

/** Strict parameter contract: exactly these keys, each matching its rule. */
export const PARAMETER_CONTRACT = Object.freeze({
  account: /^[0-9]{12}$/,
  region: /^eu-west-1$/,
  app_name: /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/,
  environment: /^(preview|production)$/,
  backend_branch: /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
  // Single-Region KMS key ID (UUID). Multi-Region "mrk-" keys are refused.
  kms_key_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
});

/** Every action the role may Allow. Anything else is a violation. */
export const ALLOWED_ACTIONS = Object.freeze([
  "amplifygen3:Connect",
  "amplifygen3:ResetCache",
  "amplifygen3:StartCacheRevalidation",
  "bedrock:InvokeModel",
  "kms:Sign",
  "logs:CreateLogGroup",
  "logs:CreateLogStream",
  "logs:PutLogEvents",
  "signin:CreateOAuth2Token",
]);

/** Explicitly prohibited patterns, reported by name when present. */
export const PROHIBITED_ACTION_PATTERNS = Object.freeze([
  { name: "IAM", pattern: /^iam:/i },
  { name: "STS", pattern: /^sts:/i },
  { name: "KMS_OTHER_THAN_SIGN", pattern: /^kms:(?!Sign$)/i },
  { name: "S3", pattern: /^s3:/i },
  { name: "SECRETS_MANAGER", pattern: /^secretsmanager:/i },
  { name: "DYNAMODB", pattern: /^dynamodb:/i },
  { name: "LAMBDA", pattern: /^lambda:/i },
  { name: "EC2", pattern: /^ec2:/i },
  { name: "ECR", pattern: /^ecr:/i },
  { name: "AMPLIFY_DELETE", pattern: /^amplifygen3:Delete/i },
  { name: "AMPLIFY_ACCESS_CONTROL", pattern: /^amplifygen3:.*AccessControl/i },
  { name: "AMPLIFY_CREATE", pattern: /^amplifygen3:Create/i },
  { name: "BEDROCK_OTHER", pattern: /^bedrock:(?!InvokeModel$)/i },
  {
    name: "LOGS_READ_OR_ADMIN",
    pattern: /^logs:(Get|Describe|Filter|Delete|Put(?!LogEvents$)|Start|Tail)/i,
  },
]);

const MANAGED_POLICY =
  /PowerUserAccess|AdministratorAccess|arn:aws:iam::aws:policy\//;
const NON_EU_PROFILE = /inference-profile\/(?!eu\.)/;
const TEMPLATE_LIMITS = Object.freeze({
  maxBytes: 16384,
  maxDepth: 8,
  maxKeys: 512,
  maxKeyScalars: 128,
  integersOnly: true,
});
const TOKEN = /\{\{([a-z_]+)\}\}/g;

export const RENDER_ERRORS = Object.freeze({
  INVALID_PARAMETERS: "INVALID_PARAMETERS",
  INVALID_PROFILE: "INVALID_PROFILE",
  INVALID_TEMPLATE: "INVALID_TEMPLATE",
  UNKNOWN_PLACEHOLDER: "UNKNOWN_PLACEHOLDER",
  INVALID_ALLOWLIST: "INVALID_ALLOWLIST",
});

class RenderError extends Error {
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
 * @typedef {object} EnvironmentParameters
 * @property {string} account
 * @property {string} region
 * @property {string} app_name
 * @property {"preview" | "production"} environment
 * @property {string} backend_branch
 * @property {string} kms_key_id
 */

/**
 * Validate one environment's parameters against the strict contract.
 *
 * @param {unknown} value
 * @returns {EnvironmentParameters}
 */
export function validateParameters(value) {
  if (!isPlainObject(value)) {
    throw new RenderError(RENDER_ERRORS.INVALID_PARAMETERS);
  }
  const params = /** @type {Record<string, unknown>} */ (value);
  const expected = Object.keys(PARAMETER_CONTRACT).sort();
  const actual = Object.keys(params).sort();
  if (expected.join(",") !== actual.join(",")) {
    throw new RenderError(RENDER_ERRORS.INVALID_PARAMETERS);
  }
  for (const [key, rule] of Object.entries(PARAMETER_CONTRACT)) {
    if (typeof params[key] !== "string" || !rule.test(params[key])) {
      throw new RenderError(RENDER_ERRORS.INVALID_PARAMETERS);
    }
  }
  const env = /** @type {"preview" | "production"} */ (params.environment);
  if (params.backend_branch !== APPROVED_BACKEND_BRANCH[env]) {
    throw new RenderError(RENDER_ERRORS.INVALID_PARAMETERS);
  }
  return Object.freeze(/** @type {EnvironmentParameters} */ ({ ...params }));
}

/**
 * @typedef {object} BedrockProfile
 * @property {string} profile_id
 * @property {string} source_region
 * @property {string} foundation_model_id
 * @property {string[]} destination_regions
 */

/**
 * Validate the committed Bedrock profile data (infra/iam/bedrock-profile.json).
 *
 * @param {unknown} value
 * @returns {BedrockProfile}
 */
export function validateBedrockProfile(value) {
  const fail = () => {
    throw new RenderError(RENDER_ERRORS.INVALID_PROFILE);
  };
  if (!isPlainObject(value)) fail();
  const p = /** @type {Record<string, unknown>} */ (value);
  const keys = [
    "destination_regions",
    "foundation_model_id",
    "observed_at",
    "profile_id",
    "profile_type",
    "schema_version",
    "source",
    "source_region",
  ];
  if (Object.keys(p).sort().join(",") !== keys.join(",")) fail();
  if (p.schema_version !== "1.0" || p.profile_type !== "SYSTEM_DEFINED") fail();
  if (
    typeof p.profile_id !== "string" ||
    !/^eu\.[a-z0-9-]+\.[a-z0-9.-]+:[0-9]+$/.test(p.profile_id) ||
    p.foundation_model_id !== p.profile_id.slice(3)
  ) {
    fail();
  }
  const regions = p.destination_regions;
  if (
    !Array.isArray(regions) ||
    regions.length < 1 ||
    regions.length > 16 ||
    regions.some((r) => typeof r !== "string" || !/^eu-[a-z]+-[0-9]$/.test(r))
  ) {
    fail();
  }
  const list = /** @type {string[]} */ (regions);
  const sorted = [...list].sort();
  if (
    sorted.join(",") !== list.join(",") ||
    new Set(list).size !== list.length ||
    p.source_region !== APPROVED_REGION ||
    !list.includes(APPROVED_REGION)
  ) {
    fail();
  }
  return Object.freeze({
    profile_id: /** @type {string} */ (p.profile_id),
    source_region: /** @type {string} */ (p.source_region),
    foundation_model_id: /** @type {string} */ (p.foundation_model_id),
    destination_regions: Object.freeze([...list]),
  });
}

/**
 * Every named placeholder value, derived only from validated inputs.
 *
 * @param {EnvironmentParameters} params
 * @param {BedrockProfile} profile
 */
export function deriveValues(params, profile) {
  const { account, region, app_name, environment, backend_branch, kms_key_id } =
    params;
  const environmentArn = `arn:aws:amplifygen3:${region}:${account}:app/${app_name}/environment/${environment}`;
  const logPrefix = `arn:aws:logs:${region}:${account}:log-group:/aws/amplifygen3/${app_name}`;
  return Object.freeze({
    account,
    region,
    environment_arn: environmentArn,
    backend_branch_arn: `${environmentArn}/branch/${backend_branch}`,
    kms_key_arn: `arn:aws:kms:${region}:${account}:key/${kms_key_id}`,
    build_log_group_arn: `${logPrefix}/build`,
    runtime_log_group_arn: `${logPrefix}/${environment}/runtime-logs.local`,
    signin_service_principal_arn: `arn:aws:signin:${region}:${account}:service-principal/amplifygen3.amazonaws.com`,
    bedrock_profile_arn: `arn:aws:bedrock:${region}:${account}:inference-profile/${profile.profile_id}`,
    bedrock_destination_model_arns: Object.freeze(
      profile.destination_regions.map(
        (r) =>
          `arn:aws:bedrock:${r}::foundation-model/${profile.foundation_model_id}`,
      ),
    ),
  });
}

/**
 * @param {string} text
 * @param {Readonly<Record<string, string | readonly string[]>>} values
 */
function renderString(text, values) {
  const out = text.replace(TOKEN, (_match, name) => {
    const v = Object.hasOwn(values, name) ? values[name] : undefined;
    if (typeof v !== "string") {
      throw new RenderError(RENDER_ERRORS.UNKNOWN_PLACEHOLDER);
    }
    return v;
  });
  if (out.includes("{{") || out.includes("}}")) {
    throw new RenderError(RENDER_ERRORS.UNKNOWN_PLACEHOLDER);
  }
  return out;
}

/**
 * @param {unknown} node
 * @param {Readonly<Record<string, string | readonly string[]>>} values
 * @returns {unknown}
 */
function renderNode(node, values) {
  if (typeof node === "string") {
    return renderString(node, values);
  }
  if (Array.isArray(node)) {
    const out = [];
    for (const item of node) {
      const whole =
        typeof item === "string" ? /^\{\{([a-z_]+)\}\}$/.exec(item) : null;
      const listValue =
        whole && Object.hasOwn(values, whole[1]) ? values[whole[1]] : undefined;
      if (Array.isArray(listValue)) {
        // A list placeholder must be a whole array element; it expands in place.
        out.push(...listValue);
      } else {
        out.push(renderNode(item, values));
      }
    }
    return out;
  }
  if (isPlainObject(node)) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, value] of Object.entries(/** @type {object} */ (node))) {
      if (key.includes("{{") || key.includes("}}")) {
        throw new RenderError(RENDER_ERRORS.INVALID_TEMPLATE);
      }
      out[key] = renderNode(value, values);
    }
    return out;
  }
  throw new RenderError(RENDER_ERRORS.INVALID_TEMPLATE);
}

/**
 * Render a template's named placeholders. The template is parsed strictly;
 * an unknown placeholder, a list placeholder inside a longer string, or any
 * stray brace pair is an error. Returns pretty JSON text.
 *
 * @param {string} templateText
 * @param {Readonly<Record<string, string | readonly string[]>>} values
 */
export function renderTemplate(templateText, values) {
  const parsed = parseStrictJson(templateText, TEMPLATE_LIMITS);
  if (!parsed.ok) {
    throw new RenderError(RENDER_ERRORS.INVALID_TEMPLATE);
  }
  return `${JSON.stringify(renderNode(parsed.value, values), null, 2)}\n`;
}

/**
 * The exact per-environment substitutions from the committed allowlist
 * (infra/iam/substitution-allowlist.json): rendered value -> symbol.
 *
 * @param {unknown} allowlist parsed allowlist JSON
 * @param {Readonly<Record<string, string | readonly string[]>>} values
 * @returns {Map<string, string>}
 */
export function environmentSubstitutions(allowlist, values) {
  const fail = () => {
    throw new RenderError(RENDER_ERRORS.INVALID_ALLOWLIST);
  };
  if (!isPlainObject(allowlist)) fail();
  const a = /** @type {Record<string, unknown>} */ (allowlist);
  if (
    Object.keys(a).sort().join(",") !== "note,schema_version,substitutions" ||
    a.schema_version !== "1.0" ||
    !Array.isArray(a.substitutions)
  ) {
    fail();
  }
  const map = new Map();
  const symbols = new Set();
  for (const entry of /** @type {unknown[]} */ (a.substitutions)) {
    if (!isPlainObject(entry)) fail();
    const e = /** @type {Record<string, unknown>} */ (entry);
    if (
      Object.keys(e).sort().join(",") !== "symbol,template" ||
      typeof e.symbol !== "string" ||
      !/^<<(?:ENV|ACCOUNT):[A-Z_]+>>$/.test(e.symbol) ||
      typeof e.template !== "string" ||
      symbols.has(e.symbol)
    ) {
      fail();
    }
    symbols.add(e.symbol);
    const rendered = renderString(/** @type {string} */ (e.template), values);
    if (map.has(rendered)) fail();
    map.set(rendered, e.symbol);
  }
  return map;
}

/**
 * Substrings that must not remain after substitution: anything that would
 * reveal an environment-specific value, or the account ID, outside the
 * approved whole strings.
 *
 * @param {EnvironmentParameters} params
 */
export function environmentMarkers(params) {
  return Object.freeze([
    `/environment/${params.environment}`,
    `/${params.environment}/`,
    `branch/${params.backend_branch}`,
    params.kms_key_id,
    params.account,
  ]);
}

/**
 * @typedef {object} Templates
 * @property {string} role       execution-role permissions template text
 * @property {string} trust      execution-role trust template text
 * @property {unknown} profile   parsed bedrock-profile.json
 * @property {unknown} allowlist parsed substitution-allowlist.json
 */

/**
 * Render both documents for one environment.
 *
 * @param {unknown} rawParams
 * @param {Templates} templates
 */
export function renderEnvironment(rawParams, templates) {
  const params = validateParameters(rawParams);
  const profile = validateBedrockProfile(templates.profile);
  const values = deriveValues(params, profile);
  return Object.freeze({
    params,
    profile,
    values,
    role: renderTemplate(templates.role, values),
    trust: renderTemplate(templates.trust, values),
    substitutions: environmentSubstitutions(templates.allowlist, values),
    markers: environmentMarkers(params),
  });
}

// ---------------------------------------------------------------------------
// Least-privilege checks over a rendered environment. Each returns a sorted
// list of violation codes; an empty list means the check passed.
// ---------------------------------------------------------------------------

/** @param {unknown} v */
const asList = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/**
 * @param {Set<string>} out
 * @param {Record<string, any>} statement
 * @param {Readonly<Record<string, any>>} values
 */
function checkAllowStatement(out, statement, values) {
  if ("NotAction" in statement) out.add("ALLOW_WITH_NOT_ACTION");
  if ("NotResource" in statement) out.add("ALLOW_WITH_NOT_RESOURCE");
  const actions = /** @type {string[]} */ (asList(statement.Action));
  const resources = /** @type {string[]} */ (asList(statement.Resource));
  const approvedWildcards = new Set([
    `${values.build_log_group_arn}:log-stream:*`,
    `${values.runtime_log_group_arn}:log-stream:*`,
    `${values.build_log_group_arn}:*`,
    `${values.runtime_log_group_arn}:*`,
    `${values.environment_arn}/deployment/*`,
  ]);
  for (const action of actions) {
    if (/[*?]/.test(action)) out.add("ALLOW_ACTION_WILDCARD");
    if (!ALLOWED_ACTIONS.includes(action)) out.add("UNAPPROVED_ACTION");
    for (const { name, pattern } of PROHIBITED_ACTION_PATTERNS) {
      if (pattern.test(action)) out.add(`PROHIBITED_${name}`);
    }
  }
  for (const resource of resources) {
    if (resource === "*") out.add("ALLOW_RESOURCE_STAR");
    if (/[*?]/.test(resource) && !approvedWildcards.has(resource)) {
      out.add("UNAPPROVED_RESOURCE_WILDCARD");
    }
    if (NON_EU_PROFILE.test(resource)) out.add("NON_EU_INFERENCE_PROFILE");
    if (resource.startsWith("arn:aws:bedrock:")) {
      const region = resource.split(":")[3];
      if (!/^eu-[a-z]+-[0-9]$/.test(region)) out.add("NON_EU_BEDROCK_REGION");
    }
  }
  const condition = statement.Condition ?? {};
  const only = (/** @type {object} */ expected) =>
    JSON.stringify(sortDeep(condition)) === JSON.stringify(sortDeep(expected));
  for (const action of actions) {
    if (action === "bedrock:InvokeModel") {
      const fm = resources.filter((r) => r.includes(":foundation-model/"));
      const profileOnly =
        resources.length === 1 && resources[0] === values.bedrock_profile_arn;
      if (fm.length > 0) {
        const ok = only({
          StringEquals: {
            "bedrock:InferenceProfileArn": [values.bedrock_profile_arn],
          },
        });
        if (!ok) out.add("BEDROCK_FOUNDATION_MODEL_WITHOUT_PROFILE_CONDITION");
        if (fm.length !== resources.length) out.add("BEDROCK_MIXED_RESOURCES");
      } else if (!profileOnly) {
        out.add("BEDROCK_UNAPPROVED_RESOURCE");
      }
    }
    if (action === "kms:Sign") {
      const ok = only({
        StringEquals: {
          "kms:KeySpec": ["ECC_NIST_P256"],
          "kms:KeyUsage": ["SIGN_VERIFY"],
          "kms:MessageType": ["RAW"],
          "kms:SigningAlgorithm": ["ECDSA_SHA_256"],
        },
      });
      if (!ok) out.add("KMS_SIGN_CONDITION_MISMATCH");
    }
    if (action === "amplifygen3:Connect") {
      const ok = only({
        StringEquals: { "aws:ResourceAccount": [values.account] },
      });
      if (!ok) out.add("BACKEND_ACCOUNT_CONDITION_MISMATCH");
    }
  }
}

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
 * Expected resources for every allowed action (union across statements).
 *
 * @param {Readonly<Record<string, any>>} values
 */
function expectedResources(values) {
  const models = [...values.bedrock_destination_model_arns];
  return {
    "amplifygen3:Connect": [values.backend_branch_arn],
    "amplifygen3:ResetCache": [`${values.environment_arn}/deployment/*`],
    "amplifygen3:StartCacheRevalidation": [
      `${values.environment_arn}/deployment/*`,
    ],
    "bedrock:InvokeModel": [values.bedrock_profile_arn, ...models],
    "kms:Sign": [values.kms_key_arn],
    "logs:CreateLogGroup": [
      `${values.build_log_group_arn}:*`,
      `${values.runtime_log_group_arn}:*`,
    ],
    "logs:CreateLogStream": [
      `${values.build_log_group_arn}:log-stream:*`,
      `${values.runtime_log_group_arn}:log-stream:*`,
    ],
    "logs:PutLogEvents": [
      `${values.build_log_group_arn}:log-stream:*`,
      `${values.runtime_log_group_arn}:log-stream:*`,
    ],
    "signin:CreateOAuth2Token": [values.signin_service_principal_arn],
  };
}

/**
 * The three explicit denies, exactly.
 *
 * @param {Readonly<Record<string, any>>} values
 */
export function expectedDenies(values) {
  return [
    {
      Sid: "DenyBedrockOutsideApprovedRoute",
      Effect: "Deny",
      Action: ["bedrock:InvokeModel*"],
      NotResource: [
        values.bedrock_profile_arn,
        ...values.bedrock_destination_model_arns,
      ],
    },
    {
      Sid: "DenyFoundationModelWithoutApprovedProfile",
      Effect: "Deny",
      Action: ["bedrock:InvokeModel*"],
      Resource: ["arn:aws:bedrock:*::foundation-model/*"],
      Condition: {
        StringNotEquals: {
          "bedrock:InferenceProfileArn": [values.bedrock_profile_arn],
        },
      },
    },
    {
      Sid: "DenyKmsSignOtherKeys",
      Effect: "Deny",
      Action: ["kms:Sign"],
      NotResource: [values.kms_key_arn],
    },
  ];
}

/**
 * Check one rendered execution-role permissions policy.
 *
 * @param {ReturnType<typeof renderEnvironment>} rendered
 * @returns {string[]}
 */
export function checkExecutionRolePolicy(rendered) {
  const out = new Set();
  const { values } = rendered;
  if (MANAGED_POLICY.test(rendered.role)) out.add("MANAGED_POLICY_REFERENCE");
  const normalized = normalizePolicy(rendered.role, {
    kind: POLICY_KINDS.IDENTITY,
  });
  if (!normalized.ok) return [`NORMALIZE_${normalized.error}`];
  const statements = /** @type {Record<string, any>[]} */ (
    normalized.value.Statement
  );

  /** @type {Map<string, Set<string>>} */
  const granted = new Map();
  for (const statement of statements.filter((s) => s.Effect === "Allow")) {
    checkAllowStatement(out, statement, values);
    for (const action of asList(statement.Action)) {
      const set = granted.get(action) ?? new Set();
      for (const r of asList(statement.Resource)) set.add(r);
      granted.set(action, set);
    }
  }
  const expected = expectedResources(values);
  for (const action of ALLOWED_ACTIONS) {
    const want = [
      .../** @type {string[]} */ (
        expected[/** @type {keyof typeof expected} */ (action)]
      ),
    ].sort();
    const got = [...(granted.get(action) ?? [])].sort();
    if (got.length === 0) out.add("MISSING_ACTION");
    else if (want.join("\n") !== got.join("\n"))
      out.add("ACTION_RESOURCE_MISMATCH");
  }

  const denies = statements.filter((s) => s.Effect === "Deny");
  const want = expectedDenies(values).map((d) => JSON.stringify(sortDeep(d)));
  const got = denies.map((d) => JSON.stringify(sortDeep(d)));
  if (want.sort().join("\n") !== got.sort().join("\n"))
    out.add("DENY_SET_MISMATCH");
  return [...out].sort();
}

/**
 * Check one rendered trust policy: exactly one Allow statement for the
 * Amplify Gen 3 service principal, sts:AssumeRole only, bound to this account
 * and this exact environment ARN.
 *
 * @param {ReturnType<typeof renderEnvironment>} rendered
 * @returns {string[]}
 */
export function checkTrustPolicy(rendered) {
  const out = new Set();
  const normalized = normalizePolicy(rendered.trust, {
    kind: POLICY_KINDS.TRUST,
  });
  if (!normalized.ok) return [`NORMALIZE_${normalized.error}`];
  const statements = /** @type {Record<string, any>[]} */ (
    normalized.value.Statement
  );
  if (statements.length !== 1) out.add("TRUST_STATEMENT_COUNT");
  for (const s of statements) {
    if (s.Effect !== "Allow") out.add("TRUST_EFFECT");
    if ("NotPrincipal" in s || "NotAction" in s)
      out.add("TRUST_NEGATED_ELEMENT");
    const principal = JSON.stringify(s.Principal);
    if (
      principal !== JSON.stringify({ Service: ["amplifygen3.amazonaws.com"] })
    ) {
      out.add("TRUST_PRINCIPAL");
    }
    if (JSON.stringify(s.Action) !== JSON.stringify(["sts:AssumeRole"])) {
      out.add("TRUST_ACTION");
    }
    const condition = JSON.stringify(sortDeep(s.Condition ?? {}));
    const expected = JSON.stringify(
      sortDeep({
        ArnEquals: { "aws:SourceArn": [rendered.values.environment_arn] },
        StringEquals: { "aws:SourceAccount": [rendered.values.account] },
      }),
    );
    if (condition !== expected) out.add("TRUST_CONDITION");
    if (/[*?]/.test(condition)) out.add("TRUST_WILDCARD");
    if (/ExternalId/.test(condition)) out.add("TRUST_EXTERNAL_ID");
  }
  return [...out].sort();
}

/**
 * Compare the preview and production renderings: same account, Region and
 * app; distinct KMS keys; no cross-environment value in either document; and
 * identical normalized structure and hash after the approved substitutions.
 *
 * @param {unknown} previewParams
 * @param {unknown} productionParams
 * @param {Templates} templates
 */
export async function compareEnvironments(
  previewParams,
  productionParams,
  templates,
) {
  const preview = renderEnvironment(previewParams, templates);
  const production = renderEnvironment(productionParams, templates);
  const violations = new Set();
  if (preview.params.environment !== "preview")
    violations.add("PREVIEW_PARAMETERS");
  if (production.params.environment !== "production") {
    violations.add("PRODUCTION_PARAMETERS");
  }
  if (preview.params.account !== production.params.account) {
    violations.add("ACCOUNT_DIFFERS");
  }
  if (preview.params.region !== production.params.region) {
    violations.add("REGION_DIFFERS");
  }
  if (preview.params.app_name !== production.params.app_name) {
    violations.add("APP_DIFFERS");
  }
  if (preview.params.kms_key_id === production.params.kms_key_id) {
    violations.add("SHARED_KMS_KEY");
  }
  for (const [self, other] of [
    [preview, production],
    [production, preview],
  ]) {
    for (const marker of other.markers.filter(
      (m) => m !== other.params.account,
    )) {
      if (self.role.includes(marker) || self.trust.includes(marker)) {
        violations.add("CROSS_ENVIRONMENT_RESOURCE");
      }
    }
  }
  for (const r of [preview, production]) {
    for (const v of checkExecutionRolePolicy(r))
      violations.add(`${r.params.environment}:${v}`);
    for (const v of checkTrustPolicy(r))
      violations.add(`${r.params.environment}:${v}`);
  }
  const options = (
    /** @type {typeof preview} */ r,
    /** @type {"identity" | "trust"} */ kind,
  ) => ({
    kind,
    substitutions: r.substitutions,
    forbiddenMarkers: r.markers,
  });
  const role = await comparePolicies(
    preview.role,
    options(preview, POLICY_KINDS.IDENTITY),
    production.role,
    options(production, POLICY_KINDS.IDENTITY),
  );
  const trust = await comparePolicies(
    preview.trust,
    options(preview, POLICY_KINDS.TRUST),
    production.trust,
    options(production, POLICY_KINDS.TRUST),
  );
  if (!role.ok || !role.equal) violations.add("ROLE_POLICY_STRUCTURE_DIFFERS");
  if (!trust.ok || !trust.equal)
    violations.add("TRUST_POLICY_STRUCTURE_DIFFERS");
  return {
    ok: violations.size === 0,
    violations: [...violations].sort(),
    role,
    trust,
    preview,
    production,
  };
}
