# Outbox remediation: suppress the 52 old cancellation notices

Status: **prepared, not executed.** Running it in production needs the owner's
approval (production migration plus a production data change).

## What and why

Production `event_outbox` holds 52 events that were never delivered, all
`financial_rule.executed` from rule 3 `LEGACY_CANCEL_BEFORE_ACCEPT`, created
2026-08-01 … 2026-12-12 (read-only check, 2026-12-21: the table holds exactly
these 52 rows, 256 kB). Each would become a customer or admin notice about a
cancellation that happened weeks or months ago.

Owner decision (2026-12-21): **do not deliver them.** Keep the records, say
clearly that they were suppressed rather than delivered, and make sure they can
never be sent later.

## Mechanism (migration 0664)

- New columns on `event_outbox`: `disposition` (`DELIVERED` / `SUPPRESSED`),
  `disposition_reason`, `disposition_at`, `disposition_by`. Existing rows stay
  NULL, which keeps the old meaning (`published_at` set = delivered).
- A suppressed row also gets `published_at`, so every worker and relay
  version (old or new) skips it. No application deploy is needed.
- Guard trigger: a row can be suppressed only if it was never delivered, only
  with a reason, time and actor, and without changing its topic, payload,
  creation time, attempt count or last error. After that it can never be
  updated (so it cannot be re-queued) or deleted.
- The rollback of 0664 refuses to run while suppressed rows exist.

## Procedure

Prerequisites: owner approval; a maintenance note in the ops channel. The
financial-rule worker does not need to be stopped (it is not running in
production, and it skips these rows anyway), but no one should be replaying
outbox rows by hand.

1. **Read-only pre-check** (expect `52 | 37cc3aaf4f903b335fa8aea49fc3ade9`):

   ```sql
   SELECT count(*), md5(string_agg(id::text, ',' ORDER BY id))
   FROM event_outbox
   WHERE published_at IS NULL AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3' AND created_at < '2026-12-13T00:00:00Z';
   ```

   Any other answer: stop and re-classify (something changed since 2026-12-21).

2. **Apply migration 0664** (from `backend/`):

   ```bash
   node scripts/db/apply-sql-file.mjs --file drizzle/0664_event_outbox_disposition.sql \
     --env-file .env.prod-access.local --yes
   ```

   Then check that the 4 `disposition*` columns and the
   `event_outbox_disposition_guard` trigger exist.

3. **Suppress** (one transaction; aborts and changes nothing unless the set is
   exactly the same 52 ids):

   ```bash
   node scripts/db/apply-sql-file.mjs --file scripts/ops/outbox-suppress-legacy-cancel-notices.sql \
     --env-file .env.prod-access.local --yes
   ```

4. **Verify** (read-only):

   ```sql
   SELECT disposition, count(*), min(disposition_at), max(disposition_at)
   FROM event_outbox GROUP BY 1;                         -- SUPPRESSED | 52
   SELECT count(*) FROM event_outbox WHERE published_at IS NULL;   -- 0
   SELECT md5(string_agg(id::text, ',' ORDER BY id)) FROM event_outbox
   WHERE disposition = 'SUPPRESSED';                     -- 37cc3aaf4f903b335fa8aea49fc3ade9
   ```

## Undo

- Before step 3: roll back 0664 with
  `drizzle/0664_event_outbox_disposition_rollback.sql` (no data touched).
- After step 3, suppression is deliberately permanent: the guard refuses
  changes and the rollback refuses to run. Reversing it would need a new,
  reviewed migration and a new owner decision; it is not expected.

## Evidence

`backend/src/modules/outbox/outbox-disposition.pg.test.ts` on real PostgreSQL
(local 8/8, twice; CI runs it after the pending migrations). It covers: a
target set that differs by count or by ids aborts with no change; the exact set
is suppressed and the original fields are kept; a second run changes nothing;
the financial-rule worker never delivers a suppressed row; re-queue, edit and
delete are refused; incomplete or invalid suppressions are refused; the
rollback refuses while suppressed rows exist. Sabotage runs: removing the
re-queue guard fails 1 test; checking the count but not the ids fails 2.
0664 applied, rolled back and re-applied locally, and applied and rolled back
on the production-shaped fixture database.
