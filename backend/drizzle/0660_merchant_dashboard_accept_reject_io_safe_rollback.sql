-- Rollback for 0660 is intentionally a no-op.
-- The columns are shared by partner site, merchant app, and dashboard accept/reject.
-- Dropping them would break those writers and is not required to undo this migration.
SELECT 1;
