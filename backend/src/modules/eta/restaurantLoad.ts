/**
 * Restaurant load helpers — counts in-flight orders at a store so the ETA
 * engine can apply a kitchen-load buffer (step function over active_orders).
 *
 * Cached for 20s to avoid hammering orders_core on every checkout / preview
 * call. A single store rarely changes load class within that window, and
 * the engine's buffer steps are coarse (5/12/20 min) so sub-second freshness
 * is not required.
 */

import { getSql } from "../../db/client.js";
import { getOrLoad } from "@gatimitra/redis";

const LOAD_TTL_MS = 20_000;
const LOAD_TTL_SEC = 20;

export function storeLoadCacheKey(storeId: number): string {
  return `store_load:${storeId}`;
}

/**
 * Active orders at a store = anything placed but not yet delivered, cancelled,
 * or refunded. The status set matches the merchant kitchen's open queue.
 * We bound the window to the last 4 hours so an old stuck row doesn't
 * permanently inflate the load.
 *
 * Cached 20 s (getOrLoad: in-process L1, one query per store per instance per
 * window however many checkouts arrive at once; Redis L2 only when
 * REDIS_CACHE_ENABLED=true). A failed query answers 0 and is not cached.
 */
export async function getActiveOrdersForStore(storeId: number): Promise<number> {
  if (!storeId || !Number.isFinite(storeId)) return 0;
  try {
    const value = await getOrLoad<number>(storeLoadCacheKey(storeId), () => countActiveOrders(storeId), {
      ttlSec: LOAD_TTL_SEC,
      l1TtlMs: LOAD_TTL_MS,
      family: "store_load",
    });
    return value ?? 0;
  } catch (err) {
    // current_status enum mismatch or migration drift — log + fall back to 0
    // so a metric query failure can't 500 every checkout call.
    console.warn(
      "[eta] getActiveOrdersForStore failed — defaulting to 0",
      { storeId, err: (err as Error).message },
    );
    return 0;
  }
}

async function countActiveOrders(storeId: number): Promise<number> {
  const sql = getSql();
  const rows = await sql<Array<{ active_orders: string | number }>>`
    SELECT COUNT(*)::text AS active_orders
    FROM orders_core
    WHERE merchant_store_id = ${storeId}
      AND current_status NOT IN ('DELIVERED','CANCELLED','REJECTED','REFUNDED','COMPLETED')
      AND created_at > NOW() - INTERVAL '4 hours'
  `;
  const n = Number(rows[0]?.active_orders ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * Step function that maps active_orders → kitchen load buffer.
 * Numbers come straight from the v2 spec; tune via the eta_load_samples table
 * once we have a few thousand orders' worth of accuracy data.
 */
export function kitchenLoadBufferMinutes(activeOrders: number): number {
  if (!Number.isFinite(activeOrders) || activeOrders < 0) return 0;
  if (activeOrders <= 5) return 0;
  if (activeOrders <= 15) return 5;
  if (activeOrders <= 30) return 12;
  return 20;
}

/** Persist one load sample for ML training / accuracy audits. */
export async function recordLoadSample(args: {
  storeId: number;
  activeOrders: number;
  kitchenStatus?: string | null;
  prepEfficiency?: number | null;
}): Promise<void> {
  const sql = getSql();
  try {
    await sql`
      INSERT INTO eta_load_samples (store_id, active_orders, kitchen_status, prep_efficiency)
      VALUES (${args.storeId}, ${args.activeOrders}, ${args.kitchenStatus ?? null},
              ${args.prepEfficiency != null ? args.prepEfficiency.toFixed(3) : null})
    `;
  } catch {
    // best-effort sample; never block a quote on telemetry write
  }
}
