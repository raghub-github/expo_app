-- 0680_wallet_credit_requests_table (rollback)
--
-- Deliberately does nothing. 0680 only creates the table when it is missing (a
-- fresh CI database). In production the table predates 0680 and holds admin
-- credit requests linked to wallet ledger rows; dropping it would destroy
-- financial audit records. To remove it from a CI database, drop the database.
SELECT 1;
