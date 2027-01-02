// npm run audit:check (Task 12.1). Compares `npm audit --json` with the
// accepted set in docs/security/accepted-advisories.json. Fails on any high or
// critical advisory that is not accepted, and on any accepted advisory whose
// affected package set changes. Moderate and low findings are warnings.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SEVERE = new Set(["high", "critical"]);
const ADVISORY = /\/advisories\/(GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4})$/;

/**
 * The advisory IDs behind each vulnerable package, following transitive
 * `via` package names.
 *
 * @param {Record<string, { via: Array<string | { url?: string, source?: number }> }>} vulns
 */
export function advisoriesByPackage(vulns) {
  /** @type {Map<string, Set<string>>} */
  const memo = new Map();
  /** @param {string} name @param {Set<string>} seen */
  const resolve = (name, seen) => {
    if (memo.has(name)) return memo.get(name);
    const ids = new Set();
    if (seen.has(name) || !vulns[name]) return ids;
    seen.add(name);
    for (const via of vulns[name].via ?? []) {
      if (typeof via === "string") {
        for (const id of resolve(via, seen)) ids.add(id);
      } else {
        const m = ADVISORY.exec(via.url ?? "");
        ids.add(m ? m[1] : `source:${via.source ?? "unknown"}`);
      }
    }
    memo.set(name, ids);
    return ids;
  };
  return Object.fromEntries(
    Object.keys(vulns).map((name) => [
      name,
      [...resolve(name, new Set())].sort(),
    ]),
  );
}

/**
 * @param {{ vulnerabilities?: Record<string, any> }} audit `npm audit --json`
 * @param {{ advisories: Array<{ id: string, packages: string[] }> }} accepted
 */
export function evaluateAudit(audit, accepted) {
  const vulns = audit.vulnerabilities ?? {};
  const byPackage = advisoriesByPackage(vulns);
  const errors = [];
  const warnings = [];
  const listed = new Map(
    accepted.advisories.map((a) => [a.id, [...a.packages].sort()]),
  );
  /** @type {Map<string, string[]>} */
  const seen = new Map();
  for (const [name, v] of Object.entries(vulns).sort()) {
    if (!SEVERE.has(v.severity)) {
      warnings.push(`${v.severity}: ${name} (${byPackage[name].join(", ")})`);
      continue;
    }
    for (const id of byPackage[name]) {
      if (!listed.has(id))
        errors.push(`${v.severity} advisory not accepted: ${id} in ${name}`);
      seen.set(id, [...(seen.get(id) ?? []), name].sort());
    }
  }
  for (const [id, packages] of listed) {
    const now = seen.get(id) ?? [];
    if (now.join() !== packages.join()) {
      errors.push(
        `accepted advisory ${id}: package set changed from [${packages.join(", ")}] to [${now.join(", ")}]`,
      );
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

function main() {
  const p = spawnSync("npm", ["audit", "--json"], {
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  let audit;
  try {
    audit = JSON.parse(p.stdout);
  } catch {
    console.error("audit:check: npm audit did not return JSON");
    process.exit(2);
  }
  const accepted = JSON.parse(
    readFileSync(
      new URL("../docs/security/accepted-advisories.json", import.meta.url),
      "utf8",
    ),
  );
  const result = evaluateAudit(audit, accepted);
  for (const w of result.warnings) console.log(`warning: ${w}`);
  for (const e of result.errors) console.log(`error: ${e}`);
  const m = audit.metadata?.vulnerabilities ?? {};
  console.log(
    `audit:check ${result.ok ? "passed" : "FAILED"}: critical ${m.critical ?? 0}, high ${m.high ?? 0}, moderate ${m.moderate ?? 0}, low ${m.low ?? 0}; accepted ${accepted.advisories.map((a) => a.id).join(", ")}`,
  );
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
