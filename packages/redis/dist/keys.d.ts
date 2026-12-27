/** Prefix + validated logical key. */
export declare function fullKey(logicalKey: string): string;
/** Join key segments with ":"; segments must not be empty. */
export declare function joinKey(...segments: Array<string | number>): string;
/**
 * Keyed hash of a personal identifier, or null when no secret is configured.
 * `domain` separates uses (the same phone hashes differently for "otp" and "ip"
 * keys), so one leaked hash cannot be matched across features.
 */
export declare function hashIdentifier(domain: string, value: string): string | null;
/** True when the key builder hashes identifiers (secret configured). */
export declare function identifiersAreHashed(): boolean;
//# sourceMappingURL=keys.d.ts.map