/**
 * BullMQ worker helper — wraps the boilerplate (connection, lifecycle, logs,
 * graceful shutdown) so worker services stay tiny.
 *
 * Each worker process should call `runWorker(...)` once per queue it consumes
 * and then await `process.on("SIGTERM")` to drain. The helper:
 *
 *   - Uses the shared `@gatimitra/redis` queue connection (no command deadline)
 *   - Logs every job start/finish/fail with the job id + queue
 *   - Routes errors through a single handler that workers can override
 *   - Drains in-flight jobs on SIGTERM (default 30s)
 */
import { writeFile } from "node:fs/promises";
import { Worker, type Job, type WorkerOptions } from "bullmq";
import { getQueueRedis, closeRedis } from "@gatimitra/redis";
import type { QueueName, JobShape } from "./topics.js";

type Logger = {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};

export type WorkerHandler<K extends QueueName> = (
  job: Job<JobShape[K]>,
  log: Logger,
) => Promise<void> | Promise<unknown>;

export type RunWorkerOptions = {
  /** Override BullMQ default concurrency (1). */
  concurrency?: number;
  /** Override the default 30 s graceful drain timeout. */
  drainTimeoutMs?: number;
  /** Logger to use; falls back to console.* */
  log?: Logger;
};

const DEFAULT_DRAIN_MS = 30_000;
const workersStarted: Worker[] = [];

/**
 * Liveness heartbeat for the container HEALTHCHECK: a small JSON file
 * rewritten every 30 s from the event loop. The health check only reads the
 * file's age, so it opens no Redis connection (the old check opened a fresh
 * authenticated connection per probe) and a Redis outage does not make the
 * container "unhealthy" (ioredis reconnects by itself). A frozen event loop
 * stops the heartbeat, which is what should trigger a restart.
 */
const HEARTBEAT_MS = 30_000;
let heartbeatTimer: NodeJS.Timeout | null = null;

export function workerHealthFile(): string {
  return process.env.WORKER_HEALTH_FILE?.trim() || "/tmp/worker-health.json";
}

/** The connections the running workers actually hold (not a fresh getter call). */
const workerConnections = new Set<{ status: string }>();

/**
 * Job activity, reported in the heartbeat for readiness/diagnosis (NOT used by
 * the liveness check: restarting on a long job would make BullMQ re-run it as
 * "stalled", duplicating side effects of non-idempotent work). A worker that is
 * alive but stuck shows a growing `oldestActiveMs` while `lastCompletedAt`
 * stops moving.
 */
const activeJobs = new Map<string, number>();
let lastCompletedAt = 0;
let lastFailedAt = 0;

export function workerActivity(now: number = Date.now()): {
  active: number;
  oldestActiveMs: number;
  lastCompletedAt: number;
  lastFailedAt: number;
} {
  let oldest = 0;
  for (const started of activeJobs.values()) oldest = Math.max(oldest, now - started);
  return { active: activeJobs.size, oldestActiveMs: oldest, lastCompletedAt, lastFailedAt };
}

/**
 * Write one heartbeat. Returns false (and writes nothing) when a connection a
 * worker holds has reached the terminal "end" state: ioredis never reconnects
 * from "end" (and getQueueRedis() would hand NEW callers a fresh connection,
 * hiding it), so the file goes stale and the health check turns the container
 * unhealthy. Transient states (connecting / reconnecting) still beat: ioredis
 * recovers from those by itself.
 */
export async function writeWorkerHeartbeat(
  connections: Iterable<{ status: string }> = workerConnections,
): Promise<boolean> {
  const statuses = Array.from(connections, (c) => c.status);
  if (statuses.includes("end")) return false;
  const now = Date.now();
  const body = JSON.stringify({
    ts: now,
    pid: process.pid,
    workers: workersStarted.length,
    redis: statuses.length > 0 ? Array.from(new Set(statuses)).join(",") : "none",
    ...workerActivity(now),
  });
  try {
    await writeFile(workerHealthFile(), body);
    return true;
  } catch {
    return false;
  }
}

export function startWorkerHeartbeat(): void {
  if (heartbeatTimer) return;
  void writeWorkerHeartbeat();
  heartbeatTimer = setInterval(() => {
    void writeWorkerHeartbeat();
  }, HEARTBEAT_MS);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

/** Stop the heartbeat timer (shutdown, tests). */
export function stopWorkerHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

export function runWorker<K extends QueueName>(
  queueName: K,
  handler: WorkerHandler<K>,
  opts: RunWorkerOptions = {},
): Worker {
  const log: Logger = opts.log ?? console;

  const connection = getQueueRedis();
  workerConnections.add(connection);
  const workerOpts: WorkerOptions = {
    connection,
    concurrency: opts.concurrency ?? 1,
  };

  const worker = new Worker<JobShape[K]>(
    queueName,
    async (job) => {
      const slot = `${queueName}:${job.id}:${job.attemptsMade}`;
      activeJobs.set(slot, Date.now());
      log.info(`[${queueName}] start id=${job.id} attempt=${job.attemptsMade + 1}`);
      try {
        const result = await handler(job, log);
        lastCompletedAt = Date.now();
        log.info(`[${queueName}] done id=${job.id}`);
        return result;
      } catch (err) {
        lastFailedAt = Date.now();
        log.warn(
          `[${queueName}] fail id=${job.id} attempt=${job.attemptsMade + 1}: ${(err as Error).message}`,
        );
        throw err;
      } finally {
        activeJobs.delete(slot);
      }
    },
    workerOpts,
  );

  worker.on("error", (err) => {
    log.error(`[${queueName}] worker error:`, err.message);
  });

  workersStarted.push(worker);
  startWorkerHeartbeat();
  log.info(`[${queueName}] worker started (concurrency=${workerOpts.concurrency ?? 1})`);
  return worker;
}

/**
 * Hook into your service's SIGTERM/SIGINT handler. Closes all workers in
 * parallel, waits up to drainTimeoutMs for in-flight jobs to finish, then
 * tears down the Redis connection.
 */
export async function gracefulShutdownAllWorkers(
  drainTimeoutMs: number = DEFAULT_DRAIN_MS,
  log: Logger = console,
): Promise<void> {
  log.info(`[worker] draining ${workersStarted.length} worker(s)…`);
  stopWorkerHeartbeat();
  const start = Date.now();
  const closes = workersStarted.map((w) =>
    w.close().catch((err) => log.warn(`[worker] close error: ${err.message}`)),
  );
  const timeout = new Promise<"timeout">((resolve) =>
    setTimeout(() => resolve("timeout"), drainTimeoutMs),
  );
  const result = await Promise.race([Promise.all(closes).then(() => "done" as const), timeout]);
  if (result === "timeout") {
    log.warn(`[worker] drain timeout after ${Date.now() - start}ms`);
  } else {
    log.info(`[worker] all workers drained in ${Date.now() - start}ms`);
  }
  await closeRedis();
}

/**
 * Convenience entrypoint for tiny worker services that want a one-liner
 * lifecycle wrapper. Sets up signal handlers and resolves on shutdown.
 */
export function attachLifecycleHandlers(
  log: Logger = console,
  drainTimeoutMs: number = DEFAULT_DRAIN_MS,
): Promise<void> {
  return new Promise((resolve) => {
    const shutdown = async (signal: string) => {
      log.info(`[worker] received ${signal}`);
      await gracefulShutdownAllWorkers(drainTimeoutMs, log);
      resolve();
    };
    process.once("SIGTERM", () => void shutdown("SIGTERM"));
    process.once("SIGINT", () => void shutdown("SIGINT"));
  });
}
