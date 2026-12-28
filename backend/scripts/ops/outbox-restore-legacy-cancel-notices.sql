-- Outbox remediation, REVERSAL: restore the 52 LEGACY_CANCEL_BEFORE_ACCEPT
-- notices suppressed by outbox-suppress-legacy-cancel-notices.sql back to
-- exactly their state before suppression (undelivered, no disposition).
--
-- NOT EXECUTED. Run only with the owner's approval, and only if the
-- suppression has to be undone. Needs migrations 0664 and 0677.
-- Procedure: docs/redis-integration/OUTBOX_REMEDIATION.md.
--
-- What it does, in one transaction (any failed check aborts everything):
--   * the target set must match EXACTLY: same count and same ids (md5 of the
--     sorted id list), all SUPPRESSED by the suppression script above;
--   * sets the transaction-local restore reason and actor that 0677's guard
--     requires, then sets disposition, reason, time, actor and published_at
--     back to NULL; topic, payload, created_at, attempts and last_error are
--     unchanged (the guard refuses anything else);
--   * requires one RESTORE audit row per event, written by 0677's trigger in
--     this transaction.
--
-- After a restore the events are undelivered again. The financial-rule worker
-- does not send events older than FIN_RULE_MAX_EVENT_AGE_HOURS (default 24 h),
-- and for these events the backend sends no push (no order id in the payload,
-- status COMPLETED), so a restore re-creates the backlog, not a notification.
--
-- Run with: node scripts/db/apply-sql-file.mjs --file scripts/ops/outbox-restore-legacy-cancel-notices.sql

SET lock_timeout = '3s';
SET statement_timeout = '30s';

DO $$
DECLARE
  expected_count CONSTANT int := 52;                                      -- @expected_count
  expected_ids_md5 CONSTANT text := '37cc3aaf4f903b335fa8aea49fc3ade9';   -- @expected_ids_md5
  suppressed_by CONSTANT text := 'ops: outbox-suppress-legacy-cancel-notices.sql (owner-approved)';
  restore_reason CONSTANT text := 'Owner-approved reversal of the LEGACY_CANCEL_BEFORE_ACCEPT suppression; events returned to undelivered.';
  restore_actor CONSTANT text := 'ops: outbox-restore-legacy-cancel-notices.sql (owner-approved)';
  n int;
  ids_md5 text;
  changed int;
  audited int;
BEGIN
  IF to_regclass('public.event_outbox_disposition_audit') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'event_outbox_disposition_audit'
                    AND tgrelid = 'public.event_outbox'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'migration 0677 is not applied; nothing changed';
  END IF;

  PERFORM 1 FROM public.event_outbox
   WHERE disposition = 'SUPPRESSED' AND disposition_by = suppressed_by
     AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3'
     AND created_at < timestamptz '2026-12-13 00:00:00+00'
   FOR UPDATE;

  SELECT count(*), md5(string_agg(id::text, ',' ORDER BY id))
    INTO n, ids_md5
    FROM public.event_outbox
   WHERE disposition = 'SUPPRESSED' AND disposition_by = suppressed_by
     AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3'
     AND created_at < timestamptz '2026-12-13 00:00:00+00';

  IF n <> expected_count OR ids_md5 IS DISTINCT FROM expected_ids_md5 THEN
    RAISE EXCEPTION 'target set differs: % rows, ids md5 % (expected % rows, %); nothing changed',
      n, coalesce(ids_md5, '-'), expected_count, expected_ids_md5;
  END IF;

  PERFORM set_config('gm.outbox_restore_reason', restore_reason, true);
  PERFORM set_config('gm.outbox_restore_actor', restore_actor, true);

  UPDATE public.event_outbox
     SET disposition = NULL,
         disposition_reason = NULL,
         disposition_at = NULL,
         disposition_by = NULL,
         published_at = NULL
   WHERE disposition = 'SUPPRESSED' AND disposition_by = suppressed_by
     AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3'
     AND created_at < timestamptz '2026-12-13 00:00:00+00';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> expected_count THEN
    RAISE EXCEPTION 'restored % rows, expected %; rolled back', changed, expected_count;
  END IF;

  SELECT count(*) INTO audited
    FROM public.event_outbox_disposition_audit
   WHERE action = 'RESTORE' AND txid = txid_current() AND actor = restore_actor;
  IF audited <> expected_count THEN
    RAISE EXCEPTION '% RESTORE audit rows written, expected %; rolled back', audited, expected_count;
  END IF;

  PERFORM set_config('gm.outbox_restore_reason', '', true);
  PERFORM set_config('gm.outbox_restore_actor', '', true);

  RAISE NOTICE 'restored % outbox events to undelivered (ids md5 %), % audit rows', changed, ids_md5, audited;
END
$$;

RESET lock_timeout;
RESET statement_timeout;
