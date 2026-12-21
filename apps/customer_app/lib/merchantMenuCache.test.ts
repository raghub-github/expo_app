/**
 * Store menu cache is per customer: a signed-in menu carries that customer's
 * own prices (flash sales they already used) and ratings, so it must never be
 * handed to another account or to a signed-out session.
 */
import { mock, test } from "node:test";
import assert from "node:assert/strict";

let disk: Record<string, string> = {};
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
// "web" keeps fastKv on its memory + AsyncStorage path, with no native MMKV module.
mock.module("react-native", { namedExports: { Platform: { OS: "web" } } });

let nextResponse: { resolve: (v: unknown) => void } | null = null;
let immediate: unknown = null;
mock.module("@/services/merchant.service", {
  namedExports: {
    merchantService: {
      getMerchantById: () =>
        immediate != null
          ? Promise.resolve(immediate)
          : new Promise((resolve) => {
              nextResponse = { resolve };
            }),
    },
  },
});
mock.module("@/lib/prefetchMenuItemImages", { namedExports: { prefetchMenuItemImagesForMenu: () => undefined } });

const KEY = "gm_customer_merchant_menu_cache_v1";
const tick = () => new Promise((r) => setTimeout(r, 0));
const detail = (label: string) => ({ id: "S1", name: label, menu: [{ id: "10", name: label }] }) as never;

async function modules() {
  const scope = await import("./customerScope");
  const cache = await import("./merchantMenuCache");
  const kv = await import("./fastKv");
  return { scope, cache, kv };
}

test("a menu is only read back by the customer it was fetched for", async () => {
  const { scope, cache } = await modules();
  scope.setActiveCustomerScopeId("cust-a");
  await cache.writeCachedMerchantMenu("S1", detail("for A"));
  assert.equal((cache.readSyncMerchantMenu("S1") as { name: string }).name, "for A");
  assert.equal(cache.hasMemoryMerchantMenu("S1"), true);

  scope.setActiveCustomerScopeId("cust-b");
  assert.equal(cache.readSyncMerchantMenu("S1"), undefined, "another account");
  assert.equal(cache.hasMemoryMerchantMenu("S1"), false);
  assert.equal(cache.getMerchantMenuCachedAt("S1"), undefined);

  scope.setActiveCustomerScopeId(null);
  assert.equal(cache.readSyncMerchantMenu("S1"), undefined, "signed out");
  await cache.writeCachedMerchantMenu("S1", detail("signed out"));
  assert.equal((cache.readSyncMerchantMenu("S1") as { name: string }).name, "signed out");

  scope.setActiveCustomerScopeId("cust-b");
  await cache.writeCachedMerchantMenu("S2", detail("for B"));
  const blob = JSON.parse(disk[KEY] ?? "{}") as Record<string, { owner?: string }>;
  assert.deepEqual(Object.values(blob).map((e) => e.owner), ["cust-b"], "other owners' menus are not kept on disk");
});

test("unstamped menus from older builds are not used", async () => {
  const { scope, kv } = await modules();
  scope.setActiveCustomerScopeId("cust-a");
  kv.fastSetString(KEY, JSON.stringify({ S9: { detail: detail("legacy"), cachedAt: Date.now() } }));
  const fresh = await import(`./merchantMenuCache?cold=${Math.random()}`);
  await fresh.hydrateMerchantMenuMemoryFromStorage();
  assert.equal(fresh.readSyncMerchantMenu("S9"), undefined);
});

test("a response that arrives after logout is not cached", async () => {
  const { scope, cache } = await modules();
  scope.setActiveCustomerScopeId("cust-a");
  immediate = null;
  const pending = cache.fetchMerchantByIdWithCache("S3");
  await tick();
  scope.setActiveCustomerScopeId(null); // logout while the request is in flight
  nextResponse!.resolve(detail("A's late menu"));
  await pending;
  await tick();
  assert.equal(cache.readSyncMerchantMenu("S3"), undefined, "signed-out session does not see it");
  scope.setActiveCustomerScopeId("cust-a");
  assert.equal(cache.readSyncMerchantMenu("S3"), undefined, "and it was not stored at all");

  // A write captured for another owner is dropped.
  await cache.writeCachedMerchantMenu("S4", detail("stale"), "cust-z");
  assert.equal(cache.readSyncMerchantMenu("S4"), undefined);
});

test("clearCachedMerchantMenus empties memory and disk", async () => {
  const { scope, cache } = await modules();
  scope.setActiveCustomerScopeId("cust-a");
  immediate = detail("A");
  await cache.fetchMerchantByIdWithCache("S5");
  await tick();
  assert.ok(cache.readSyncMerchantMenu("S5"));
  await cache.clearCachedMerchantMenus();
  await tick();
  assert.equal(cache.readSyncMerchantMenu("S5"), undefined);
  assert.equal(disk[KEY], undefined);
  immediate = null;
});
