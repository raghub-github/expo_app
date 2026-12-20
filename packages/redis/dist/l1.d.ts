export type L1Hit = {
    hit: true;
    negative: boolean;
    value: unknown;
} | {
    hit: false;
};
export declare function l1Get(key: string, now?: number): L1Hit;
export declare function l1Set(key: string, value: unknown, negative: boolean, ttlMs: number, now?: number): void;
export declare function l1Delete(key: string): boolean;
/** Drop every entry whose key starts with `prefix` (used for family-wide invalidation). */
export declare function l1DeletePrefix(prefix: string): number;
export declare function l1Size(): number;
export declare function __resetL1ForTests(): void;
//# sourceMappingURL=l1.d.ts.map