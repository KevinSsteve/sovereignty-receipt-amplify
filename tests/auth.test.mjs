import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  backendConfigFromEnv,
  signInOnBackend,
  signOutOnBackend,
  signUpOnBackend,
} from "../lib/auth/backend.mjs";
import {
  NOTICES,
  noticeFor,
  noticeForFailure,
  parseCredentials,
  resolveAuthenticatedUser,
  selectSessionCookie,
  toPublicSessionView,
} from "../lib/auth/core.mjs";

const FAKE_PASSWORD = "correct-horse-battery";
const config = backendConfigFromEnv({
  AMPLIFY_BACKEND_URL: "http://localhost:3001",
  AMPLIFY_BACKEND_PUBLISHABLE_KEY: "test-publishable-key",
});

function form(values) {
  return { get: (name) => values[name] ?? null };
}

function fakeFetch(status, { body = {}, cookies = [] } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const headers = new Headers();
    for (const cookie of cookies) {
      headers.append("set-cookie", cookie);
    }
    return new Response(JSON.stringify(body), { status, headers });
  };
  impl.calls = calls;
  return impl;
}

test("amplify.jsonc requires verified email with a 12-character minimum", () => {
  const text = readFileSync(
    new URL("../amplify.jsonc", import.meta.url),
    "utf8",
  );
  const json = JSON.parse(
    text
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n"),
  );
  const auth = json.backend.auth;
  assert.equal(auth.emailAndPassword.enabled, true);
  assert.equal(auth.emailAndPassword.requireEmailVerification, true);
  assert.equal(auth.emailAndPassword.minPasswordLength, 12);
  assert.deepEqual(Object.keys(auth).sort(), ["appName", "emailAndPassword"]);
  assert.equal(json.deploy.install, "npm ci --ignore-scripts");
});

test("sign-up validation accepts a normal form and normalizes the email", () => {
  const result = parseCredentials(
    form({ email: "  User@Example.COM ", password: FAKE_PASSWORD }),
    "signup",
  );
  assert.equal(result.ok, true);
  assert.equal(result.email, "user@example.com");
});

test("validation rejects bad emails and out-of-range passwords", () => {
  const bad = [
    { email: "", password: FAKE_PASSWORD },
    { email: "no-at-sign", password: FAKE_PASSWORD },
    { email: "a@b", password: FAKE_PASSWORD },
    { email: "a b@example.com", password: FAKE_PASSWORD },
    { email: "a@@example.com", password: FAKE_PASSWORD },
    { email: `${"x".repeat(65)}@example.com`, password: FAKE_PASSWORD },
    { email: "a@example.com", password: "short" },
    { email: "a@example.com", password: "x".repeat(129) },
    { email: "a@example.com" },
    { password: FAKE_PASSWORD },
  ];
  for (const values of bad) {
    const result = parseCredentials(form(values), "signup");
    assert.equal(result.ok, false);
    assert.equal(result.notice, "invalid-input");
    assert.equal(result.email, "");
    assert.equal(result.password, "");
  }
  assert.equal(
    parseCredentials(form({ email: "bad", password: "x" }), "signin").notice,
    "signin-failed",
  );
});

test("request-controlled owner, user id and role fields are never read", () => {
  const reads = [];
  const spy = {
    get(name) {
      reads.push(name);
      return {
        email: "user@example.com",
        password: FAKE_PASSWORD,
        owner_id: "someone-else",
        user_id: "someone-else",
        userId: "someone-else",
        role: "admin",
      }[name];
    },
  };
  const result = parseCredentials(spy, "signup");
  assert.equal(result.ok, true);
  assert.deepEqual(reads.sort(), ["email", "password"]);
  assert.deepEqual(Object.keys(result).sort(), [
    "email",
    "notice",
    "ok",
    "password",
  ]);
});

test("failures map to fixed generic notices and never enumerate accounts", () => {
  for (const failure of [
    { status: 401, code: "INVALID_EMAIL_OR_PASSWORD" },
    { status: 403, code: "EMAIL_NOT_VERIFIED" },
    { status: 400, code: "VALIDATION_ERROR" },
    { status: 404, code: "USER_NOT_FOUND" },
  ]) {
    assert.equal(noticeForFailure("signin", failure), "signin-failed");
  }
  assert.equal(noticeForFailure("signup", { status: 200 }), "check-email");
  assert.equal(
    noticeForFailure("signup", {
      status: 422,
      code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
    }),
    "check-email",
  );
  assert.equal(
    noticeForFailure("signup", { status: 400, code: "PASSWORD_TOO_SHORT" }),
    "invalid-input",
  );
  assert.equal(noticeForFailure("signin", { status: 429 }), "rate-limited");
  assert.equal(noticeForFailure("signup", { status: 0 }), "unavailable");
  assert.equal(noticeForFailure("signin", { status: 503 }), "unavailable");
  assert.equal(
    noticeForFailure("signup", { status: 403, code: "INVALID_ORIGIN" }),
    "unavailable",
  );
  for (const message of Object.values(NOTICES)) {
    assert.equal(/@|token|password hash|stack/i.test(message), false);
  }
});

test("only known notice keys render", () => {
  assert.equal(noticeFor("check-email")?.key, "check-email");
  for (const key of [
    "<script>",
    "constructor",
    "__proto__",
    "",
    null,
    undefined,
    ["check-email"],
  ]) {
    assert.equal(noticeFor(key), null);
  }
});

test("session cookie selection skips empty stale variants and decodes the value", () => {
  const cookie = selectSessionCookie([
    "__Host-amplifygen3.session_token=; Max-Age=0; Path=/",
    "__Secure-amplifygen3.session_token=; Max-Age=0; Path=/",
    "unrelated=1; Path=/",
    "__Host-amplifygen3.session_token=abc%2Bdef; Max-Age=604800; Path=/; HttpOnly",
  ]);
  assert.equal(cookie.name, "__Host-amplifygen3.session_token");
  assert.equal(cookie.value, "abc+def");
  assert.deepEqual(cookie.options, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 604800,
  });

  const local = selectSessionCookie(["amplifygen3.session_token=v; Path=/"]);
  assert.equal(local.options.secure, false);
  assert.equal(local.options.httpOnly, true);
  assert.equal(
    selectSessionCookie(["amplifygen3.session_token=; Max-Age=0"]),
    null,
  );
  assert.equal(selectSessionCookie(["other=1"]), null);
  assert.equal(
    selectSessionCookie(["amplifygen3.session_token=%E0%A4%A"]),
    null,
  );
});

test("identity is accepted only from a verified authoritative lookup", () => {
  const verified = {
    data: { user: { id: "u-1", email: "a@example.com", emailVerified: true } },
    error: null,
  };
  assert.deepEqual(resolveAuthenticatedUser(verified), {
    userId: "u-1",
    email: "a@example.com",
  });

  const rejected = [
    null,
    undefined,
    {},
    { data: { user: null }, error: null },
    { data: { user: null }, error: { status: 401 } },
    {
      data: { user: { id: "u-1", emailVerified: true } },
      error: { status: 500 },
    },
    { data: { user: { id: "", emailVerified: true } }, error: null },
    { data: { user: { id: 7, emailVerified: true } }, error: null },
    { data: { user: { id: "u-1", emailVerified: false } }, error: null },
    { data: { user: { id: "u-1" } }, error: null },
    { data: { user: { id: "u-1", emailVerified: "true" } }, error: null },
  ];
  for (const lookup of rejected) {
    assert.equal(resolveAuthenticatedUser(lookup), null);
  }
});

test("claims-like extras on the lookup cannot change the identity", () => {
  const identity = resolveAuthenticatedUser({
    data: {
      user: {
        id: "real-id",
        email: "a@example.com",
        emailVerified: true,
        owner_id: "attacker",
        role: "admin",
        sub: "attacker",
      },
    },
    error: null,
  });
  assert.deepEqual(Object.keys(identity).sort(), ["email", "userId"]);
  assert.equal(identity.userId, "real-id");
});

test("the public session view never carries the user id or a token", () => {
  const view = toPublicSessionView({
    userId: "secret-id",
    email: "a@example.com",
  });
  assert.deepEqual(view, { authenticated: true, email: "a@example.com" });
  assert.equal(JSON.stringify(view).includes("secret-id"), false);
  assert.deepEqual(toPublicSessionView(null), {
    authenticated: false,
    email: null,
  });
});

test("backend configuration is refused unless HTTPS or loopback HTTP", () => {
  const key = "k";
  assert.equal(backendConfigFromEnv({}), null);
  assert.equal(
    backendConfigFromEnv({ AMPLIFY_BACKEND_URL: "https://x.example" }),
    null,
  );
  assert.equal(
    backendConfigFromEnv({
      AMPLIFY_BACKEND_URL: "http://example.com",
      AMPLIFY_BACKEND_PUBLISHABLE_KEY: key,
    }),
    null,
  );
  assert.equal(
    backendConfigFromEnv({
      AMPLIFY_BACKEND_URL: "not a url",
      AMPLIFY_BACKEND_PUBLISHABLE_KEY: key,
    }),
    null,
  );
  assert.equal(
    backendConfigFromEnv({
      AMPLIFY_BACKEND_URL: "https://x.example/",
      AMPLIFY_BACKEND_PUBLISHABLE_KEY: key,
    }).url,
    "https://x.example",
  );
  assert.equal(config.origin, "http://localhost:3001");
});

test("sign-up sends only email, password and a derived name, and answers generically", async () => {
  const fetchImpl = fakeFetch(200);
  const result = await signUpOnBackend(
    config,
    { email: "user@example.com", password: FAKE_PASSWORD },
    fetchImpl,
  );
  assert.deepEqual(result, { notice: "check-email" });
  const [{ url, init }] = fetchImpl.calls;
  assert.equal(url, "http://localhost:3001/auth/sign-up/email");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.apikey, "test-publishable-key");
  assert.equal(init.headers.origin, "http://localhost:3001");
  assert.deepEqual(JSON.parse(init.body), {
    email: "user@example.com",
    password: FAKE_PASSWORD,
    name: "user",
  });

  const duplicate = await signUpOnBackend(
    config,
    { email: "user@example.com", password: FAKE_PASSWORD },
    fakeFetch(422, { body: { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" } }),
  );
  assert.deepEqual(duplicate, result);
});

test("sign-in returns a session cookie only on success", async () => {
  const ok = await signInOnBackend(
    config,
    { email: "user@example.com", password: FAKE_PASSWORD },
    fakeFetch(200, {
      cookies: ["amplifygen3.session_token=abc; Max-Age=60; Path=/"],
    }),
  );
  assert.equal(ok.notice, null);
  assert.equal(ok.cookie.value, "abc");

  const unverified = await signInOnBackend(
    config,
    { email: "user@example.com", password: FAKE_PASSWORD },
    fakeFetch(403, {
      body: { code: "EMAIL_NOT_VERIFIED" },
      cookies: ["amplifygen3.session_token=should-not-count; Path=/"],
    }),
  );
  assert.deepEqual(unverified, { notice: "signin-failed", cookie: null });

  const wrong = await signInOnBackend(
    config,
    { email: "user@example.com", password: "x" },
    fakeFetch(401, { body: { code: "INVALID_EMAIL_OR_PASSWORD" } }),
  );
  assert.deepEqual(wrong, unverified);

  const noCookie = await signInOnBackend(
    config,
    { email: "user@example.com", password: FAKE_PASSWORD },
    fakeFetch(200),
  );
  assert.deepEqual(noCookie, { notice: "unavailable", cookie: null });
});

test("network failure and timeouts become the generic unavailable notice", async () => {
  const failing = async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:3001");
  };
  const result = await signInOnBackend(
    config,
    { email: "user@example.com", password: FAKE_PASSWORD },
    failing,
  );
  assert.deepEqual(result, { notice: "unavailable", cookie: null });
  assert.equal(JSON.stringify(result).includes("ECONNREFUSED"), false);
});

test("sign-out forwards only session cookies and sends nothing without one", async () => {
  const fetchImpl = fakeFetch(200);
  await signOutOnBackend(
    config,
    [
      { name: "amplifygen3.session_token", value: "a+b" },
      { name: "analytics", value: "no" },
    ],
    fetchImpl,
  );
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, "http://localhost:3001/auth/sign-out");
  assert.equal(
    fetchImpl.calls[0].init.headers.cookie,
    "amplifygen3.session_token=a%2Bb",
  );

  const idle = fakeFetch(200);
  await signOutOnBackend(config, [{ name: "analytics", value: "x" }], idle);
  assert.equal(idle.calls.length, 0);
});

test("auth modules contain no logging or storage calls", () => {
  for (const file of [
    "../lib/auth/core.mjs",
    "../lib/auth/backend.mjs",
    "../lib/auth/server.ts",
    "../app/signin/actions.ts",
    "../app/signin/page.tsx",
  ]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.equal(
      /console\.|localStorage|sessionStorage|document\.cookie/.test(text),
      false,
      file,
    );
  }
});
