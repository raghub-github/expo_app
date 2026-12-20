export declare const BROTLI_THRESHOLD_BYTES = 2048;
/** Sentinel stored for "the loader found nothing" (negative caching). */
export declare const NEGATIVE: unique symbol;
export declare function encodeValue(value: unknown, schema: number): Promise<Buffer>;
export type Decoded<T> = {
    ok: true;
    negative: false;
    value: T;
} | {
    ok: true;
    negative: true;
} | {
    ok: false;
};
export declare function decodeValue<T>(raw: Buffer | null, schema: number): Promise<Decoded<T>>;
//# sourceMappingURL=codec.d.ts.map