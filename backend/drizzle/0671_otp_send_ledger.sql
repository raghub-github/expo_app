-- 0671: durable fallback ledger for the per-phone OTP send limit (U-11).
--
-- Why: the backend's OTP send guard (one budget per phone across the backend,
-- cxsite, partnersite and dashboard) runs on Redis. When Redis fails it must
-- not silently lose the limit, nor keep a per-process count that multiplies
-- with the replicas. It now records sends here during a Redis failure, and
-- refuses to send (fails closed) when this ledger is unavailable too.
--
-- One row per allowed send during a Redis failure; nothing is written while
-- Redis works. The phone is stored only as an HMAC (server secret
-- REDIS_KEY_HMAC_SECRET); the phone number never enters this table. Rows
-- older than two days are purged by the backend in small batches.
--
-- Safety: new table only, no existing table is touched. RLS on, no grants to
-- anon/authenticated: reached only by the backend's database role.
-- Idempotent: safe to re-run. Rollback: 0671_otp_send_ledger_rollback.sql

SET lock_timeout = '5s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.otp_send_ledger (
  id          bigserial   PRIMARY KEY,
  phone_hash  text        NOT NULL,
  sent_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT otp_send_ledger_phone_hash_format CHECK (phone_hash ~ '^[A-Za-z0-9_-]{16,64}$')
);

CREATE INDEX IF NOT EXISTS otp_send_ledger_phone_sent_idx ON public.otp_send_ledger (phone_hash, sent_at DESC);
CREATE INDEX IF NOT EXISTS otp_send_ledger_sent_idx ON public.otp_send_ledger (sent_at);

ALTER TABLE public.otp_send_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.otp_send_ledger FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.otp_send_ledger_id_seq FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.otp_send_ledger FROM anon';
    EXECUTE 'REVOKE ALL ON SEQUENCE public.otp_send_ledger_id_seq FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.otp_send_ledger FROM authenticated';
    EXECUTE 'REVOKE ALL ON SEQUENCE public.otp_send_ledger_id_seq FROM authenticated';
  END IF;
END $$;

COMMENT ON TABLE public.otp_send_ledger IS
  'U-11: OTP sends recorded while Redis is failing (per-phone limit fallback). phone_hash = HMAC, never a phone number. Purged after 2 days.';

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
