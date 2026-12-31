-- ─────────────────────────────────────────────────────────────────────────────
-- 0679 · order_kot_print_events (table only)
--
-- The manual KOT print audit table was created by 0439. 0439 also redefined
-- assign_order_pickup_token() with a body that 0445 later replaced, so 0439
-- cannot be replayed on a newer schema (it would put the older trigger body
-- back). This migration creates ONLY the audit table and its indexes, copied
-- from 0439 unchanged, so a database built from the CI baseline gets the table
-- without touching any function.
--
-- Production: the table already exists with this exact definition (checked
-- read-only on 2026-12-31), so every statement below is a no-op there.
-- Row-level security is enabled when it is not already, matching the Data API
-- lockdown (0656): no policies, so anon/authenticated clients see nothing.
--
-- Idempotent: safe to run more than once. No data is written or changed.
-- ─────────────────────────────────────────────────────────────────────────────

SET lock_timeout = '5s';
SET statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.order_kot_print_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id         bigint NOT NULL REFERENCES public.orders_core(id) ON DELETE CASCADE,
  store_id         bigint,
  token_id         bigint REFERENCES public.order_pickup_tokens(id) ON DELETE SET NULL,
  kot_number       text,
  printed_at       timestamptz NOT NULL DEFAULT now(),
  printed_by       text,          -- partner_site | merchant_app | dashboard | system
  print_channel    text,          -- browser | thermal | pdf | expo_print
  kot_version      integer NOT NULL DEFAULT 1,
  payload_snapshot jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_kot_print_events_order_idx
  ON public.order_kot_print_events (order_id);
CREATE INDEX IF NOT EXISTS order_kot_print_events_store_idx
  ON public.order_kot_print_events (store_id);
CREATE INDEX IF NOT EXISTS order_kot_print_events_printed_idx
  ON public.order_kot_print_events (printed_at DESC);

-- Only take the ALTER TABLE lock when RLS is actually off (never in production).
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.order_kot_print_events'::regclass) THEN
    EXECUTE 'ALTER TABLE public.order_kot_print_events ENABLE ROW LEVEL SECURITY';
  END IF;
END
$$;

RESET lock_timeout;
RESET statement_timeout;
