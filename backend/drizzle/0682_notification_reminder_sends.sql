-- 0682_notification_reminder_sends
--
-- One row per lifecycle reminder (merchant subscription expiry, customer low
-- wallet balance), keyed by the reminder's idempotency key, e.g.
--   MERCHANT_SUBSCRIPTION_REMINDER:<subscription id>:<expiry date>
--   CUSTOMER_WALLET_REMINDER:<customer id>:<day>
--
-- The reminder poller inserts the row BEFORE it sends. The primary key means
-- only one poller (any instance, any tick) can own a reminder, so a reminder is
-- sent at most once even when two backends run the same tick. The row then
-- records the outcome:
--   claimed   send in progress (a row left here after a crash is not retried)
--   sent      at least one delivery queued; notification_id links the log row
--   skipped   nothing to deliver (no device, opted out, already sent)
--   deferred  quiet hours; retried after 10 minutes, attempts not counted
--   failed    send failed; retried after 15 minutes, at most 3 attempts
--
-- New table only. No existing table, column or row is changed.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.notification_reminder_sends (
  reminder_key     text PRIMARY KEY CHECK (length(reminder_key) BETWEEN 1 AND 300),
  template_code    text NOT NULL,
  recipient        text NOT NULL,
  status           text NOT NULL DEFAULT 'claimed'
                     CHECK (status IN ('claimed', 'sent', 'skipped', 'deferred', 'failed')),
  attempts         integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  notification_id  text,
  last_error       text,
  claimed_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz
);

CREATE INDEX IF NOT EXISTS notification_reminder_sends_template_claimed_idx
  ON public.notification_reminder_sends (template_code, claimed_at DESC);

CREATE INDEX IF NOT EXISTS notification_reminder_sends_retry_idx
  ON public.notification_reminder_sends (status, updated_at)
  WHERE status IN ('failed', 'deferred');

COMMENT ON TABLE public.notification_reminder_sends IS
  'Lifecycle reminder send ledger: one row per reminder idempotency key, claimed before sending. See migration 0682.';

-- Backend-only table: never reachable through the Supabase Data API.
ALTER TABLE public.notification_reminder_sends ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.notification_reminder_sends FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.notification_reminder_sends FROM authenticated';
  END IF;
END $$;
