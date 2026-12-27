/**
 * Circuit breaker for the command connection.
 *
 *   closed     every call goes to Redis; failures are counted in a sliding window
 *   open       calls fail fast (no network, no timeout wait) until openMs passes
 *   half_open  exactly one probe call is let through; success closes the breaker,
 *              failure re-opens it for another openMs
 *
 * Only transport failures count (timeouts, refused/closed connections, not
 * writable). A Redis reply error (WRONGTYPE, NOSCRIPT, …) proves the server is
 * up and is recorded as a success for the breaker.
 */
import { breakerSettings } from "./config.js";
import { reportBreaker } from "./metrics.js";
export class RedisUnavailableError extends Error {
    code = "REDIS_UNAVAILABLE";
    constructor(message) {
        super(message);
        this.name = "RedisUnavailableError";
    }
}
let state = "closed";
let failures = [];
let openedAt = 0;
let probeInFlight = false;
let probeStartedAt = 0;
/** A probe that never reported back (caller bug, abandoned promise) frees the slot after this. */
const PROBE_STALE_MS = 30_000;
const openListeners = new Set();
function transition(to) {
    if (state === to)
        return;
    const from = state;
    state = to;
    reportBreaker(from, to);
    if (to === "open") {
        for (const fn of openListeners) {
            try {
                fn();
            }
            catch {
                /* listener errors are ignored */
            }
        }
    }
}
export function breakerState() {
    if (state === "open" && Date.now() - openedAt >= breakerSettings().openMs) {
        return "half_open";
    }
    return state;
}
/**
 * Ask permission for one call. Returns a token-less boolean: true → go ahead
 * (and report the result with recordSuccess/recordFailure), false → fail fast.
 */
export function breakerAllows() {
    if (state === "closed")
        return true;
    const { openMs } = breakerSettings();
    if (state === "open") {
        if (Date.now() - openedAt < openMs)
            return false;
        transition("half_open");
    }
    // half_open: one probe at a time
    const now = Date.now();
    if (probeInFlight && now - probeStartedAt < PROBE_STALE_MS)
        return false;
    probeInFlight = true;
    probeStartedAt = now;
    return true;
}
export function recordSuccess() {
    if (state !== "closed") {
        probeInFlight = false;
        failures = [];
        transition("closed");
    }
}
export function recordFailure() {
    const now = Date.now();
    if (state === "half_open") {
        probeInFlight = false;
        openedAt = now;
        transition("open");
        return;
    }
    if (state === "open")
        return;
    const { failures: limit, windowMs } = breakerSettings();
    failures.push(now);
    failures = failures.filter((t) => now - t <= windowMs);
    if (failures.length >= limit) {
        failures = [];
        openedAt = now;
        transition("open");
    }
}
/** Called once each time the breaker opens (used to force a fresh socket). */
export function onBreakerOpen(fn) {
    openListeners.add(fn);
    return () => openListeners.delete(fn);
}
/** True for errors that say nothing about Redis being reachable. */
export function isReplyError(err) {
    const name = err?.name ?? "";
    return name === "ReplyError";
}
/** Test helper. */
export function __resetBreakerForTests() {
    state = "closed";
    failures = [];
    openedAt = 0;
    probeInFlight = false;
    probeStartedAt = 0;
}
//# sourceMappingURL=breaker.js.map