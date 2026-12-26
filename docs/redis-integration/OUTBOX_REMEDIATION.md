# Outbox remediation: suppress the 52 old cancellation notices

Status: **prepared, not executed; on hold since the 2026-12-25 revalidation (one related refund failed, see below).** Running it in production needs the owner's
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
