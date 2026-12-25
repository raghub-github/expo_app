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
import { type JobsOptions } from "bullmq";
import { QUEUE_NAMES, type QueueName, type JobShape } from "./topics.js";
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
export declare function enqueue<K extends QueueName>(topic: K, payload: JobShape[K], opts?: JobsOptions & {
    jobId?: string;
}): Promise<{
    id: string | undefined;
}>;
/**
 * Schedule a repeatable job (cron-style). Used for the payment reconciler tick
 * once we move it from setInterval to BullMQ in Stage 2.
 *
 * Idempotent: calling twice with the same `name + repeat` updates the schedule
 * rather than creating duplicates.
 */
export declare function scheduleRepeating<K extends QueueName>(topic: K, payload: JobShape[K], repeat: {
    every?: number;
    pattern?: string;
}, opts?: Omit<JobsOptions, "repeat" | "jobId">): Promise<void>;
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
export declare function keepRepeatingScheduled<K extends QueueName>(topic: K, payload: JobShape[K], repeat: {
    every?: number;
    pattern?: string;
}, opts?: {
    reassertMs?: number;
    jobOpts?: Omit<JobsOptions, "repeat" | "jobId">;
    log?: {
        warn: (...args: unknown[]) => void;
    };
}): () => void;
/** Useful for graceful-shutdown handlers. */
export declare function closeAllQueues(): Promise<void>;
export { QUEUE_NAMES };
//# sourceMappingURL=producer.d.ts.map