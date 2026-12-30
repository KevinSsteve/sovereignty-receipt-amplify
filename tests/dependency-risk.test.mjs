import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// Deterministic guards for the Better Auth phone-number advisory acceptance.
// They read local files only and never call a vulnerability service.

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(join(root, directory))) {
    const relative = join(directory, entry);
    if (statSync(join(root, relative)).isDirectory()) {
      files.push(...walk(relative));
    } else {
      files.push(relative);
    }
  }
  return files;
}

function strippedJsonc(text) {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

function collectStrings(value, found = []) {
  if (typeof value === "string") {
    found.push(value);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      found.push(key);
      collectStrings(child, found);
    }
  }
  return found;
}

const PHONE = /phone|sms|otp|msisdn|mobile[-_ ]?number/i;

// "NotPrincipal" is a fixed IAM policy element name and contains "otP". Only
// that exact token is ignored, and only in the IAM policy modules.
const IAM_ELEMENT = /\bNotPrincipal\b/g;
const scannedText = (file, text) =>
  file.startsWith("lib/security/") ? text.replace(IAM_ELEMENT, "") : text;

test("the IAM element exemption is exact and does not hide a real match", () => {
  assert.equal(
    PHONE.test(scannedText("lib/security/x.mjs", "NotPrincipal")),
    false,
  );
  assert.equal(
    PHONE.test(scannedText("lib/security/x.mjs", "NotPrincipal otp")),
    true,
  );
  assert.equal(
    PHONE.test(scannedText("lib/security/x.mjs", "NotPrincipals")),
    true,
  );
  assert.equal(PHONE.test(scannedText("lib/auth/x.mjs", "NotPrincipal")), true);
});

test("amplify.jsonc configures no phone, SMS, OTP or plugin", () => {
  const config = JSON.parse(strippedJsonc(read("amplify.jsonc")));
  const auth = config.backend.auth;
  assert.equal("plugins" in auth, false);
  assert.deepEqual(Object.keys(auth).sort(), ["appName", "emailAndPassword"]);
  for (const text of collectStrings(config)) {
    assert.equal(PHONE.test(text), false, text);
  }
});

test("no application form has a phone-number field and no route implements one", () => {
  const files = [...walk("app"), ...walk("lib")].filter((file) =>
    /\.(tsx?|mjs|jsx?)$/.test(file),
  );
  assert.ok(files.length > 0);
  for (const file of files) {
    assert.equal(PHONE.test(file), false, `path: ${file}`);
    const text = read(file);
    assert.equal(/type=["']tel["']/i.test(text), false, file);
    assert.equal(/autoComplete=["']tel/i.test(text), false, file);
    assert.equal(
      PHONE.test(scannedText(file, text)),
      false,
      `content: ${file}`,
    );
  }
  assert.equal(
    walk("app").some(
      (file) => /(^|\/)(route|page)\.tsx?$/.test(file) && PHONE.test(file),
    ),
    false,
  );
});

test("@aws-amplifygen3/auth-js stays exactly pinned", () => {
  const manifest = JSON.parse(read("package.json"));
  const pinned = manifest.dependencies["@aws-amplifygen3/auth-js"];
  assert.match(pinned, /^\d+\.\d+\.\d+$/);
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(
    lock.packages["node_modules/@aws-amplifygen3/auth-js"].version,
    pinned,
  );
});

test("the recorded Better Auth version matches the lock file and the risk document", () => {
  const lock = JSON.parse(read("package-lock.json"));
  const authJs = lock.packages["node_modules/@aws-amplifygen3/auth-js"];
  const betterAuthEntries = Object.entries(lock.packages).filter(([path]) =>
    path.endsWith("node_modules/better-auth"),
  );
  assert.ok(betterAuthEntries.length >= 1);
  const versions = new Set(betterAuthEntries.map(([, entry]) => entry.version));
  assert.equal(versions.size, 1);
  const [betterAuthVersion] = versions;
  assert.equal(authJs.dependencies["better-auth"], betterAuthVersion);

  const document = read("docs/security/dependency-risk-acceptance.md");
  const recorded = document.match(
    /^Recorded versions: @aws-amplifygen3\/auth-js=(\S+); better-auth=(\S+)$/m,
  );
  assert.ok(recorded, "the recorded-versions line is missing");
  assert.equal(recorded[1], authJs.version);
  assert.equal(recorded[2], betterAuthVersion);
  assert.ok(document.includes("GHSA-q747-mqgr-4gh7"));
  assert.ok(/invalidates this exception and blocks release/.test(document));
  assert.ok(/not suppressed|not\*\* suppressed/.test(document));
});

// Task 7.2 server database path: db-js adds a third audit path to the same
// Better Auth advisory. These guards keep that path single and pinned.
const SERVER_PACKAGES = ["@aws-amplifygen3/db-js", "pg", "ipaddr.js"];

test("server database packages are exactly pinned and recorded", () => {
  const manifest = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const document = read("docs/security/dependency-risk-acceptance.md");
  const recorded = document.match(
    /^Recorded server database path: @aws-amplifygen3\/db-js=(\S+); pg=(\S+); ipaddr\.js=(\S+)$/m,
  );
  assert.ok(recorded, "the recorded server-path line is missing");
  SERVER_PACKAGES.forEach((name, index) => {
    const pinned = manifest.dependencies[name];
    assert.match(pinned, /^\d+\.\d+\.\d+$/, name);
    assert.equal(lock.packages[`node_modules/${name}`].version, pinned, name);
    assert.equal(recorded[index + 1], pinned, name);
  });
});

test("db-js shares the single pinned auth-js and better-auth copy", () => {
  const lock = JSON.parse(read("package-lock.json"));
  const manifest = JSON.parse(read("package.json"));
  const dbJs = lock.packages["node_modules/@aws-amplifygen3/db-js"];
  assert.deepEqual(Object.keys(dbJs.dependencies ?? {}), [
    "@aws-amplifygen3/auth-js",
  ]);
  assert.equal(
    dbJs.dependencies["@aws-amplifygen3/auth-js"],
    manifest.dependencies["@aws-amplifygen3/auth-js"],
  );
  const authCopies = Object.keys(lock.packages).filter((path) =>
    path.endsWith("node_modules/@aws-amplifygen3/auth-js"),
  );
  assert.deepEqual(authCopies, ["node_modules/@aws-amplifygen3/auth-js"]);
});

test("no server database package or its dependencies has an install script", () => {
  const lock = JSON.parse(read("package-lock.json"));
  const withScripts = Object.entries(lock.packages)
    .filter(([, entry]) => entry.hasInstallScript)
    .map(([path]) => path);
  // esbuild is the only pre-existing package with an install script, and
  // installs always run with --ignore-scripts.
  assert.deepEqual(withScripts, ["node_modules/esbuild"]);
  assert.equal(
    lock.packages["node_modules/ipaddr.js"].hasInstallScript,
    undefined,
  );
});
