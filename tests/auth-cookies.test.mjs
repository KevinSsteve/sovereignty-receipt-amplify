import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { signInOnBackend, signOutOnBackend } from "../lib/auth/backend.mjs";
import {
  NOTICES,
  isSessionCookieName,
  planSignInCookieWrites,
  planSignOutCookieRemoval,
  selectSessionCookies,
  toPublicSessionView,
} from "../lib/auth/core.mjs";

// Synthetic values only. None is a real session token.
const KEY = "backend-abc123-auth-token";
const policy = { storageKey: KEY, crossSubdomainCookies: false };
const securePolicy = { storageKey: KEY, crossSubdomainCookies: true };
const JAR = `__Host-${KEY}.session`;

const LOCAL = "amplifygen3.session_token";
const HOST = "__Host-amplifygen3.session_token";
const SECURE = "__Secure-amplifygen3.session_token";

const names = (cookies) => cookies.map((cookie) => cookie.name);

test("one local session cookie is accepted, HTTP-only and not Secure", () => {
  const [cookie, ...rest] = selectSessionCookies(
    [`${LOCAL}=synthetic-local; Max-Age=3600; Path=/`],
    policy,
  );
  assert.equal(rest.length, 0);
  assert.deepEqual(cookie, {
    name: LOCAL,
    value: "synthetic-local",
    options: {
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      path: "/",
      maxAge: 3600,
    },
  });
});

test("one deployed __Host- cookie is accepted and Secure", () => {
  const [cookie] = selectSessionCookies(
    [`${HOST}=synthetic%2Bhost%3D; Max-Age=604800; Path=/; HttpOnly`],
    policy,
  );
  assert.equal(cookie.name, HOST);
  assert.equal(cookie.value, "synthetic+host=");
  assert.equal(cookie.options.secure, true);
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(cookie.options.maxAge, 604800);
});

test("__Secure- is accepted only when cross-subdomain cookies are configured", () => {
  const line = `${SECURE}=synthetic-secure; Max-Age=60; Path=/`;
  assert.deepEqual(selectSessionCookies([line], policy), []);
  const [cookie] = selectSessionCookies([line], securePolicy);
  assert.equal(cookie.name, SECURE);
  assert.equal(cookie.options.secure, true);
  // Removal always recognizes it, so a sign-out cannot leave one behind.
  assert.equal(isSessionCookieName(SECURE, policy), true);
});

test("two or more numbered chunks are accepted with exact names", () => {
  const cookies = selectSessionCookies(
    [
      `${JAR}.0=chunk-a; Max-Age=100; Path=/`,
      `${JAR}.1=chunk-b; Max-Age=200; Path=/`,
      `${JAR}.2=chunk-c; Path=/`,
    ],
    policy,
  );
  assert.deepEqual(names(cookies), [`${JAR}.0`, `${JAR}.1`, `${JAR}.2`]);
  assert.deepEqual(
    cookies.map((cookie) => cookie.options.maxAge),
    [100, 200, undefined],
  );
  for (const cookie of cookies) {
    assert.equal(cookie.options.httpOnly, true);
    assert.equal(cookie.options.secure, true);
    assert.equal(cookie.options.sameSite, "lax");
    assert.equal(cookie.options.path, "/");
  }
});

test("unprefixed jar chunks are not Secure and the unchunked jar cookie works", () => {
  const plain = `${KEY}.session`;
  const chunks = selectSessionCookies(
    [`${plain}.0=a; Path=/`, `${plain}.1=b; Path=/`],
    policy,
  );
  assert.deepEqual(names(chunks), [`${plain}.0`, `${plain}.1`]);
  assert.equal(chunks[0].options.secure, false);
  assert.deepEqual(
    names(selectSessionCookies([`${JAR}=whole; Path=/`], policy)),
    [JAR],
  );
});

test("chunks returned out of order are returned in index order", () => {
  const cookies = selectSessionCookies(
    [`${JAR}.2=c`, `${JAR}.0=a`, `${JAR}.1=b`],
    policy,
  );
  assert.deepEqual(
    cookies.map((cookie) => cookie.value),
    ["a", "b", "c"],
  );
});

test("empty stale variants are skipped and the active value is kept", () => {
  const cookies = selectSessionCookies(
    [
      `${HOST}=; Max-Age=0; Path=/`,
      `${SECURE}=; Max-Age=0; Path=/`,
      `${LOCAL}=; Max-Age=0; Path=/`,
      `${HOST}=active-value; Max-Age=60; Path=/`,
    ],
    policy,
  );
  assert.deepEqual(names(cookies), [HOST]);
  assert.equal(cookies[0].value, "active-value");
});

test("malformed percent encoding fails closed", () => {
  assert.deepEqual(selectSessionCookies([`${HOST}=%E0%A4%A`], policy), []);
  assert.deepEqual(
    selectSessionCookies([`${JAR}.0=ok`, `${JAR}.1=%zz`], policy),
    [],
  );
});

test("duplicate names, duplicate chunk indexes and a repeated cookie fail closed", () => {
  assert.deepEqual(
    selectSessionCookies([`${HOST}=a`, `${HOST}=b`], policy),
    [],
  );
  assert.deepEqual(
    selectSessionCookies([`${JAR}.0=a`, `${JAR}.0=b`, `${JAR}.1=c`], policy),
    [],
  );
});

test("missing chunk zero and gaps fail closed", () => {
  assert.deepEqual(selectSessionCookies([`${JAR}.1=a`], policy), []);
  assert.deepEqual(
    selectSessionCookies([`${JAR}.1=a`, `${JAR}.2=b`], policy),
    [],
  );
  assert.deepEqual(
    selectSessionCookies([`${JAR}.0=a`, `${JAR}.2=b`], policy),
    [],
  );
  assert.deepEqual(
    selectSessionCookies([`${JAR}=whole`, `${JAR}.0=a`], policy),
    [],
  );
});

test("mixed cookie families fail closed", () => {
  const cases = [
    [`${LOCAL}=a`, `${HOST}=b`],
    [`${HOST}=a`, `${SECURE}=b`],
    [`${LOCAL}=a`, `${JAR}.0=b`],
    [`${HOST}=a`, `${JAR}.0=b`],
    [`${JAR}.0=a`, `${KEY}.session.1=b`],
  ];
  for (const lines of cases) {
    assert.deepEqual(
      selectSessionCookies(lines, securePolicy),
      [],
      lines.join(),
    );
  }
});

test("unrelated and look-alike names are never accepted", () => {
  const lookalikes = [
    "session_token",
    `evil-${LOCAL}`,
    `${LOCAL}x`,
    `${LOCAL}.0`,
    `${HOST}.0`,
    `x${HOST}`,
    `__host-amplifygen3.session_token`,
    `${JAR}x`,
    `${JAR}.`,
    `${JAR}.01`,
    `${JAR}.-1`,
    `${JAR}.10`,
    `${JAR}.0.0`,
    `other-${KEY}.session.0`,
    `__Host-other.session.0`,
    "analytics",
  ];
  for (const name of lookalikes) {
    assert.deepEqual(
      selectSessionCookies([`${name}=attacker`], securePolicy),
      [],
      name,
    );
    assert.equal(isSessionCookieName(name, securePolicy), false, name);
  }
  // A look-alike next to a valid cookie is ignored, not copied.
  const cookies = selectSessionCookies(
    [`evil-${LOCAL}=attacker`, `${LOCAL}=real`],
    policy,
  );
  assert.deepEqual(names(cookies), [LOCAL]);
  // Without a storage key, jar names are not recognized at all.
  assert.equal(isSessionCookieName(`${JAR}.0`), false);
});

test("a positive Max-Age is preserved; invalid or negative values fail closed", () => {
  assert.equal(
    selectSessionCookies([`${LOCAL}=a; Max-Age=42`], policy)[0].options.maxAge,
    42,
  );
  assert.equal(
    selectSessionCookies([`${LOCAL}=a; max-age=7`], policy)[0].options.maxAge,
    7,
  );
  assert.equal(
    selectSessionCookies([`${LOCAL}=a`], policy)[0].options.maxAge,
    undefined,
  );
  for (const bad of ["-1", "abc", "1.5", "", "1e3", "0x10"]) {
    assert.deepEqual(
      selectSessionCookies([`${LOCAL}=a; Max-Age=${bad}`], policy),
      [],
      bad,
    );
  }
  // Max-Age=0 with a value is a deletion, not an active cookie.
  assert.deepEqual(selectSessionCookies([`${LOCAL}=a; Max-Age=0`], policy), []);
});

function fakeFetch(status, cookies) {
  return async () => {
    const headers = new Headers();
    for (const cookie of cookies) {
      headers.append("set-cookie", cookie);
    }
    return new Response("{}", { status, headers });
  };
}

const config = {
  url: "https://backend.example",
  origin: "https://backend.example",
  publishableKey: "synthetic-publishable-key",
  cookiePolicy: policy,
};

test("sign-in returns every chunk and the writes set them all", async () => {
  const result = await signInOnBackend(
    config,
    { email: "user@example.com", password: "synthetic-password" },
    fakeFetch(200, [
      `${JAR}.1=b; Max-Age=60; Path=/`,
      `${JAR}.0=a; Max-Age=60; Path=/`,
    ]),
  );
  assert.equal(result.notice, null);
  assert.deepEqual(names(result.cookies), [`${JAR}.0`, `${JAR}.1`]);

  const writes = planSignInCookieWrites(
    [
      { name: `${JAR}.0` },
      { name: `${JAR}.1` },
      { name: `${JAR}.2` },
      { name: LOCAL },
      { name: "theme" },
    ],
    result.cookies,
    policy,
  );
  assert.deepEqual(names(writes.set), [`${JAR}.0`, `${JAR}.1`]);
  // Stale chunk 2 and the old family go; the unrelated cookie stays.
  assert.deepEqual(writes.remove.sort(), [LOCAL, `${JAR}.2`].sort());
});

test("sign-in with an ambiguous cookie set is not an accepted session", async () => {
  const result = await signInOnBackend(
    config,
    { email: "user@example.com", password: "synthetic-password" },
    fakeFetch(200, [`${HOST}=a`, `${LOCAL}=b`]),
  );
  assert.deepEqual(result, { notice: "unavailable", cookies: [] });
});

test("sign-out forwards and deletes every chunk and nothing unrelated", async () => {
  const existing = [
    { name: `${JAR}.0`, value: "a" },
    { name: `${JAR}.1`, value: "b+c" },
    { name: "theme", value: "dark" },
    { name: `evil-${LOCAL}`, value: "attacker" },
  ];
  const sent = [];
  await signOutOnBackend(config, existing, async (url, init) => {
    sent.push({ url, init });
    return new Response("{}", { status: 200 });
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].init.headers.cookie, `${JAR}.0=a; ${JAR}.1=b%2Bc`);
  assert.equal(sent[0].init.headers.cookie.includes("theme"), false);
  assert.equal(sent[0].init.headers.cookie.includes("attacker"), false);

  assert.deepEqual(planSignOutCookieRemoval(existing, policy), [
    `${JAR}.0`,
    `${JAR}.1`,
  ]);
});

test("no cookie value reaches a rendered view, a notice or a redirect key", async () => {
  const result = await signInOnBackend(
    config,
    { email: "user@example.com", password: "synthetic-password" },
    fakeFetch(200, [`${HOST}=synthetic-secret-value; Max-Age=60`]),
  );
  const rendered = JSON.stringify({
    view: toPublicSessionView({
      userId: "synthetic-id",
      email: "user@example.com",
    }),
    notices: NOTICES,
    notice: result.notice,
  });
  assert.equal(rendered.includes("synthetic-secret-value"), false);
  assert.equal(rendered.includes("synthetic-id"), false);
  assert.equal(rendered.includes(HOST), false);

  const sources = [
    "../lib/auth/core.mjs",
    "../lib/auth/backend.mjs",
    "../lib/auth/server.ts",
    "../app/signin/actions.ts",
    "../app/signin/page.tsx",
  ].map((file) => readFileSync(new URL(file, import.meta.url), "utf8"));
  for (const text of sources) {
    assert.equal(/console\.|logger|debug\(/.test(text), false);
  }
  // Redirects carry only fixed notice keys.
  const actions = readFileSync(
    new URL("../app/signin/actions.ts", import.meta.url),
    "utf8",
  );
  assert.equal(/redirect\(`[^`]*\$\{(?!notice\})/.test(actions), false);
});
