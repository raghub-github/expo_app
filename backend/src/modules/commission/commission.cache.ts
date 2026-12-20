/**
 * Commission resolver cache, on the shared cache-aside layer (@gatimitra/redis
 * getOrLoad): bounded in-process L1 + optional Redis L2, single-flight per
 * process, and cross-instance invalidation.
 *
 * Freshness:
 *   - L1 30 s. The dashboard writes commission rules straight to Postgres and
 *     cannot notify the backend, so 30 s is the bound on how long a dashboard
 *     change takes to reach menus and pricing (previously up to 5 min: the
 *     Redis copy's TTL).
 *   - A resolved value never outlives its own validity: an override or
 *     promotion ending at `effective_to`, or a subscription expiring, drops out
 *     of the cache exactly then (maxAgeMs below).
 *   - Redis L2 (5 min) is used only when REDIS_CACHE_ENABLED=true.
 *
 * Backend writers call `invalidateStore` / `invalidateAll`: every instance
 * drops its copy (pub/sub), in-flight loads are not cached.
 *
 * Correctness never depends on this cache: a miss or a Redis problem falls
 * through to the authoritative query.
 *
 * Key: commission:store:{id}
 */
import { cacheDel, getOrLoad, invalidateCached, invalidateL1Prefix } from "@gatimitra/redis";
import type { ResolvedCommission } from "./commission.resolver.js";

export const COMMISSION_REDIS_TTL_SEC = 5 * 60;
export const COMMISSION_L1_TTL_MS = 30_000;
const KEY_PREFIX = "commission:store:";

export function commissionCacheKey(storeId: number): string {
  return `${KEY_PREFIX}${storeId}`;
}

/** How long a resolved value may be cached: until its own `validUntil`, if any. */
export function commissionMaxAgeMs(value: ResolvedCommission): number | null {
  if (!value.validUntil) return null;
  const until = Date.parse(value.validUntil);
  return Number.isFinite(until) ? until - Date.now() : null;
}

export async function getOrLoadCommission(
  storeId: number,
  load: () => Promise<ResolvedCommission>,
): Promise<ResolvedCommission> {
  const value = await getOrLoad(commissionCacheKey(storeId), load, {
    ttlSec: COMMISSION_REDIS_TTL_SEC,
    l1TtlMs: COMMISSION_L1_TTL_MS,
    family: "commission",
    maxAgeMs: commissionMaxAgeMs,
  });
  // The loader never resolves null; this only guards the type.
  return value ?? load();
}

export async function invalidateStore(storeId: number): Promise<void> {
  await invalidateCached(commissionCacheKey(storeId));
  // Transitional: instances still on the previous build read this legacy key.
  await cacheDel(commissionCacheKey(storeId)).catch(() => undefined);
}

/** The global default changed: every store may be affected. */
export async function invalidateAll(): Promise<void> {
  await invalidateL1Prefix(KEY_PREFIX);
}
