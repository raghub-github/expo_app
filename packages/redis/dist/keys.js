/**
 * Key builder. Every key this package writes goes through `fullKey()` so the
 * environment prefix (REDIS_KEY_PREFIX) is applied in exactly one place.
 *
 * Personal identifiers (phone, email, IP) never appear in a key in clear text
 * once REDIS_KEY_HMAC_SECRET is set: `hashIdentifier()` turns them into a
 * keyed HMAC-SHA256 (base64url, 128 bits). Without the secret it returns null
 * and callers keep their legacy key, so nothing changes until the operator
 * sets the secret (planned together with the database cut-over, R1-03).
 *
 * Pub/Sub channel names are NOT prefixed: the ws-gateway pattern-subscribes to
 * fixed channel names.
 */
import { createHmac } from "node:crypto";
import { keyHmacSecret, keyPrefix } from "./config.js";
const MAX_KEY_LENGTH = 512;
/** Prefix + validated logical key. */
export function fullKey(logicalKey) {
    const key = String(logicalKey ?? "");
    if (!key)
        throw new Error("@gatimitra/redis: empty key");
    const out = keyPrefix() + key;
    if (out.length > MAX_KEY_LENGTH)
        throw new Error("@gatimitra/redis: key too long");
    if (/[\s\u0000-\u001f]/.test(out))
        throw new Error("@gatimitra/redis: key contains whitespace or control characters");
    return out;
}
/** Join key segments with ":"; segments must not be empty. */
export function joinKey(...segments) {
    const parts = segments.map((s) => String(s));
    if (parts.some((p) => p.length === 0))
        throw new Error("@gatimitra/redis: empty key segment");
    return parts.join(":");
}
/**
 * Keyed hash of a personal identifier, or null when no secret is configured.
 * `domain` separates uses (the same phone hashes differently for "otp" and "ip"
 * keys), so one leaked hash cannot be matched across features.
 */
export function hashIdentifier(domain, value) {
    const secret = keyHmacSecret();
    if (!secret)
        return null;
    return createHmac("sha256", secret)
        .update(`${domain}\u0000${value}`)
        .digest("base64url")
        .slice(0, 22);
}
/** True when the key builder hashes identifiers (secret configured). */
export function identifiersAreHashed() {
    return keyHmacSecret() != null;
}
//# sourceMappingURL=keys.js.map