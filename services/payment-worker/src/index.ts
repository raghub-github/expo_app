/**
 * payment-worker — owns:
 *   1. PAYMENT_RECONCILE  : calls the backend's reconcile endpoint. Its own
 *                           repeatable schedule is OFF by default (U-03, below):
 *                           the backend's in-process tick owns the schedule
 *   2. PAYMENT_WEBHOOK_RETRY : retries webhook deliveries that failed at the
 *                              gateway-verification stage (exponential backoff
 *                              up to 8 attempts → DLQ)
 *
 * Why the worker hits a backend endpoint instead of doing the SQL directly:
 *   - keeps the Drizzle schema in one place (backend)
 *   - reuses existing audit/idempotency logic
 *   - lets us scale the worker horizontally without coordinating DB schema
 */
import "dotenv/config";
import {
  QUEUE_NAMES,
  attachLifecycleHandlers,
  runWorker,
  keepRepeatingScheduled,
  type PaymentReconcileJob,
  type PaymentWebhookRetryJob,
} from "@gatimitra/queue";

// Startup env validation — fail loud + early instead of crash-looping on
// `connect ECONNREFUSED` or 401 from the backend internal endpoint.
function requireEnv(keys: string[]): void {
  const missing = keys.filter((k) => !process.env[k] || !process.env[k]!.trim());
  if (missing.length > 0) {
    console.error(`[pay] missing required env: ${missing.join(", ")}`);
    console.error("[pay] copy services/payment-worker/.env.example → .env and fill it in");
    process.exit(2);
  }
}
requireEnv(["REDIS_URL", "BACKEND_INTERNAL_URL", "INTERNAL_API_TOKEN"]);

const log = {
  info: (...args: unknown[]) => console.log("[pay]", ...args),
  warn: (...args: unknown[]) => console.warn("[pay]", ...args),
  error: (...args: unknown[]) => console.error("[pay]", ...args),
};

const BACKEND_BASE = process.env.BACKEND_INTERNAL_URL ?? "http://backend:3000";
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? "";
const RECONCILE_INTERVAL_SEC = Number(process.env.PAYMENT_RECONCILER_INTERVAL_SEC ?? 60);

// U-03 (2026-12-25): ONE scheduler owns payment reconciliation — the backend's
// in-process tick (RECONCILER_LEGACY_TICK_ENABLED=true in production). It runs
// with the backend (autoheal), needs no BullMQ schedule in a Redis without
// persistence (U-21) and no extra HTTP hop. This worker's repeatable schedule
// runs only with PAYMENT_RECONCILE_SCHEDULE_ENABLED=true — set the backend's
// RECONCILER_LEGACY_TICK_ENABLED=false in the same change, never both off.
// A schedule registered by an older build can still be in Redis: its ticks are
// acknowledged and skipped here, so they never start a second sweep. Either way
// both triggers share one lock and every flow's writes are idempotent; this is
// about one clear owner, not money safety.
export const RECONCILE_SCHEDULE_ENABLED = /^(1|true|yes|on)$/i.test(
  (process.env.PAYMENT_RECONCILE_SCHEDULE_ENABLED ?? "").trim(),
);

if (!INTERNAL_TOKEN) {
  log.warn("INTERNAL_API_TOKEN is empty — backend will reject reconcile calls.");
}

async function postInternal<T>(path: string, body: unknown): Promise<{ ok: boolean; status: number; data?: T }> {
  const res = await fetch(`${BACKEND_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-internal-token": INTERNAL_TOKEN,
    },
    body: JSON.stringify(body ?? {}),
  });
  let data: T | undefined;
  try {
    data = (await res.json()) as T;
  } catch {
    /* non-JSON response */
  }
  return { ok: res.ok, status: res.status, data };
}

log.info("payment-worker booting", {
  backend: BACKEND_BASE,
  intervalSec: RECONCILE_INTERVAL_SEC,
  reconcileSchedule: RECONCILE_SCHEDULE_ENABLED ? "this worker" : "backend tick (this worker skips scheduled ticks)",
});

/* ─── PAYMENT_RECONCILE consumer ─── */
runWorker<typeof QUEUE_NAMES.PAYMENT_RECONCILE>(
  QUEUE_NAMES.PAYMENT_RECONCILE,
  async (job, jobLog) => {
    const data = job.data as PaymentReconcileJob;
    if (data.scheduled && !RECONCILE_SCHEDULE_ENABLED) {
      jobLog.info("scheduled reconcile tick skipped: the backend tick owns the schedule (U-03)");
      return;
    }
    const res = await postInternal<{ checked: number; finalized: number }>(
      "/v1/internal/payments/reconcile",
      { scheduled: data.scheduled },
    );
    if (!res.ok) {
      jobLog.warn(`reconcile call failed status=${res.status}`);
      throw new Error(`reconcile http ${res.status}`);
    }
    jobLog.info(`reconcile checked=${res.data?.checked ?? 0} finalized=${res.data?.finalized ?? 0}`);
  },
  { concurrency: 1, log },
);

/* ─── PAYMENT_WEBHOOK_RETRY consumer ─── */
runWorker<typeof QUEUE_NAMES.PAYMENT_WEBHOOK_RETRY>(
  QUEUE_NAMES.PAYMENT_WEBHOOK_RETRY,
  async (job, jobLog) => {
    const { eventId, payload, reason } = job.data as PaymentWebhookRetryJob;
    jobLog.info(`retry webhook event=${eventId} prevReason=${reason}`);
    const res = await postInternal<{ ok: boolean }>(
      "/v1/internal/payments/webhook-replay",
      { eventId, payload },
    );
    if (!res.ok) {
      // Throw so BullMQ backs off + counts the attempt. After max attempts
      // it lands in the failed jobs list (acts as DLQ).
      throw new Error(`webhook-replay http ${res.status} event=${eventId}`);
    }
    jobLog.info(`webhook replayed event=${eventId}`);
  },
  { concurrency: 2, log },
);

/* ─── Bootstrap the scheduled reconcile tick ─── */
// Registered now and re-asserted every 5 min: a registration that failed at
// boot (Redis down) or a schedule wiped by a Redis restart without persistence
// comes back by itself. Re-adding the same schedule is idempotent in BullMQ.
const stopSchedule = RECONCILE_SCHEDULE_ENABLED
  ? keepRepeatingScheduled(
      QUEUE_NAMES.PAYMENT_RECONCILE,
      { scheduled: true },
      { every: RECONCILE_INTERVAL_SEC * 1000 },
      { log },
    )
  : () => undefined;

log.info("payment-worker ready");
await attachLifecycleHandlers(log);
stopSchedule();
log.info("payment-worker stopped");
process.exit(0);
