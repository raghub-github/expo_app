-- 0680_wallet_credit_requests_table
--
-- Table-only definition of public.wallet_credit_requests (admin wallet credit
-- requests), matching production exactly. Checked read-only against production
-- on 2026-12-31:
--   17 columns (types, NOT NULL and defaults below), 8 constraints (primary key,
--   amount/service_type/status CHECKs, UNIQUE approved_ledger_ref, foreign keys
--   to riders and system_users), 6 indexes, no triggers, row level security on.
--
-- Why this file exists: dashboard/drizzle/0081 created the table with an
-- order_id foreign key to the legacy orders table. Production no longer has that
-- key (order_id holds orders_core ids), so 0081 cannot build the production
-- shape. The real-PostgreSQL CI database needs the table for the rider earning
-- tests (an order already paid by hand must never be credited again).
--
-- In production every statement is a no-op (the table, its constraints and
-- indexes exist). It is listed in backend/test-support/pg-ci/baseline-migrations.txt
-- for CI only; there is nothing to apply in production.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.wallet_credit_requests (
  id bigserial PRIMARY KEY,
  rider_id integer NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  order_id bigint,
  service_type text CHECK (service_type IN ('food', 'parcel', 'person_ride')),
  amount numeric(10, 2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  idempotency_key text,
  requested_by_system_user_id integer NOT NULL REFERENCES public.system_users(id) ON DELETE CASCADE,
  requested_by_email text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by_system_user_id integer REFERENCES public.system_users(id) ON DELETE SET NULL,
  reviewed_by_email text,
  reviewed_at timestamptz,
  review_note text,
  approved_ledger_ref text UNIQUE,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS wallet_credit_requests_rider_status_requested_idx
  ON public.wallet_credit_requests (rider_id, status, requested_at DESC);

CREATE INDEX IF NOT EXISTS wallet_credit_requests_status_requested_idx
  ON public.wallet_credit_requests (status, requested_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS wallet_credit_requests_idempotency_idx
  ON public.wallet_credit_requests (requested_by_system_user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS wallet_credit_requests_pending_dedupe_idx
  ON public.wallet_credit_requests (rider_id, COALESCE(order_id, 0), amount, md5(reason))
  WHERE status = 'pending';

DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.wallet_credit_requests'::regclass) THEN
    ALTER TABLE public.wallet_credit_requests ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;
