/**
 * Observer hook for Redis activity. The package has no metrics dependency of
 * its own: a service registers an observer (the backend forwards events to its
 * Prometheus counters) and the package reports through it.
 *
 * Labels are low-cardinality by construction: a key FAMILY (the first key
 * segment, or a name the caller passes), never a full key, phone, id or value.
 */
let observer = {};
/** Counters kept in-process for the health endpoint (no labels, bounded). */
const stats = {
    commands: { ok: 0, error: 0, timeout: 0, unavailable: 0, breaker_open: 0, disabled: 0 },
    cache: { l1_hit: 0, hit: 0, miss: 0, negative_hit: 0, error: 0, bypass: 0, decode_miss: 0 },
    locks: { acquired: 0, acquired_local: 0, held: 0, unavailable: 0 },
    breakerTransitions: 0,
};
export function setRedisObserver(next) {
    observer = next ?? {};
}
/** Family label: caller-provided, else the first segment of the key. */
export function familyOf(key, explicit) {
    if (explicit)
        return explicit.slice(0, 40);
    const seg = String(key).split(":")[0] ?? "";
    return /^[a-z0-9_-]{1,40}$/i.test(seg) ? seg : "other";
}
function safe(fn) {
    try {
        fn();
    }
    catch {
        /* an observer must never break a Redis call */
    }
}
export function reportCommand(op, family, outcome, ms) {
    stats.commands[outcome] += 1;
    const cb = observer.command;
    if (cb)
        safe(() => cb({ op, family, outcome, ms }));
}
export function reportCache(family, result) {
    stats.cache[result] += 1;
    const cb = observer.cache;
    if (cb)
        safe(() => cb({ family, result }));
}
export function reportLock(family, outcome) {
    stats.locks[outcome] += 1;
    const cb = observer.lock;
    if (cb)
        safe(() => cb({ family, outcome }));
}
export function reportBreaker(from, to) {
    stats.breakerTransitions += 1;
    const cb = observer.breaker;
    if (cb)
        safe(() => cb({ from, to }));
}
export function reportPublished(family, ok) {
    const cb = observer.published;
    if (cb)
        safe(() => cb({ family, ok }));
}
export function getRedisStats() {
    return {
        commands: { ...stats.commands },
        cache: { ...stats.cache },
        locks: { ...stats.locks },
        breakerTransitions: stats.breakerTransitions,
    };
}
/** Test helper. */
export function __resetRedisStatsForTests() {
    for (const k of Object.keys(stats.commands))
        stats.commands[k] = 0;
    for (const k of Object.keys(stats.cache))
        stats.cache[k] = 0;
    for (const k of Object.keys(stats.locks))
        stats.locks[k] = 0;
    stats.breakerTransitions = 0;
}
//# sourceMappingURL=metrics.js.map