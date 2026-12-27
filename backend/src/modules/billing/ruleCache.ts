import type { BillingDataset } from "./types.js";

type Entry = { dataset: BillingDataset; expiresAt: number };

const DEFAULT_TTL_MS = 60_000;
const MAX_ENTRIES = 200;

const store = new Map<string, Entry>();

export function billingDatasetCacheKey(
  rulesetVersion: number,
  merchantStoreId: number,
  couponCode: string | null,
  serviceType: string
): string {
  const c = (couponCode ?? "").trim().toLowerCase();
  const st = (serviceType ?? "FOOD").trim().toUpperCase();
  return `v3-offer-ids|${rulesetVersion}|${merchantStoreId}|${c}|${st}`;
}

/** In-process cache keyed by ruleset_version + merchant + coupon (invalidates when version bumps). */
export function getCachedBillingDataset(key: string): BillingDataset | null {
  const e = store.get(key);
  if (!e || Date.now() > e.expiresAt) {
    if (e) store.delete(key);
    return null;
  }
  return e.dataset;
}

export function setCachedBillingDataset(key: string, dataset: BillingDataset, ttlMs = DEFAULT_TTL_MS): void {
  if (store.size >= MAX_ENTRIES) {
    const firstKey = store.keys().next().value;
    if (firstKey != null) store.delete(firstKey);
  }
  store.set(key, { dataset, expiresAt: Date.now() + ttlMs });
}

const clearHooks = new Set<() => void>();

/** Run `fn` on every clearBillingRuleCache() (the version-checked snapshots register here). */
export function onBillingRuleCacheClear(fn: () => void): () => void {
  clearHooks.add(fn);
  return () => clearHooks.delete(fn);
}

export function clearBillingRuleCache(): void {
  store.clear();
  for (const fn of clearHooks) {
    try {
      fn();
    } catch {
      /* a hook must not break invalidation */
    }
  }
}
