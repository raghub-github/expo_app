-- 0677: audit trail for outbox dispositions, and an audited way to reverse a
-- suppression.
--
-- 0664 made a SUPPRESSED outbox event permanent: it can never be changed,
-- re-queued or deleted. That protects the record, but it also means a mistaken
-- suppression can never be undone, and nothing outside the row says who
-- suppressed it or whether it was ever reversed.
--
-- This migration adds:
--
--   event_outbox_disposition_audit — append-only, one row per SUPPRESS or
--     RESTORE: the event id, old and new disposition and published_at, reason,
--     actor, database user, transaction id and time. No UPDATE, DELETE or
--     TRUNCATE (trigger). RLS on; no access for anon or authenticated.
--
--   event_outbox_disposition_audit trigger — AFTER UPDATE on event_outbox,
--     writes the audit row in the same transaction as the change, so a
--     suppression or restore without its audit row cannot commit.
--
--   One extra path in event_outbox_disposition_guard: an audited RESTORE.
--     A SUPPRESSED row may go back to exactly its pre-suppression state
--     (disposition, reason, time, actor and published_at all NULL; topic,
--     payload, created_at, attempts and last_error unchanged) only when the
--     transaction has set both gm.outbox_restore_reason and
--     gm.outbox_restore_actor (set_config(..., true)). Every other change to a
--     suppressed row, and every delete, is still refused as in 0664.
--
-- A restored event is undelivered again. The financial-rule worker still never
-- sends an event older than FIN_RULE_MAX_EVENT_AGE_HOURS (default 24 h).
--
-- Rows already SUPPRESSED when this runs get a backfilled SUPPRESS audit row
-- (from their own reason, actor and time), once.
--
-- Idempotent: safe to run again. Rollback: 0677_..._rollback.sql (refuses
-- while audit rows exist).

SET lock_timeout = '5s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.event_outbox_disposition_audit (
  id               bigserial PRIMARY KEY,
  outbox_id        bigint      NOT NULL,
  action           text        NOT NULL,
  old_disposition  text,
  new_disposition  text,
  old_published_at timestamptz,
  new_published_at timestamptz,
  reason           text        NOT NULL,
  actor            text        NOT NULL,
  db_user          text        NOT NULL DEFAULT current_user,
  txid             bigint      NOT NULL DEFAULT txid_current(),
  at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_outbox_disposition_audit_action_chk CHECK (action IN ('SUPPRESS', 'RESTORE')),
  CONSTRAINT event_outbox_disposition_audit_reason_chk CHECK (length(btrim(reason)) > 0),
  CONSTRAINT event_outbox_disposition_audit_actor_chk CHECK (length(btrim(actor)) > 0)
);

CREATE INDEX IF NOT EXISTS event_outbox_disposition_audit_outbox_idx
  ON public.event_outbox_disposition_audit (outbox_id, id);

ALTER TABLE public.event_outbox_disposition_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.event_outbox_disposition_audit FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.event_outbox_disposition_audit_id_seq FROM PUBLIC;

-- Append-only.
CREATE OR REPLACE FUNCTION public.event_outbox_disposition_audit_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'event_outbox_disposition_audit is append-only (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;

DROP TRIGGER IF EXISTS event_outbox_disposition_audit_append_only ON public.event_outbox_disposition_audit;
CREATE TRIGGER event_outbox_disposition_audit_append_only
  BEFORE UPDATE OR DELETE ON public.event_outbox_disposition_audit
  FOR EACH ROW EXECUTE FUNCTION public.event_outbox_disposition_audit_append_only();

DROP TRIGGER IF EXISTS event_outbox_disposition_audit_no_truncate ON public.event_outbox_disposition_audit;
CREATE TRIGGER event_outbox_disposition_audit_no_truncate
  BEFORE TRUNCATE ON public.event_outbox_disposition_audit
  FOR EACH STATEMENT EXECUTE FUNCTION public.event_outbox_disposition_audit_append_only();

-- Guard: 0664's rules plus the audited RESTORE path.
CREATE OR REPLACE FUNCTION public.event_outbox_disposition_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.disposition = 'SUPPRESSED' THEN
      RAISE EXCEPTION 'event_outbox %: a suppressed event is kept as a record and cannot be deleted', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.disposition = 'SUPPRESSED' THEN
    IF NEW.disposition IS NULL
       AND NEW.published_at IS NULL
       AND NEW.disposition_reason IS NULL
       AND NEW.disposition_at IS NULL
       AND NEW.disposition_by IS NULL
       AND NEW.id IS NOT DISTINCT FROM OLD.id
       AND NEW.topic IS NOT DISTINCT FROM OLD.topic
       AND NEW.payload IS NOT DISTINCT FROM OLD.payload
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
       AND NEW.attempts IS NOT DISTINCT FROM OLD.attempts
       AND NEW.last_error IS NOT DISTINCT FROM OLD.last_error
       AND length(btrim(coalesce(current_setting('gm.outbox_restore_reason', true), ''))) > 0
       AND length(btrim(coalesce(current_setting('gm.outbox_restore_actor', true), ''))) > 0 THEN
      RETURN NEW; -- audited restore (the audit trigger records it)
    END IF;
    RAISE EXCEPTION 'event_outbox %: a suppressed event cannot be changed or re-queued (only an audited restore is allowed)', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.disposition = 'SUPPRESSED' THEN
    IF OLD.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'event_outbox %: already delivered at %, cannot be marked suppressed', OLD.id, OLD.published_at
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.topic IS DISTINCT FROM OLD.topic
       OR NEW.payload IS DISTINCT FROM OLD.payload
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.attempts IS DISTINCT FROM OLD.attempts
       OR NEW.last_error IS DISTINCT FROM OLD.last_error THEN
      RAISE EXCEPTION 'event_outbox %: suppressing must not change the original event or its delivery history', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

-- Audit writer: same transaction as the change.
CREATE OR REPLACE FUNCTION public.event_outbox_disposition_audit_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.disposition IS DISTINCT FROM 'SUPPRESSED' AND NEW.disposition = 'SUPPRESSED' THEN
    INSERT INTO public.event_outbox_disposition_audit
      (outbox_id, action, old_disposition, new_disposition, old_published_at, new_published_at, reason, actor)
    VALUES
      (NEW.id, 'SUPPRESS', OLD.disposition, NEW.disposition, OLD.published_at, NEW.published_at,
       NEW.disposition_reason, NEW.disposition_by);
  ELSIF OLD.disposition = 'SUPPRESSED' AND NEW.disposition IS DISTINCT FROM 'SUPPRESSED' THEN
    INSERT INTO public.event_outbox_disposition_audit
      (outbox_id, action, old_disposition, new_disposition, old_published_at, new_published_at, reason, actor)
    VALUES
      (NEW.id, 'RESTORE', OLD.disposition, NEW.disposition, OLD.published_at, NEW.published_at,
       current_setting('gm.outbox_restore_reason', true), current_setting('gm.outbox_restore_actor', true));
  END IF;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS event_outbox_disposition_audit ON public.event_outbox;
CREATE TRIGGER event_outbox_disposition_audit
  AFTER UPDATE ON public.event_outbox
  FOR EACH ROW
  WHEN (OLD.disposition IS DISTINCT FROM NEW.disposition)
  EXECUTE FUNCTION public.event_outbox_disposition_audit_write();

REVOKE ALL ON FUNCTION public.event_outbox_disposition_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.event_outbox_disposition_audit_write() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.event_outbox_disposition_audit_append_only() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.event_outbox_disposition_audit FROM anon';
    EXECUTE 'REVOKE ALL ON SEQUENCE public.event_outbox_disposition_audit_id_seq FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_guard() FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_audit_write() FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_audit_append_only() FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.event_outbox_disposition_audit FROM authenticated';
    EXECUTE 'REVOKE ALL ON SEQUENCE public.event_outbox_disposition_audit_id_seq FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_guard() FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_audit_write() FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_audit_append_only() FROM authenticated';
  END IF;
END
$$;

-- Backfill: one SUPPRESS audit row for any row suppressed before this audit existed.
INSERT INTO public.event_outbox_disposition_audit
  (outbox_id, action, old_disposition, new_disposition, old_published_at, new_published_at, reason, actor, at)
SELECT e.id, 'SUPPRESS', NULL, e.disposition, NULL, e.published_at,
       e.disposition_reason, e.disposition_by, e.disposition_at
  FROM public.event_outbox e
 WHERE e.disposition = 'SUPPRESSED'
   AND NOT EXISTS (SELECT 1 FROM public.event_outbox_disposition_audit a WHERE a.outbox_id = e.id);

RESET lock_timeout;
RESET statement_timeout;
