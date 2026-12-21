-- Rollback for 0663. Without the index the renewal job still checks for an
-- existing charge with the same period reference before charging (sequential
-- retries stay safe); only two runs racing in the same instant lose the
-- database-level guarantee.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

DROP INDEX IF EXISTS public.wallet_ledger_rider_sub_renew_ref_uidx;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
