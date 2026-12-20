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
import { cacheTimeoutMs, keyPrefix } from "./config.js";
import { fullKey } from "./keys.js";
import { keysWrittenRecently, markInFlightStale, markInFlightStaleByPrefix, settlePendingWrites } from "./cache.js";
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
    for (const k of list) {
        l1Delete(k);
        markInFlightStale(k);
    }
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
        // A write-behind SET this instance started before the invalidation must not
        // land after the DEL and resurrect the old value.
        await settlePendingWrites(redisKeys);
        await delKeys(redisKeys);
    }
    await broadcast({ v: 1, o: ORIGIN, k: list });
}
async function delKeys(redisKeys) {
    try {
        await runCommand("del", "inv", (r) => r.del(...redisKeys), { deadlineMs: cacheTimeoutMs() });
    }
    catch {
        /* Redis entries then expire by TTL */
    }
}
/**
 * Another instance invalidated these keys. If THIS instance wrote any of them
 * recently, its SET may have landed after that instance's DEL: delete again
 * (after our own pending SET settles). Keys we did not write are left alone,
 * so a broadcast costs no Redis traffic on uninvolved instances.
 */
async function repairRecentWrites(keys) {
    const redisKeys = [];
    for (const k of keys) {
        try {
            redisKeys.push(fullKey(k));
        }
        catch {
            /* invalid key */
        }
    }
    const mine = keysWrittenRecently(redisKeys);
    if (mine.length === 0)
        return;
    await settlePendingWrites(mine);
    await delKeys(mine);
}
export async function invalidateL1Prefix(prefix) {
    if (!prefix)
        return;
    l1DeletePrefix(prefix);
    markInFlightStaleByPrefix(prefix);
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
        if (Array.isArray(msg.k)) {
            const keys = msg.k.filter((k) => typeof k === "string" && k.length > 0);
            for (const k of keys) {
                l1Delete(k);
                markInFlightStale(k);
            }
            void repairRecentWrites(keys);
        }
        if (Array.isArray(msg.p)) {
            for (const p of msg.p) {
                if (typeof p !== "string" || !p)
                    continue;
                l1DeletePrefix(p);
                markInFlightStaleByPrefix(p);
            }
        }
    });
}
export async function stopInvalidationListener() {
    const s = stopListener;
    stopListener = null;
    if (s)
        await s();
}
//# sourceMappingURL=invalidate.js.map