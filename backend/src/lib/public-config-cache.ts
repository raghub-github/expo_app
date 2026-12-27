/**
 * Short-lived cache for public, customer-agnostic configuration that every
 * home or membership screen reads (Wave 5, R3-03 / R3-04).
 *
 * Rules:
 *   - Only values that are identical for every caller: no customer id, no
 *     eligibility, no location in the value. Anything customer-specific is
 *     applied by the caller after reading.
 *   - Display only. Money paths read the database themselves (subscription
 *     checkout uses `loadCheckoutPrice`, never this cache).
 *   - The TTL bounds staleness for writers outside the backend (the dashboard
 *     writes these tables directly). Backend writers call
 *     `invalidatePublicConfig` after their write commits.
 *   - In-process L1 by default; Redis L2 only with REDIS_CACHE_ENABLED=true.
 *
 * Kill switch: PUBLIC_CONFIG_CACHE=off reads the database every time.
 */
import { getOrLoad, invalidateCached } from "@gatimitra/redis";

const SCHEMA = 1;

export const PUBLIC_CONFIG_TTL_MS = {
  userAppCategories: 60_000,
  subscriptionPlans: 30_000,
} as const;

export const publicConfigKeys = {
  userAppCategories: (storeType: string) => `config:user-app-categories:${storeType.trim().toUpperCase()}`,
  activeCustomerPlans: () => "config:subscription-plans:customer:active",
};

export function publicConfigCacheEnabled(): boolean {
  const v = (process.env.PUBLIC_CONFIG_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

export async function cachedPublicConfig<T extends object>(
  key: string,
  ttlMs: number,
  load: () => Promise<T>,
): Promise<T> {
  if (!publicConfigCacheEnabled()) return load();
  const value = await getOrLoad<T>(key, load, {
    ttlSec: Math.max(1, Math.ceil(ttlMs / 1000)),
    l1TtlMs: ttlMs,
    family: "public-config",
    schema: SCHEMA,
  });
  // The loaders never resolve null; this only guards the type.
  return value ?? load();
}

/** Drop a key on every instance (after the write has committed). Never throws. */
export async function invalidatePublicConfig(key: string): Promise<void> {
  await invalidateCached(key).catch(() => undefined);
}
