// npm run hygiene (Task 12.1). Scans tracked files for credentials and
// private identifiers, refuses tracked secret or generated paths, and checks
// that the working tree is clean (run it after the build: the generated-file
// check). `--history` applies the same patterns to every blob reachable from
// any ref (Task 13.2). Findings print as path:line and the pattern name; the
// matched value is never printed.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Content patterns. Each match is a finding unless the allowlist covers it. */
export const PATTERNS = Object.freeze([
  ["aws-access-key-id", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["private-key-pem", /-----BEGIN (?:[A-Z]+ )?PRIVATE[ ]KEY-----/g],
  ["github-token", /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g],
  [
    "aws-secret-access-key",
    /(?:aws_secret_access_key|secretAccessKey|SecretAccessKey).{0,4}?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/gi,
  ],
  ["aws-session-token", /IQoJb3JpZ2lu[A-Za-z0-9/+]{20,}/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ["arn-with-account", /\barn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:\d{12}:/g],
  // Twelve digits standing alone: not part of a hex string, UUID or version.
  ["account-id-like", /(?<![0-9A-Za-z._-])\d{12}(?![0-9A-Za-z._-])/g],
  ["email", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ["ipv4", /\b(?:\d{1,3}\.){3}\d{1,3}\b/g],
]);

/** Paths that must never be tracked. */
export const FORBIDDEN_PATHS = Object.freeze([
  [/(^|\/)\.env(\..*)?$/, ".env file"],
  [/\.pem$/, "*.pem"],
  [/\.key$/, "*.key"],
  [/(^|\/)amplify\.local\.json$/, "amplify.local.json"],
  [/(^|\/)\.secrets\//, ".secrets/"],
  [/(^|\/)\.amplify\//, ".amplify/"],
  [/(^|\/)node_modules\//, "node_modules/"],
  [/(^|\/)\.next\//, ".next/"],
]);

/**
 * Allowlist. Each entry names the pattern, a test on the matched value or the
 * path, and the reason. Keep it small.
 */
// The two account numbers that AWS documentation uses in its examples. They
// appear in earlier commits of this repository (history scan). Built from
// parts so that this file holds no account-like literal.
const AWS_DOC_ACCOUNTS = `(?:${"1234"}${"5678"}${"9012"}|${"1111"}${"2222"}${"3333"})`;

export const ALLOWLIST = Object.freeze([
  {
    pattern: "account-id-like",
    value: new RegExp(`^${AWS_DOC_ACCOUNTS}$`),
    reason: "AWS documentation example accounts",
  },
  {
    pattern: "arn-with-account",
    value: new RegExp(`:${AWS_DOC_ACCOUNTS}:$`),
    reason: "AWS documentation example accounts",
  },
  {
    pattern: "email",
    value: /@(?:[a-z0-9-]+\.)*example\.(?:com|org|net)$/i,
    reason: "example.com and other reserved example domains (RFC 2606)",
  },
  {
    pattern: "email",
    value: /\.(?:test|example|invalid|localhost)$/i,
    reason: "reserved test top-level domains (RFC 2606)",
  },
  {
    pattern: "email",
    value: /^aws-cli@amazon\.com$/,
    reason:
      "the public identity on the AWS CLI release signing key, quoted in the CLI install evidence",
  },
  {
    pattern: "ipv4",
    value: /^(?:127\.\d+\.\d+\.\d+|0\.0\.0\.0)$/,
    reason: "loopback and the unspecified address",
  },
  {
    pattern: "ipv4",
    value: /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/,
    reason: "documentation ranges (RFC 5737)",
  },
  {
    pattern: "ipv4",
    value: /^4\.1\.3\.[12]$/,
    path: /^docs\//,
    reason: "RFC 6265bis section numbers, not addresses",
  },
  {
    pattern: "ipv4",
    value:
      /^(?:10\.|172\.16\.|192\.168\.|169\.254\.|224\.|255\.255\.255\.255$|100\.64\.|198\.051\.100\.)/,
    path: /^tests\//,
    reason:
      "private and special-purpose addresses used as refusal fixtures in the guest-address tests",
  },
  {
    pattern: "account-id-like",
    value: /^(\d)\1{11}$/,
    reason: "synthetic repeated-digit accounts used by the tests",
  },
  {
    pattern: "account-id-like",
    path: /^(package-lock\.json|migrations\/.*\.sql|tests\/vectors\/.*|public\/keys\/.*)$/,
    reason: "lockfile integrity data, migration timestamps and public vectors",
  },
  {
    pattern: "account-id-like",
    value: /^20\d{10}$/,
    reason:
      "timestamps (yyyymmddhhmm), such as migration names and pricing offer versions",
  },
  {
    pattern: "arn-with-account",
    value: /:(\d)\1{11}:$/,
    reason: "synthetic repeated-digit accounts used by the tests",
  },
  { pattern: "jwt", path: /^tests\//, reason: "synthetic test tokens" },
]);

/** @param {string} pattern @param {string} value @param {string} path */
export function allowed(pattern, value, path) {
  return ALLOWLIST.some(
    (a) =>
      a.pattern === pattern &&
      (!a.value || a.value.test(value)) &&
      (!a.path || a.path.test(path)),
  );
}

/**
 * @param {string} path
 * @param {string} text
 * @returns {{ path: string, line: number, pattern: string }[]}
 */
export function scanText(path, text) {
  const findings = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const [name, re] of PATTERNS) {
      for (const m of line.matchAll(re)) {
        if (name === "ipv4" && m[0].split(".").some((o) => Number(o) > 255))
          continue;
        if (!allowed(name, m[0], path))
          findings.push({ path, line: i + 1, pattern: name });
      }
    }
  });
  return findings;
}

/** @param {string[]} paths */
export function forbiddenPaths(paths) {
  return paths.flatMap((p) =>
    FORBIDDEN_PATHS.filter(([re]) => re.test(p)).map(([, why]) => ({
      path: p,
      pattern: `tracked ${why}`,
    })),
  );
}

function git(args, cwd, input) {
  // No encoding: stdout is a Buffer, so binary blobs are detected, not decoded.
  const p = spawnSync("git", args, { cwd, maxBuffer: 1 << 30, input });
  if (p.status !== 0) throw new Error(`git ${args[0]} failed`);
  return p.stdout;
}
const isText = (buf) => !buf.subarray(0, 8000).includes(0);

/** Scan the tracked files of the working tree at `cwd`. */
export function scanTracked(cwd) {
  const paths = git(["ls-files", "-z"], cwd)
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  const findings = forbiddenPaths(paths);
  for (const path of paths) {
    let buf;
    try {
      buf = git(["show", `:${path}`], cwd);
    } catch {
      continue;
    }
    if (isText(buf)) findings.push(...scanText(path, buf.toString("utf8")));
  }
  return { files: paths.length, findings };
}

/** Scan every blob reachable from any ref. */
export function scanHistory(cwd) {
  const list = git(["rev-list", "--objects", "--all"], cwd)
    .toString("utf8")
    .split("\n")
    .filter(Boolean);
  const blobs = new Map();
  for (const line of list) {
    const [sha, ...rest] = line.split(" ");
    const path = rest.join(" ");
    if (path && !blobs.has(sha)) blobs.set(sha, path);
  }
  const findings = [];
  const types = git(
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    cwd,
    [...blobs.keys()].join("\n") + "\n",
  ).toString("utf8");
  const blobShas = types
    .split("\n")
    .filter((l) => l.endsWith(" blob"))
    .map((l) => l.split(" ")[0]);
  findings.push(
    ...forbiddenPaths([...new Set(blobShas.map((s) => blobs.get(s)))]),
  );
  for (const sha of blobShas) {
    const buf = git(["cat-file", "blob", sha], cwd);
    if (isText(buf))
      findings.push(
        ...scanText(
          `${blobs.get(sha)}@${sha.slice(0, 12)}`,
          buf.toString("utf8"),
        ).map((f) => ({ ...f, path: f.path })),
      );
  }
  return { files: blobShas.length, findings };
}

/** Untracked or modified files after the build. */
export function dirtyTree(cwd) {
  return git(["status", "--porcelain"], cwd)
    .toString("utf8")
    .split("\n")
    .filter(Boolean);
}

function main() {
  const cwd = process.cwd();
  const history = process.argv.includes("--history");
  const { files, findings } = history ? scanHistory(cwd) : scanTracked(cwd);
  const dirty = history ? [] : dirtyTree(cwd);
  for (const f of findings)
    console.log(`finding: ${f.path}${f.line ? `:${f.line}` : ""} ${f.pattern}`);
  for (const d of dirty)
    console.log(`finding: working tree not clean: ${d.slice(3)}`);
  const ok = findings.length === 0 && dirty.length === 0;
  console.log(
    `hygiene${history ? " --history" : ""} ${ok ? "passed" : "FAILED"}: ${files} ${history ? "blobs" : "files"}, ${findings.length} findings${history ? "" : `, ${dirty.length} untracked or modified`}`,
  );
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
