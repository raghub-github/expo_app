/**
 * Commission resolver cache, on the shared cache-aside layer (@gatimitra/redis
 * getOrLoad): bounded in-process L1 + optional Redis L2, single-flight per
 * process, cross-instance invalidation.
 *
 * Each entry carries the `cache_versions('commission')` counter read BEFORE
 * its resolution queries (migration 0661: triggers bump it on every change to
 * the rules, subscriptions, plans or the global default — from any app).
 *
 * Freshness:
 *   - Money paths (`authoritative`) compare the entry's version with the
 *     current counter (one indexed read) and re-resolve on any difference:
 *     a charge never uses a superseded rule.
 *   - Display paths use the entry as is; every instance polls the counter
 *     (5 s) and drops its entries when it moves, so a dashboard change reaches
 *     menus within ~5 s (previously 30 s, and up to 5 min before that).
 *   - An entry never outlives its own validity: the chosen rule's end
 *     (`validUntil`) or the start of the store's next scheduled rule
 *     (`nextChangeAt`) — time passing does not bump any counter.
 *   - Without the migration (`v` null) money paths always read the database.
 *
 * Key: commission:store:{id} (schema 2: the entry shape changed)
 */
import { cacheDel, getOrLoad, invalidateCached, invalidateL1Prefix } from "@gatimitra/redis";
import { onCacheVersionChange } from "../../lib/cache-versions.js";
import type { ResolvedCommission } from "./commission.resolver.js";

export const COMMISSION_REDIS_TTL_SEC = 5 * 60;
export const COMMISSION_L1_TTL_MS = 30_000;
const KEY_PREFIX = "commission:store:";
const ENTRY_SCHEMA = 2;

export type CommissionEntry = {
  c: ResolvedCommission;
  /** cache_versions('commission') read before the resolution; null = versioning unavailable. */
  v: string | null;
  /** Earliest start of another scheduled rule for this store (ISO), if any. */
  nextChangeAt: string | null;
};

export function commissionCacheKey(storeId: number): string {
  return `${KEY_PREFIX}${storeId}`;
}

/** ms until this entry stops being valid (rule end or next scheduled rule); null = no time bound. */
export function commissionMaxAgeMs(entry: CommissionEntry): number | null {
  let bound: number | null = null;
  for (const iso of [entry.c.validUntil, entry.nextChangeAt]) {
    if (!iso) continue;
    const t = Date.parse(iso);
    if (Number.isFinite(t)) bound = bound === null ? t : Math.min(bound, t);
  }
  return bound === null ? null : bound - Date.now();
}

export async function getOrLoadCommissionEntry(
  storeId: number,
  load: () => Promise<CommissionEntry>,
): Promise<CommissionEntry> {
  const value = await getOrLoad(commissionCacheKey(storeId), load, {
    ttlSec: COMMISSION_REDIS_TTL_SEC,
    l1TtlMs: COMMISSION_L1_TTL_MS,
    family: "commission",
    schema: ENTRY_SCHEMA,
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

/** Every store may be affected (global default, a plan, or an unknown change). */
export async function invalidateAll(): Promise<void> {
  await invalidateL1Prefix(KEY_PREFIX);
}

let unregister: (() => void) | null = null;

/** Drop this instance's commission entries whenever the poller sees a new counter. Idempotent. */
export function registerCommissionVersionListener(): void {
  if (unregister) return;
  unregister = onCacheVersionChange("commission", () => {
    void invalidateAll().catch(() => undefined);
  });
}
