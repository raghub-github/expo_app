/**
 * financial-rule-worker — processes financial_rule.* outbox events and
 * sends approval reminders for APPROVAL_REQUIRED executions.
 *
 * Database failure handling (U-28): see process-safety.ts. In short — a
 * transient database rejection never ends the process; the poll loop backs off
 * with jitter; a batch that misses its deadline gets a fresh pool; a batch that
 * still does not finish ends the process for a clean restart; the loop writes a
 * heartbeat file for the container health check; shutdown waits for the batch.
 * Repeat deliveries are answered "duplicate" by the backend (process-event.ts).
 */
import "dotenv/config";
import postgres from "postgres";
import { keepRepeatingScheduled, QUEUE_NAMES, attachLifecycleHandlers, runWorker } from "@gatimitra/queue";
import { outboxOptionsFromEnv, processOutboxBatch, type OutboxRow } from "./outbox.js";
import { installProcessSafetyNet, PollLoop, postgresJsPatchApplied } from "./process-safety.js";

const log = {
  info: (...args: unknown[]) => console.log("[fin-rule]", ...args),
  warn: (...args: unknown[]) => console.warn("[fin-rule]", ...args),
  error: (...args: unknown[]) => console.error("[fin-rule]", ...args),
};

installProcessSafetyNet(log);
// U-31 / U-33: the images patch postgres.js after npm ci; unpatched, a batch on a
// cold connection hangs in sql.reserve(). Refuse to start rather than stall.
if (!postgresJsPatchApplied(import.meta.url)) {
  log.error("postgres.js is not patched (U-31/U-33): run node scripts/patches/apply-postgres-js-patch.mjs after npm ci; refusing to start");
  process.exit(1);
}

const DATABASE_URL = process.env.DATABASE_URL;
const BACKEND_BASE = process.env.BACKEND_INTERNAL_URL ?? "http://backend:3000";
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? "";
const POLL_INTERVAL_MS = Number(process.env.FIN_RULE_POLL_INTERVAL_MS ?? 3000);
const APPROVAL_NOTIFY_EVERY_SEC = Number(process.env.FIN_RULE_APPROVAL_NOTIFY_SEC ?? 300);
const DELIVERY_TIMEOUT_MS = Number(process.env.FIN_RULE_DELIVERY_TIMEOUT_MS ?? 10_000);
const LOOP_HEALTH_FILE = process.env.LOOP_HEALTH_FILE ?? "/tmp/loop-health.json";

if (!DATABASE_URL) {
  log.error("DATABASE_URL not set");
  process.exit(1);
}

function makeSql() {
  return postgres(DATABASE_URL!, {
    max: 4,
    idle_timeout: 20,
    connect_timeout: 10,
    // These workers read no array columns. With type fetching on, postgres.js
    // runs a lookup on every new connection whose failure is never handled
    // (an unhandled rejection during a database stall) — the U-28 trigger.
    fetch_types: false,
    onnotice: () => undefined,
  });
}
let sql = makeSql();

async function postInternal(path: string, body: unknown): Promise<boolean> {
  const res = await fetch(`${BACKEND_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-internal-token": INTERNAL_TOKEN,
    },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    log.warn(`internal ${path} failed status=${res.status} body=${text.slice(0, 200)}`);
    return false;
  }
  return true;
}

const outboxOptions = outboxOptionsFromEnv();

async function deliver(row: OutboxRow): Promise<boolean> {
  return postInternal("/v1/internal/financial-rules/process-event", {
    topic: row.topic,
    payload: row.payload,
    outboxId: Number(row.id),
  });
}

const loop = new PollLoop(
  async () => {
    const r = await processOutboxBatch(sql, deliver, outboxOptions);
    if (r.processed > 0 || r.failed > 0 || r.deferred > 0) log.info(r, "outbox batch processed");
  },
  {
    intervalMs: POLL_INTERVAL_MS,
    maxBackoffMs: 30_000,
    // Budget for starting deliveries, plus one delivery, plus database margin.
    batchDeadlineMs: outboxOptions.budgetMs + DELIVERY_TIMEOUT_MS + 15_000,
    settleGraceMs: DELIVERY_TIMEOUT_MS + 5_000,
    heartbeatFile: LOOP_HEALTH_FILE,
    log,
    onStall: async () => {
      const old = sql;
      sql = makeSql();
      await old.end({ timeout: 0 }).catch(() => undefined);
    },
  },
);

runWorker(
  QUEUE_NAMES.FINANCIAL_RULE_APPROVAL_NOTIFY,
  async (_job, jobLog) => {
    const ok = await postInternal("/v1/internal/financial-rules/notify-pending-approvals", {
      limit: 25,
    });
    if (!ok) throw new Error("notify-pending-approvals failed");
    jobLog.info("approval reminders sent");
  },
  { concurrency: 1, log },
);

// Registered now and re-asserted every 5 min: a registration that failed at
// boot (Redis down) or a schedule wiped by a Redis restart without persistence
// comes back by itself. Re-adding the same schedule is idempotent in BullMQ.
const stopSchedule = keepRepeatingScheduled(
  QUEUE_NAMES.FINANCIAL_RULE_APPROVAL_NOTIFY,
  { scheduled: true },
  { every: APPROVAL_NOTIFY_EVERY_SEC * 1000 },
  { log },
);

log.info(
  {
    backend: BACKEND_BASE,
    pollMs: POLL_INTERVAL_MS,
    approvalSec: APPROVAL_NOTIFY_EVERY_SEC,
    maxEventAgeHours: outboxOptions.maxAgeMs / 3_600_000,
    maxAttempts: outboxOptions.maxAttempts,
    budgetMs: outboxOptions.budgetMs,
  },
  "financial-rule-worker ready",
);

void loop.start();

// Stop the outbox loop as soon as a signal arrives (before the queue drain), so
// no new batch starts during shutdown.
let loopStopped: Promise<boolean> | null = null;
const stopLoop = () => (loopStopped ??= loop.stop(DELIVERY_TIMEOUT_MS + 5_000));
process.once("SIGTERM", () => void stopLoop());
process.once("SIGINT", () => void stopLoop());

await attachLifecycleHandlers(log);
stopSchedule();
if (!(await stopLoop())) log.warn("outbox batch still running at shutdown");
await sql.end({ timeout: 5 }).catch(() => undefined);
process.exit(0);
