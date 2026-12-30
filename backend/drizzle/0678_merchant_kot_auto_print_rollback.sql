-- Rollback for 0678_merchant_kot_auto_print.sql
-- DROP COLUMN is catalog-only. Fail fast if the table is locked.
SET lock_timeout = '5s';
SET statement_timeout = '30s';

ALTER TABLE public.merchant_store_settings
  DROP COLUMN IF EXISTS kot_auto_print;

RESET lock_timeout;
RESET statement_timeout;
