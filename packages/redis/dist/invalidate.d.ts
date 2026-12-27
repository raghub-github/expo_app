/** The channel lives under the key prefix so environments sharing a server do not cross-talk. */
export declare function invalidationChannel(): string;
export declare function invalidateCached(keys: string | string[]): Promise<void>;
export declare function invalidateL1Prefix(prefix: string): Promise<void>;
/** Start applying other instances' invalidations to this instance's L1. Idempotent. */
export declare function startInvalidationListener(): void;
export declare function stopInvalidationListener(): Promise<void>;
//# sourceMappingURL=invalidate.d.ts.map