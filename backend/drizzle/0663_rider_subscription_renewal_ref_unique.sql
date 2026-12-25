-- 0663: at most one renewal charge per rider subscription billing period.
--
-- The renewal job (src/modules/rider/rider-subscription.service.ts) charges a
-- due subscription with the reference
--   rider_sub_renew:<subscription id>:due:<due time, epoch ms>
-- which is the same for every run that sees the same due period. The job checks
-- for that reference before charging; this index makes the database reject a
-- second charge for the same period when two runs race (the scheduled run and
-- the per-rider run started by the wallet history screen).
--
-- Older references (rider_sub_renew:<id>:<timestamp>) do not match the pattern,
-- so existing rows cannot conflict. wallet_ledger is HASH-partitioned by
-- rider_id, so rider_id must be part of the key (same shape as 0649).

SET lock_timeout = '5s';
SET statement_timeout = '60s';

CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_rider_sub_renew_ref_uidx
  ON public.wallet_ledger (rider_id, ref)
  WHERE ref IS NOT NULL AND ref ~ '^rider_sub_renew:[0-9]+:due:[0-9]+$';

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
