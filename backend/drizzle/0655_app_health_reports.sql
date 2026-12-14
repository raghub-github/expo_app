-- Customer-app crash / process-death reports (GmAppHealth native module).
--
-- The customer app shipped with no crash reporter: release builds died ("app
-- closed by itself") with no trace anywhere we could read. On the next launch
-- the app now uploads Android's own exit reasons (Java crash, native crash, ANR,
-- low-memory kill, ...) plus the last Java crash stack. One row per death.
--
-- Written only by the backend (postgres role). RLS on with no policies and no
-- anon/authenticated grants: the public anon key must never read device traces.

CREATE TABLE IF NOT EXISTS public.app_health_reports (
  id            bigserial PRIMARY KEY,
  app           text        NOT NULL,             -- 'customer'
  user_id       text,                             -- auth sub of the reporting session
  kind          text        NOT NULL,             -- 'java_crash' | 'exit_reason'
  reason        text,                             -- CRASH | CRASH_NATIVE | ANR | LOW_MEMORY | ...
  importance    integer,                          -- 100 = foreground (user was in the app)
  occurred_at   timestamptz,
  app_version   text,
  build_version text,
  os_version    text,
  device        text,
  summary       text,                             -- exception: message / exit description
  detail        text,                             -- stack trace / ANR trace (truncated)
  pss_kb        bigint,
  rss_kb        bigint,
  dedupe_key    text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS app_health_reports_dedupe_uq
  ON public.app_health_reports (dedupe_key);
CREATE INDEX IF NOT EXISTS app_health_reports_created_idx
  ON public.app_health_reports (created_at DESC);
CREATE INDEX IF NOT EXISTS app_health_reports_app_reason_idx
  ON public.app_health_reports (app, reason, created_at DESC);

ALTER TABLE public.app_health_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_health_reports FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.app_health_reports_id_seq FROM anon, authenticated;
