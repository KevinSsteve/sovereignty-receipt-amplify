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
  DOWNLOAD_URL_LIFETIME_MS,
  INITIAL_PAGE_STATE,
  buildInferRequest,
  errorView,
  nextPageState,
  sessionViewFrom,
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
    ["Declared policy", "eu-in-region-v1"],
    ["Declared model", "openai.gpt-oss-20b-1:0"],
    ["Declared Region", "eu-west-1"],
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
  assert.match(form, /const sent = prompt;/);
  assert.match(form, /const \{ url, init \} = buildInferRequest\(sent\);/);
  assert.match(form, /await fetch\(url, init as RequestInit\)/);
  assert.doesNotMatch(form, /setInterval|retry|while \(|for \(/i);
  // One timer only: the delayed revocation of the download's object URL.
  assert.equal(form.match(/setTimeout\(/g).length, 1);
  assert.match(
    form,
    /setTimeout\(\(\) => URL\.revokeObjectURL\(href\), DOWNLOAD_URL_LIFETIME_MS\);/,
  );
  assert.equal(form.match(/revokeObjectURL\(/g).length, 1, "never at once");
  assert.doesNotMatch(form, /XMLHttpRequest|WebSocket|EventSource|axios/);
  // Submit is disabled while pending and while the prompt is not sendable.
  assert.match(
    form,
    /const canSubmit = !pending && isSubmittablePrompt\(prompt\);/,
  );
  assert.match(form, /<button type="submit" disabled=\{!canSubmit\}>/);
  assert.match(form, /if \(!canSubmit\) \{\s*return;\s*\}/);
  // The answer and the sent prompt are rendered as text, never as HTML.
  assert.match(form, /\{success\.answer\}/);
  assert.match(form, /\{success\.prompt\}/);
  // The textarea has no name (a native submission before hydration carries
  // no prompt) and is read-only while a request is pending.
  const textarea = form.slice(
    form.indexOf("<textarea"),
    form.indexOf("/>", form.indexOf("<textarea")),
  );
  assert.doesNotMatch(textarea, /\bname=/);
  assert.match(textarea, /readOnly=\{pending\}/);
  assert.doesNotMatch(form, /\bname="prompt"/);
  // The page state comes only from nextPageState; nothing clears a success.
  assert.match(form, /useReducer\(/);
  assert.doesNotMatch(
    form,
    /setOutcome|setSuccess|success: null|dispatch\(\{ type: "reset"/,
  );
  assert.equal(form.match(/dispatch\(\{ type: "submit" \}\)/g).length, 1);
  // Links to /verify open in a new tab, so the page keeps its result.
  for (const path of [FORM, PAGE]) {
    const links = [...code(path).matchAll(/<Link\s+href="\/verify"[^>]*>/g)];
    assert.ok(links.length >= 1, path);
    for (const [link] of links) {
      assert.match(link, /target="_blank"/, path);
      assert.match(link, /rel="noopener noreferrer"/, path);
    }
  }
  // The helper module imports nothing and touches no global state.
  assert.doesNotMatch(code(HELPERS), /\bimport\b|fetch\(|window|document/);
});

test("the page passes only two booleans to the client form; no identity reaches the client", () => {
  const page = code(PAGE);
  assert.doesNotMatch(read(PAGE), /["']use client["']/);
  assert.match(
    page,
    /<InferForm signedIn=\{signedIn\} sessionEnded=\{sessionEnded\} \/>/,
  );
  assert.match(
    page,
    /const authenticated = toPublicSessionView\(identity\)\.authenticated === true;/,
  );
  // The ended-session state is detected the way /signin detects it. Review
  // R2: the cookies are counted first, and the lookup needs one.
  assert.match(
    page,
    /const sessionCookieCount = configured\s*\?\s*\(await getSessionCookies\(\)\)\.length\s*:\s*0;/,
  );
  assert.match(
    page,
    /const \{ signedIn, sessionEnded \} = sessionViewFrom\(\{\s*configured,\s*authenticated,\s*sessionCookieCount,\s*\}\);/,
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

// Markers unique to server-only modules. Each must exist in its server
// module and in no browser-safe module (lib/schema, lib/crypto, lib/ui),
// which /verify and / legitimately bundle.
const SERVER_MARKERS = [
  ["processingRegions", "lib/inference/policy.mjs"],
  ["policyDecision", "lib/server/authenticated-receipt-payload.mjs"],
];

test("each server-only bundle marker exists only in its server module", () => {
  const browserSafe = [
    ...walk("lib/schema", /\.mjs$/),
    ...walk("lib/crypto", /\.mjs$/),
    ...walk("lib/ui", /\.mjs$/),
  ];
  assert.ok(browserSafe.length > 5);
  for (const [marker, module] of SERVER_MARKERS) {
    assert.ok(read(module).includes(marker), `${marker} in ${module}`);
    for (const path of browserSafe) {
      assert.equal(read(path).includes(marker), false, `${marker} in ${path}`);
    }
  }
});

test("the built client bundle holds no server module or environment variable name", (t) => {
  const files = walk(".next/static", /\.js$/);
  if (files.length === 0) {
    t.skip("no .next/static build output in this checkout");
    return;
  }
  const bundle = files.map((path) => read(path)).join("\n");
  assert.ok(
    bundle.includes("Download receipt JSON"),
    "the form is in the bundle",
  );
  for (const [marker] of SERVER_MARKERS) {
    assert.equal(bundle.includes(marker), false, marker);
  }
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
  ]) {
    assert.equal(bundle.includes(forbidden), false, forbidden);
  }
});

// ---------------- page state: a guest never loses a receipt by accident ----------------

const SUCCESS_VIEW = Object.freeze({
  kind: "success",
  answer: "A",
  receipt: { payload: {} },
  persisted: false,
});
const FAILURE_VIEW = errorView("RATE_LIMITED", REQUEST_ID);

test("a new submission and a failure keep the last success; only a new success replaces it", () => {
  let state = nextPageState(INITIAL_PAGE_STATE, { type: "submit" });
  assert.deepEqual(state, { pending: true, success: null, failure: null });
  state = nextPageState(state, {
    type: "success",
    view: SUCCESS_VIEW,
    prompt: PROMPT,
  });
  assert.equal(state.pending, false);
  assert.deepEqual(state.success, { ...SUCCESS_VIEW, prompt: PROMPT });
  const first = state.success;
  // A second submission keeps the success on screen.
  state = nextPageState(state, { type: "submit" });
  assert.equal(state.pending, true);
  assert.equal(state.success, first);
  assert.equal(state.failure, null);
  // Its failure is shown next to the success, not instead of it.
  state = nextPageState(state, { type: "failure", view: FAILURE_VIEW });
  assert.equal(state.pending, false);
  assert.equal(state.success, first);
  assert.equal(state.failure, FAILURE_VIEW);
  // The next submission clears only the failure.
  state = nextPageState(state, { type: "submit" });
  assert.equal(state.success, first);
  assert.equal(state.failure, null);
  // A new success replaces the old one, with its own sent prompt.
  state = nextPageState(state, {
    type: "success",
    view: { ...SUCCESS_VIEW, answer: "B" },
    prompt: "second prompt",
  });
  assert.equal(state.success.answer, "B");
  assert.equal(state.success.prompt, "second prompt");
  assert.ok(Object.isFrozen(state) && Object.isFrozen(state.success));
  // Unknown events change nothing.
  assert.equal(nextPageState(state, { type: "reset" }), state);
  assert.equal(nextPageState(state, undefined), state);
});

test("the download URL is revoked after a delay, not at once", () => {
  assert.equal(DOWNLOAD_URL_LIFETIME_MS, 60_000);
});

test("the guest note says another prompt or leaving discards the guest receipt", () => {
  const form = read(FORM).replace(/\s+/g, " ");
  assert.ok(
    form.includes(
      "Sending another prompt or leaving this page discards the current guest receipt.",
    ),
  );
  assert.ok(form.includes("Prompt sent"));
});

// ---------------- ended sessions ----------------

test("sessionViewFrom: an ended session is not presented as guest mode", () => {
  const view = (configured, authenticated, sessionCookieCount) =>
    sessionViewFrom({ configured, authenticated, sessionCookieCount });
  assert.deepEqual(view(true, true, 1), {
    signedIn: true,
    sessionEnded: false,
  });
  assert.deepEqual(view(true, false, 1), {
    signedIn: false,
    sessionEnded: true,
  });
  assert.deepEqual(view(true, false, 3), {
    signedIn: false,
    sessionEnded: true,
  });
  assert.deepEqual(view(true, false, 0), {
    signedIn: false,
    sessionEnded: false,
  });
  assert.deepEqual(view(false, false, 2), {
    signedIn: false,
    sessionEnded: false,
  });
  assert.deepEqual(view(false, true, 0), {
    signedIn: false,
    sessionEnded: false,
  });
  for (const count of [NaN, -1, "1", undefined, 1.5]) {
    assert.equal(view(true, false, count).sessionEnded, false, String(count));
  }
  for (const value of [
    view(true, true, 1),
    view(true, false, 1),
    view(false, false, 0),
  ]) {
    assert.deepEqual(Object.keys(value), ["signedIn", "sessionEnded"]);
    assert.ok(Object.values(value).every((x) => typeof x === "boolean"));
  }
});

test("/: an ended session shows 'Your session has ended' with a link to /signin", () => {
  const form = code(FORM);
  assert.match(
    form,
    /\{signedIn \? \([\s\S]*?\) : sessionEnded \? \([\s\S]*?Your session has ended\.[\s\S]*?<Link href="\/signin">Sign in again<\/Link>[\s\S]*?\) : \(/,
  );
  assert.match(
    form,
    /export default function InferForm\(\{\s*signedIn,\s*sessionEnded,\s*\}: \{\s*signedIn: boolean;\s*sessionEnded: boolean;\s*\}\)/,
  );
});

test("/signin: the sign-out form is offered for an ended session too", () => {
  const signin = code("app/signin/page.tsx");
  assert.match(
    signin,
    /const expired =\s*configured && !session\.authenticated\s*\? \(await getSessionCookies\(\)\)\.length > 0\s*: false;/,
  );
  const forms = signin.match(/<form action=\{signOut\}>/g);
  assert.equal(forms.length, 2, "verified session and ended session");
  assert.match(
    signin,
    /\{expired \? \(\s*<section aria-labelledby="ended-heading">[\s\S]*?<form action=\{signOut\}>[\s\S]*?<\/section>\s*\) : null\}/,
  );
});

test("the lede states the model and Region as the application's declaration", () => {
  const page = read(PAGE).replace(/\s+/g, " ");
  assert.ok(
    page.includes(
      "The application declares one fixed model and one AWS Region for every request",
    ),
  );
  assert.equal(page.includes("The answer comes from one fixed model"), false);
});

test("nothing prints to the console and nothing reaches the network", () => {
  assert.equal(consoleCalls.length, 0);
  assert.deepEqual(network.attempts, []);
});

test("review R2: the page looks up the session exactly once, and only when a session cookie is present", () => {
  const page = code(PAGE);
  assert.equal(page.match(/getAuthenticatedIdentity\(\)/g).length, 1);
  assert.match(
    page,
    /const identity =\s*configured && sessionCookieCount > 0\s*\?\s*await getAuthenticatedIdentity\(\)\s*:\s*null;/,
  );
  // The cookie count is computed before the lookup.
  assert.ok(
    page.indexOf("getSessionCookies()") <
      page.indexOf("getAuthenticatedIdentity()"),
  );
});
