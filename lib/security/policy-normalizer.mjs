// Pure IAM policy normalizer and comparator (Task 6.1).
//
// It turns an IAM identity policy or role trust policy into one canonical
// representation, so two renderings (preview and production) can be compared
// byte for byte and hashed. It is deliberately strict:
//
// - strict JSON: duplicate keys, invalid Unicode, trailing data and oversize
//   input are rejected (Task 5.1 scanner) before JSON.parse;
// - unknown top-level or statement keys are rejected, never ignored;
// - Action vs NotAction, Resource vs NotResource and Principal vs
//   NotPrincipal stay distinct keys; Effect, every condition operator, key and
//   value are kept;
// - singleton strings become one-element arrays where IAM treats the two forms
//   identically; unordered arrays are sorted; duplicate values are rejected;
// - Sid is KEPT in the normalized statement, so a Sid change changes the hash;
// - environment-specific values are replaced only when a whole string equals
//   an allowlisted exact value; afterwards any remaining forbidden marker
//   (for example the environment name inside an ARN) fails normalization;
// - output is RFC 8785 (JCS) text; the evidence hash is lowercase hex
//   SHA-256 of its UTF-8 bytes.
//
// No I/O, no logging, no network, no environment access.

import canonicalize from "canonicalize";
import { parseStrictJson } from "../schema/strict-json.mjs";
import { encodeUtf8Exact, sha256Bytes } from "../crypto/sha256.mjs";

export const POLICY_ERRORS = Object.freeze({
  MALFORMED_JSON: "MALFORMED_JSON",
  UNKNOWN_KEY: "UNKNOWN_KEY",
  UNSUPPORTED_STRUCTURE: "UNSUPPORTED_STRUCTURE",
  INVALID_VALUE: "INVALID_VALUE",
  DUPLICATE_VALUE: "DUPLICATE_VALUE",
  DUPLICATE_STATEMENT: "DUPLICATE_STATEMENT",
  UNAPPROVED_ENVIRONMENT_VALUE: "UNAPPROVED_ENVIRONMENT_VALUE",
  INVALID_OPTIONS: "INVALID_OPTIONS",
});

export const POLICY_KINDS = Object.freeze({
  IDENTITY: "identity",
  TRUST: "trust",
  // A resource policy such as a KMS key policy: every statement names a
  // principal and a resource.
  RESOURCE: "resource",
});

/** IAM's limit for an inline role policy and the trust policy maximum. */
export const MAX_POLICY_BYTES = 10240;

const LIMITS = Object.freeze({
  maxBytes: MAX_POLICY_BYTES,
  maxDepth: 6,
  maxKeys: 512,
  maxKeyScalars: 128,
  integersOnly: true,
});

const POLICY_VERSION = "2012-10-17";
const TOP_KEYS = new Set(["Version", "Statement"]);
const STATEMENT_KEYS = new Set([
  "Sid",
  "Effect",
  "Action",
  "NotAction",
  "Resource",
  "NotResource",
  "Principal",
  "NotPrincipal",
  "Condition",
]);
const PRINCIPAL_TYPES = new Set([
  "AWS",
  "Service",
  "Federated",
  "CanonicalUser",
]);

const SID = /^[A-Za-z0-9]{1,128}$/;
const ACTION = /^(\*|[a-z0-9-]{1,64}:[A-Za-z0-9*?]{1,128})$/;
const NO_SPACE = /^[^\s]{1,2048}$/;
const CONDITION_KEY = /^[A-Za-z0-9][A-Za-z0-9:/_.${}-]{0,254}$/;
const BASE_OPERATORS = [
  "StringEquals",
  "StringNotEquals",
  "StringEqualsIgnoreCase",
  "StringNotEqualsIgnoreCase",
  "StringLike",
  "StringNotLike",
  "NumericEquals",
  "NumericNotEquals",
  "NumericLessThan",
  "NumericLessThanEquals",
  "NumericGreaterThan",
  "NumericGreaterThanEquals",
  "DateEquals",
  "DateNotEquals",
  "DateLessThan",
  "DateLessThanEquals",
  "DateGreaterThan",
  "DateGreaterThanEquals",
  "Bool",
  "BinaryEquals",
  "IpAddress",
  "NotIpAddress",
  "ArnEquals",
  "ArnLike",
  "ArnNotEquals",
  "ArnNotLike",
];
const OPERATOR = new RegExp(
  `^(?:(?:ForAllValues|ForAnyValue):)?(?:${BASE_OPERATORS.join("|")})(?:IfExists)?$|^Null$`,
);

class PolicyError {
  /** @param {string} category */
  constructor(category) {
    this.category = category;
  }
}

/** @param {string} category */
function reject(category) {
  throw new PolicyError(category);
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
 * A string or a non-empty array of strings, as a sorted array with no
 * duplicates. Every element must match `pattern`.
 *
 * @param {unknown} value
 * @param {RegExp} pattern
 * @param {(s: string) => string} substitute
 */
function stringSet(value, pattern, substitute) {
  if (typeof value !== "string" && !Array.isArray(value)) {
    // Booleans, numbers, null and objects are not coerced.
    reject(POLICY_ERRORS.INVALID_VALUE);
  }
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length === 0 || list.length > 64) {
    reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  }
  const out = [];
  for (const item of /** @type {unknown[]} */ (list)) {
    if (typeof item !== "string" || !pattern.test(item)) {
      reject(POLICY_ERRORS.INVALID_VALUE);
    }
    out.push(substitute(/** @type {string} */ (item)));
  }
  out.sort();
  for (let i = 1; i < out.length; i += 1) {
    if (out[i] === out[i - 1]) {
      reject(POLICY_ERRORS.DUPLICATE_VALUE);
    }
  }
  return out;
}

/**
 * @param {unknown} value
 * @param {(s: string) => string} substitute
 */
function normalizePrincipal(value, substitute) {
  if (value === "*") {
    return "*";
  }
  if (!isPlainObject(value)) {
    reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  }
  const entries = Object.entries(/** @type {object} */ (value));
  if (entries.length === 0) {
    reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  }
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const [type, ids] of entries) {
    if (!PRINCIPAL_TYPES.has(type)) {
      reject(POLICY_ERRORS.UNKNOWN_KEY);
    }
    out[type] = stringSet(ids, NO_SPACE, substitute);
  }
  return out;
}

/**
 * @param {unknown} value
 * @param {(s: string) => string} substitute
 */
function normalizeCondition(value, substitute) {
  if (!isPlainObject(value)) {
    reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  }
  const operators = Object.entries(/** @type {object} */ (value));
  if (operators.length === 0) {
    reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  }
  /** @type {Record<string, Record<string, string[]>>} */
  const out = {};
  for (const [operator, block] of operators) {
    if (!OPERATOR.test(operator)) {
      reject(POLICY_ERRORS.UNKNOWN_KEY);
    }
    if (!isPlainObject(block)) {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    const keys = Object.entries(/** @type {object} */ (block));
    if (keys.length === 0) {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    /** @type {Record<string, string[]>} */
    const normalizedBlock = {};
    for (const [key, values] of keys) {
      if (!CONDITION_KEY.test(key)) {
        reject(POLICY_ERRORS.INVALID_VALUE);
      }
      // Only string values are supported; booleans and numbers are rejected
      // rather than coerced, so nothing is silently reinterpreted.
      normalizedBlock[key] = stringSet(values, NO_SPACE, substitute);
    }
    out[operator] = normalizedBlock;
  }
  return out;
}

/**
 * @param {unknown} raw
 * @param {string} kind
 * @param {(s: string) => string} substitute
 */
function normalizeStatement(raw, kind, substitute) {
  if (!isPlainObject(raw)) {
    reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  }
  const statement = /** @type {Record<string, unknown>} */ (raw);
  for (const key of Object.keys(statement)) {
    if (!STATEMENT_KEYS.has(key)) {
      reject(POLICY_ERRORS.UNKNOWN_KEY);
    }
  }
  const has = (/** @type {string} */ key) => Object.hasOwn(statement, key);
  /** @type {Record<string, unknown>} */
  const out = {};

  if (has("Sid")) {
    if (typeof statement.Sid !== "string" || !SID.test(statement.Sid)) {
      reject(POLICY_ERRORS.INVALID_VALUE);
    }
    out.Sid = statement.Sid;
  }
  if (statement.Effect !== "Allow" && statement.Effect !== "Deny") {
    reject(POLICY_ERRORS.INVALID_VALUE);
  }
  out.Effect = statement.Effect;

  if (has("Action") === has("NotAction")) {
    reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  }
  const actionKey = has("Action") ? "Action" : "NotAction";
  out[actionKey] = stringSet(statement[actionKey], ACTION, (s) => s);

  const hasResource = has("Resource") || has("NotResource");
  const hasPrincipal = has("Principal") || has("NotPrincipal");
  if (kind === POLICY_KINDS.IDENTITY) {
    if (hasPrincipal || has("Resource") === has("NotResource")) {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    const resourceKey = has("Resource") ? "Resource" : "NotResource";
    out[resourceKey] = stringSet(statement[resourceKey], NO_SPACE, substitute);
  } else if (kind === POLICY_KINDS.TRUST) {
    if (hasResource || has("Principal") === has("NotPrincipal")) {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    const principalKey = has("Principal") ? "Principal" : "NotPrincipal";
    out[principalKey] = normalizePrincipal(statement[principalKey], substitute);
  } else {
    if (
      has("Principal") === has("NotPrincipal") ||
      has("Resource") === has("NotResource")
    ) {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    const principalKey = has("Principal") ? "Principal" : "NotPrincipal";
    out[principalKey] = normalizePrincipal(statement[principalKey], substitute);
    const resourceKey = has("Resource") ? "Resource" : "NotResource";
    out[resourceKey] = stringSet(statement[resourceKey], NO_SPACE, substitute);
  }

  if (has("Condition")) {
    out.Condition = normalizeCondition(statement.Condition, substitute);
  }
  return out;
}

/**
 * @param {unknown} node
 * @param {readonly string[]} markers
 */
function assertNoMarkers(node, markers) {
  if (typeof node === "string") {
    for (const marker of markers) {
      if (node.includes(marker)) {
        reject(POLICY_ERRORS.UNAPPROVED_ENVIRONMENT_VALUE);
      }
    }
  } else if (Array.isArray(node)) {
    for (const item of node) assertNoMarkers(item, markers);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      assertNoMarkers(key, markers);
      assertNoMarkers(value, markers);
    }
  }
}

/**
 * @typedef {object} NormalizeOptions
 * @property {"identity" | "trust" | "resource"} kind
 * @property {ReadonlyMap<string, string>} [substitutions]
 *   exact string -> symbol. Only a whole string value equal to a key is
 *   replaced; substrings are never touched.
 * @property {readonly string[]} [forbiddenMarkers]
 *   substrings that must not remain anywhere after substitution.
 */

/**
 * @param {unknown} options
 * @returns {{ kind: string, substitute: (s: string) => string, markers: readonly string[] }}
 */
function readOptions(options) {
  if (!isPlainObject(options)) {
    reject(POLICY_ERRORS.INVALID_OPTIONS);
  }
  const { kind, substitutions, forbiddenMarkers, ...rest } =
    /** @type {Record<string, unknown>} */ (options);
  if (
    Object.keys(rest).length > 0 ||
    !Object.values(POLICY_KINDS).includes(/** @type {any} */ (kind))
  ) {
    reject(POLICY_ERRORS.INVALID_OPTIONS);
  }
  const map = substitutions ?? new Map();
  if (!(map instanceof Map)) {
    reject(POLICY_ERRORS.INVALID_OPTIONS);
  }
  for (const [from, to] of /** @type {Map<unknown, unknown>} */ (map)) {
    if (
      typeof from !== "string" ||
      typeof to !== "string" ||
      from.length === 0 ||
      !/^<<(?:ENV|ACCOUNT|KMS):[A-Z_]+>>$/.test(to)
    ) {
      reject(POLICY_ERRORS.INVALID_OPTIONS);
    }
  }
  const markers = forbiddenMarkers ?? [];
  if (
    !Array.isArray(markers) ||
    markers.some((m) => typeof m !== "string" || m.length === 0)
  ) {
    reject(POLICY_ERRORS.INVALID_OPTIONS);
  }
  const lookup = /** @type {Map<string, string>} */ (map);
  return {
    kind: /** @type {string} */ (kind),
    substitute: (s) => lookup.get(s) ?? s,
    markers: /** @type {string[]} */ (markers),
  };
}

/**
 * Normalize a raw policy document.
 *
 * @param {string | Uint8Array} input raw JSON text or UTF-8 bytes
 * @param {NormalizeOptions} options
 * @returns {{ ok: true, value: object, canonical: string } | { ok: false, error: string }}
 */
export function normalizePolicy(input, options) {
  try {
    const { kind, substitute, markers } = readOptions(options);
    const parsed = parseStrictJson(input, LIMITS);
    if (!parsed.ok) {
      return { ok: false, error: POLICY_ERRORS.MALFORMED_JSON };
    }
    const top = parsed.value;
    if (!isPlainObject(top)) {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    const doc = /** @type {Record<string, unknown>} */ (top);
    for (const key of Object.keys(doc)) {
      if (!TOP_KEYS.has(key)) {
        reject(POLICY_ERRORS.UNKNOWN_KEY);
      }
    }
    if (doc.Version !== POLICY_VERSION) {
      reject(POLICY_ERRORS.INVALID_VALUE);
    }
    const rawStatements = isPlainObject(doc.Statement)
      ? [doc.Statement]
      : doc.Statement;
    if (
      !Array.isArray(rawStatements) ||
      rawStatements.length === 0 ||
      rawStatements.length > 64
    ) {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    const statements = /** @type {unknown[]} */ (rawStatements).map((s) =>
      normalizeStatement(s, kind, substitute),
    );
    // Deterministic semantic order: by the JCS text of each statement.
    const keyed = statements.map((s) => ({ s, k: canonicalize(s) ?? "" }));
    keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
    for (let i = 1; i < keyed.length; i += 1) {
      if (keyed[i].k === keyed[i - 1].k) {
        reject(POLICY_ERRORS.DUPLICATE_STATEMENT);
      }
    }
    const sids = statements.filter((s) => "Sid" in s).map((s) => s.Sid);
    if (new Set(sids).size !== sids.length) {
      reject(POLICY_ERRORS.DUPLICATE_STATEMENT);
    }
    const value = {
      Version: POLICY_VERSION,
      Statement: keyed.map(({ s }) => s),
    };
    assertNoMarkers(value, markers);
    const canonical = canonicalize(value);
    if (typeof canonical !== "string") {
      reject(POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
    }
    return { ok: true, value, canonical: /** @type {string} */ (canonical) };
  } catch (error) {
    if (error instanceof PolicyError) {
      return { ok: false, error: error.category };
    }
    return { ok: false, error: POLICY_ERRORS.UNSUPPORTED_STRUCTURE };
  }
}

/**
 * Lowercase hex SHA-256 of the canonical (JCS) UTF-8 bytes.
 *
 * @param {string} canonical
 * @returns {Promise<string>}
 */
export async function policyHash(canonical) {
  const bytes = encodeUtf8Exact(canonical);
  if (bytes === null) {
    throw new TypeError("policyHash requires a Unicode-scalar string");
  }
  const digest = await sha256Bytes(bytes);
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Normalize two documents and compare them. Any difference at all (action,
 * resource, wildcard, principal, condition, statement, effect, Sid) makes
 * `equal` false; there is no "close enough".
 *
 * @param {string | Uint8Array} a
 * @param {NormalizeOptions} aOptions
 * @param {string | Uint8Array} b
 * @param {NormalizeOptions} bOptions
 */
export async function comparePolicies(a, aOptions, b, bOptions) {
  const left = normalizePolicy(a, aOptions);
  const right = normalizePolicy(b, bOptions);
  if (!left.ok || !right.ok) {
    return {
      ok: false,
      equal: false,
      error: !left.ok ? left.error : /** @type {any} */ (right).error,
    };
  }
  const [hashA, hashB] = await Promise.all([
    policyHash(left.canonical),
    policyHash(right.canonical),
  ]);
  return {
    ok: true,
    equal: left.canonical === right.canonical && hashA === hashB,
    hashA,
    hashB,
    canonicalA: left.canonical,
    canonicalB: right.canonical,
  };
}
