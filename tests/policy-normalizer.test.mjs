import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import canonicalize from "canonicalize";
import {
  MAX_POLICY_BYTES,
  POLICY_ERRORS,
  POLICY_KINDS,
  comparePolicies,
  normalizePolicy,
  policyHash,
} from "../lib/security/policy-normalizer.mjs";

const ID = { kind: POLICY_KINDS.IDENTITY };
const TRUST = { kind: POLICY_KINDS.TRUST };

const base = () => ({
  Version: "2012-10-17",
  Statement: [
    {
      Sid: "One",
      Effect: "Allow",
      Action: ["kms:Sign"],
      Resource: ["arn:aws:kms:eu-west-1:ACCOUNT:key/k1"],
      Condition: {
        StringEquals: { "kms:SigningAlgorithm": ["ECDSA_SHA_256"] },
      },
    },
    {
      Sid: "Two",
      Effect: "Allow",
      Action: ["logs:PutLogEvents", "logs:CreateLogStream"],
      Resource: [
        "arn:aws:logs:eu-west-1:ACCOUNT:log-group:b:log-stream:*",
        "arn:aws:logs:eu-west-1:ACCOUNT:log-group:a:log-stream:*",
      ],
    },
  ],
});

const norm = (doc, options = ID) =>
  normalizePolicy(typeof doc === "string" ? doc : JSON.stringify(doc), options);
const canon = (doc, options = ID) => {
  const r = norm(doc, options);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.canonical;
};
const errorOf = (doc, options = ID) => {
  const r = norm(doc, options);
  assert.equal(r.ok, false);
  return r.error;
};

test("reordered statements, actions and resources normalize identically", () => {
  const a = base();
  const b = base();
  b.Statement.reverse();
  b.Statement[0].Action.reverse();
  b.Statement[0].Resource.reverse();
  assert.equal(canon(a), canon(b));
  // Key order inside objects is irrelevant too.
  const c = {
    Statement: a.Statement.map((s) =>
      Object.fromEntries(Object.entries(s).reverse()),
    ),
    Version: a.Version,
  };
  assert.equal(canon(a), canon(c));
});

test("singleton strings and one-element arrays are the same; a single Statement object is allowed", () => {
  const a = base();
  const b = base();
  b.Statement[0].Action = "kms:Sign";
  b.Statement[0].Resource = "arn:aws:kms:eu-west-1:ACCOUNT:key/k1";
  b.Statement[0].Condition.StringEquals["kms:SigningAlgorithm"] =
    "ECDSA_SHA_256";
  assert.equal(canon(a), canon(b));
  const single = { Version: "2012-10-17", Statement: base().Statement[0] };
  const list = { Version: "2012-10-17", Statement: [base().Statement[0]] };
  assert.equal(canon(single), canon(list));
});

test("output is RFC 8785 text and the hash is lowercase hex SHA-256 of its UTF-8 bytes", async () => {
  const c = canon(base());
  assert.equal(c, canonicalize(JSON.parse(c)));
  const hash = await policyHash(c);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(
    hash,
    createHash("sha256").update(Buffer.from(c, "utf8")).digest("hex"),
  );
  assert.equal(await policyHash(canon(base())), hash);
});

test("duplicate JSON keys, malformed JSON and oversize input are rejected", () => {
  const text = JSON.stringify(base());
  const dup = text.replace('"Sid":"One"', '"Sid":"One","Sid":"Uno"');
  assert.equal(errorOf(dup), POLICY_ERRORS.MALFORMED_JSON);
  assert.equal(errorOf(text + "x"), POLICY_ERRORS.MALFORMED_JSON);
  assert.equal(errorOf("{"), POLICY_ERRORS.MALFORMED_JSON);
  const big = base();
  big.Statement[1].Resource = Array.from(
    { length: 60 },
    (_, i) =>
      `arn:aws:logs:eu-west-1:ACCOUNT:log-group:${"g".repeat(150)}${i}:log-stream:*`,
  );
  assert.ok(JSON.stringify(big).length > MAX_POLICY_BYTES);
  assert.equal(errorOf(big), POLICY_ERRORS.MALFORMED_JSON);
});

test("unknown policy keys are rejected, never ignored", () => {
  assert.equal(errorOf({ ...base(), Id: "x" }), POLICY_ERRORS.UNKNOWN_KEY);
  const s = base();
  s.Statement[0].Resources = ["*"];
  assert.equal(errorOf(s), POLICY_ERRORS.UNKNOWN_KEY);
  const op = base();
  op.Statement[0].Condition = { StringEqualz: { "kms:SigningAlgorithm": "x" } };
  assert.equal(errorOf(op), POLICY_ERRORS.UNKNOWN_KEY);
  const trust = {
    Version: "2012-10-17",
    Statement: [
      { Effect: "Allow", Principal: { Robot: "x" }, Action: "sts:AssumeRole" },
    ],
  };
  assert.equal(errorOf(trust, TRUST), POLICY_ERRORS.UNKNOWN_KEY);
});

test("unsupported or ambiguous structures are rejected", () => {
  const both = base();
  both.Statement[0].NotAction = ["kms:Verify"];
  assert.equal(errorOf(both), POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  const neither = base();
  delete neither.Statement[0].Action;
  assert.equal(errorOf(neither), POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  const twoResources = base();
  twoResources.Statement[0].NotResource = ["*"];
  assert.equal(errorOf(twoResources), POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  const principalInIdentity = base();
  principalInIdentity.Statement[0].Principal = "*";
  assert.equal(
    errorOf(principalInIdentity),
    POLICY_ERRORS.UNSUPPORTED_STRUCTURE,
  );
  const resourceInTrust = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: { Service: "x.amazonaws.com" },
        Action: "sts:AssumeRole",
        Resource: "*",
      },
    ],
  };
  assert.equal(
    errorOf(resourceInTrust, TRUST),
    POLICY_ERRORS.UNSUPPORTED_STRUCTURE,
  );
  assert.equal(
    errorOf({ ...base(), Version: "2008-10-17" }),
    POLICY_ERRORS.INVALID_VALUE,
  );
  assert.equal(
    errorOf({ Statement: base().Statement }),
    POLICY_ERRORS.INVALID_VALUE,
  );
  assert.equal(
    errorOf({ Version: "2012-10-17", Statement: [] }),
    POLICY_ERRORS.UNSUPPORTED_STRUCTURE,
  );
  const effect = base();
  effect.Statement[0].Effect = "allow";
  assert.equal(errorOf(effect), POLICY_ERRORS.INVALID_VALUE);
  const bool = base();
  bool.Statement[0].Condition = { Bool: { "aws:SecureTransport": true } };
  assert.equal(errorOf(bool), POLICY_ERRORS.INVALID_VALUE);
  const emptyCondition = base();
  emptyCondition.Statement[0].Condition = {};
  assert.equal(errorOf(emptyCondition), POLICY_ERRORS.UNSUPPORTED_STRUCTURE);
  const badAction = base();
  badAction.Statement[0].Action = ["kms Sign"];
  assert.equal(errorOf(badAction), POLICY_ERRORS.INVALID_VALUE);
});

test("duplicate values, statements and Sids are rejected", () => {
  const values = base();
  values.Statement[0].Action = ["kms:Sign", "kms:Sign"];
  assert.equal(errorOf(values), POLICY_ERRORS.DUPLICATE_VALUE);
  const statements = base();
  statements.Statement.push(structuredClone(statements.Statement[0]));
  assert.equal(errorOf(statements), POLICY_ERRORS.DUPLICATE_STATEMENT);
  const sids = base();
  sids.Statement[1].Sid = "One";
  assert.equal(errorOf(sids), POLICY_ERRORS.DUPLICATE_STATEMENT);
});

test("Action vs NotAction, Resource vs NotResource, Principal vs NotPrincipal stay distinct", () => {
  const a = base();
  const notAction = base();
  notAction.Statement[0].NotAction = notAction.Statement[0].Action;
  delete notAction.Statement[0].Action;
  assert.notEqual(canon(a), canon(notAction));
  assert.ok(canon(notAction).includes('"NotAction":["kms:Sign"]'));
  assert.ok(!canon(notAction).includes('"Action":["kms:Sign"]'));

  const notResource = base();
  notResource.Statement[0].NotResource = notResource.Statement[0].Resource;
  delete notResource.Statement[0].Resource;
  assert.notEqual(canon(a), canon(notResource));
  assert.ok(canon(notResource).includes('"NotResource":'));

  const trust = (key) => ({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        [key]: { Service: "amplifygen3.amazonaws.com" },
        Action: "sts:AssumeRole",
      },
    ],
  });
  assert.notEqual(
    canon(trust("Principal"), TRUST),
    canon(trust("NotPrincipal"), TRUST),
  );
  assert.ok(canon(trust("NotPrincipal"), TRUST).includes('"NotPrincipal":'));
});

test("Effect, every condition operator, key and value, and Sid are preserved", () => {
  const ref = canon(base());
  const mutations = [
    (d) => (d.Statement[0].Effect = "Deny"),
    (d) => delete d.Statement[0].Condition,
    (d) =>
      (d.Statement[0].Condition = {
        StringLike: { "kms:SigningAlgorithm": ["ECDSA_SHA_256"] },
      }),
    (d) =>
      (d.Statement[0].Condition = {
        StringEquals: { "kms:MessageType": ["ECDSA_SHA_256"] },
      }),
    (d) =>
      (d.Statement[0].Condition.StringEquals["kms:SigningAlgorithm"] = [
        "ECDSA_SHA_384",
      ]),
    (d) =>
      d.Statement[0].Condition.StringEquals["kms:SigningAlgorithm"].push(
        "ECDSA_SHA_384",
      ),
    (d) =>
      (d.Statement[0].Condition.StringEqualsIfExists = {
        "kms:KeySpec": ["ECC_NIST_P256"],
      }),
    (d) => (d.Statement[0].Sid = "Renamed"),
    (d) => delete d.Statement[0].Sid,
    (d) => d.Statement[0].Action.push("kms:Verify"),
    (d) => (d.Statement[0].Action = ["kms:*"]),
    (d) => (d.Statement[0].Resource = ["*"]),
    (d) =>
      d.Statement.push({
        Effect: "Allow",
        Action: "s3:GetObject",
        Resource: "arn:aws:s3:::b/*",
      }),
  ];
  for (const mutate of mutations) {
    const d = base();
    mutate(d);
    assert.notEqual(canon(d), ref, mutate.toString());
  }
  assert.ok(ref.includes('"Sid":"One"'));
});

test("substitution replaces only exact whole strings and leftover markers fail", () => {
  const doc = base();
  const key = "arn:aws:kms:eu-west-1:ACCOUNT:key/k1";
  const substitutions = new Map([[key, "<<ENV:KMS_KEY_ARN>>"]]);
  const out = canon(doc, { ...ID, substitutions });
  assert.ok(out.includes('"<<ENV:KMS_KEY_ARN>>"'));
  assert.ok(!out.includes(key));
  // A longer string containing the value is not touched.
  const longer = base();
  longer.Statement[0].Resource = [`${key}-other`];
  assert.ok(canon(longer, { ...ID, substitutions }).includes(`${key}-other`));
  // A forbidden marker that survives substitution fails normalization.
  assert.equal(
    errorOf(longer, { ...ID, substitutions, forbiddenMarkers: ["key/k1"] }),
    POLICY_ERRORS.UNAPPROVED_ENVIRONMENT_VALUE,
  );
  assert.equal(
    canon(doc, { ...ID, substitutions, forbiddenMarkers: ["key/k1"] }),
    out,
  );
  // Condition values are substituted the same way.
  const cond = base();
  cond.Statement[0].Condition = { ArnEquals: { "aws:SourceArn": [key] } };
  assert.ok(
    canon(cond, { ...ID, substitutions }).includes(
      '"aws:SourceArn":["<<ENV:KMS_KEY_ARN>>"]',
    ),
  );
});

test("options are validated strictly", () => {
  const text = JSON.stringify(base());
  for (const options of [
    undefined,
    {},
    { kind: "resource" },
    { kind: "identity", extra: 1 },
    { kind: "identity", substitutions: { a: "b" } },
    { kind: "identity", substitutions: new Map([["a", "not-a-symbol"]]) },
    { kind: "identity", substitutions: new Map([["", "<<ENV:X>>"]]) },
    { kind: "identity", forbiddenMarkers: [""] },
  ]) {
    assert.deepEqual(normalizePolicy(text, options), {
      ok: false,
      error: POLICY_ERRORS.INVALID_OPTIONS,
    });
  }
});

test("comparePolicies reports equality only for identical normalized documents", async () => {
  const a = JSON.stringify(base());
  const shuffled = base();
  shuffled.Statement.reverse();
  const same = await comparePolicies(a, ID, JSON.stringify(shuffled), ID);
  assert.equal(same.ok, true);
  assert.equal(same.equal, true);
  assert.equal(same.hashA, same.hashB);
  const broader = base();
  broader.Statement[0].Action.push("kms:Verify");
  const diff = await comparePolicies(a, ID, JSON.stringify(broader), ID);
  assert.equal(diff.equal, false);
  assert.notEqual(diff.hashA, diff.hashB);
  const invalid = await comparePolicies(a, ID, "{", ID);
  assert.deepEqual(
    [invalid.ok, invalid.equal, invalid.error],
    [false, false, POLICY_ERRORS.MALFORMED_JSON],
  );
});
