-- Rollback for 0671_otp_send_ledger.sql. The backend then fails closed for OTP
-- sends during a Redis failure (the ledger is missing), as documented in 0671.
SET lock_timeout = '5s';
SET statement_timeout = '60s';

DROP TABLE IF EXISTS public.otp_send_ledger;

RESET lock_timeout;
RESET statement_timeout;
