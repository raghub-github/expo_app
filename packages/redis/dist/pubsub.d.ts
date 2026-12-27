export declare function publish(channel: string, payload: unknown): Promise<void>;
/** Publish regardless of REDIS_REALTIME_ENABLED (internal control channels). Never throws. */
export declare function publishInternal(channel: string, payload: unknown): Promise<void>;
export type Unsubscribe = () => Promise<void>;
export declare function subscribe(channel: string, handler: (payload: unknown) => void): Promise<Unsubscribe>;
/**
 * Subscribe and keep trying until it succeeds (Redis down at boot, breaker
 * open, …). Once subscribed, ioredis re-subscribes by itself after reconnects.
 * Returns immediately; the returned function stops retrying and unsubscribes.
 */
export declare function subscribeDurable(channel: string, handler: (payload: unknown) => void, retryMs?: number): Unsubscribe;
//# sourceMappingURL=pubsub.d.ts.map