/**
 * BullMQ producer — opens one Queue per topic, lazily.
 *
 * Uses the `@gatimitra/redis` QUEUE connection (`getQueueRedis()`), not the
 * command connection: the command connection has a short reply deadline that
 * BullMQ's blocking commands must never get, and BullMQ requires
 * maxRetriesPerRequest: null.
 *
 * Default job options favor durability + observability over throughput:
 *   - 3 retries with exponential backoff (1s, 4s, 9s)
 *   - completed jobs are kept for 24h (debugging)
 *   - failed jobs are kept for 7 days, at most 1,000 per queue (postmortem
 *     window without unbounded growth; they used to be kept forever)
 *
 * For very high volume (>10k/s) workloads we can tune `removeOnComplete`
 * down — none of our current queues hit that.
 */
import { Queue, type JobsOptions, type Queue as QueueType } from "bullmq";
import { getQueueRedis } from "@gatimitra/redis";
import { QUEUE_NAMES, type QueueName, type JobShape } from "./topics.js";

const queueCache = new Map<QueueName, QueueType>();

const DEFAULT_JOB_OPTS: JobsOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 1_000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 10_000 },
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 1_000 },
};

function getQueue(name: QueueName): QueueType {
  const cached = queueCache.get(name);
  if (cached) return cached;
  const q = new Queue(name, { connection: getQueueRedis(), defaultJobOptions: DEFAULT_JOB_OPTS });
  queueCache.set(name, q);
  return q;
}

/**
 * Enqueue a job.
 *
 * @param topic   - one of QUEUE_NAMES
 * @param payload - typed by topic via JobShape map
 * @param opts    - per-job overrides (jobId, delay, priority, attempts)
 *
 * Returns the BullMQ Job; callers usually don't need it. Errors are propagated
 * — let the caller decide whether to fail the request or fall back to inline.
 */
export async function enqueue<K extends QueueName>(
  topic: K,
  payload: JobShape[K],
  opts?: JobsOptions & { jobId?: string },
): Promise<{ id: string | undefined }> {
  const queue = getQueue(topic);
  const job = await queue.add(topic, payload, opts);
  return { id: job.id };
}

/**
 * Schedule a repeatable job (cron-style). Used for the payment reconciler tick
 * once we move it from setInterval to BullMQ in Stage 2.
 *
 * Idempotent: calling twice with the same `name + repeat` updates the schedule
 * rather than creating duplicates.
 */
export async function scheduleRepeating<K extends QueueName>(
  topic: K,
  payload: JobShape[K],
  repeat: { every?: number; pattern?: string },
  opts?: Omit<JobsOptions, "repeat" | "jobId">,
): Promise<void> {
  const queue = getQueue(topic);
  await queue.add(topic, payload, {
    ...opts,
    repeat,
    // jobId omitted so BullMQ generates a stable repeatable-job id
  });
}

/**
 * Keep a repeatable job registered: register now, then re-assert it every
 * `reassertMs` (default 5 min) until the returned stop() is called.
 *
 * Why: a one-shot registration at boot is lost when (a) Redis was unreachable
 * at that moment (the error was only logged), or (b) Redis restarts or fails
 * over without persistence — the schedule disappears until the worker
 * restarts. Re-adding the same name + repeat options is idempotent in BullMQ
 * (one schedule, one pending run), so re-asserting costs one call per period.
 */
export function keepRepeatingScheduled<K extends QueueName>(
  topic: K,
  payload: JobShape[K],
  repeat: { every?: number; pattern?: string },
  opts: {
    reassertMs?: number;
    jobOpts?: Omit<JobsOptions, "repeat" | "jobId">;
    log?: { warn: (...args: unknown[]) => void };
  } = {},
): () => void {
  const every = Math.max(50, opts.reassertMs ?? 5 * 60_000);
  let lastOk = true;
  const assertOnce = async () => {
    try {
      await scheduleRepeating(topic, payload, repeat, opts.jobOpts);
      lastOk = true;
    } catch (err) {
      // Log on the first failure of a streak only; keep retrying every period.
      if (lastOk) opts.log?.warn(`[queue] schedule ${topic} not registered yet:`, (err as Error).message);
      lastOk = false;
    }
  };
  void assertOnce();
  const timer = setInterval(() => void assertOnce(), every);
  if (timer.unref) timer.unref();
  return () => clearInterval(timer);
}

/** Useful for graceful-shutdown handlers. */
export async function closeAllQueues(): Promise<void> {
  const closes = Array.from(queueCache.values()).map((q) => q.close().catch(() => undefined));
  queueCache.clear();
  await Promise.all(closes);
}

export { QUEUE_NAMES };
