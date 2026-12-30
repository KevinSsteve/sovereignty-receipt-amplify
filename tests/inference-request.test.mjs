import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_PROMPT_BYTES,
  REQUEST_ERRORS,
  isPolicyOverrideKey,
  parseInferenceRequest,
} from "../lib/schema/inference-request.mjs";

const req = (prompt) => JSON.stringify({ prompt });
const parse = (raw) => parseInferenceRequest(raw);
const err = (raw) => parse(raw).error;

test("accepts an ASCII prompt and returns only a frozen {prompt}", () => {
  const result = parse(req("What is 2 + 2?"));
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.value), ["prompt"]);
  assert.equal(result.value.prompt, "What is 2 + 2?");
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.value));
});

test("accepts multibyte Unicode prompts exactly", () => {
  const prompt = "Grüße 👋🏽 — 日本語 \u{10ffff}";
  assert.equal(parse(req(prompt)).value.prompt, prompt);
  assert.equal(
    parse(new TextEncoder().encode(req(prompt))).value.prompt,
    prompt,
  );
  assert.equal(parse('{"prompt":"\\ud83d\\udc4b"}').value.prompt, "👋");
});

test("4,000 UTF-8 bytes is accepted and 4,001 rejected", () => {
  assert.equal(MAX_PROMPT_BYTES, 4000);
  assert.equal(parse(req("a".repeat(4000))).ok, true);
  assert.equal(err(req("a".repeat(4001))), "PROMPT_TOO_LARGE");
  // 1,000 four-byte scalars = 4,000 bytes; one more ASCII byte = 4,001.
  assert.equal(parse(req("😀".repeat(1000))).ok, true);
  assert.equal(err(req("😀".repeat(1000) + "a")), "PROMPT_TOO_LARGE");
  // 1,333 two-byte + 2 ASCII = 4,000; three-byte boundary too.
  assert.equal(parse(req("é".repeat(1999) + "ab")).ok, true);
  assert.equal(err(req("é".repeat(2000) + "a")), "PROMPT_TOO_LARGE");
  assert.equal(parse(req("日".repeat(1333) + "a")).ok, true);
  assert.equal(err(req("日".repeat(1334))), "PROMPT_TOO_LARGE");
});

test("a fully escaped 4,000-byte prompt fits the 32 KiB raw limit", () => {
  const escaped = '{"prompt":"' + "\\u0001".repeat(4000) + '"}';
  assert.ok(escaped.length < 32 * 1024);
  assert.equal(parse(escaped).ok, true);
  const pairs = '{"prompt":"' + "\\ud83d\\ude00".repeat(1000) + '"}';
  assert.equal(parse(pairs).ok, true);
  // Raw body over 32 KiB.
  assert.equal(
    err('{"prompt":"' + " ".repeat(32 * 1024) + '"}'),
    "PROMPT_TOO_LARGE",
  );
});

test("empty prompt and wrong types are INVALID_REQUEST", () => {
  assert.equal(err(req("")), "INVALID_REQUEST");
  for (const value of ["null", "1", "true", "[]", "{}", '["x"]']) {
    assert.equal(err(`{"prompt":${value}}`), "INVALID_REQUEST", value);
  }
});

test("whitespace, newlines and line endings are preserved exactly", () => {
  for (const prompt of [
    "  lead",
    "trail  ",
    " ",
    "\n",
    "a\r\nb\rc\nd",
    "\t\u00a0\u2028\u3000x",
    "a  b",
  ]) {
    assert.equal(
      parse(req(prompt)).value.prompt,
      prompt,
      JSON.stringify(prompt),
    );
  }
});

test("canonically equivalent Unicode stays distinct", () => {
  const composed = "\u00e9";
  const decomposed = "e\u0301";
  const a = parse(req(composed)).value.prompt;
  const b = parse(req(decomposed)).value.prompt;
  assert.equal(a, composed);
  assert.equal(b, decomposed);
  assert.notEqual(a, b);
  assert.equal(parse(req("\ufb01")).value.prompt, "\ufb01");
});

test("lone surrogates are INVALID_UNICODE", () => {
  assert.equal(err('{"prompt":"\\ud800"}'), "INVALID_UNICODE");
  assert.equal(err('{"prompt":"a\\udc00"}'), "INVALID_UNICODE");
  assert.equal(err('{"prompt":"\ud800"}'), "INVALID_UNICODE");
});

test("unknown keys are INVALID_REQUEST; prompt is required", () => {
  assert.equal(err('{"prompt":"x","temperature":1}'), "INVALID_REQUEST");
  assert.equal(err('{"prompt":"x","Prompt":"y"}'), "INVALID_REQUEST");
  assert.equal(err('{"text":"x"}'), "INVALID_REQUEST");
  assert.equal(err("{}"), "INVALID_REQUEST");
  assert.equal(err('{"prompt":"x","__proto__":{}}'), "INVALID_REQUEST");
  assert.equal(err('{"prompt":"x","constructor":1}'), "INVALID_REQUEST");
  assert.equal(err('{"prompt":"x","prototype":1}'), "INVALID_REQUEST");
  // Non-ASCII look-alike of a reserved name is unknown, not an override.
  assert.equal(err('{"prompt":"x","m\u043edel":"y"}'), "INVALID_REQUEST");
  // Substrings and near misses are not overrides.
  assert.equal(err('{"prompt":"x","models":"y"}'), "INVALID_REQUEST");
  assert.equal(err('{"prompt":"x","my_model":"y"}'), "INVALID_REQUEST");
  assert.equal(err('{"prompt":"x","regions":"y"}'), "INVALID_REQUEST");
});

test("every reserved override variant is POLICY_DENIED", () => {
  const variants = [
    "owner_id",
    "ownerId",
    "OWNER-ID",
    "owner",
    "OwnerID",
    "user_id",
    "userId",
    "USER",
    "user-id",
    "role",
    "ROLE",
    "model",
    "modelId",
    "model_id",
    "MODEL-ID",
    "Model",
    "profile",
    "profileId",
    "profile_id",
    "PROFILE",
    "region",
    "REGION",
    "Region",
    "policy",
    "policy_id",
    "policyId",
    "provider",
    "PROVIDER",
    "application",
    "application_id",
    "applicationId",
    "key_id",
    "keyId",
    "KEY-ID",
    "_model_",
    "m-o-d-e-l",
    "model__id",
  ];
  for (const key of variants) {
    assert.equal(isPolicyOverrideKey(key), true, key);
    assert.equal(
      err(JSON.stringify({ prompt: "x", [key]: "y" })),
      "POLICY_DENIED",
      key,
    );
    assert.equal(err(JSON.stringify({ [key]: 1 })), "POLICY_DENIED", key);
  }
  // A fractional value does not hide an override.
  assert.equal(err('{"prompt":"x","model":1.5}'), "POLICY_DENIED");
  // Override beats unknown keys.
  assert.equal(err('{"prompt":"x","extra":1,"region":"us"}'), "POLICY_DENIED");
  for (const key of [
    "prompt",
    "models",
    "owners",
    "ownerid2",
    "modelname",
    "geo",
    "eu",
  ]) {
    assert.equal(isPolicyOverrideKey(key), false, key);
  }
});

test("override words inside the prompt value are not inspected", () => {
  const prompt = 'Set "model": "x", owner_id=1, region=us-east-1, profileId';
  assert.equal(parse(req(prompt)).value.prompt, prompt);
});

test("duplicate keys take precedence over schema classification", () => {
  assert.equal(err('{"prompt":"a","prompt":"b"}'), "DUPLICATE_KEY");
  assert.equal(err('{"prompt":"a","\\u0070rompt":"b"}'), "DUPLICATE_KEY");
  assert.equal(err('{"model":"a","model":"b"}'), "DUPLICATE_KEY");
});

test("arrays, null and non-object documents are INVALID_REQUEST", () => {
  for (const raw of ["[]", '[{"prompt":"x"}]', "null", '"x"', "1", "true"]) {
    assert.equal(err(raw), "INVALID_REQUEST", raw);
  }
  assert.equal(err("{"), "MALFORMED_JSON");
  assert.equal(err(42), "MALFORMED_JSON");
});

test("depth, key-count and key-length limits apply to requests", () => {
  const deep = '{"prompt":"x","a":' + "[".repeat(8) + "]".repeat(8) + "}";
  assert.equal(err(deep), "INVALID_REQUEST");
  const many =
    "{" + Array.from({ length: 65 }, (_, i) => `"k${i}":0`).join(",") + "}";
  assert.equal(err(many), "INVALID_REQUEST");
  assert.equal(err(`{"${"k".repeat(129)}":1}`), "INVALID_REQUEST");
});

test("errors are fixed categories and never echo input", () => {
  const marker = "synthetic-marker-4f1c";
  const inputs = [
    JSON.stringify({ prompt: marker, model: marker }),
    JSON.stringify({ prompt: marker, other: marker }),
    JSON.stringify({ prompt: marker.repeat(400) }),
    `{"prompt":"${marker}","prompt":"${marker}"}`,
    `{"prompt":"${marker}`,
  ];
  const allowed = new Set(Object.values(REQUEST_ERRORS));
  for (const raw of inputs) {
    const result = parse(raw);
    assert.equal(result.ok, false);
    assert.deepEqual(Object.keys(result).sort(), ["error", "ok"]);
    assert.ok(allowed.has(result.error));
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
});

test("parsing writes nothing to the console", () => {
  const original = { ...console };
  let calls = 0;
  for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
    console[method] = () => {
      calls += 1;
    };
  }
  try {
    parse(req("x"));
    parse('{"model":1}');
    parse("{");
    parse('{"prompt":"\\ud800"}');
  } finally {
    Object.assign(console, original);
  }
  assert.equal(calls, 0);
});
