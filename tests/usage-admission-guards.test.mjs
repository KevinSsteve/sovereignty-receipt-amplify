// Source guards for the Task 7.2 admission adapter. They read committed
// source text and fail if a forbidden mechanism appears.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

function walk(directory) {
  const out = [];
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name);
    if (statSync(join(root, path)).isDirectory()) {
      out.push(...walk(path));
    } else if (/\.(ts|tsx|mjs|js|jsx)$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

const SERVER = [
  "lib/server/guest-address.mjs",
  "lib/server/guest-pseudonym.mjs",
  "lib/server/usage-admission.mjs",
  "lib/server/pre-invocation.ts",
];
const APP_AND_LIB = [...walk("app"), ...walk("lib")];
const INFER_ROUTE = "app/api/infer/route.ts";
const SERVER_ONLY_IMPORT =
  /["'](?:@\/)?(?:\.\.?\/)*(?:lib\/)?server\/|["']@aws-amplifygen3\/db-js["']|["']pg["']|["']ipaddr\.js["']/;

const HEALTH_ROUTE = "app/api/health/route.ts";
// Task 11.1: the health route imports exactly the health module, nothing else.
const healthRouteImports = () =>
  [...code(HEALTH_ROUTE).matchAll(/\bfrom\s+["']([^"']+)["']/g)].map(
    (m) => m[1],
  );

test("server database/HMAC modules and drivers are imported only by server modules", () => {
  for (const path of APP_AND_LIB) {
    if (path.startsWith("lib/server/")) {
      continue;
    }
    if (path === INFER_ROUTE) {
      // Task 8.2: the permanent route imports only server modules, and no
      // driver directly.
      assert.doesNotMatch(
        code(path),
        /["']@aws-amplifygen3\/db-js["']|["']pg["']|["']ipaddr\.js["']|usage-admission|guest-/,
        path,
      );
      continue;
    }
    if (path === HEALTH_ROUTE) {
      assert.deepEqual(healthRouteImports(), [
        "../../../lib/server/health-probe.mjs",
      ]);
      continue;
    }
    assert.doesNotMatch(code(path), SERVER_ONLY_IMPORT, path);
  }
  for (const path of APP_AND_LIB) {
    if (/^\s*["']use client["']/m.test(read(path))) {
      assert.doesNotMatch(
        code(path),
        SERVER_ONLY_IMPORT,
        `client module ${path}`,
      );
      assert.doesNotMatch(
        code(path),
        /lib\/auth\/server|node:crypto/,
        `client module ${path}`,
      );
    }
  }
  for (const path of SERVER) {
    assert.doesNotMatch(read(path), /["']use client["']/, path);
    assert.doesNotMatch(
      code(path),
      /from\s+["'](react|react-dom|next\/(?!headers))/,
      path,
    );
  }
});

// Task 8.2 adds exactly two fixed statements in lib/server/receipt-store.mjs
// (guarded in tests/authenticated-receipt-guards.test.mjs). Nothing else.
test("the only SQL in application code is the fixed admission statement and the two receipt statements", () => {
  const SQL =
    /\b(select|insert\s+into|update\s+[\w."]+\s+set|delete\s+from|truncate|merge\s+into|copy\s+\w|alter|drop|grant|create\s+(table|function))\b/gi;
  const found = [];
  for (const path of APP_AND_LIB) {
    for (const match of code(path).matchAll(SQL)) {
      found.push(`${path}: ${match[0]}`);
    }
  }
  assert.deepEqual(found, [
    "lib/server/health-probe.mjs: select",
    "lib/server/receipt-store.mjs: select",
    "lib/server/receipt-store.mjs: insert into",
    "lib/server/usage-admission.mjs: select",
  ]);
  const admission = code("lib/server/usage-admission.mjs");
  assert.match(
    admission,
    /export const ADMISSION_SQL =\s*"select private\.admit_request\(\$1::text, \$2::bytea\) as result";/,
  );
});

test("one admission query call and one receipt-store query call, each parameterized", () => {
  const calls = APP_AND_LIB.flatMap((path) =>
    [...code(path).matchAll(/\.query\s*\(([^)]*)\)/g)].map(
      (m) => `${path}: ${m[1]}`,
    ),
  );
  assert.deepEqual(calls, [
    "lib/server/health-probe.mjs: HEALTH_SQL",
    "lib/server/receipt-store.mjs: sql, parameters",
    "lib/server/usage-admission.mjs: ADMISSION_SQL, [kind, guestKey]",
  ]);
  const admission = code("lib/server/usage-admission.mjs");
  assert.doesNotMatch(admission, /`[^`]*\$\{[^`]*`/, "no template-literal SQL");
  assert.match(admission, /admitRequest\("authenticated", null\)/);
  assert.match(admission, /admitRequest\("guest", Buffer\.from\(pseudonym\)\)/);
  assert.equal(
    admission.match(/admitRequest\(/g).length,
    3,
    "definition plus two fixed calls",
  );
});

test("no direct counter or receipt table access and no Data API write client", () => {
  for (const path of APP_AND_LIB) {
    const text = code(path);
    assert.doesNotMatch(text, /usage_counters/, path);
    // public.receipts is reached only by the Task 8.2 store's two statements.
    if (path !== "lib/server/receipt-store.mjs") {
      assert.doesNotMatch(text, /public\.receipts|["']receipts["']/, path);
    }
    assert.doesNotMatch(
      text,
      /service_role|serviceRole|\/rest\/|createAdminClient|@aws-amplifygen3\/data|postgrest/i,
      path,
    );
  }
});

test("server modules never log, read headers or reach the prompt or user ID", () => {
  for (const path of SERVER) {
    const text = code(path);
    assert.doesNotMatch(text, /\bconsole\s*\.|process\.(stdout|stderr)/, path);
    assert.doesNotMatch(
      text,
      /x-forwarded-for|["']forwarded["']|x-real-ip|true-client-ip|headers\s*\.\s*get/i,
      path,
    );
  }
  for (const path of [
    "lib/server/guest-address.mjs",
    "lib/server/guest-pseudonym.mjs",
    "lib/server/usage-admission.mjs",
  ]) {
    const text = code(path);
    assert.doesNotMatch(text, /\bprompt\b/, path);
    assert.doesNotMatch(text, /\buserId\b|\bowner/i, path);
    assert.doesNotMatch(text, /process\.env/, path);
  }
});

test("the raw address goes only to the parser; the port never reaches the HMAC", () => {
  const admission = code("lib/server/usage-admission.mjs");
  const uses = admission.match(/\bcloudFrontViewerAddress\b/g) ?? [];
  assert.equal(uses.length, 3, "key check, destructuring, parser argument");
  assert.match(admission, /parseAddress\(cloudFrontViewerAddress\)/);
  assert.match(admission, /guestPseudonym\(hmacKey, parsed\.bytes\)/);

  const pseudonym = code("lib/server/guest-pseudonym.mjs");
  const updates = [...pseudonym.matchAll(/mac\.update\(([^)]*)\)/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(updates, ["DOMAIN", "addressBytes"]);
  assert.match(pseudonym, /createHmac\("sha256", key\)/);
  assert.doesNotMatch(pseudonym, /createHash\s*\(/, "no unkeyed hash");

  const address = code("lib/server/guest-address.mjs");
  // The port capture groups are used only by the port check.
  assert.deepEqual(address.match(/v[46]\[2\]/g), ["v4[2]", "v6[2]"]);
  assert.match(address, /isValidPort\(v4\[2\]\)/);
  assert.match(address, /isValidPort\(v6\[2\]\)/);
  assert.equal(address.match(/isValidPort\(/g).length, 3);
});

test("the HMAC key has no default, no fallback and no public variant", () => {
  const admission = code("lib/server/usage-admission.mjs");
  assert.deepEqual(admission.match(/env\[[^\]]*\]/g), [
    "env[GUEST_HMAC_KEY_ENV]",
  ]);
  assert.doesNotMatch(admission, /env\[GUEST_HMAC_KEY_ENV\]\s*(\?\?|\|\|)/);
  assert.match(
    code("lib/server/guest-pseudonym.mjs"),
    /GUEST_HMAC_KEY_ENV = "SOVEREIGNTY_GUEST_HMAC_KEY";/,
  );
  for (const path of [...APP_AND_LIB, "next.config.ts", "amplify.jsonc"]) {
    assert.doesNotMatch(read(path), /NEXT_PUBLIC_/, path);
  }
  for (const path of APP_AND_LIB) {
    if (!path.startsWith("lib/server/")) {
      assert.doesNotMatch(
        read(path),
        /SOVEREIGNTY_GUEST_HMAC_KEY|GUEST_HMAC_KEY_ENV/,
        path,
      );
    }
  }
});

test("the build cannot print the HMAC key, and the live plan uses scope ALL", () => {
  // The key has scope ALL, so the build receives it (accepted under TB-6A).
  // The build and npm scripts must stay fixed and never print environment.
  const config = JSON.parse(
    read("amplify.jsonc")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n"),
  );
  assert.equal(config.deploy.install, "npm ci --ignore-scripts");
  assert.equal(config.deploy.build, "npx @aws-amplifygen3/adapter-nextjs");
  const scripts = Object.values(JSON.parse(read("package.json")).scripts);
  for (const command of [
    config.deploy.install,
    config.deploy.build,
    ...scripts,
  ]) {
    assert.doesNotMatch(
      command,
      /printenv|\benv\b|\bset\s+-x|\becho\b|\$\{?[A-Z_]+|process\.env|SOVEREIGNTY_GUEST_HMAC_KEY/,
      command,
    );
  }
  const plan = read("docs/evidence/inference/usage-admission-local-design.md");
  const commands =
    plan.match(/aws amplifygen3 var set SOVEREIGNTY_GUEST_HMAC_KEY[^`|]*/g) ??
    [];
  assert.equal(commands.length, 1);
  assert.match(commands[0], /--secret --scope ALL --env preview/);
  assert.doesNotMatch(plan, /--scope BACKEND/);
  assert.doesNotMatch(plan, /NEXT_PUBLIC_SOVEREIGNTY/);
});

test("every opened client is closed in finally, with no retry or refund", () => {
  const admission = code("lib/server/usage-admission.mjs");
  assert.match(
    admission,
    /finally \{\s*if \(client\) \{\s*try \{\s*await client\.end\(\);/,
  );
  assert.equal(admission.match(/new PgClient\(/g).length, 1);
  assert.doesNotMatch(
    admission,
    /\b(retry|refund|decrement|for\s*\(|while\s*\()/i,
  );
  assert.doesNotMatch(admission, /\bPool\b/);
});

test("unknown database results never map to admitted", () => {
  const admission = code("lib/server/usage-admission.mjs");
  assert.match(
    admission,
    /admitted: ADMISSION_RESULTS\.ADMITTED,\s*guest_limit: ADMISSION_RESULTS\.RATE_LIMITED,\s*deployment_limit: ADMISSION_RESULTS\.RATE_LIMITED,\s*\}\);/,
  );
  assert.match(admission, /: ADMISSION_RESULTS\.UNAVAILABLE;/);
});

test("the composition does no work at import time and builds dependencies once", () => {
  // Task 7.3: the Bedrock adapter is now composed here, through one
  // module-level lazy value; the composition still calls nothing itself.
  const composition = code("lib/server/pre-invocation.ts");
  const topLevel = composition
    .split("\n")
    .filter(
      (line) =>
        /^\S/.test(line) &&
        !/^(import|export function|type|\}|\s|\);)/.test(line),
    );
  assert.deepEqual(topLevel, [
    "export const serverPreInvocationDeps = createLazyValue(() =>",
  ]);
  assert.match(
    composition,
    /createLazyValue\(\(\) =>\s*createPreInvocationDeps\(createBedrockInference\(\)\),\s*\);/,
  );
  assert.doesNotMatch(
    composition,
    /@aws-sdk|Converse|InvokeModel|\.admit\(|\.invoke\(|\.get\(/,
  );
  // Task 8.2: only the permanent route reuses the lazy value, by reference
  // and at module level; nothing in app rebuilds the dependencies.
  for (const path of walk("app")) {
    if (path === INFER_ROUTE) continue;
    if (path === HEALTH_ROUTE) {
      assert.deepEqual(healthRouteImports(), [
        "../../../lib/server/health-probe.mjs",
      ]);
      continue;
    }
    assert.doesNotMatch(
      read(path),
      /lib\/server|pre-invocation|createPreInvocationDeps|serverPreInvocationDeps/,
      path,
    );
  }
  assert.equal(existsSync(join(root, INFER_ROUTE)), true);
  const route = code(INFER_ROUTE);
  assert.doesNotMatch(route, /createPreInvocationDeps|\.get\(/);
  assert.equal(route.match(/serverPreInvocationDeps/g).length, 2);
});

test("Tasks 7.2 and 7.3 are complete only with evidence; 7.4 is superseded", () => {
  const tasks = read(".kiro/specs/sovereignty-receipt-mvp/tasks.md");
  assert.match(tasks, /^- \[x\] \*\*7\.2 /m);
  assert.ok(
    tasks.includes("docs/evidence/inference/preview-usage-admission.md"),
  );
  assert.ok(
    existsSync(
      join(root, "docs/evidence/inference/preview-usage-admission.md"),
    ),
  );
  assert.match(tasks, /^- \[x\] \*\*7\.3 /m);
  assert.ok(tasks.includes("docs/evidence/inference/bedrock-adapter-local.md"));
  assert.ok(
    existsSync(join(root, "docs/evidence/inference/bedrock-adapter-local.md")),
  );
  assert.match(tasks, /^- \[x\] \*\*7\.4 /m);
});
