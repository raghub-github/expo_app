/**
 * One "backend instance" for multi-process commission tests: real resolver,
 * real cache layer, real version poller, its own process memory. Driven over
 * IPC by commission.versioning.pg.test.ts. Not part of the build.
 */
const { resolveStoreCommission } = await import("../src/modules/commission/commission.resolver.js");
const { registerCommissionVersionListener } = await import("../src/modules/commission/commission.cache.js");
const { startCacheVersionPoller, stopCacheVersionPoller } = await import("../src/lib/cache-versions.js");
const { getSql } = await import("../src/db/client.js");

registerCommissionVersionListener();
startCacheVersionPoller(["commission"]);

type Msg = { id: number; op: string; args?: { storeId?: number; authoritative?: boolean } };

process.on("message", async (m: Msg) => {
  try {
    let result: unknown = null;
    if (m.op === "resolve") {
      const r = await resolveStoreCommission(Number(m.args?.storeId), { authoritative: Boolean(m.args?.authoritative) });
      result = { percent: r.percent, sourceKind: r.sourceKind };
    } else if (m.op === "exit") {
      stopCacheVersionPoller();
      await getSql().end({ timeout: 2 }).catch(() => undefined);
      setTimeout(() => process.exit(0), 10);
    } else {
      throw new Error(`unknown op ${m.op}`);
    }
    process.send?.({ id: m.id, ok: true, result });
  } catch (e) {
    process.send?.({ id: m.id, ok: false, error: String((e as Error)?.message ?? e) });
  }
});
process.send?.({ ready: true });
