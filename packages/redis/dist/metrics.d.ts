/**
 * Observer hook for Redis activity. The package has no metrics dependency of
 * its own: a service registers an observer (the backend forwards events to its
 * Prometheus counters) and the package reports through it.
 *
 * Labels are low-cardinality by construction: a key FAMILY (the first key
 * segment, or a name the caller passes), never a full key, phone, id or value.
 */
export type RedisCommandOutcome = "ok" | "error" | "timeout" | "unavailable" | "breaker_open" | "disabled";
export type RedisCacheResult = "l1_hit" | "hit" | "miss" | "negative_hit" | "error" | "bypass" | "decode_miss";
export type RedisLockOutcome = "acquired" | "acquired_local" | "held" | "unavailable";
export type RedisBreakerState = "closed" | "open" | "half_open";
export type RedisObserver = {
    command?: (e: {
        op: string;
        family: string;
        outcome: RedisCommandOutcome;
        ms: number;
    }) => void;
    cache?: (e: {
        family: string;
        result: RedisCacheResult;
    }) => void;
    lock?: (e: {
        family: string;
        outcome: RedisLockOutcome;
    }) => void;
    breaker?: (e: {
        from: RedisBreakerState;
        to: RedisBreakerState;
    }) => void;
    published?: (e: {
        family: string;
        ok: boolean;
    }) => void;
};
export declare function setRedisObserver(next: RedisObserver | null): void;
/** Family label: caller-provided, else the first segment of the key. */
export declare function familyOf(key: string, explicit?: string): string;
export declare function reportCommand(op: string, family: string, outcome: RedisCommandOutcome, ms: number): void;
export declare function reportCache(family: string, result: RedisCacheResult): void;
export declare function reportLock(family: string, outcome: RedisLockOutcome): void;
export declare function reportBreaker(from: RedisBreakerState, to: RedisBreakerState): void;
export declare function reportPublished(family: string, ok: boolean): void;
export declare function getRedisStats(): {
    commands: Record<RedisCommandOutcome, number>;
    cache: Record<RedisCacheResult, number>;
    locks: Record<RedisLockOutcome, number>;
    breakerTransitions: number;
};
/** Test helper. */
export declare function __resetRedisStatsForTests(): void;
//# sourceMappingURL=metrics.d.ts.map