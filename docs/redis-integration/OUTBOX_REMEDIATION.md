# Outbox remediation: suppress the 52 old cancellation notices

Status: **executed in production on 2026-12-28, with the owner's approval** (each
step approved separately; record below):

- PR #395 (disposition audit and audited restore) merged as `f74fab5d` at 23:30 UTC.
- Migration 0677 applied in production at 23:40 UTC.
- Suppression script run at 23:44 UTC: the 52 events are `SUPPRESSED`, each with
  one SUPPRESS audit row, all written in one transaction. Nothing was delivered,
  deleted or edited.

Before approving, the owner asked for an event-by-event evidence pack, a dry run
of the exact records, and a reversible, audited procedure. All three were
provided (the evidence pack and dry run privately). Undoing the suppression needs
a new owner approval (the audited restore, below). The money questions found
while gathering the evidence are tracked separately and are still open (task
register M-17, M-18, M-19); suppressing the notices does not settle them.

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

## Audit and reversal (migration 0677, applied in production 2026-12-28)

- `event_outbox_disposition_audit`: append-only (UPDATE, DELETE and TRUNCATE
  refused), one row per SUPPRESS or RESTORE with event id, old/new disposition
  and `published_at`, reason, actor, database user, transaction id and time.
  RLS on; no access for `anon` or `authenticated`.
- An AFTER UPDATE trigger on `event_outbox` writes the audit row in the same
  transaction as the change, so neither a suppression nor a restore can commit
  without its audit row. Rows suppressed before 0677 get a backfilled SUPPRESS
  row.
- The guard gains exactly one new path, an audited RESTORE: a suppressed row
  may return to its exact pre-suppression state (disposition, reason, time,
  actor and `published_at` all NULL; topic, payload, creation time, attempts
  and last error unchanged) only inside a transaction that has set both
  `gm.outbox_restore_reason` and `gm.outbox_restore_actor`. Any other change,
  and any delete, is still refused.
- The suppression script now requires 0677 and checks that it wrote one
  SUPPRESS audit row per event; the restore script checks one RESTORE row per
  event. Both abort with no change unless the set is exactly the expected ids.
- The rollback of 0677 refuses while audit rows exist, and otherwise puts the
  0664 guard back unchanged.

## Revalidation, 2026-12-25 (read-only, production)

Same set: 52 rows, ids md5 `37cc3aaf4f903b335fa8aea49fc3ade9`, created
2026-08-01 05:08 … 2026-12-12 11:14 UTC; nothing else in `event_outbox` is
undelivered; no row has a disposition yet (0664 applied, suppression not run).

| question | finding |
|---|---|
| identity | all `financial_rule.executed`, rule 3 `LEGACY_CANCEL_BEFORE_ACCEPT`, payload keys `rule_id`, `execution_log_id`, `result`; result status COMPLETED for all 52 |
| intended consumer | financial-rule-worker → backend `process-event` → a push only (no money movement in that handler). None of the 52 payloads carries an `order_id` (not at the top level, not in `result`), so the handler would send **no** push for any of them: delivering and suppressing have the same customer-visible effect (none). Suppression records the decision and blocks any later replay |
| rule executions | 49 have an execution-log row (all CANCELLATION / ORDER_CREATED, COMPLETED); 3 (2026-08-01, 08-04, 08-05) have none, all with refund 0. Refund amounts in the payload equal the log's `applied_refund` for all 52 (sum ₹2,120.82; 15 events carry a refund) |
| orders | 15 orders exist, all cancelled; 34 orders no longer exist in `orders_core`, `orders_food` or `orders` (8 of them carried refunds); 3 have no log |
| refunds behind the 7 existing orders that carry a refund | 6 `order_refunds` rows completed; **1 failed and was never retried**: outbox event 16, order 26 (2026-08-26, auto-cancelled MERCHANT_ACCEPT_TIMEOUT), ₹314.34 to Razorpay, failure "BAD_REQUEST_ERROR · The id provided does not exist" (400). That order has no `order_payments` row although `orders_core.payment_status` is `completed` |

**Discrepancy, so the suppression is on hold** (brief §22: stop the affected
operation and report). The events themselves match the recorded
classification, and suppressing them changes no money. But one event's order
has a refund that failed four months ago and was never retried; whether that
customer is owed ₹314.34 (or whether order 26 was a test order whose payment id
never existed at Razorpay) is an owner decision, separate from the notice. The
exact-set procedure suppresses all 52 or none, so it is not run until the owner
has looked at order 26. Scripts (read-only, scratchpad, not in the repo):
`prod-readonly-verify.mjs`, `prod-outbox-detail.mjs`, `prod-outbox-orders2.mjs`,
`prod-outbox-refund.mjs`, `prod-order26-payment.mjs`.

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

2. **Migration 0664** is already applied in production (released
   2026-12-22). **Apply migration 0677** (from `backend/`, owner approval
   required):

   ```bash
   node scripts/db/apply-sql-file.mjs --file drizzle/0677_event_outbox_disposition_audit.sql \
     --env-file .env.prod-access.local --yes
   ```

   Then check that `event_outbox_disposition_audit` exists (RLS on, no client
   grants) and that both triggers `event_outbox_disposition_guard` and
   `event_outbox_disposition_audit` exist on `event_outbox`.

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
   SELECT action, count(*) FROM event_outbox_disposition_audit GROUP BY 1;  -- SUPPRESS | 52
   ```

## Execution record (production, 2026-12-28, UTC)

Steps 2 and 3 each ran the repository file unchanged inside one transaction that
first re-checked its preconditions and, before committing, verified the result;
a failed check would have rolled everything back. Each was rehearsed first on a
local in-memory PostgreSQL in the same starting state (including a second run,
which refused and changed nothing). The owner approved each step separately. The
ops-channel maintenance note listed under Prerequisites was not posted.

| Step | Time | Result |
|---|---|---|
| 1. Pre-check (read-only) | ≈ 23:31, and again inside steps 2 and 3 | 52 events, ids md5 `37cc3aaf4f903b335fa8aea49fc3ade9`: unchanged since 2026-12-21 |
| 2. Migration 0677 | committed 23:40:12 (≈ 2.5 s) | Before: the live guard was exactly 0664's, no 0677 object existed, no other session held a lock on `event_outbox`. After: audit table (RLS on, no `anon` / `authenticated` privileges), audit trigger and append-only triggers enabled, guard = 0677's; 0 rows backfilled (nothing was suppressed yet); the 52 events unchanged |
| 3. Suppression | committed 23:44:24 (≈ 2.4 s) | 52 rows `SUPPRESSED`, actor `ops: outbox-suppress-legacy-cancel-notices.sql (owner-approved)`; topic, payload, creation time, attempts and last error unchanged (per-row fingerprint compared inside the transaction); 52 SUPPRESS audit rows from the same transaction |
| 4. Verify (read-only, the queries above) | 23:44 | `SUPPRESSED \| 52`; 0 undelivered; suppressed ids md5 `37cc3aaf4f903b335fa8aea49fc3ade9`; audit `SUPPRESS \| 52`, one transaction |

The API health check answered OK (database connected) after each step. As
described under Mechanism, a suppressed row carries `published_at` (equal to its
`disposition_at`) only so that no worker or relay picks it up; it is
`disposition = 'SUPPRESSED'` that records it was not delivered.

## Undo

- Before step 3 (no longer possible): roll back 0677 with
  `drizzle/0677_event_outbox_disposition_audit_rollback.sql`. It refuses while
  any audit row exists, so after step 3 it refuses.
- After step 3: run the audited restore (owner approval required):

  ```bash
  node scripts/db/apply-sql-file.mjs --file scripts/ops/outbox-restore-legacy-cancel-notices.sql \
    --env-file .env.prod-access.local --yes
  ```

  One transaction; aborts with no change unless exactly the same 52 ids are
  SUPPRESSED by the suppression script. Each event returns to undelivered with
  no disposition, and gets a RESTORE audit row; the SUPPRESS row stays. Verify:

  ```sql
  SELECT count(*) FROM event_outbox WHERE disposition = 'SUPPRESSED';          -- 0
  SELECT action, count(*) FROM event_outbox_disposition_audit GROUP BY 1;      -- SUPPRESS 52, RESTORE 52
  ```

  A restored event is undelivered again, but the financial-rule worker does not
  send events older than `FIN_RULE_MAX_EVENT_AGE_HOURS` (default 24 h), and for
  these events the backend handler sends no push (see the table above).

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

0677 (2026-12-28): `backend/src/modules/outbox/outbox-disposition-restore.pg.test.ts`
(10 tests) plus the existing 8, run locally on an in-memory PostgreSQL (PGlite
0.6.4, Supabase-style default grants to `anon`/`authenticated`) after CI's
apply → rollback → re-apply → apply-again sequence: 18/18. Covered: restore
refused while nothing is suppressed; one SUPPRESS audit row per event from one
transaction; restore refused without both settings, with a blank reason, or
with any other change (payload, history, `published_at` or reason kept,
re-labelling, delete); restore with a different set aborts with no change; the
restore returns every column to its original value with one RESTORE audit row
each, and the settings do not outlive the transaction; the cycle repeats with
the full audit kept; the audit table refuses UPDATE, DELETE and TRUNCATE; no
client access and RLS on; the worker does not send restored months-old events
under its default age cutoff; the 0677 rollback refuses while audit rows exist.
Sabotage, each caught by the intended test and the file restored byte-identical:
restore without the two settings; no RESTORE audit row; restore keeping
`published_at`; audit rows deletable; rollback without its refusal; `anon` not
revoked; no SUPPRESS audit row (the suppression script then aborts); restore
allowing a payload change. CI runs both files on real PostgreSQL 17.6; on main
after the merge (`f74fab5d`, pg-integration) all 10 restore tests and the 8
suppression tests passed. Now that 0677 is in production, its line moved from
`pending-migrations.txt` to `baseline-migrations.txt` (2026-12-28), as 0664's did.
