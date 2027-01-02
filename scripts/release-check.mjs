// npm run check:release (Task 12.1). Runs every release check in order, stops
// at the first failure, and prints a summary table. `--install` runs
// `npm ci --ignore-scripts` first. See docs/operations/release-checks.md.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Parse the node:test summary (`ℹ tests N`, `ℹ pass N`, ...).
 *
 * @param {string} text
 */
export function testSummary(text) {
  const get = (k) => {
    const m = new RegExp(`^ℹ ${k} (\\d+)$`, "m").exec(text);
    return m ? Number(m[1]) : null;
  };
  return {
    tests: get("tests"),
    pass: get("pass"),
    fail: get("fail"),
    skipped: get("skipped"),
    todo: get("todo"),
    cancelled: get("cancelled"),
  };
}

/** ESLint's "✖ N problems (E errors, W warnings)" line, or zero. */
export function lintSummary(text) {
  const m = /\((\d+) errors?, (\d+) warnings?\)/.exec(text);
  return m
    ? { errors: Number(m[1]), warnings: Number(m[2]) }
    : { errors: 0, warnings: 0 };
}

/**
 * Judge one step from its exit status and output.
 *
 * @param {{ kind?: string }} step
 * @param {number | null} status
 * @param {string} output
 */
export function judge(step, status, output) {
  if (status !== 0) return { ok: false, detail: `exit ${status}` };
  if (step.kind === "lint") {
    const l = lintSummary(output);
    return {
      ok: l.errors === 0,
      detail: `${l.errors} errors, ${l.warnings} warnings`,
    };
  }
  if (step.kind === "test" || step.kind === "test-strict") {
    const t = testSummary(output);
    if (t.tests === null) return { ok: false, detail: "no test summary" };
    const bad = (t.fail ?? 0) + (t.cancelled ?? 0);
    const skipped = (t.skipped ?? 0) + (t.todo ?? 0);
    const ok = bad === 0 && (step.kind === "test" || skipped === 0);
    return {
      ok,
      detail: `${t.tests} tests, ${t.pass} passed, ${t.fail} failed, ${skipped} skipped`,
    };
  }
  return { ok: true, detail: "ok" };
}

export function steps(argv) {
  const npm = (...a) => ["npm", a];
  return [
    ...(argv.includes("--install")
      ? [{ name: "install", cmd: npm("ci", "--ignore-scripts") }]
      : []),
    { name: "format:check", cmd: npm("run", "-s", "format:check") },
    { name: "lint", cmd: npm("run", "-s", "lint"), kind: "lint" },
    { name: "typecheck", cmd: npm("run", "-s", "typecheck") },
    { name: "test", cmd: npm("test", "-s"), kind: "test" },
    { name: "build", cmd: npm("run", "-s", "build") },
    { name: "test after build", cmd: npm("test", "-s"), kind: "test-strict" },
    { name: "browser benches", cmd: npm("run", "-s", "test:browser") },
    { name: "dependency audit", cmd: npm("run", "-s", "audit:check") },
    { name: "repository hygiene", cmd: npm("run", "-s", "hygiene") },
  ];
}

function main() {
  const rows = [];
  let failed = false;
  for (const step of steps(process.argv.slice(2))) {
    const started = Date.now();
    const p = spawnSync(step.cmd[0], step.cmd[1], {
      encoding: "utf8",
      maxBuffer: 256 << 20,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
    });
    const output = `${p.stdout ?? ""}\n${p.stderr ?? ""}`;
    const v = judge(step, p.status, output);
    rows.push([
      step.name,
      v.ok ? "pass" : "FAIL",
      v.detail,
      `${((Date.now() - started) / 1000).toFixed(1)} s`,
    ]);
    if (!v.ok) {
      process.stdout.write(output.split("\n").slice(-60).join("\n") + "\n");
      failed = true;
      break;
    }
  }
  const w = [0, 1, 2, 3].map((i) =>
    Math.max(
      ...rows.map((r) => r[i].length),
      ["step", "result", "detail", "time"][i].length,
    ),
  );
  const line = (r) => `| ${r.map((c, i) => c.padEnd(w[i])).join(" | ")} |`;
  console.log(line(["step", "result", "detail", "time"]));
  console.log(`|${w.map((n) => "-".repeat(n + 2)).join("|")}|`);
  for (const r of rows) console.log(line(r));
  console.log(`check:release ${failed ? "FAILED" : "passed"}`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
