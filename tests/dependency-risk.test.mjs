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
