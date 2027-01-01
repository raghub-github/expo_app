-- Rollback for 0682_notification_reminder_sends. Drops only the new table.
-- The reminder poller pauses (sends nothing) while the table is missing.
SET lock_timeout = '5s';
SET statement_timeout = '30s';

DROP TABLE IF EXISTS public.notification_reminder_sends;
