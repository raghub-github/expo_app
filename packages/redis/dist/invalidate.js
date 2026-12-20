/**
 * Cross-instance cache invalidation for getOrLoad entries.
 *
 *   invalidateCached(keys)  drop L1 here, DEL in Redis, then PUBLISH on the
 *                           invalidation channel so every other instance drops
 *                           its L1 copy too.
 *   invalidateL1Prefix(p)   drop every L1 entry starting with p, here and on
 *                           every instance (Redis entries are left to their
 *                           versioned keys / TTL — there is no bulk delete).
 *
 * Call these AFTER the database commit. A lost message is bounded by the L1
 * TTL (≤ 30 s by default). Writers that bypass the backend (dashboard,
 * partnersite) cannot publish here; their edits reach caches through
 * Postgres-derived versions in the key, or through the TTL.
 */
import { randomBytes } from "node:crypto";
import { runCommand } from "./client.js";
import { keyPrefix } from "./config.js";
import { fullKey } from "./keys.js";
import { l1Delete, l1DeletePrefix } from "./l1.js";
import { publishInternal, subscribeDurable } from "./pubsub.js";
const ORIGIN = randomBytes(6).toString("hex");
/** The channel lives under the key prefix so environments sharing a server do not cross-talk. */
export function invalidationChannel() {
    return `${keyPrefix()}inv`;
}
async function broadcast(msg) {
    await publishInternal(invalidationChannel(), msg);
}
export async function invalidateCached(keys) {
    const list = (Array.isArray(keys) ? keys : [keys]).filter((k) => typeof k === "string" && k.length > 0);
    if (list.length === 0)
        return;
    for (const k of list)
        l1Delete(k);
    const redisKeys = [];
    for (const k of list) {
        try {
            redisKeys.push(fullKey(k));
        }
        catch {
            /* invalid key: nothing can be stored under it */
        }
    }
    if (redisKeys.length > 0) {
        try {
            await runCommand("del", "inv", (r) => r.del(...redisKeys));
        }
        catch {
            /* Redis entries then expire by TTL */
        }
    }
    await broadcast({ v: 1, o: ORIGIN, k: list });
}
export async function invalidateL1Prefix(prefix) {
    if (!prefix)
        return;
    l1DeletePrefix(prefix);
    await broadcast({ v: 1, o: ORIGIN, p: [prefix] });
}
let stopListener = null;
/** Start applying other instances' invalidations to this instance's L1. Idempotent. */
export function startInvalidationListener() {
    if (stopListener)
        return;
    stopListener = subscribeDurable(invalidationChannel(), (payload) => {
        const msg = payload;
        if (!msg || msg.v !== 1 || msg.o === ORIGIN)
            return;
        if (Array.isArray(msg.k))
            for (const k of msg.k)
                if (typeof k === "string")
                    l1Delete(k);
        if (Array.isArray(msg.p))
            for (const p of msg.p)
                if (typeof p === "string" && p)
                    l1DeletePrefix(p);
    });
}
export async function stopInvalidationListener() {
    const s = stopListener;
    stopListener = null;
    if (s)
        await s();
}
//# sourceMappingURL=invalidate.js.map