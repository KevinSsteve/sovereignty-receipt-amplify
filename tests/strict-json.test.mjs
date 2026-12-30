import assert from "node:assert/strict";
import test from "node:test";

import {
  parseStrictJson,
  scanStrictJsonText,
} from "../lib/schema/strict-json.mjs";

const LIMITS = Object.freeze({
  maxBytes: 32 * 1024,
  maxDepth: 8,
  maxKeys: 64,
  maxKeyScalars: 128,
  integersOnly: false,
});
const parse = (text, limits = LIMITS) => parseStrictJson(text, limits);
const err = (text, limits) => parse(text, limits).error;

function nested(depth) {
  return "{" + '"a":{'.repeat(depth - 1) + "}".repeat(depth - 1) + "}";
}

test("valid nested JSON parses to the same value as JSON.parse", () => {
  const text =
    '{"a":[1,-2,0,true,false,null,"x"],"b":{"c":{"d":"\\u00e9\\n\\t\\"\\\\\\/"}}, "e": 1.5e3}';
  const result = parse(text);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, JSON.parse(text));
  assert.equal(parse('  "s" ').ok, true);
  assert.equal(parse("[]").ok, true);
  assert.equal(parse("{}").ok, true);
});

test("duplicate keys are rejected at every depth, after escape decoding", () => {
  assert.equal(err('{"a":1,"a":2}'), "DUPLICATE_KEY");
  assert.equal(err('{"x":{"a":1,"b":2,"a":3}}'), "DUPLICATE_KEY");
  assert.equal(err('{"x":[{"a":1},{"b":1,"b":1}]}'), "DUPLICATE_KEY");
  assert.equal(err('{"a":1,"\\u0061":2}'), "DUPLICATE_KEY");
  assert.equal(err('{"\\u00e9":1,"é":2}'), "DUPLICATE_KEY");
  assert.equal(err('{"\\ud83d\\ude00":1,"😀":2}'), "DUPLICATE_KEY");
  assert.equal(err('{"__proto__":1,"__proto__":2}'), "DUPLICATE_KEY");
  // The same key in sibling objects is not a duplicate.
  assert.equal(parse('{"x":{"a":1},"y":{"a":1}}').ok, true);
  // Case differs: not a duplicate.
  assert.equal(parse('{"a":1,"A":2}').ok, true);
});

test("malformed syntax, escapes and trailing data are rejected", () => {
  const cases = [
    "",
    " ",
    "{",
    "}",
    '{"a"}',
    '{"a":}',
    '{"a":1,}',
    "[1,]",
    "[1 2]",
    "{a:1}",
    "{'a':1}",
    '"\\x41"',
    '"\\u12G4"',
    '"\\u12"',
    '"\\u',
    '"\\',
    '"abc',
    "01",
    "1.",
    ".5",
    "-",
    "1e",
    "+1",
    "NaN",
    "Infinity",
    "tru",
    "nul",
    "null x",
    '{"a":1}{"b":2}',
    '{"a":1} x',
    "/* c */ {}",
    "\ufeff{}",
    '{"a":1}\u00a0',
  ];
  for (const text of cases) {
    assert.equal(err(text), "MALFORMED_JSON", JSON.stringify(text));
  }
});

test("unescaped control characters are rejected; escaped ones are fine", () => {
  for (let code = 0; code < 0x20; code += 1) {
    assert.equal(
      err(`"a${String.fromCharCode(code)}b"`),
      "MALFORMED_JSON",
      String(code),
    );
  }
  assert.equal(parse('"a\\u0000b\\u001f"').ok, true);
  assert.equal(parse('"a\u007fb"').ok, true);
});

test("lone and mismatched surrogates are rejected; valid pairs are kept", () => {
  assert.equal(err('"\\ud800"'), "INVALID_UNICODE");
  assert.equal(err('"\\udc00"'), "INVALID_UNICODE");
  assert.equal(err('"\\ud800x"'), "INVALID_UNICODE");
  assert.equal(err('"\\ud800\\u0041"'), "INVALID_UNICODE");
  assert.equal(err('"\\ud800\\ud800"'), "INVALID_UNICODE");
  assert.equal(err('"\\ude00\\ud83d"'), "INVALID_UNICODE");
  assert.equal(err('{"\\udfff":1}'), "INVALID_UNICODE");
  // Raw lone surrogates in a JavaScript string input.
  assert.equal(err('"\ud800"'), "INVALID_UNICODE");
  assert.equal(err('"\udc00"'), "INVALID_UNICODE");
  assert.equal(err('"\ude00\ud83d"'), "INVALID_UNICODE");

  const escaped = parse('"\\ud83d\\ude00"');
  assert.equal(escaped.ok, true);
  assert.equal(escaped.value, "\u{1f600}");
  assert.equal([...escaped.value].length, 1);
  const raw = parse('"\u{1f600}"');
  assert.equal(raw.value, "\u{1f600}");
  // Incomplete escape after a high surrogate is malformed or invalid, never accepted.
  assert.equal(parse('"\\ud83d\\u"').ok, false);
});

test("byte input: invalid UTF-8 is rejected, valid UTF-8 accepted", () => {
  const ok = new TextEncoder().encode('{"p":"é😀"}');
  assert.equal(parse(ok).ok, true);
  assert.equal(
    parse(new Uint8Array([0x22, 0xc3, 0x22])).error,
    "INVALID_UNICODE",
  );
  assert.equal(
    parse(new Uint8Array([0x22, 0xed, 0xa0, 0x80, 0x22])).error,
    "INVALID_UNICODE",
  );
  assert.equal(parse(new Uint8Array([0xff])).error, "INVALID_UNICODE");
  // A UTF-8 BOM is kept and then rejected as non-JSON.
  assert.equal(
    parse(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d])).error,
    "MALFORMED_JSON",
  );
  assert.equal(parse(123).error, "MALFORMED_JSON");
  assert.equal(parse(null).error, "MALFORMED_JSON");
  assert.equal(parse({}).error, "MALFORMED_JSON");
});

test("raw size limit is checked before scanning", () => {
  const small = { ...LIMITS, maxBytes: 16 };
  assert.equal(parse('"' + "a".repeat(14) + '"', small).ok, true);
  assert.equal(err('"' + "a".repeat(15) + '"', small), "TOO_LARGE");
  // Bytes, not UTF-16 units: 6 x "é" = 12 bytes + 2 quotes = 14 bytes.
  assert.equal(parse('"' + "é".repeat(7) + '"', small).ok, true);
  assert.equal(err('"' + "é".repeat(8) + '"', small), "TOO_LARGE");
  assert.equal(err(new Uint8Array(17).fill(0x20), small), "TOO_LARGE");
  // A 10 MB body is refused without scanning.
  assert.equal(err("[" + "1,".repeat(5_000_000) + "1]"), "TOO_LARGE");
});

test("depth 8 is accepted and depth 9 rejected, for objects and arrays", () => {
  assert.equal(parse(nested(8)).ok, true);
  assert.equal(err(nested(9)), "LIMIT_EXCEEDED");
  assert.equal(parse("[".repeat(8) + "]".repeat(8)).ok, true);
  assert.equal(err("[".repeat(9) + "]".repeat(9)), "LIMIT_EXCEEDED");
  // Adversarial depth is refused before any deep recursion.
  assert.equal(err("[".repeat(10_000) + "]".repeat(10_000)), "LIMIT_EXCEEDED");
  assert.equal(
    err('{"a":'.repeat(5000) + "1" + "}".repeat(5000)),
    "LIMIT_EXCEEDED",
  );
});

test("more than 64 keys in total is rejected", () => {
  const keys = (n) =>
    "{" + Array.from({ length: n }, (_, i) => `"k${i}":0`).join(",") + "}";
  assert.equal(parse(keys(64)).ok, true);
  assert.equal(err(keys(65)), "LIMIT_EXCEEDED");
  // Counted across nested objects too.
  const split =
    "{" +
    Array.from({ length: 33 }, (_, i) => `"a${i}":0`).join(",") +
    ',"n":{' +
    Array.from({ length: 31 }, (_, i) => `"b${i}":0`).join(",") +
    "}}";
  assert.equal(err(split), "LIMIT_EXCEEDED");
});

test("a key longer than 128 Unicode scalars is rejected", () => {
  assert.equal(parse(`{"${"k".repeat(128)}":1}`).ok, true);
  assert.equal(err(`{"${"k".repeat(129)}":1}`), "LIMIT_EXCEEDED");
  // Scalars, not UTF-16 units: 128 emoji are 256 code units but 128 scalars.
  assert.equal(parse(`{"${"😀".repeat(128)}":1}`).ok, true);
  assert.equal(err(`{"${"😀".repeat(129)}":1}`), "LIMIT_EXCEEDED");
});

test("__proto__, constructor and prototype keys are inert own properties", () => {
  const result = parse(
    '{"__proto__":{"polluted":1},"constructor":{"prototype":{"x":1}}}',
  );
  assert.equal(result.ok, true);
  assert.equal(Object.getPrototypeOf(result.value), Object.prototype);
  assert.ok(Object.hasOwn(result.value, "__proto__"));
  assert.equal(result.value.__proto__ !== Object.prototype, true);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal({}.x, undefined);
});

test("numbers: non-finite and unsafe integers rejected; integersOnly mode", () => {
  assert.equal(err("1e400"), "NUMBER_NOT_ALLOWED");
  assert.equal(err("-1e400"), "NUMBER_NOT_ALLOWED");
  assert.equal(err("9007199254740992"), "NUMBER_NOT_ALLOWED");
  assert.equal(err("-9007199254740992"), "NUMBER_NOT_ALLOWED");
  assert.equal(parse("9007199254740991").ok, true);
  assert.equal(err("1" + "0".repeat(500)), "NUMBER_NOT_ALLOWED");
  const ints = { ...LIMITS, integersOnly: true };
  assert.equal(parse("[0,-1,42]", ints).ok, true);
  assert.equal(err("1.0", ints), "NUMBER_NOT_ALLOWED");
  assert.equal(err("1e2", ints), "NUMBER_NOT_ALLOWED");
  assert.equal(err("1E2", ints), "NUMBER_NOT_ALLOWED");
  // -0 is lexically an integer; the schemas reject it where it matters.
  assert.equal(Object.is(parse("-0", ints).value, -0), true);
});

test("failures carry only a fixed category", () => {
  const secret = "synthetic-secret-value";
  for (const text of [
    `{"${secret}":1,"${secret}":2}`,
    `"${secret}`,
    `{"a":"\\ud800${secret}"}`,
  ]) {
    const result = parse(text);
    assert.equal(result.ok, false);
    assert.deepEqual(Object.keys(result).sort(), ["error", "ok"]);
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
});

test("the scanner itself enforces each rule, independent of JSON.parse", () => {
  const scan = (text) => scanStrictJsonText(text, LIMITS);
  for (let code = 0; code < 0x20; code += 1) {
    assert.equal(
      scan(`"a${String.fromCharCode(code)}b"`),
      "MALFORMED_JSON",
      String(code),
    );
  }
  assert.equal(scan('{"a":1,"\\u0061":2}'), "DUPLICATE_KEY");
  assert.equal(scan('"\\ud800"'), "INVALID_UNICODE");
  assert.equal(scan('"\\x41"'), "MALFORMED_JSON");
  assert.equal(scan("[1,]"), "MALFORMED_JSON");
  assert.equal(scan("{} x"), "MALFORMED_JSON");
  assert.equal(scan(nested(9)), "LIMIT_EXCEEDED");
  assert.equal(scan("1e400"), "NUMBER_NOT_ALLOWED");
  assert.equal(scan('{"a":[1,{"b":null}]}'), null);
});
