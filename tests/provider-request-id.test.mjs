import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { isProviderRequestId } from "../lib/inference/provider-request-id.mjs";
import { validateReceiptSource } from "../lib/server/authenticated-receipt-payload.mjs";
import { parseConverseOutput } from "../lib/server/bedrock-inference.mjs";
import { PROMPT, actor, inferenceResult } from "./helpers/receipt-fixtures.mjs";

// The single provider request ID contract, shared by the Bedrock adapter and
// the receipt layer. Synthetic values only.

const converse = (requestId) => ({
  $metadata: { requestId },
  output: { message: { role: "assistant", content: [{ text: "x" }] } },
  stopReason: "end_turn",
  usage: { inputTokens: 1, outputTokens: 1 },
});
const adapterAccepts = (id) => parseConverseOutput(converse(id)).ok === true;
const receiptAccepts = (id) =>
  validateReceiptSource({
    actor: actor(),
    prompt: PROMPT,
    result: inferenceResult({ providerRequestId: id }),
  }) !== null;

const ACCEPTED = [
  "abcdefgh",
  "0f8fad5b-d9cb-469f-a165-70867728950e",
  "A1.b_c:d-e",
  "Z" + "9".repeat(127),
  "1:2:3:4:5",
];
const REFUSED = {
  "7 characters": "abcdefg",
  "129 characters": "a" + "b".repeat(128),
  "double quote": 'abcd"efgh',
  "single quote": "abcd'efgh",
  backslash: "abcd\\efgh",
  slash: "abcd/efgh",
  space: "abcd efgh",
  tab: "abcd\tefgh",
  newline: "abcdefgh\n",
  "NUL byte": "abcd\u0000efgh",
  "DEL byte": "abcd\u007fefgh",
  "leading dot": ".abcdefgh",
  "leading dash": "-abcdefgh",
  "leading underscore": "_abcdefgh",
  "leading colon": ":abcdefgh",
  "non-ASCII letter": "abcdéfgh",
  "fullwidth digit": "abcd１efgh",
  emoji: "abcd😀efgh",
  plus: "abcd+efgh",
  equals: "abcd=efgh",
  empty: "",
};

test("boundaries: 7 refused, 8 accepted, 128 accepted, 129 refused", () => {
  assert.equal(isProviderRequestId("a".repeat(7)), false);
  assert.equal(isProviderRequestId("a".repeat(8)), true);
  assert.equal(isProviderRequestId("a".repeat(128)), true);
  assert.equal(isProviderRequestId("a".repeat(129)), false);
});

test("accepted and refused values are identical for the adapter and the receipt layer", () => {
  for (const id of ACCEPTED) {
    assert.equal(isProviderRequestId(id), true, id);
    assert.equal(adapterAccepts(id), true, `adapter ${id}`);
    assert.equal(receiptAccepts(id), true, `receipt ${id}`);
  }
  for (const [name, id] of Object.entries(REFUSED)) {
    assert.equal(isProviderRequestId(id), false, name);
    assert.equal(adapterAccepts(id), false, `adapter ${name}`);
    assert.equal(receiptAccepts(id), false, `receipt ${name}`);
  }
});

test("a valid adapter output is accepted unchanged by the receipt layer", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const parsed = parseConverseOutput(converse(id));
  assert.equal(parsed.ok, true);
  const source = validateReceiptSource({
    actor: actor(),
    prompt: PROMPT,
    result: { ...parsed.value },
  });
  assert.equal(source.result.providerRequestId, id);
});

test("total: never throws for any value", () => {
  for (const value of [
    null,
    undefined,
    0,
    12345678,
    {},
    [],
    Symbol("x"),
    () => "abcdefgh",
    { toString: () => "abcdefgh" },
    new String("abcdefgh"),
    10n,
  ]) {
    assert.equal(isProviderRequestId(value), false);
  }
});

test("only one provider request ID pattern exists in application code", () => {
  const root = new URL("..", import.meta.url).pathname;
  const walk = (dir) =>
    readdirSync(join(root, dir)).flatMap((name) => {
      const path = join(dir, name);
      return statSync(join(root, path)).isDirectory()
        ? walk(path)
        : /\.(mjs|ts|tsx)$/.test(name)
          ? [path]
          : [];
    });
  const found = [...walk("lib"), ...walk("app")].filter((path) =>
    /PROVIDER_REQUEST_ID\s*=|\\x21-\\x7e/.test(
      readFileSync(join(root, path), "utf8"),
    ),
  );
  assert.deepEqual(found, ["lib/inference/provider-request-id.mjs"]);
});
