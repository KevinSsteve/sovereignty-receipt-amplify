// Task 12.1: the release-check scripts. Local only; no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateAudit } from "../scripts/audit-check.mjs";
import {
  browserPath,
  isLocalRequest,
  parseResults,
  resolveRequest,
  serve,
} from "../scripts/browser-tests.mjs";
import { judge, lintSummary, testSummary } from "../scripts/release-check.mjs";
import {
  allowed,
  scanHistory,
  scanTracked,
  scanText,
} from "../scripts/repo-hygiene.mjs";

const ACCEPTED = JSON.parse(
  readFileSync(
    new URL("../docs/security/accepted-advisories.json", import.meta.url),
    "utf8",
  ),
);
const GHSA = "https://github.com/advisories/GHSA-q747-mqgr-4gh7";
const baseAudit = () => ({
  vulnerabilities: {
    "better-auth": { severity: "high", via: [{ source: 1, url: GHSA }] },
    "@aws-amplifygen3/auth-js": { severity: "high", via: ["better-auth"] },
    "@aws-amplifygen3/db-js": {
      severity: "high",
      via: ["@aws-amplifygen3/auth-js"],
    },
  },
});

test("accepted advisories: exactly GHSA-q747-mqgr-4gh7 for the three packages, with the decision link", () => {
  assert.deepEqual(
    ACCEPTED.advisories.map((a) => [a.id, a.packages]),
    [
      [
        "GHSA-q747-mqgr-4gh7",
        ["@aws-amplifygen3/auth-js", "@aws-amplifygen3/db-js", "better-auth"],
      ],
    ],
  );
  assert.equal(
    ACCEPTED.decision,
    "docs/security/production-dependency-risk-review.md",
  );
});

test("audit-check passes on the accepted set and warns on moderate and low", () => {
  assert.deepEqual(evaluateAudit(baseAudit(), ACCEPTED), {
    ok: true,
    errors: [],
    warnings: [],
  });
  const a = baseAudit();
  a.vulnerabilities.minimist = {
    severity: "moderate",
    via: [
      { source: 2, url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc" },
    ],
  };
  const r = evaluateAudit(a, ACCEPTED);
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 1);
});

test("audit-check fails on an extra high advisory and on a changed package set", () => {
  const extra = baseAudit();
  extra.vulnerabilities.next = {
    severity: "critical",
    via: [
      { source: 3, url: "https://github.com/advisories/GHSA-xxxx-yyyy-zzzz" },
    ],
  };
  const r1 = evaluateAudit(extra, ACCEPTED);
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(), /GHSA-xxxx-yyyy-zzzz in next/);
  // The same advisory in a fourth package changes the set.
  const more = baseAudit();
  more.vulnerabilities.other = { severity: "high", via: ["better-auth"] };
  assert.match(
    evaluateAudit(more, ACCEPTED).errors.join(),
    /package set changed/,
  );
  // And the advisory disappearing from one package changes it too.
  const fewer = baseAudit();
  delete fewer.vulnerabilities["@aws-amplifygen3/db-js"];
  assert.match(
    evaluateAudit(fewer, ACCEPTED).errors.join(),
    /package set changed/,
  );
  // A second high advisory in an accepted package is not accepted.
  const second = baseAudit();
  second.vulnerabilities["better-auth"].via.push({
    source: 4,
    url: "https://github.com/advisories/GHSA-1111-2222-3333",
  });
  assert.match(
    evaluateAudit(second, ACCEPTED).errors.join(),
    /GHSA-1111-2222-3333/,
  );
});

test("the browser runner parses page results strictly", () => {
  const ok = { done: true, checks: [{ name: "a", pass: true }] };
  assert.equal(parseResults(ok).ok, true);
  for (const bad of [
    null,
    {},
    { done: false, checks: [] },
    { done: true, checks: [] },
    { done: true, checks: [{ name: "a", pass: "true" }] },
    {
      done: true,
      checks: [
        { name: "a", pass: true },
        { name: "b", pass: false },
      ],
    },
    { done: true, error: "TypeError", checks: [{ name: "a", pass: true }] },
  ]) {
    assert.equal(parseResults(bad).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(
    parseResults({
      done: true,
      checks: [
        { name: "a", pass: true },
        { name: "b", pass: false },
      ],
    }).failed,
    ["b"],
  );
});

test("the browser runner allows only the local origin and needs CHROMIUM_PATH", async () => {
  const origin = "http://127.0.0.1:4321";
  assert.equal(isLocalRequest(`${origin}/tests/browser/x.html`, origin), true);
  for (const url of [
    "https://example.com/x.js",
    "http://127.0.0.1:4322/x",
    "http://localhost:4321/x",
    "data:text/plain,x",
    "not a url",
  ]) {
    assert.equal(isLocalRequest(url, origin), false, url);
  }
  assert.throws(() => browserPath({}), /CHROMIUM_PATH is not set/);
  assert.throws(
    () => browserPath({ CHROMIUM_PATH: "/nonexistent/chrome" }),
    /does not exist/,
  );
  const { server, origin: o } = await serve();
  try {
    assert.match(o, /^http:\/\/127\.0\.0\.1:\d+$/);
    const page = await fetch(`${o}/tests/browser/crypto-browser.html`);
    assert.equal(page.status, 200);
    assert.equal((await fetch(`${o}/../../etc/passwd`)).status, 404);
    assert.equal((await fetch(`${o}/%2e%2e/%2e%2e/etc/passwd`)).status, 404);
  } finally {
    server.close();
  }
});

test("release-check judges lint, tests and skips", () => {
  assert.deepEqual(lintSummary("✖ 1 problem (0 errors, 1 warning)"), {
    errors: 0,
    warnings: 1,
  });
  assert.equal(
    judge({ kind: "lint" }, 0, "✖ 2 problems (1 error, 1 warning)").ok,
    false,
  );
  const out =
    "ℹ tests 10\nℹ pass 8\nℹ fail 0\nℹ cancelled 0\nℹ skipped 2\nℹ todo 0";
  assert.equal(testSummary(out).skipped, 2);
  assert.equal(judge({ kind: "test" }, 0, out).ok, true);
  assert.equal(judge({ kind: "test-strict" }, 0, out).ok, false);
  assert.equal(judge({ kind: "test" }, 1, out).ok, false);
  assert.equal(judge({ kind: "test" }, 0, "no summary").ok, false);
});

function tempRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "hygiene-"));
  const git = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  for (const [path, text] of Object.entries(files)) {
    writeFileSync(join(dir, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", "t");
  return { dir, git };
}

test("hygiene flags planted findings in a temporary repository, and honours the allowlist", () => {
  // Fake values are assembled at run time so that this file itself stays clean.
  const planted = {
    "a.txt": `key ${"AKIA"}${"Q".repeat(16)}\n`,
    "b.txt": `-----BEGIN ${"RSA "}PRIVATE ${"KEY"}-----\n`,
    "c.txt": `token ${"ghp_"}${"a".repeat(36)}\n`,
    "d.txt": `arn:aws:iam::${"4827"}${"1930"}${"5561"}:role/x\n`,
    "e.txt": `mail ${"someone"}@${"corp.org"}\n`,
    "f.txt": `ip ${"8.8"}.${"4.4"}\n`,
    "g.txt": `eyJ${"a".repeat(10)}.eyJ${"b".repeat(10)}.${"c".repeat(10)}\n`,
    "ok.txt": `a@example.com 192.0.2.7 127.0.0.1 arn:aws:iam::${"4".repeat(12)}:role/x 09d14c72-0645-44cd-beee-276837068349\n`,
    ".env": "X=1\n",
    "k.pem": "x\n",
  };
  const { dir } = tempRepo(planted);
  try {
    const { findings } = scanTracked(dir);
    const got = findings.map((f) => `${f.path} ${f.pattern}`).sort();
    assert.deepEqual(got, [
      ".env tracked .env file",
      "a.txt aws-access-key-id",
      "b.txt private-key-pem",
      "c.txt github-token",
      "d.txt account-id-like",
      "d.txt arn-with-account",
      "e.txt email",
      "f.txt ipv4",
      "g.txt jwt",
      "k.pem tracked *.pem",
    ]);
    assert.equal(findings.filter((f) => f.path === "ok.txt").length, 0);
    const history = scanHistory(dir).findings.map((f) => f.pattern);
    assert.ok(history.includes("aws-access-key-id"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(allowed("email", "x@example.com", "README.md"), true);
  assert.equal(allowed("ipv4", "10.0.0.1", "docs/x.md"), false);
  assert.equal(allowed("ipv4", "10.0.0.1", "tests/x.test.mjs"), true);
  assert.deepEqual(scanText("x", "ASIA" + "B".repeat(16)), [
    { path: "x", line: 1, pattern: "aws-access-key-id" },
  ]);
});

test("hygiene: the generated-file check fails on an untracked file", () => {
  const { dir } = tempRepo({ "a.txt": "x\n" });
  try {
    writeFileSync(join(dir, "new.txt"), "y\n");
    const p = spawnSync(
      process.execPath,
      [new URL("../scripts/repo-hygiene.mjs", import.meta.url).pathname],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(p.status, 1);
    assert.match(p.stdout, /working tree not clean: new\.txt/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review: the browser server serves only page assets, refuses secrets and symlink escapes, and survives a malformed URL", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"));
  const outside = mkdtempSync(join(tmpdir(), "outside-"));
  try {
    for (const dir of [
      ".secrets",
      ".git",
      "tests/browser",
      "lib",
      "public/keys",
    ]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    writeFileSync(join(root, ".secrets/db_password"), "synthetic\n");
    writeFileSync(join(root, "amplify.local.json"), "{}\n");
    writeFileSync(join(root, ".git/config"), "[core]\n");
    writeFileSync(join(root, "package.json"), "{}\n");
    writeFileSync(join(root, "tests/browser/page.html"), "<p>ok</p>\n");
    writeFileSync(join(root, "tests/amplify.local.json"), "{}\n");
    writeFileSync(join(outside, "secret.txt"), "outside\n");
    symlinkSync(join(outside, "secret.txt"), join(root, "lib/escape.txt"));
    symlinkSync(outside, join(root, "public/out"));
    const { server, origin } = await serve(root);
    try {
      const status = async (path) => (await fetch(origin + path)).status;
      for (const path of [
        "/.secrets/db_password",
        "/amplify.local.json",
        "/.git/config",
        "/package.json",
        "/tests/amplify.local.json",
        "/tests/.hidden",
        "/lib/escape.txt",
        "/public/out/secret.txt",
        "/tests/%2e%2e/package.json",
        "/tests/..%2fpackage.json",
        "/",
        "/tests",
      ]) {
        assert.equal(await status(path), 404, path);
      }
      assert.equal(await status("/tests/browser/page.html"), 200);
      assert.equal(await status("/%"), 400);
      assert.equal(
        await status("/tests/browser/page.html"),
        200,
        "still serving",
      );
    } finally {
      server.close();
    }
    assert.deepEqual(resolveRequest(root, "/%E0%A4%A"), { status: 400 });
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("review: hygiene finds AWS secret access keys and session tokens, printing only the pattern", () => {
  const secret = "A".repeat(20) + "b/c+".repeat(5);
  for (const line of [
    `aws_secret_access_key = ${secret}`,
    `"secretAccessKey": "${secret}"`,
    `SecretAccessKey=${secret}`,
  ]) {
    assert.deepEqual(
      scanText("x", line).map((f) => f.pattern),
      ["aws-secret-access-key"],
      line,
    );
  }
  assert.deepEqual(scanText("x", "secretAccessKey: short").length, 0);
  const token = "IQoJb3JpZ2lu" + "X".repeat(24);
  assert.deepEqual(scanText("x", `token ${token}`), [
    { path: "x", line: 1, pattern: "aws-session-token" },
  ]);
  assert.ok(!JSON.stringify(scanText("x", `token ${token}`)).includes(token));
});
