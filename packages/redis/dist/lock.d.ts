import { type RedisLockOutcome } from "./metrics.js";
export type LockHandle = {
    release: () => Promise<void>;
};
export type LockOptions = {
    /**
     * "local": run under the in-process mutex when Redis is unavailable (see header).
     * "skip": never run without Redis, even in optional (development) mode.
     */
    fallback?: "local" | "skip";
};
export type LockAttempt = {
    outcome: "acquired" | "acquired_local";
    handle: LockHandle;
} | {
    outcome: "held" | "unavailable";
    handle: null;
};
/** Acquire with a detailed outcome. Never throws for Redis problems. */
export declare function acquireLock(key: string, ttlMs: number, opts?: LockOptions): Promise<LockAttempt>;
/**
 * Acquire a lock; returns null if it is held elsewhere or Redis is unavailable
 * (unless the call opted into the local fallback). Caller releases — or use
 * withLock(), which does it.
 */
export declare function tryAcquireLock(key: string, ttlMs: number, opts?: LockOptions): Promise<LockHandle | null>;
/**
 * Run `fn` exclusively. Returns `null` when the work did not run (held
 * elsewhere, or Redis unavailable without the local fallback). If `fn`
 * throws, the lock is still released.
 */
export declare function withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>, opts?: LockOptions): Promise<T | null>;
export type LockRun<T> = {
    ran: true;
    outcome: "acquired" | "acquired_local";
    value: T;
} | {
    ran: false;
    outcome: Exclude<RedisLockOutcome, "acquired" | "acquired_local">;
};
/** withLock that also says why the work did or did not run (for metrics and errors). */
export declare function withLockOutcome<T>(key: string, ttlMs: number, fn: () => Promise<T>, opts?: LockOptions): Promise<LockRun<T>>;
/** Test helper. */
export declare function __resetLocalLocksForTests(): void;
//# sourceMappingURL=lock.d.ts.map