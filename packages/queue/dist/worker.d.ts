import { Worker, type Job } from "bullmq";
import type { QueueName, JobShape } from "./topics.js";
type Logger = {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
};
export type WorkerHandler<K extends QueueName> = (job: Job<JobShape[K]>, log: Logger) => Promise<void> | Promise<unknown>;
export type RunWorkerOptions = {
    /** Override BullMQ default concurrency (1). */
    concurrency?: number;
    /** Override the default 30 s graceful drain timeout. */
    drainTimeoutMs?: number;
    /** Logger to use; falls back to console.* */
    log?: Logger;
};
export declare function workerHealthFile(): string;
export declare function workerActivity(now?: number): {
    active: number;
    oldestActiveMs: number;
    lastCompletedAt: number;
    lastFailedAt: number;
};
/**
 * Write one heartbeat. Returns false (and writes nothing) when a connection a
 * worker holds has reached the terminal "end" state: ioredis never reconnects
 * from "end" (and getQueueRedis() would hand NEW callers a fresh connection,
 * hiding it), so the file goes stale and the health check turns the container
 * unhealthy. Transient states (connecting / reconnecting) still beat: ioredis
 * recovers from those by itself.
 */
export declare function writeWorkerHeartbeat(connections?: Iterable<{
    status: string;
}>): Promise<boolean>;
export declare function startWorkerHeartbeat(): void;
/** Stop the heartbeat timer (shutdown, tests). */
export declare function stopWorkerHeartbeat(): void;
export declare function runWorker<K extends QueueName>(queueName: K, handler: WorkerHandler<K>, opts?: RunWorkerOptions): Worker;
/**
 * Hook into your service's SIGTERM/SIGINT handler. Closes all workers in
 * parallel, waits up to drainTimeoutMs for in-flight jobs to finish, then
 * tears down the Redis connection.
 */
export declare function gracefulShutdownAllWorkers(drainTimeoutMs?: number, log?: Logger): Promise<void>;
/**
 * Convenience entrypoint for tiny worker services that want a one-liner
 * lifecycle wrapper. Sets up signal handlers and resolves on shutdown.
 */
export declare function attachLifecycleHandlers(log?: Logger, drainTimeoutMs?: number): Promise<void>;
export {};
//# sourceMappingURL=worker.d.ts.map