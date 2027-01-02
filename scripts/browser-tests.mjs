// npm run test:browser (Task 12.1). Serves the repository on 127.0.0.1 with
// node:http, opens every tests/browser/*.html in headless Chromium through
// playwright-core, aborts every request outside the local origin, and fails
// unless every page reports all of its checks as passed (window.__results).
// The browser comes from CHROMIUM_PATH; nothing is downloaded.
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createServer } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};
export const PAGE_TIMEOUT_MS = 60_000;

/** True only for a URL on exactly the local origin. */
export function isLocalRequest(url, origin) {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/**
 * Interpret a page's window.__results.
 *
 * @param {unknown} results
 */
export function parseResults(results) {
  const r = /** @type {any} */ (results);
  if (!r || r.done !== true || !Array.isArray(r.checks)) {
    return { ok: false, passed: 0, failed: [], reason: "no results" };
  }
  const failed = r.checks
    .filter((c) => c?.pass !== true)
    .map((c) => String(c?.name));
  const passed = r.checks.length - failed.length;
  if (r.error)
    return { ok: false, passed, failed, reason: `page error ${r.error}` };
  if (r.checks.length === 0)
    return { ok: false, passed, failed, reason: "no checks" };
  return {
    ok: failed.length === 0,
    passed,
    failed,
    reason: failed.length ? "failed checks" : "ok",
  };
}

/** The only top-level directories the browser pages may load from. */
export const SERVED_ROOTS = Object.freeze([
  "tests",
  "lib",
  "public",
  "node_modules",
]);

/**
 * Map a request URL to a file under `root`, or a status. Only paths under
 * SERVED_ROOTS are served. Any dot segment (.git, .secrets, .env …) and any
 * amplify.local.json segment is refused, and the real path (symlinks
 * resolved) must stay inside the real root.
 *
 * @param {string} root
 * @param {string | undefined} url
 * @returns {{ status: 200, file: string } | { status: 400 | 404 }}
 */
export function resolveRequest(root, url) {
  let path;
  try {
    path = decodeURIComponent(new URL(url ?? "/", "http://x").pathname);
  } catch {
    return { status: 400 };
  }
  const segments = path.split("/").filter(Boolean);
  if (
    segments.length < 2 ||
    !SERVED_ROOTS.includes(segments[0]) ||
    segments.some(
      (s) =>
        s.startsWith(".") || s === "amplify.local.json" || s.includes("\\"),
    )
  ) {
    return { status: 404 };
  }
  try {
    const realRoot = realpathSync(root);
    const file = realpathSync(join(realRoot, ...segments));
    if (!file.startsWith(realRoot + sep) || !statSync(file).isFile()) {
      return { status: 404 };
    }
    return { status: 200, file };
  } catch {
    return { status: 404 };
  }
}

/** A static file server for the browser pages, bound to 127.0.0.1. */
export function serve(root = ROOT) {
  const server = createServer((req, res) => {
    const r = resolveRequest(root, req.url);
    if (r.status !== 200) {
      res.writeHead(r.status).end();
      return;
    }
    let body;
    try {
      body = readFileSync(r.file);
    } catch {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": TYPES[extname(r.file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }),
    ),
  );
}

export function browserPath(env = process.env) {
  const path = env.CHROMIUM_PATH;
  if (!path)
    throw new Error(
      "CHROMIUM_PATH is not set: point it at a Chromium or Google Chrome executable",
    );
  if (!existsSync(path))
    throw new Error(`CHROMIUM_PATH does not exist: ${path}`);
  return path;
}

async function main() {
  const executablePath = browserPath();
  const { chromium } = await import("playwright-core");
  const pages = readdirSync(join(ROOT, "tests/browser"))
    .filter((f) => f.endsWith(".html"))
    .sort();
  const { server, origin } = await serve();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox"],
  });
  let ok = true;
  try {
    for (const name of pages) {
      const context = await browser.newContext();
      const page = await context.newPage();
      let aborted = 0;
      await page.route("**/*", (route) => {
        if (isLocalRequest(route.request().url(), origin))
          return route.continue();
        aborted += 1;
        return route.abort();
      });
      let results = null;
      try {
        await page.goto(`${origin}/tests/browser/${name}`);
        await page.waitForFunction(
          () => window.__results?.done === true,
          null,
          { timeout: PAGE_TIMEOUT_MS },
        );
        results = await page.evaluate(() => window.__results);
      } catch {
        results = null;
      }
      const r = parseResults(results);
      if (!r.ok) ok = false;
      console.log(
        `${r.ok ? "pass" : "FAIL"} ${name}: ${r.passed} passed, ${r.failed.length} failed (${r.reason}), ${aborted} outside requests aborted${r.failed.length ? `: ${r.failed.join(", ")}` : ""}`,
      );
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (pages.length === 0) ok = false;
  console.log(
    `test:browser ${ok ? "passed" : "FAILED"}: ${pages.length} pages`,
  );
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`test:browser: ${error.message}`);
    process.exit(2);
  });
}
