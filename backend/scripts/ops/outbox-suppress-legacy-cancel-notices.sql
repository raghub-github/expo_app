-- Outbox remediation: suppress the 52 undelivered LEGACY_CANCEL_BEFORE_ACCEPT
-- notices (financial_rule.executed, rule 3, created 2026-08-01 … 2026-12-12).
--
-- EXECUTED in production on 2026-12-28 at 23:44 UTC, with the owner's approval
-- (52 events suppressed, 52 SUPPRESS audit rows, one transaction). Running it
-- again changes nothing: the target set no longer matches. Needs migrations
-- 0664 and 0677. Procedure, checks, verification and the execution record:
-- docs/redis-integration/OUTBOX_REMEDIATION.md.
--
-- Owner decision (2026-12-21): do not deliver these notices. This marks them
-- SUPPRESSED (with reason, time and actor) instead of sending, deleting or
-- editing them; topic, payload, created_at, attempts and last_error stay as
-- they are. Migration 0664's guard then refuses any later change or deletion,
-- except the audited restore added by 0677
-- (outbox-restore-legacy-cancel-notices.sql). 0677's trigger writes one
-- SUPPRESS audit row per event in the same transaction; this script checks it.
--
-- Run with: node scripts/db/apply-sql-file.mjs --file scripts/ops/outbox-suppress-legacy-cancel-notices.sql
-- (one implicit transaction: any failed check below aborts everything).
--
-- Safety: the target set must match EXACTLY — same count and the same ids
-- (md5 of the sorted id list, recorded read-only on 2026-12-21). If even one
-- event was added, removed or delivered since, nothing changes.

SET lock_timeout = '3s';
SET statement_timeout = '30s';

DO $$
DECLARE
  expected_count CONSTANT int := 52;                                      -- @expected_count
  expected_ids_md5 CONSTANT text := '37cc3aaf4f903b335fa8aea49fc3ade9';   -- @expected_ids_md5
  n int;
  ids_md5 text;
  changed int;
  remaining int;
  audited int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'event_outbox' AND column_name = 'disposition') THEN
    RAISE EXCEPTION 'migration 0664 is not applied; nothing changed';
  END IF;
  IF to_regclass('public.event_outbox_disposition_audit') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'event_outbox_disposition_audit'
                    AND tgrelid = 'public.event_outbox'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'migration 0677 (disposition audit) is not applied; nothing changed';
  END IF;

  -- Lock the candidate rows so nothing delivers or changes them meanwhile.
  PERFORM 1 FROM public.event_outbox
   WHERE published_at IS NULL AND disposition IS NULL
     AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3'
     AND created_at < timestamptz '2026-12-13 00:00:00+00'
   FOR UPDATE;

  SELECT count(*), md5(string_agg(id::text, ',' ORDER BY id))
    INTO n, ids_md5
    FROM public.event_outbox
   WHERE published_at IS NULL AND disposition IS NULL
     AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3'
     AND created_at < timestamptz '2026-12-13 00:00:00+00';

  IF n <> expected_count OR ids_md5 IS DISTINCT FROM expected_ids_md5 THEN
    RAISE EXCEPTION 'target set differs: % rows, ids md5 % (expected % rows, %); nothing changed',
      n, coalesce(ids_md5, '-'), expected_count, expected_ids_md5;
  END IF;

  UPDATE public.event_outbox
     SET disposition = 'SUPPRESSED',
         disposition_reason = 'Obsolete LEGACY_CANCEL_BEFORE_ACCEPT notice, never delivered; not sent months late (owner decision 2026-12-21).',
         disposition_at = now(),
         disposition_by = 'ops: outbox-suppress-legacy-cancel-notices.sql (owner-approved)',
         published_at = now()
   WHERE published_at IS NULL AND disposition IS NULL
     AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3'
     AND created_at < timestamptz '2026-12-13 00:00:00+00';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> expected_count THEN
    RAISE EXCEPTION 'suppressed % rows, expected %; rolled back', changed, expected_count;
  END IF;

  SELECT count(*) INTO remaining
    FROM public.event_outbox
   WHERE published_at IS NULL
     AND topic = 'financial_rule.executed'
     AND payload->>'rule_id' = '3'
     AND created_at < timestamptz '2026-12-13 00:00:00+00';
  IF remaining <> 0 THEN
    RAISE EXCEPTION '% matching rows still undelivered after the update; rolled back', remaining;
  END IF;

  SELECT count(*) INTO audited
    FROM public.event_outbox_disposition_audit
   WHERE action = 'SUPPRESS' AND txid = txid_current()
     AND actor = 'ops: outbox-suppress-legacy-cancel-notices.sql (owner-approved)';
  IF audited <> expected_count THEN
    RAISE EXCEPTION '% SUPPRESS audit rows written, expected %; rolled back', audited, expected_count;
  END IF;

  RAISE NOTICE 'suppressed % outbox events (ids md5 %), % audit rows', changed, ids_md5, audited;
END
$$;

RESET lock_timeout;
RESET statement_timeout;
