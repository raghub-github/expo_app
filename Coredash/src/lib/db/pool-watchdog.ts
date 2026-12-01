/**
 * Self-heal for a WEDGED postgres.js pool.
 *
 * WHY (prod, Nov 21 – Dec 1 2026): control.gatimitra.com rendered its shell but
 * no data ever loaded — /api/auth/bootstrap, /permissions, /dashboard-access
 * and /dashboard/home-map hung 30-60s on EVERY request for days, with nothing
 * in the logs. `ss` inside the container showed all 20 pool sockets to the
 * Supabase pooler ESTABLISHED, last *sent* 6-10 days earlier, while the pooler
 * kept trickling a few bytes every ~30s. Each socket had sent one query and
 * never got a usable reply; postgres.js has no client-side query timeout, so
 * each slot stayed "busy" forever. Once the last slot wedged, every later query
 * queued behind them indefinitely. treasury (Coredash) had the same 12/12.
 *
 * Neither TCP keepalive (the pooler still answers at TCP level) nor
 * `statement_timeout` (Supavisor drops startup GUCs) nor `.cancel()` (a
 * CancelRequest through the transaction pooler never reaches that session)
 * frees such a slot. Only destroying the sockets does — so this probes the
 * pool through the same queue real requests use and, when the probe keeps
 * timing out, rebuilds the pool (the caller's `rebuild` ends the old one with
 * a short timeout, which force-closes the stuck sockets).
 *
 * Same code as dashboard/src/lib/db/pool-watchdog.ts — keep them in sync
 * (Coredash is a standalone package, not a workspace, so it cannot import it).
 *
 * The backend has had the equivalent in /v1/health since #283; this is the
 * same idea for the Next.js apps, which have no DB-aware healthcheck.
 */

export type PoolProbeResult = "idle" | "ok" | "failed" | "rebuilt";

export type PoolWatchdogOptions = {
  /** Run a trivial query on the CURRENT pool. Return false when no pool exists yet (nothing to heal). */
  probe: () => Promise<boolean>;
  /** Replace the pool. Must not throw; old sockets should be force-closed. */
  rebuild: (reason: string) => void | Promise<void>;
  /** How long one probe may take before it counts as a failure. */
  probeTimeoutMs: number;
  /** Consecutive failed probes before rebuilding. */
  failuresBeforeRebuild: number;
  /** Never rebuild more often than this (DB genuinely down → no churn storm). */
  minRebuildGapMs: number;
  now?: () => number;
  log?: (msg: string) => void;
};

export function createPoolWatchdog(opts: PoolWatchdogOptions) {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((m: string) => console.warn(m));
  let consecutiveFailures = 0;
  let lastRebuildAt = Number.NEGATIVE_INFINITY;
  let running: Promise<PoolProbeResult> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function probeWithDeadline(): Promise<"idle" | "ok" | "failed"> {
    let t: ReturnType<typeof setTimeout> | undefined;
    const probe = opts.probe();
    try {
      const had = await Promise.race([
        probe,
        new Promise<never>((_, reject) => {
          t = setTimeout(() => reject(new Error("pool_probe_timeout")), opts.probeTimeoutMs);
        }),
      ]);
      return had ? "ok" : "idle";
    } catch {
      return "failed";
    } finally {
      if (t) clearTimeout(t);
      // A probe that lost the race will reject later (pool ended); never unhandled.
      probe.catch(() => {});
    }
  }

  async function runTick(): Promise<PoolProbeResult> {
    const result = await probeWithDeadline();
    if (result !== "failed") {
      consecutiveFailures = 0;
      return result;
    }
    consecutiveFailures++;
    if (consecutiveFailures < opts.failuresBeforeRebuild) return "failed";
    if (now() - lastRebuildAt < opts.minRebuildGapMs) return "failed";
    lastRebuildAt = now();
    const reason = `${consecutiveFailures} consecutive probes exceeded ${opts.probeTimeoutMs}ms`;
    consecutiveFailures = 0;
    log(`[db] pool wedged (${reason}); rebuilding pool`);
    try {
      await opts.rebuild(reason);
    } catch (error) {
      log(`[db] pool rebuild failed: ${String(error)}`);
    }
    return "rebuilt";
  }

  /** One probe cycle. Overlapping calls share the in-flight cycle. */
  function tick(): Promise<PoolProbeResult> {
    if (!running) {
      running = runTick().finally(() => {
        running = null;
      });
    }
    return running;
  }

  function start(intervalMs: number) {
    if (timer) return;
    timer = setInterval(() => {
      void tick();
    }, intervalMs);
    // Never keep the process alive just for the watchdog.
    (timer as { unref?: () => void }).unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { tick, start, stop, state: () => ({ consecutiveFailures, lastRebuildAt }) };
}
