import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeStrictBase64Url,
  encodeBase64Url,
  isBase64Url32,
  isBoundedUtf8String,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
  isRfc3339UtcMillis,
  isUnicodeScalarString,
  isUuidV4,
  readExactObject,
  scalarCount,
  utf8ByteLength,
} from "../lib/schema/primitives.mjs";

const B32 = { maxEncodedLength: 43, minBytes: 32, maxBytes: 32 };

test("base64url round-trips against the platform encoder", () => {
  for (let length = 0; length <= 40; length += 1) {
    const bytes = Uint8Array.from(
      { length },
      (_, i) => (i * 37 + length) & 0xff,
    );
    const expected = Buffer.from(bytes).toString("base64url");
    assert.equal(encodeBase64Url(bytes), expected);
    if (length > 0) {
      const decoded = decodeStrictBase64Url(expected, {
        maxEncodedLength: 64,
        minBytes: 1,
        maxBytes: 64,
      });
      assert.deepEqual(decoded, bytes);
    }
  }
});

test("strict base64url: valid values", () => {
  const sha = Buffer.alloc(32, 0xab).toString("base64url");
  assert.equal(sha.length, 43);
  assert.equal(isBase64Url32(sha), true);
  assert.equal(isBase64Url32("_-" + "A".repeat(40) + "A"), true);
  assert.equal(
    decodeStrictBase64Url("AA", {
      maxEncodedLength: 4,
      minBytes: 1,
      maxBytes: 1,
    })?.length,
    1,
  );
});

test("strict base64url: every rejection rule", () => {
  const sha = Buffer.alloc(32, 0xab).toString("base64url");
  const rejected = {
    empty: "",
    padding: sha + "=",
    paddingInside: Buffer.alloc(31, 1).toString("base64"),
    standardPlus: sha.slice(0, 20) + "+" + sha.slice(21),
    standardSlash: sha.slice(0, 20) + "/" + sha.slice(21),
    space: sha.slice(0, 20) + " " + sha.slice(21),
    newline: sha + "\n",
    tab: "\t" + sha.slice(1),
    illegal: sha.slice(0, 42) + "*",
    nonAscii: sha.slice(0, 42) + "é",
    wrongLengthShort: Buffer.alloc(31, 1).toString("base64url"),
    wrongLengthLong: Buffer.alloc(33, 1).toString("base64url"),
    impossibleLength: "A".repeat(41),
    nonCanonicalTrailingBits: sha.slice(0, 42) + "B",
    oversized: "A".repeat(10_000),
  };
  for (const [name, value] of Object.entries(rejected)) {
    assert.equal(isBase64Url32(value), false, name);
  }
  assert.equal(decodeStrictBase64Url(null, B32), null);
  assert.equal(decodeStrictBase64Url(43, B32), null);
  assert.equal(
    decodeStrictBase64Url("A", {
      maxEncodedLength: 8,
      minBytes: 0,
      maxBytes: 8,
    }),
    null,
  );
});

test("Unicode scalar, scalar count and UTF-8 length", () => {
  assert.equal(isUnicodeScalarString("a😀é"), true);
  assert.equal(isUnicodeScalarString("\ud800"), false);
  assert.equal(isUnicodeScalarString("\udc00a"), false);
  assert.equal(isUnicodeScalarString("a\ud83d"), false);
  assert.equal(isUnicodeScalarString(5), false);
  assert.equal(scalarCount("a😀é"), 3);
  const samples = [
    "",
    "a",
    "é",
    "日",
    "😀",
    "a\u0000\u007f\u0080\u07ff\u0800\uffff\u{10000}\u{10ffff}",
  ];
  for (const s of samples) {
    assert.equal(
      utf8ByteLength(s),
      new TextEncoder().encode(s).length,
      JSON.stringify(s),
    );
  }
  assert.equal(isBoundedUtf8String("😀", 1, 4), true);
  assert.equal(isBoundedUtf8String("😀a", 1, 4), false);
  assert.equal(isBoundedUtf8String("", 1, 4), false);
});

test("integers, UUIDs and timestamps", () => {
  assert.equal(isNonNegativeSafeInteger(0), true);
  assert.equal(isNonNegativeSafeInteger(-0), false);
  assert.equal(isNonNegativeSafeInteger(1.5), false);
  assert.equal(isNonNegativeSafeInteger("1"), false);
  assert.equal(isNonNegativeSafeInteger(2 ** 53), false);
  assert.equal(isPositiveSafeInteger(0), false);
  assert.equal(isPositiveSafeInteger(1), true);
  assert.equal(isUuidV4("00000000-0000-4000-8000-000000000000"), true);
  assert.equal(isUuidV4("00000000-0000-4000-7000-000000000000"), false);
  assert.equal(isRfc3339UtcMillis("2024-02-29T23:59:59.999Z"), true);
  assert.equal(isRfc3339UtcMillis("2023-02-29T23:59:59.999Z"), false);
  assert.equal(isRfc3339UtcMillis("2100-02-29T00:00:00.000Z"), false);
  assert.equal(isRfc3339UtcMillis("9999-12-31T23:59:59.999Z"), true);
});

test("readExactObject: exact keys, plain data properties only, fresh record", () => {
  const input = { a: 1, b: 2 };
  const record = readExactObject(input, ["a", "b"]);
  assert.deepEqual({ ...record }, { a: 1, b: 2 });
  assert.equal(Object.getPrototypeOf(record), null);
  assert.equal(readExactObject({ a: 1 }, ["a", "b"]), null);
  assert.equal(readExactObject({ a: 1, b: 2, c: 3 }, ["a", "b"]), null);
  assert.equal(readExactObject([1, 2], ["0", "1"]), null);
  assert.equal(readExactObject(new Map(), []), null);
  assert.equal(readExactObject(null, []), null);
  const parsed = JSON.parse('{"__proto__":1,"b":2}');
  assert.deepEqual({ ...readExactObject(parsed, ["__proto__", "b"]) }.b, 2);
  assert.equal(readExactObject(parsed, ["a", "b"]), null);
});
