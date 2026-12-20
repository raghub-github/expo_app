import { type RedisBreakerState } from "./metrics.js";
export declare class RedisUnavailableError extends Error {
    readonly code = "REDIS_UNAVAILABLE";
    constructor(message: string);
}
export declare function breakerState(): RedisBreakerState;
/**
 * Ask permission for one call. Returns a token-less boolean: true → go ahead
 * (and report the result with recordSuccess/recordFailure), false → fail fast.
 */
export declare function breakerAllows(): boolean;
export declare function recordSuccess(): void;
export declare function recordFailure(): void;
/** Called once each time the breaker opens (used to force a fresh socket). */
export declare function onBreakerOpen(fn: () => void): () => void;
/** True for errors that say nothing about Redis being reachable. */
export declare function isReplyError(err: unknown): boolean;
/** Test helper. */
export declare function __resetBreakerForTests(): void;
//# sourceMappingURL=breaker.d.ts.map