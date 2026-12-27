import { getActiveCustomerScopeId } from "@/lib/customerScope";

/**
 * In-memory result cache for the location search engine (`services/locationSearch.service.ts`):
 * query + ~1 km proximity → finished suggestion list, 5 min, at most 100 entries.
 *
 * Suggestions are not only public places: `GET /v1/me/location-search` merges up to five of the
 * signed-in customer's own saved addresses (label, address line, coordinates) into them, and
 * the customer's recent locations boost the ranking. So, like the item-options cache, every
 * entry is stamped with the customer it was computed for and only handed back to that customer,
 * and the logout / account-switch teardown (`clearCustomerScopedState`) empties the cache.
 */
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX_ENTRIES = 100;

type Entry<T> = { results: T[]; ts: number; owner: string };

const cache = new Map<string, Entry<unknown>>();

function currentOwner(): string {
  return getActiveCustomerScopeId() ?? "";
}

/** Capture before a search starts; pass to `setCachedLocationSearch` when it finishes. */
export function locationSearchCacheOwner(): string {
  return currentOwner();
}

export function getCachedLocationSearch<T>(key: string, now: number = Date.now()): T[] | null {
  const entry = cache.get(key);
  if (!entry || now - entry.ts > CACHE_TTL_MS) return null;
  if (entry.owner !== currentOwner()) return null;
  return entry.results as T[];
}

/**
 * Only real answers are cached (an empty one may be a blip and must be free to retry), and
 * only for the customer the search ran for: an answer that lands after logout or an account
 * switch is dropped.
 */
export function setCachedLocationSearch<T>(
  key: string,
  results: T[],
  fetchedFor: string,
  now: number = Date.now()
): void {
  if (results.length === 0) return;
  if (fetchedFor !== currentOwner()) return;
  if (!cache.has(key) && cache.size >= CACHE_MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, e] of cache) {
      if (e.ts < oldestTs) {
        oldestTs = e.ts;
        oldestKey = k;
      }
    }
    if (oldestKey != null) cache.delete(oldestKey);
  }
  cache.set(key, { results, ts: now, owner: fetchedFor });
}

/** Logout / session revoke / account switch. */
export function clearLocationSearchCache(): void {
  cache.clear();
}

export function locationSearchCacheSize(): number {
  return cache.size;
}

export const LOCATION_SEARCH_CACHE_TTL_MS = CACHE_TTL_MS;
export const LOCATION_SEARCH_CACHE_MAX_ENTRIES = CACHE_MAX_ENTRIES;
