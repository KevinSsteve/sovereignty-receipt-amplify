// Task 10.2: the public inference page `/` (design section 4.1). Pure helper
// tests plus source and built-bundle guards. No browser, no network.

// Tripwires first: installed before any module under test evaluates.
import { consoleCalls, network } from "./helpers/tripwires.mjs";

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { RECEIPT_SOURCE_LIMITS } from "../lib/server/authenticated-receipt-payload.mjs";
import { INFER_FAILURES } from "../lib/server/infer-handler.mjs";
import {
  ERROR_MESSAGES,
  INFER_ENDPOINT,
  MAX_PROMPT_BYTES,
  USAGE_LIMITS,
  buildInferRequest,
  errorView,
  isSubmittablePrompt,
  readInferResponse,
  receiptDownload,
  receiptSummary,
  utf8ByteLength,
} from "../lib/ui/inference-client.mjs";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
function walk(directory, pattern) {
  const out = [];
  if (!existsSync(join(root, directory))) return out;
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory())
      out.push(...walk(path, pattern));
    else if (pattern.test(name)) out.push(path);
  }
  return out;
}

const PAGE = "app/page.tsx";
const FORM = "app/infer-form.tsx";
const HELPERS = "lib/ui/inference-client.mjs";
const REQUEST_ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const PROMPT = "PROMPT-CANARY page prompt";

const guestReceipt = () => ({
  payload: {
    schema_version: "2.0",
    receipt_id: "00000000-0000-4000-8000-000000000001",
    chain_scope: "none",
    sequence: null,
    previous_receipt_hash: null,
    inference: {
      model_id: "openai.gpt-oss-20b-1:0",
      source_region: "eu-west-1",
    },
    policy: { id: "eu-in-region-v1", decision: "allow" },
  },
  receipt_hash: "R".repeat(42) + "A",
  signature: { key_id: "K".repeat(42) + "A" },
});

// ---------------- byte counting ----------------

test("UTF-8 byte counting matches the server for multibyte text", () => {
  assert.equal(utf8ByteLength(""), 0);
  assert.equal(utf8ByteLength("a"), 1);
  assert.equal(utf8ByteLength("é"), 2);
  assert.equal(utf8ByteLength("€"), 3);
  assert.equal(utf8ByteLength("😀"), 4);
  assert.equal(utf8ByteLength("e\u0301"), 3, "combining mark counted apart");
  assert.equal(utf8ByteLength("a€😀"), 8);
  assert.equal("😀".length, 2, "JavaScript length is not the byte count");
});

test("the 4,000-byte limit is the server's limit, inclusive", () => {
  assert.equal(MAX_PROMPT_BYTES, 4000);
  assert.equal(MAX_PROMPT_BYTES, RECEIPT_SOURCE_LIMITS.maxPromptBytes);
  assert.equal(isSubmittablePrompt("a".repeat(4000)), true);
  assert.equal(isSubmittablePrompt("a".repeat(4001)), false);
  assert.equal(isSubmittablePrompt("€".repeat(1333)), true, "3,999 bytes");
  assert.equal(isSubmittablePrompt("€".repeat(1334)), false, "4,002 bytes");
  assert.equal(isSubmittablePrompt("😀".repeat(1000)), true, "4,000 bytes");
  assert.equal(isSubmittablePrompt(`${"😀".repeat(1000)}a`), false);
  assert.equal(isSubmittablePrompt(""), false);
  assert.equal(isSubmittablePrompt("lone \uD800"), false);
  assert.equal(isSubmittablePrompt(42), false);
});

test("the stated limits match the admission migration", () => {
  const migration = read(
    "migrations/20261230120000_create_receipts_and_usage_counters.sql",
  );
  assert.match(
    migration,
    new RegExp(
      `c_guest_limit\\s+constant integer := ${USAGE_LIMITS.guestPerHour};`,
    ),
  );
  assert.match(
    migration,
    new RegExp(
      `c_deployment_limit constant integer := ${USAGE_LIMITS.deploymentPerDay};`,
    ),
  );
});

// ---------------- the request ----------------

test("the request is one same-origin POST with a JSON body of exactly { prompt }", () => {
  const { url, init } = buildInferRequest(PROMPT);
  assert.equal(url, "/api/infer");
  assert.equal(url, INFER_ENDPOINT);
  assert.doesNotMatch(url, /[?#]/, "no query string or fragment");
  assert.equal(init.method, "POST");
  assert.deepEqual(init.headers, { "Content-Type": "application/json" });
  assert.deepEqual(JSON.parse(init.body), { prompt: PROMPT });
  assert.deepEqual(Object.keys(JSON.parse(init.body)), ["prompt"]);
  assert.equal(init.credentials, "same-origin");
  assert.equal(init.cache, "no-store");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.ok(Object.isFrozen(init));
  // The prompt appears only in the body, never in the URL or a header.
  assert.doesNotMatch(url + JSON.stringify(init.headers), /CANARY/);
  const multibyte = buildInferRequest('€😀\n"x"');
  assert.deepEqual(JSON.parse(multibyte.init.body), { prompt: '€😀\n"x"' });
});

// ---------------- responses and the error map ----------------

test("the error map covers exactly the route's stable codes plus two client codes", () => {
  const routeCodes = Object.values(INFER_FAILURES).map((entry) => entry.error);
  assert.deepEqual(
    Object.keys(ERROR_MESSAGES).sort(),
    [...routeCodes, "NETWORK_ERROR", "UNEXPECTED_RESPONSE"].sort(),
  );
  const messages = Object.values(ERROR_MESSAGES);
  assert.equal(new Set(messages).size, messages.length, "one message each");
  for (const message of messages) {
    assert.ok(message.length > 20);
    assert.doesNotMatch(message, /\$\{|undefined|null|Error:|stack/i);
  }
  assert.ok(Object.isFrozen(ERROR_MESSAGES));
});

test("each error code shows its fixed message with the request ID", () => {
  for (const entry of Object.values(INFER_FAILURES)) {
    const view = readInferResponse(entry.status, {
      error: entry.error,
      request_id: REQUEST_ID,
    });
    assert.deepEqual(view, {
      kind: "error",
      code: entry.error,
      message: ERROR_MESSAGES[entry.error],
      requestId: REQUEST_ID,
    });
  }
});

test("raw or unknown errors never appear; malformed request IDs are dropped", () => {
  for (const body of [
    { error: "Error: connect ECONNREFUSED 10.0.0.1" },
    { error: "<script>alert(1)</script>" },
    { message: "raw" },
    "plain text",
    undefined,
    null,
    [],
  ]) {
    const view = readInferResponse(503, body);
    assert.equal(view.code, "UNEXPECTED_RESPONSE");
    assert.equal(view.message, ERROR_MESSAGES.UNEXPECTED_RESPONSE);
    assert.doesNotMatch(JSON.stringify(view), /ECONNREFUSED|script|raw/);
  }
  for (const id of ["x", REQUEST_ID.toUpperCase(), 42, `${REQUEST_ID} `]) {
    assert.equal(
      readInferResponse(429, { error: "RATE_LIMITED", request_id: id })
        .requestId,
      null,
    );
  }
  // The header supplies the ID when the body has none.
  assert.equal(readInferResponse(503, {}, REQUEST_ID).requestId, REQUEST_ID);
  assert.equal(
    errorView("NETWORK_ERROR").message,
    ERROR_MESSAGES.NETWORK_ERROR,
  );
  assert.equal(errorView("toString").code, "UNEXPECTED_RESPONSE");
  assert.equal(errorView("__proto__").code, "UNEXPECTED_RESPONSE");
});

test("success requires HTTP 200 and exactly { answer, receipt, persisted }", () => {
  const receipt = guestReceipt();
  assert.deepEqual(
    readInferResponse(200, { answer: "A", receipt, persisted: false }),
    { kind: "success", answer: "A", receipt, persisted: false },
  );
  assert.equal(
    readInferResponse(200, { answer: "", receipt, persisted: true }).kind,
    "success",
  );
  for (const body of [
    { answer: "A", receipt },
    { answer: "A", receipt, persisted: "false" },
    { answer: 1, receipt, persisted: false },
    { answer: "A", receipt: null, persisted: false },
    { answer: "A", receipt, persisted: false, extra: 1 },
    undefined,
  ]) {
    assert.equal(readInferResponse(200, body).kind, "error");
  }
  assert.equal(
    readInferResponse(201, { answer: "A", receipt, persisted: false }).kind,
    "error",
  );
});

test("the receipt summary shows the seven design fields; guests see 'not stored'", () => {
  const guest = receiptSummary(guestReceipt());
  assert.deepEqual(guest, [
    ["Schema", "2.0"],
    ["Policy", "eu-in-region-v1"],
    ["Model", "openai.gpt-oss-20b-1:0"],
    ["Region", "eu-west-1"],
    ["Sequence", "not stored"],
    ["Receipt hash", "R".repeat(42) + "A"],
    ["Key ID", "K".repeat(42) + "A"],
  ]);
  const chained = guestReceipt();
  chained.payload.chain_scope = "user";
  chained.payload.sequence = 7;
  assert.deepEqual(receiptSummary(chained)[4], ["Sequence", "7"]);
  assert.ok(receiptSummary(null).every(([, value]) => value === "unavailable"));
});

test("the download is the receipt JSON, named by a UUID receipt ID only", () => {
  const receipt = guestReceipt();
  const file = receiptDownload(receipt);
  assert.equal(
    file.fileName,
    "sovereignty-receipt-00000000-0000-4000-8000-000000000001.json",
  );
  assert.equal(file.mimeType, "application/json");
  assert.deepEqual(JSON.parse(file.text), receipt);
  const hostile = guestReceipt();
  hostile.payload.receipt_id = "../../etc/passwd";
  assert.equal(
    receiptDownload(hostile).fileName,
    "sovereignty-receipt-receipt.json",
  );
});

// ---------------- source guards ----------------

const STORAGE_OR_URL =
  /localStorage|sessionStorage|indexedDB|document\.cookie|cookieStore|caches\.|history\.(push|replace)State|location\.|URLSearchParams|searchParams|useSearchParams|useRouter|router\.push|sendBeacon|gtag|dataLayer|analytics|posthog|segment|dangerouslySetInnerHTML|next\/script|<script|eval\(|new Function/;

test("the page and form never use storage, the URL or analytics", () => {
  for (const path of [PAGE, FORM, HELPERS]) {
    assert.doesNotMatch(code(path), STORAGE_OR_URL, path);
  }
  // The layout adds no third-party script either.
  assert.doesNotMatch(code("app/layout.tsx"), /<script|next\/script|https?:/);
});

test("the form sends exactly one fetch, built by buildInferRequest, with no retry", () => {
  const form = code(FORM);
  assert.match(read(FORM), /^"use client";$/m);
  assert.equal(form.match(/\bfetch\(/g).length, 1);
  assert.match(form, /const \{ url, init \} = buildInferRequest\(prompt\);/);
  assert.match(form, /await fetch\(url, init as RequestInit\)/);
  assert.doesNotMatch(form, /setInterval|setTimeout|retry|while \(|for \(/i);
  assert.doesNotMatch(form, /XMLHttpRequest|WebSocket|EventSource|axios/);
  // Submit is disabled while pending and while the prompt is not sendable.
  assert.match(
    form,
    /const canSubmit = !pending && isSubmittablePrompt\(prompt\);/,
  );
  assert.match(form, /<button type="submit" disabled=\{!canSubmit\}>/);
  assert.match(form, /if \(!canSubmit\) \{\s*return;\s*\}/);
  // The answer is rendered as text, never as HTML.
  assert.match(form, /\{outcome\.answer\}/);
  // The helper module imports nothing and touches no global state.
  assert.doesNotMatch(code(HELPERS), /\bimport\b|fetch\(|window|document/);
});

test("the page passes only a boolean to the client form; no identity reaches the client", () => {
  const page = code(PAGE);
  assert.doesNotMatch(read(PAGE), /["']use client["']/);
  assert.match(page, /<InferForm signedIn=\{signedIn\} \/>/);
  assert.match(
    page,
    /const signedIn = toPublicSessionView\(identity\)\.authenticated === true;/,
  );
  assert.doesNotMatch(page, /email|userId|fetch\(|lib\/server/);
  assert.doesNotMatch(
    code(FORM),
    /lib\/server|lib\/auth|lib\/inference|process\.env/,
  );
});

test("the page states the claim limitation of design section 14", () => {
  const page = read(PAGE);
  for (const phrase of [
    "not hardware or confidential-computing attestation",
    "that the model ran correctly",
    "the actual",
    "destination Region without separate AWS evidence",
    "that a chain is",
    "EU-only",
    "public key is trustworthy only as far as you trust",
  ]) {
    assert.ok(page.replace(/\s+/g, " ").includes(phrase), phrase);
  }
});

test("/api/infer stays the only inference path; the page adds no API route", () => {
  const routes = walk("app/api", /^route\.(ts|js|mjs)$/).sort();
  assert.deepEqual(routes, [
    "app/api/health/route.ts",
    "app/api/infer/route.ts",
  ]);
  for (const path of [PAGE, FORM]) {
    assert.doesNotMatch(code(path), /["']use server["']/, path);
  }
  // The only server actions remain the sign-in ones.
  assert.deepEqual(
    walk("app", /\.(ts|tsx)$/).filter((path) =>
      /^\s*["']use server["']/m.test(read(path)),
    ),
    ["app/signin/actions.ts"],
  );
});

test("the built client bundle holds no server module or environment variable name", () => {
  const files = walk(".next/static", /\.js$/);
  if (files.length === 0) return; // no build output in this checkout
  const bundle = files.map((path) => read(path)).join("\n");
  assert.match(bundle, /Download receipt JSON/, "the form is in the bundle");
  for (const forbidden of [
    "SOVEREIGNTY_",
    "BEDROCK_MODEL_ID",
    "BEDROCK_REGION",
    "AMPLIFY_BACKEND",
    "receipt-store",
    "receipt-runtime",
    "guest-receipt",
    "infer-handler",
    "usage-admission",
    "guest-pseudonym",
    "@aws-amplifygen3/db-js",
    "client-kms",
    "client-bedrock-runtime",
    "SignCommand",
    "ConverseCommand",
    "createServerAuth",
    "pg-protocol",
    'eu-in-region-v1",decision',
  ]) {
    assert.equal(bundle.includes(forbidden), false, forbidden);
  }
});

test("nothing prints to the console and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.deepEqual(network.attempts, []);
});
