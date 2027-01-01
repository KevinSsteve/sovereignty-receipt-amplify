# Receipt chain stops at 10 receipts: read-latest ordering defect (Task 8.2)

- **Date:** 2026-12-31.
- **Status:** **fixed and validated live** (2026-12-31). The fix merged as PR #43 (`474a5d8035759fef35375624f7fb23d61f7201cf`), was deployed to preview as `5d3hxlyexp`, and one user's chain then reached sequence 21. Task 8.2 closes again.
- **Production:** untouched.
- **Sanitization:** no prompt, answer, email, user or owner ID, receipt ID, request ID, cookie, token, receipt, signature, KMS ARN or raw response is recorded.

## Discovery

The Task 8.3 latency-only run on preview deployment `ggszi78agy` found the defect on 2026-12-31, between 20:25:52Z and 20:26:02Z. The run used one temporary verified synthetic user and strictly sequential requests:
- requests 1–10 returned 200, with receipts at sequences 1–10;
- request 11 returned 503 `RECEIPT_PERSISTENCE_FAILED`. Sampling stopped there, and no request was retried;
- one RLS-scoped read with the user's own token showed exactly 10 rows and none for request 11.

**Receipt-or-nothing held:** request 11 released no answer and stored no row. The 10 stored rows matched their returned envelopes, formed a continuous chain and verified against the committed manifest.

## Root cause

`RECEIPT_READ_LATEST_SQL` in `lib/server/receipt-store.mjs` was:

```sql
select sequence::text as sequence, payload_hash
 from public.receipts
 where owner_id = $1::text
 order by sequence desc
 limit 1
```

The statement returns the sequence as text, so that the result interpreter can check it as a canonical decimal. The output alias, however, has the same name as the table column.

When a simple ORDER BY name matches both an output column and an input column, PostgreSQL uses the output column ([PostgreSQL documentation, `SELECT`, ORDER BY clause](https://www.postgresql.org/docs/current/sql-select.html)). The query therefore ordered by the text cast, not by the `bigint` column.

The failure sequence:
1. With sequences 1–10 stored, text order puts `"9"` after `"10"`, so the read returns 9 as the latest.
2. The next attempt therefore builds and signs sequence 10, which already exists.
3. The insert hits the unique `(owner_id, sequence)` constraint and reports a conflict.
4. Every conflict retry re-reads 9.
5. After the three-attempt bound, the request returns `RECEIPT_PERSISTENCE_FAILED`.

**Integrity held; availability failed.** The unique constraint kept every stored link correct.

**How this was diagnosed:** from the code, the schema (`sequence bigint not null` in the migration) and the observed failure at exactly request 11. No log, CloudTrail event or database statement history was read.

## Impact

- **Every preview user's chain stops at 10 receipts.** From the 11th request on, each request fails with 503 `RECEIPT_PERSISTENCE_FAILED`.
- **Each such request still consumes resources:**
  - one admission increment;
  - one Bedrock call;
  - up to three KMS Sign attempts, one per conflicting attempt.
- **What still holds:** no answer is released and no wrong link is stored.
- **Production:** untouched, because it has no deployment.
- **Task 8.3:** the latency run could not complete, because it needs 21 receipts for one user.

## Why the tests missed it

- The in-memory store in the tests orders numerically and does not execute SQL, so it cannot reproduce PostgreSQL's output-column rule.
- The tests that pin the statement text checked that it stayed the same, not that its ordering was numeric.
- The live Task 8.2 runs reached only sequence 1 (single run) and sequences 1–3 (concurrency run), well below 10.

## Fix

The statement is now:

```sql
select r.sequence::text as sequence, r.payload_hash
 from public.receipts as r
 where r.owner_id = $1::text
 order by r.sequence desc
 limit 1
```

- **Unchanged:**
  - the output keys, still exactly `sequence` and `payload_hash`;
  - the parameter, the result interpreter and the canonical-decimal check;
  - the insert statement;
  - the two-statement limit;
  - the migration.
- **What changed:** the ORDER BY term is the table-qualified `bigint` column `r.sequence`, which cannot resolve to an output alias.
- **SQL audit:** the read statement was the only affected one.
  - No other ORDER BY, GROUP BY or DISTINCT ON exists in `lib/`, `app/` or `migrations/`.
  - The admission statement is a single function call.
  - The migration mentions `order by sequence desc` only in a comment about the index.

### Local validation

- **Tests:** the tests that pin the statement text now expect the new statement.
- **New guard:** a structural guard checks every SQL constant in the store. Each ORDER BY, GROUP BY or DISTINCT ON term must be a column qualified by a FROM alias: never an output alias and never an ordinal.
- **Mutations:** each of these was caught:
  - an unqualified `sequence` in the ORDER BY;
  - `order by 1`;
  - `order by r.sequence::text`;
  - a renamed output alias;
  - a removed `limit 1`.
- **No local PostgreSQL check:** no PostgreSQL server was available locally (only a `psql` client), and nothing was installed. PostgreSQL behavior is proven only by the live rerun.

## Live validation

**Live validation passed.**

- **Deployment:** `5d3hxlyexp`, a clean export of `474a5d8035759fef35375624f7fb23d61f7201cf`, with `SOVEREIGNTY_APPLICATION_VERSION` set to the same commit; `SUCCEEDED`, 0 migrations applied.
- **Run:** the Task 8.3 latency rerun, with one temporary verified synthetic user and 21 strictly sequential authenticated requests.
- **Responses:** all 21 returned 200 with verified schema-v2 receipts at sequences 1–21, each linked to the previous receipt hash.
- **Database:** one RLS-scoped read with the user's own token returned exactly 21 rows, sequences 1–21. Every row matched its envelope, and every rebuilt envelope verified.
- **The fix, live:** sequences 11–21, which the defect made unreachable, are stored and verified.
- **Evidence:** [`receipt-failure-and-latency-live.md`](receipt-failure-and-latency-live.md), section 4.

## Lesson

Any later query that orders receipts, such as the Task 9.2 export cursor, must order by the `bigint` column, never by a text projection.

## Permanent artefacts

The discovery run left **10 permanent, content-free, append-only receipts** under a deleted synthetic owner. No receipt or counter was deleted or changed.
