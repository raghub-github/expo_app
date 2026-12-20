import type { Redis as RedisInstance } from "ioredis";
import { getRedisStats } from "./metrics.js";
export type RedisClient = RedisInstance;
/** True when REDIS_URL is set. */
export declare function isRedisConfigured(): boolean;
/**
 * When true, cache/lock/pubsub degrade instead of crashing or spamming logs.
 * Defaults to true in non-production unless REDIS_OPTIONAL=false.
 */
export declare function isRedisOptional(): boolean;
/**
 * ioredis lazyConnect leaves status "wait" until connect(); commands sent
 * while connecting are refused (offline queue is off). This opens the socket
 * if needed and waits for "ready" — bounded by REDIS_CONNECT_TIMEOUT_MS, so a
 * dead or stalled server can never hang the caller.
 *
 * While ioredis is already in its reconnect back-off ("reconnecting"), this
 * fails immediately instead of waiting: the caller falls back right away.
 */
export declare function ensureRedisConnected(instance: RedisInstance, timeoutMs?: number): Promise<void>;
/**
 * Development ↔ production isolation: outside production (NODE_ENV !==
 * "production") refuse a non-local Redis unless REDIS_ALLOW_REMOTE_IN_DEV=true.
 * Local `.env` files used to point at the production Redis, so a local worker
 * could consume production jobs. Production containers set NODE_ENV=production.
 */
export declare function assertRedisIsolation(url: string): void;
/** The command connection (bounded command deadline). */
export declare function getRedis(): RedisInstance;
/**
 * A dedicated subscriber connection. Redis pub/sub requires a separate
 * connection from the command client because a subscribed client cannot run
 * normal commands. Used by the ws-gateway and the backend config listeners.
 */
export declare function getRedisSubscriber(): RedisInstance;
/**
 * The BullMQ connection: no command deadline (blocking pops wait for jobs),
 * maxRetriesPerRequest null as BullMQ requires. Never use it for cache/lock calls.
 */
export declare function getQueueRedis(): RedisInstance;
/**
 * Run one unit of work on the command connection behind the circuit breaker.
 * Throws RedisUnavailableError immediately while the breaker is open, so a
 * Redis outage costs callers nothing after the first few failures.
 */
export type RunCommandOptions = {
    /**
     * Per-call deadline (connect + reply). Shorter than the connection ceiling
     * for cache calls. A command that misses it may still execute on the server
     * later — use deadlines only where a late execution is harmless (cache
     * reads/writes), never as a reason to re-send a mutation.
     */
    deadlineMs?: number;
};
export declare function runCommand<T>(op: string, family: string, fn: (redis: RedisInstance) => Promise<T>, opts?: RunCommandOptions): Promise<T>;
export type RedisHealth = {
    configured: boolean;
    connections: {
        client: string;
        subscriber: string;
        queue: string;
    };
    breaker: string;
    stats: ReturnType<typeof getRedisStats>;
};
/** Connection state without any network call (safe for frequent health probes). */
export declare function redisHealth(): RedisHealth;
/** One PING on the command connection, bounded; returns round-trip ms or null. */
export declare function pingRedis(): Promise<number | null>;
/** Close all open connections. Wire into your service's graceful-shutdown handler. */
export declare function closeRedis(): Promise<void>;
//# sourceMappingURL=client.d.ts.map