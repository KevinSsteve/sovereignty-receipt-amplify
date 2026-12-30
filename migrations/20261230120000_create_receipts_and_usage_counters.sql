-- Task 4.2: receipts ledger and bounded usage counters.
-- Additive only. Not yet applied anywhere; see
-- docs/evidence/database/receipt-and-counter-migration-design.md.

-- ---------------------------------------------------------------------------
-- Private schema for server-only functions. The Data API serves only
-- `public`, so nothing here is reachable through /rest or /rest/rpc.
-- ---------------------------------------------------------------------------
create schema private;
revoke all on schema private from public;
revoke all on schema private from anon;
revoke all on schema private from authenticated;

-- ---------------------------------------------------------------------------
-- public.receipts: append-only signed receipt metadata. No content columns.
-- receipt_id is supplied by server code (it is inside the signed payload),
-- so it has no database default.
-- ---------------------------------------------------------------------------
create table public.receipts (
  receipt_id            uuid        not null,
  owner_id              text        not null,
  sequence              bigint      not null,
  previous_receipt_hash text,
  canonical_payload     text        not null,
  payload_hash          text        not null,
  signature_der         text        not null,
  key_id                text        not null,
  created_at            timestamptz not null default now(),
  constraint receipts_pkey primary key (receipt_id),
  constraint receipts_owner_sequence_key unique (owner_id, sequence),
  constraint receipts_sequence_positive check (sequence > 0),
  constraint receipts_predecessor_rule check (
    (sequence = 1 and previous_receipt_hash is null)
    or (sequence > 1 and previous_receipt_hash is not null and length(previous_receipt_hash) > 0)
  ),
  constraint receipts_owner_not_empty check (length(owner_id) > 0),
  constraint receipts_canonical_payload_not_empty check (length(canonical_payload) > 0),
  constraint receipts_payload_hash_not_empty check (length(payload_hash) > 0),
  constraint receipts_signature_not_empty check (length(signature_der) > 0),
  constraint receipts_key_id_not_empty check (length(key_id) > 0)
);

-- (owner_id, sequence desc) is served by the unique index
-- receipts_owner_sequence_key: a btree index on (owner_id, sequence) is read
-- backwards for "order by sequence desc", so a second index would only slow
-- inserts.
create index receipts_owner_receipt_idx on public.receipts (owner_id, receipt_id);

-- Append-only: reject UPDATE, DELETE and TRUNCATE for every role that goes
-- through normal execution, including server and service paths. The error
-- carries no row content.
create function private.receipts_reject_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception using
    errcode = 'SRA01',
    message = 'receipts are append-only';
end;
$$;

revoke all on function private.receipts_reject_mutation() from public;
revoke all on function private.receipts_reject_mutation() from anon;
revoke all on function private.receipts_reject_mutation() from authenticated;

create trigger receipts_append_only_row
  before update or delete on public.receipts
  for each row execute function private.receipts_reject_mutation();

create trigger receipts_append_only_truncate
  before truncate on public.receipts
  for each statement execute function private.receipts_reject_mutation();

-- RLS and grants: owners read their own rows; nothing else for browser roles.
alter table public.receipts enable row level security;

revoke all on table public.receipts from public;
revoke all on table public.receipts from anon;
revoke all on table public.receipts from authenticated;

create policy receipts_select_own on public.receipts
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

grant select on table public.receipts to authenticated;

-- ---------------------------------------------------------------------------
-- public.usage_counters: bounded fixed-window counters. No identity, IP,
-- user id or content. One row per (scope, actor, window); no event rows.
-- actor_key is a 32-byte HMAC-SHA-256 guest pseudonym, or the fixed all-zero
-- 32-byte sentinel for the deployment-wide counter.
-- ---------------------------------------------------------------------------
create table public.usage_counters (
  scope        text        not null,
  actor_key    bytea       not null,
  window_start timestamptz not null,
  count        integer     not null,
  expires_at   timestamptz not null,
  constraint usage_counters_pkey primary key (scope, actor_key, window_start),
  constraint usage_counters_scope_allowed check (scope in ('guest_hour', 'deployment_day')),
  constraint usage_counters_actor_key_length check (octet_length(actor_key) = 32),
  constraint usage_counters_actor_key_rule check (
    (scope = 'deployment_day' and actor_key = '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea)
    or (scope = 'guest_hour' and actor_key <> '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea)
  ),
  constraint usage_counters_count_positive check (count > 0),
  constraint usage_counters_count_bounded check (
    (scope = 'guest_hour' and count <= 5)
    or (scope = 'deployment_day' and count <= 100)
  ),
  constraint usage_counters_window_boundary check (
    (scope = 'guest_hour'
      and window_start = (date_trunc('hour', window_start at time zone 'UTC') at time zone 'UTC'))
    or (scope = 'deployment_day'
      and window_start = (date_trunc('day', window_start at time zone 'UTC') at time zone 'UTC'))
  ),
  constraint usage_counters_expiry_after_window check (expires_at > window_start)
);

create index usage_counters_expires_idx on public.usage_counters (expires_at);

alter table public.usage_counters enable row level security;

revoke all on table public.usage_counters from public;
revoke all on table public.usage_counters from anon;
revoke all on table public.usage_counters from authenticated;
-- Deliberately no policy and no grant: browser roles cannot read or write.

-- ---------------------------------------------------------------------------
-- private.admit_request: the only admission path.
--   p_request_kind = 'guest'         consumes guest_hour (cap 5) and deployment_day (cap 100)
--   p_request_kind = 'authenticated' consumes deployment_day (cap 100) only
-- Returns one of: 'admitted', 'guest_limit', 'deployment_limit'.
-- Raises SRV01 for an invalid argument. Limits, scopes and windows are fixed
-- here and are never taken from the caller. Time is the database's own.
-- Lock order is always guest_hour row, then deployment_day row.
-- SECURITY INVOKER: it is called by the table owner's server connection and
-- needs no privilege escalation.
-- ---------------------------------------------------------------------------
create function private.admit_request(p_request_kind text, p_guest_key bytea)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  c_guest_limit      constant integer := 5;
  c_deployment_limit constant integer := 100;
  c_sentinel         constant bytea :=
    '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea;
  v_now        timestamptz := pg_catalog.now();
  v_hour_start timestamptz :=
    pg_catalog.date_trunc('hour', v_now at time zone 'UTC') at time zone 'UTC';
  v_day_start  timestamptz :=
    pg_catalog.date_trunc('day', v_now at time zone 'UTC') at time zone 'UTC';
  v_count      integer;
begin
  if p_request_kind is null or p_request_kind not in ('guest', 'authenticated') then
    raise exception using errcode = 'SRV01', message = 'invalid admission request';
  end if;
  if p_request_kind = 'guest' then
    if p_guest_key is null
       or pg_catalog.octet_length(p_guest_key) <> 32
       or p_guest_key = c_sentinel then
      raise exception using errcode = 'SRV01', message = 'invalid admission request';
    end if;
  elsif p_guest_key is not null then
    raise exception using errcode = 'SRV01', message = 'invalid admission request';
  end if;

  -- Opportunistic, bounded cleanup of expired windows. SKIP LOCKED keeps
  -- concurrent cleaners from waiting on or deadlocking with each other.
  delete from public.usage_counters
  where ctid in (
    select ctid
    from public.usage_counters
    where expires_at <= v_now
    limit 50
    for update skip locked
  );

  -- Both increments run inside one subtransaction. A limit raises a private
  -- condition, which rolls back every increment made in the block, so a
  -- guest admission consumes both counters or neither.
  begin
    if p_request_kind = 'guest' then
      insert into public.usage_counters as uc (scope, actor_key, window_start, count, expires_at)
      values ('guest_hour', p_guest_key, v_hour_start, 1, v_hour_start + interval '1 hour')
      on conflict (scope, actor_key, window_start)
      do update set count = uc.count + 1
      where uc.count < c_guest_limit
      returning uc.count into v_count;

      if not found then
        raise exception using errcode = 'SRG01', message = 'guest limit';
      end if;
    end if;

    insert into public.usage_counters as uc (scope, actor_key, window_start, count, expires_at)
    values ('deployment_day', c_sentinel, v_day_start, 1, v_day_start + interval '1 day')
    on conflict (scope, actor_key, window_start)
    do update set count = uc.count + 1
    where uc.count < c_deployment_limit
    returning uc.count into v_count;

    if not found then
      raise exception using errcode = 'SRD01', message = 'deployment limit';
    end if;
  exception
    when sqlstate 'SRG01' then
      return 'guest_limit';
    when sqlstate 'SRD01' then
      return 'deployment_limit';
  end;

  return 'admitted';
end;
$$;

revoke all on function private.admit_request(text, bytea) from public;
revoke all on function private.admit_request(text, bytea) from anon;
revoke all on function private.admit_request(text, bytea) from authenticated;
