import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

// Static checks of the Task 4.2 migration text. These do not prove PostgreSQL
// behavior: constraints, RLS, the append-only trigger and concurrency still
// need tests against a real preview database.

const directory = new URL("../migrations/", import.meta.url);
const files = readdirSync(directory).filter((name) => name.endsWith(".sql"));
const FILE = "20261230120000_create_receipts_and_usage_counters.sql";
const raw = readFileSync(new URL(FILE, directory), "utf8");

// Strip comments and normalize whitespace and case for matching.
const sql = raw
  .replace(/--[^\n]*/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ")
  .toLowerCase();

function tableBody(name) {
  const match = sql.match(
    new RegExp(`create table public\\.${name} \\((.*?)\\); `),
  );
  assert.ok(match, `table ${name} not found`);
  return match[1];
}

function columnNames(body) {
  return body
    .split(/,(?![^(]*\))/)
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith("constraint "))
    .map((part) => part.split(" ")[0]);
}

function functionBody(name) {
  const start = sql.indexOf(`create function private.${name}(`);
  assert.ok(start >= 0, `function ${name} not found`);
  const end = sql.indexOf("$$;", start);
  return sql.slice(start, end + 3);
}

test("migration files use the documented Amplify naming format", () => {
  for (const name of files) {
    assert.match(name, /^\d{14}_[a-z0-9_]+\.sql$/, name);
  }
  assert.deepEqual(files, [FILE]);
});

test("receipts has exactly the approved columns and types", () => {
  const body = tableBody("receipts");
  assert.deepEqual(columnNames(body), [
    "receipt_id",
    "owner_id",
    "sequence",
    "previous_receipt_hash",
    "canonical_payload",
    "payload_hash",
    "signature_der",
    "key_id",
    "created_at",
  ]);
  assert.match(body, /receipt_id uuid not null,/);
  assert.match(body, /owner_id text not null,/);
  assert.match(body, /sequence bigint not null,/);
  assert.match(body, /previous_receipt_hash text,/);
  assert.match(body, /created_at timestamptz not null default now\(\)/);
  // The server supplies receipt_id, so there is no generated default.
  assert.equal(/receipt_id uuid[^,]*default/.test(body), false);
  assert.equal(/gen_random_uuid|uuid_generate/.test(sql), false);
});

test("receipts constraints match the design", () => {
  const body = tableBody("receipts");
  assert.match(body, /primary key \(receipt_id\)/);
  assert.match(body, /unique \(owner_id, sequence\)/);
  assert.match(body, /check \(sequence > 0\)/);
  assert.match(body, /sequence = 1 and previous_receipt_hash is null/);
  assert.match(
    body,
    /sequence > 1 and previous_receipt_hash is not null and length\(previous_receipt_hash\) > 0/,
  );
  for (const column of [
    "canonical_payload",
    "payload_hash",
    "signature_der",
    "key_id",
    "owner_id",
  ]) {
    assert.match(body, new RegExp(`check \\(length\\(${column}\\) > 0\\)`));
  }
  assert.match(
    sql,
    /create index receipts_owner_receipt_idx on public\.receipts \(owner_id, receipt_id\);/,
  );
});

test("no content, identity, IP, session or token columns exist", () => {
  const forbidden =
    /\b(prompt|response|answer|completion|content|email|ip|ip_address|client_ip|user_agent|session|token|password|user_id|phone)\w*\b/;
  for (const name of ["receipts", "usage_counters"]) {
    for (const column of columnNames(tableBody(name))) {
      assert.equal(forbidden.test(column), false, `${name}.${column}`);
    }
  }
  assert.equal(
    columnNames(tableBody("usage_counters")).includes("owner_id"),
    false,
  );
});

test("usage_counters has the approved bounded model", () => {
  const body = tableBody("usage_counters");
  assert.deepEqual(columnNames(body), [
    "scope",
    "actor_key",
    "window_start",
    "count",
    "expires_at",
  ]);
  assert.match(body, /actor_key bytea not null/);
  assert.match(body, /primary key \(scope, actor_key, window_start\)/);
  assert.match(body, /check \(scope in \('guest_hour', 'deployment_day'\)\)/);
  assert.match(body, /check \(octet_length\(actor_key\) = 32\)/);
  assert.match(body, /check \(count > 0\)/);
  assert.match(body, /check \(expires_at > window_start\)/);
  assert.match(
    body,
    /scope = 'guest_hour' and window_start = \(date_trunc\('hour', window_start at time zone 'utc'\)/,
  );
  assert.match(
    body,
    /scope = 'deployment_day' and window_start = \(date_trunc\('day', window_start at time zone 'utc'\)/,
  );
  assert.match(body, /scope = 'guest_hour' and count <= 5/);
  assert.match(body, /scope = 'deployment_day' and count <= 100/);
});

test("RLS is enabled on both tables and never disabled", () => {
  assert.match(sql, /alter table public\.receipts enable row level security;/);
  assert.match(
    sql,
    /alter table public\.usage_counters enable row level security;/,
  );
  assert.equal(
    /disable row level security|no force row level security|bypassrls/.test(
      sql,
    ),
    false,
  );
});

test("receipts has only the authenticated owner SELECT policy", () => {
  const policies = sql.match(/create policy [^;]*;/g) ?? [];
  assert.deepEqual(policies, [
    "create policy receipts_select_own on public.receipts for select to authenticated using ((select auth.uid()) = owner_id);",
  ]);
  assert.equal(/using \(true\)|with check \(true\)/.test(sql), false);
});

test("grants: authenticated SELECT on receipts only; nothing for anon or public", () => {
  const grants = sql.match(/grant [^;]*;/g) ?? [];
  assert.deepEqual(grants, [
    "grant select on table public.receipts to authenticated;",
  ]);
  for (const target of [
    "schema private",
    "table public.receipts",
    "table public.usage_counters",
    "function private.receipts_reject_mutation()",
    "function private.admit_request(text, bytea)",
  ]) {
    for (const role of ["public", "anon", "authenticated"]) {
      assert.ok(
        sql.includes(`revoke all on ${target} from ${role};`),
        `${target} / ${role}`,
      );
    }
  }
});

test("receipts is append-only for every execution path", () => {
  assert.match(
    sql,
    /create trigger receipts_append_only_row before update or delete on public\.receipts for each row execute function private\.receipts_reject_mutation\(\);/,
  );
  assert.match(
    sql,
    /create trigger receipts_append_only_truncate before truncate on public\.receipts for each statement execute function private\.receipts_reject_mutation\(\);/,
  );
  const trigger = functionBody("receipts_reject_mutation");
  assert.match(trigger, /security invoker/);
  assert.match(trigger, /set search_path = ''/);
  assert.match(
    trigger,
    /errcode = 'sra01', message = 'receipts are append-only'/,
  );
  // The error carries no row data.
  assert.equal(
    /\b(old|new)\b/.test(trigger.replace(/returns trigger/, "")),
    false,
  );
  // No application update or delete path on receipts anywhere.
  assert.equal(
    /\bupdate public\.receipts\b|delete from public\.receipts\b/.test(sql),
    false,
  );
});

test("admission function fixes the limits, scopes and windows itself", () => {
  const fn = functionBody("admit_request");
  assert.match(
    fn,
    /create function private\.admit_request\(p_request_kind text, p_guest_key bytea\)/,
  );
  assert.match(fn, /c_guest_limit constant integer := 5;/);
  assert.match(fn, /c_deployment_limit constant integer := 100;/);
  // No caller-supplied limit, scope or window.
  assert.equal(/p_(limit|scope|window|max|cap)/.test(fn), false);
  assert.match(fn, /p_request_kind not in \('guest', 'authenticated'\)/);
  assert.match(fn, /octet_length\(p_guest_key\) <> 32/);
  assert.match(fn, /v_now timestamptz := pg_catalog\.now\(\)/);
  assert.match(fn, /where uc\.count < c_guest_limit/);
  assert.match(fn, /where uc\.count < c_deployment_limit/);
  // Guest row before the deployment row: one lock order.
  assert.ok(fn.indexOf("'guest_hour'") < fn.indexOf("'deployment_day'"));
  // Both increments sit in one exception block, so a limit rolls back both.
  const block = fn.slice(
    fn.indexOf("begin if p_request_kind = 'guest' then insert"),
  );
  assert.ok(
    block.includes("'guest_hour'") && block.includes("'deployment_day'"),
  );
  assert.match(fn, /when sqlstate 'srg01' then return 'guest_limit';/);
  assert.match(fn, /when sqlstate 'srd01' then return 'deployment_limit';/);
  assert.match(fn, /for update skip locked/);
});

test("security-sensitive functions are private, invoker, and pinned", () => {
  for (const name of ["receipts_reject_mutation", "admit_request"]) {
    const fn = functionBody(name);
    assert.match(fn, /security invoker/, name);
    assert.match(fn, /set search_path = ''/, name);
    assert.equal(/security definer/.test(fn), false, name);
  }
  assert.equal(/security definer/.test(sql), false);
  assert.equal(/create (or replace )?function public\./.test(sql), false);
  // Every table reference inside functions is schema-qualified.
  const fn = functionBody("admit_request");
  for (const match of fn.matchAll(
    /(?:\binsert into|\bdelete from|\bselect [^;]*? from|(?<!for |do )\bupdate)\s+([a-z_."]+)/g,
  )) {
    assert.ok(match[1].includes("."), `unqualified: ${match[1]}`);
  }
});

test("no advisory locks, event ledgers, or extra tables", () => {
  assert.equal(/advisory/.test(sql), false);
  const tables = [...sql.matchAll(/create table (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(tables, ["public.receipts", "public.usage_counters"]);
  assert.equal(/attempt|event|ledger|audit_log/.test(tables.join(" ")), false);
});

test("migration is additive and safe", () => {
  assert.equal(
    /\bdrop\b|\btruncate table\b|\balter table [^;]* rename\b|\balter table [^;]* drop\b/.test(
      sql,
    ),
    false,
  );
  assert.equal(
    /\bcreate extension\b|\balter system\b|\bcommit\b|\brollback\b/.test(sql),
    false,
  );
  assert.equal(/\binsert into public\.receipts\b/.test(sql), false);
  assert.equal(
    /\bauth\.(?!uid\(\))/.test(sql),
    false,
    "only auth.uid() is referenced",
  );
  assert.equal(/\bgrant [^;]* to (anon|public)\b/.test(sql), false);
  assert.equal(/\bgrant (all|insert|update|delete)\b/.test(sql), false);
});

test("migration contains no secret, account, ARN or URL", () => {
  const patterns = [
    /AKIA[0-9A-Z]{16}/,
    /ASIA[0-9A-Z]{16}/,
    /\b\d{12}\b/,
    /arn:aws/i,
    /https?:\/\//i,
    /hpk_/,
    /BEGIN [A-Z ]*PRIVATE KEY/,
    /password\s*=/i,
    /@example\.com/i,
  ];
  for (const pattern of patterns) {
    assert.equal(pattern.test(raw), false, String(pattern));
  }
});
