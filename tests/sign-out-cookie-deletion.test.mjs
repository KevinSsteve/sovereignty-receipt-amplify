// Sign-out fix: a browser rejects a `__Host-` or `__Secure-` Set-Cookie
// without Secure (RFC 6265bis 4.1.3), a deletion is a Set-Cookie, and
// Next.js 16.5.3 `cookies().delete(name)` serializes no Secure. The deletion
// must carry Path=/ and Secure exactly for prefixed names.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import {
  isSessionCookieName,
  planSignInCookieWrites,
  planSignOutCookieRemoval,
  sessionCookieDeletion,
} from "../lib/auth/core.mjs";

const KEY = "backend-abc123-auth-token";
const policy = { storageKey: KEY, crossSubdomainCookies: false };
const JAR = `__Host-${KEY}.session`;
const JAR_PLAIN = `${KEY}.session`;

const PREFIXED = [
  "__Host-amplifygen3.session_token",
  "__Secure-amplifygen3.session_token",
  JAR,
  ...Array.from({ length: 10 }, (_, i) => `${JAR}.${i}`),
];
const UNPREFIXED = [
  "amplifygen3.session_token",
  JAR_PLAIN,
  ...Array.from({ length: 10 }, (_, i) => `${JAR_PLAIN}.${i}`),
];
const UNRELATED = [
  "theme",
  "evil-amplifygen3.session_token",
  "amplifygen3.session_token.evil",
  `${JAR}.10`,
  `${JAR}.01`,
  `${JAR}x`,
  "__Host-theme",
  "__odpl",
  "",
  null,
  undefined,
  42,
];

test("every documented prefixed session cookie gets Path=/ and secure: true", () => {
  for (const name of PREFIXED) {
    const deletion = sessionCookieDeletion(name, policy);
    assert.deepEqual(deletion, { name, path: "/", secure: true }, name);
    assert.ok(Object.isFrozen(deletion));
  }
});

test("every documented unprefixed session cookie gets Path=/ and secure: false", () => {
  for (const name of UNPREFIXED) {
    assert.deepEqual(
      sessionCookieDeletion(name, policy),
      { name, path: "/", secure: false },
      name,
    );
  }
});

test("unrelated names get null, and so does the jar family without a storage key", () => {
  for (const name of UNRELATED) {
    assert.equal(sessionCookieDeletion(name, policy), null, String(name));
  }
  assert.equal(
    sessionCookieDeletion(JAR),
    null,
    "no storage key, no jar family",
  );
  assert.equal(
    sessionCookieDeletion(JAR, {
      storageKey: null,
      crossSubdomainCookies: false,
    }),
    null,
  );
  // The default policy still accepts the token families.
  assert.equal(
    sessionCookieDeletion("__Host-amplifygen3.session_token").secure,
    true,
  );
});

test("the descriptor never carries a domain, a value or an expiry", () => {
  for (const name of [...PREFIXED, ...UNPREFIXED]) {
    assert.deepEqual(
      Object.keys(sessionCookieDeletion(name, policy)).sort(),
      ["name", "path", "secure"],
      name,
    );
  }
});

test("the helper accepts exactly the names the removal rules accept", () => {
  for (const name of [...PREFIXED, ...UNPREFIXED, ...UNRELATED]) {
    assert.equal(
      sessionCookieDeletion(name, policy) !== null,
      isSessionCookieName(name, policy),
      String(name),
    );
  }
  // The two plans are unchanged.
  const jar = [...PREFIXED, ...UNPREFIXED, "theme"].map((name) => ({ name }));
  assert.deepEqual(planSignOutCookieRemoval(jar, policy), [
    ...PREFIXED,
    ...UNPREFIXED,
  ]);
  assert.deepEqual(planSignInCookieWrites(jar, [], policy).remove, [
    ...PREFIXED,
    ...UNPREFIXED,
  ]);
});

// ---- Serialization with Next's own ResponseCookies ----

const require = createRequire(import.meta.url);
let ResponseCookies = null;
try {
  ({ ResponseCookies } = require("next/dist/compiled/@edge-runtime/cookies"));
} catch {
  ResponseCookies = null;
}

/** The Set-Cookie header Next writes for cookies().delete(arg). */
function deleteHeader(arg) {
  const headers = new Headers();
  const jar = new ResponseCookies(headers);
  jar.delete(arg);
  const lines = headers.getSetCookie();
  assert.equal(lines.length, 1);
  return lines[0];
}

test("the serializer is importable from Next's compiled edge-runtime cookies", () => {
  assert.equal(typeof ResponseCookies, "function");
});

test(
  "serialization: prefixed descriptors produce Path=/, Secure, a 1970 expiry and no Domain",
  {
    skip:
      ResponseCookies === null &&
      "next/dist/compiled/@edge-runtime/cookies is not importable",
  },
  () => {
    for (const name of PREFIXED) {
      const header = deleteHeader(sessionCookieDeletion(name, policy));
      assert.ok(header.startsWith(`${name}=;`), header);
      assert.match(header, /; Path=\//);
      assert.match(header, /; Secure(;|$)/);
      assert.match(header, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
      assert.doesNotMatch(header, /Domain=/i);
    }
  },
);

test(
  "serialization: unprefixed descriptors have Path=/ and no Secure",
  {
    skip:
      ResponseCookies === null &&
      "next/dist/compiled/@edge-runtime/cookies is not importable",
  },
  () => {
    for (const name of UNPREFIXED) {
      const header = deleteHeader(sessionCookieDeletion(name, policy));
      assert.match(header, /; Path=\//);
      assert.doesNotMatch(header, /Secure/i);
      assert.match(header, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
      assert.doesNotMatch(header, /Domain=/i);
    }
  },
);

test(
  "the defect: a bare-name deletion of a __Host- cookie carries no Secure",
  { skip: ResponseCookies === null && "not importable" },
  () => {
    const header = deleteHeader("__Host-amplifygen3.session_token");
    assert.doesNotMatch(header, /Secure/i);
  },
);

// ---- Source guard ----

test("every jar.delete( in the sign-in actions takes the helper's result", () => {
  const source = readFileSync(
    new URL("../app/signin/actions.ts", import.meta.url),
    "utf8",
  ).replace(/\/\/.*$/gm, "");
  const calls = [...source.matchAll(/jar\.delete\(([^)]*)\)/g)].map((m) =>
    m[1].trim(),
  );
  assert.equal(calls.length, 2, "sign-in stale removal and sign-out");
  assert.deepEqual(calls, ["deletion", "deletion"]);
  assert.equal(
    [
      ...source.matchAll(
        /const deletion = sessionCookieDeletion\(name, (config\.cookiePolicy|policy)\);\s*if \(deletion\) \{\s*jar\.delete\(deletion\);\s*\}/g,
      ),
    ].length,
    2,
  );
  assert.doesNotMatch(source, /jar\.delete\(name\)/);
});
