/**
 * Location search results can carry the signed-in customer's saved addresses
 * (GET /v1/me/location-search), so the in-memory result cache is owner-stamped
 * and never answers another account.
 */
import { mock, test } from "node:test";
import assert from "node:assert/strict";

const disk: Record<string, string> = {};
mock.module("@react-native-async-storage/async-storage", {
  defaultExport: {
    getItem: async (k: string) => (k in disk ? disk[k] : null),
    setItem: async (k: string, v: string) => {
      disk[k] = v;
    },
    removeItem: async (k: string) => {
      delete disk[k];
    },
    multiGet: async (keys: string[]) => keys.map((k) => [k, k in disk ? disk[k] : null]),
  },
});
// "web" keeps fastKv (customer scope) on its memory + AsyncStorage path.
mock.module("react-native", { namedExports: { Platform: { OS: "web" } } });

async function modules() {
  const scope = await import("./customerScope");
  const cache = await import("./locationSearchResultCache");
  return { scope, cache };
}

const homeOfA = [{ primary: "Home", fullAddress: "Flat 1, Example Road", latitude: 25.6, longitude: 85.1 }];

test("an account never reads the previous account's suggestions", async () => {
  const { scope, cache } = await modules();
  cache.clearLocationSearchCache();
  scope.setActiveCustomerScopeId("cust-A");
  const ownerA = cache.locationSearchCacheOwner();
  cache.setCachedLocationSearch("home|85.10,25.60", homeOfA, ownerA);
  assert.deepEqual(cache.getCachedLocationSearch("home|85.10,25.60"), homeOfA);

  scope.setActiveCustomerScopeId("cust-B");
  assert.equal(cache.getCachedLocationSearch("home|85.10,25.60"), null);

  scope.setActiveCustomerScopeId(null);
  assert.equal(cache.getCachedLocationSearch("home|85.10,25.60"), null);
});

test("a search that finishes after an account switch is not cached", async () => {
  const { scope, cache } = await modules();
  cache.clearLocationSearchCache();
  scope.setActiveCustomerScopeId("cust-A");
  const ownerA = cache.locationSearchCacheOwner();
  scope.setActiveCustomerScopeId("cust-B");
  cache.setCachedLocationSearch("home|85.10,25.60", homeOfA, ownerA);
  assert.equal(cache.locationSearchCacheSize(), 0);
});

test("teardown empties the cache; empty answers and expired entries are not served", async () => {
  const { scope, cache } = await modules();
  cache.clearLocationSearchCache();
  scope.setActiveCustomerScopeId("cust-A");
  const owner = cache.locationSearchCacheOwner();
  cache.setCachedLocationSearch("empty|", [], owner);
  assert.equal(cache.locationSearchCacheSize(), 0);

  const t0 = 1_000_000;
  cache.setCachedLocationSearch("park|", homeOfA, owner, t0);
  assert.deepEqual(cache.getCachedLocationSearch("park|", t0 + cache.LOCATION_SEARCH_CACHE_TTL_MS), homeOfA);
  assert.equal(cache.getCachedLocationSearch("park|", t0 + cache.LOCATION_SEARCH_CACHE_TTL_MS + 1), null);

  cache.clearLocationSearchCache();
  assert.equal(cache.locationSearchCacheSize(), 0);
  scope.setActiveCustomerScopeId(null);
});

test("stays bounded: the oldest entry makes room", async () => {
  const { scope, cache } = await modules();
  cache.clearLocationSearchCache();
  scope.setActiveCustomerScopeId("cust-A");
  const owner = cache.locationSearchCacheOwner();
  const max = cache.LOCATION_SEARCH_CACHE_MAX_ENTRIES;
  for (let i = 0; i < max; i += 1) cache.setCachedLocationSearch(`q${i}|`, homeOfA, owner, 10_000 + i);
  assert.equal(cache.locationSearchCacheSize(), max);
  // Re-writing an existing key does not evict anything.
  cache.setCachedLocationSearch("q5|", homeOfA, owner, 20_000);
  assert.equal(cache.locationSearchCacheSize(), max);
  cache.setCachedLocationSearch("new|", homeOfA, owner, 20_001);
  assert.equal(cache.locationSearchCacheSize(), max);
  assert.equal(cache.getCachedLocationSearch("q0|", 20_002), null, "oldest evicted");
  assert.deepEqual(cache.getCachedLocationSearch("q5|", 20_002), homeOfA);
  cache.clearLocationSearchCache();
  scope.setActiveCustomerScopeId(null);
});
