-- Merchant KOT auto-print flag. Auto-accept already lives on merchant_store_settings.
-- Migration: 0678_merchant_kot_auto_print
--
-- I/O-safe budget:
--   ADD COLUMN with a constant default is metadata-only on PostgreSQL 11+
--   (no table rewrite, no row backfill). lock_timeout fails fast instead of
--   queueing behind busy store-settings traffic. statement_timeout caps the
--   catalog update. Safe to run again: the column is added only when missing.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

ALTER TABLE public.merchant_store_settings
  ADD COLUMN IF NOT EXISTS kot_auto_print BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.merchant_store_settings.kot_auto_print IS
  'When true, partner clients print a KOT after an order is accepted. Default off.';

RESET lock_timeout;
RESET statement_timeout;
