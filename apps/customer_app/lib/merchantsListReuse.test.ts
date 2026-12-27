/**
 * The merchant page's "similar merchants" row may reuse the nearby list that
 * Food/Grocery home already fetched, but only when that list is provably what
 * its own smaller /v1/merchants request would return.
 */
import { after, mock, test } from "node:test";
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
// "web" keeps fastKv on its memory + AsyncStorage path, with no native MMKV module.
mock.module("react-native", { namedExports: { Platform: { OS: "web" } } });

let nextList: Array<{ id: string; name: string }> = [];
let requests = 0;
mock.module("@/services/merchant.service", {
  namedExports: {
    merchantService: {
      getMerchants: async () => {
        requests += 1;
        return nextList.map((m) => ({ ...m }));
      },
    },
  },
});

// Clients hold 30 min gc timers; clear them so the test process can exit.
const clients: Array<{ clear: () => void }> = [];
after(() => {
  for (const c of clients) c.clear();
});

async function modules() {
  const { QueryClient: Base } = await import("@tanstack/react-query");
  class QueryClient extends Base {
    constructor() {
      super();
      clients.push(this);
    }
  }
  const cache = await import("./merchantsListCache");
  return { QueryClient, ...cache };
}

const LAT = 25.6121;
const LNG = 85.14321;
const FIVE_MIN = 5 * 60 * 1000;

function stores(n: number) {
  return Array.from({ length: n }, (_, i) => ({ id: `S${i + 1}`, name: `Store ${i + 1}` }));
}

test("reuses a fetched list that holds the whole eligible pool", async () => {
  const { QueryClient, prefetchMerchantsList, readCompleteCachedMerchantsList, merchantsQueryKey } =
    await modules();
  const qc = new QueryClient();
  nextList = stores(5);
  requests = 0;
  await prefetchMerchantsList(qc, LAT, LNG, false, "FOOD");
  assert.equal(requests, 1);

  const hit = readCompleteCachedMerchantsList(qc, LAT, LNG, false, "FOOD", 8, FIVE_MIN);
  assert.deepEqual(
    hit?.map((m) => m.id),
    ["S1", "S2", "S3", "S4", "S5"]
  );
  // A copy, so the caller's cache entry cannot alias the list's.
  assert.notEqual(hit, qc.getQueryData(merchantsQueryKey(LAT, LNG, false, "FOOD")));
  // Same ~110 m bucket counts as the same pin.
  assert.ok(readCompleteCachedMerchantsList(qc, LAT + 0.0002, LNG, false, "FOOD", 8, FIVE_MIN));
});

test("search and rail keys bucket coordinates exactly like the nearby list", async () => {
  const { merchantsGeoBucket } = await modules();
  const { geoQueryBucket } = await import("./geoQueryBucket");
  for (const [lat, lng] of [
    [LAT, LNG],
    [12.97165, 77.59463],
    [-33.8688, 151.2093],
  ] as const) {
    assert.equal(geoQueryBucket(lat, lng), merchantsGeoBucket(lat, lng));
  }
});

test("does not reuse a list longer than the smaller request's limit", async () => {
  const { QueryClient, prefetchMerchantsList, readCompleteCachedMerchantsList } = await modules();
  const qc = new QueryClient();
  nextList = stores(9);
  await prefetchMerchantsList(qc, LAT, LNG, false, "FOOD");
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, false, "FOOD", 8, FIVE_MIN), null);
  // The same list does answer a request that asks for 9.
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, false, "FOOD", 9, FIVE_MIN)?.length, 9);
});

test("does not reuse a different diet, store type or bucket", async () => {
  const { QueryClient, prefetchMerchantsList, readCompleteCachedMerchantsList } = await modules();
  const qc = new QueryClient();
  nextList = stores(3);
  await prefetchMerchantsList(qc, LAT, LNG, false, "FOOD");
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, false, "FOOD", 8, FIVE_MIN)?.length, 3);
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, true, "FOOD", 8, FIVE_MIN), null);
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, false, "GROCERY", 8, FIVE_MIN), null);
  assert.equal(readCompleteCachedMerchantsList(qc, LAT + 0.01, LNG, false, "FOOD", 8, FIVE_MIN), null);
});

test("does not reuse an old or invalidated list", async () => {
  const { QueryClient, prefetchMerchantsList, readCompleteCachedMerchantsList } = await modules();
  const qc = new QueryClient();
  nextList = stores(4);
  await prefetchMerchantsList(qc, LAT, LNG, false, "FOOD");
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, false, "FOOD", 8, FIVE_MIN)?.length, 4);
  const later = Date.now() + FIVE_MIN + 1_000;
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, false, "FOOD", 8, FIVE_MIN, later), null);

  await qc.invalidateQueries({ queryKey: ["merchants"], refetchType: "none" });
  assert.equal(readCompleteCachedMerchantsList(qc, LAT, LNG, false, "FOOD", 8, FIVE_MIN), null);
});

test("never treats a disk seed as a server answer, even after a realtime patch", async () => {
  const {
    QueryClient,
    readCompleteCachedMerchantsList,
    seedMerchantsListQueryIfCached,
    writeCachedMerchantsList,
  } = await modules();
  const qc = new QueryClient();
  const lat = 12.9716;
  const lng = 77.5946;
  await writeCachedMerchantsList(lat, lng, false, stores(2) as never, "FOOD");
  assert.equal(seedMerchantsListQueryIfCached(qc, lat, lng, false, "FOOD"), true);
  // Store-status realtime patches rewrite every ["merchants"] entry and bump its timestamp.
  qc.setQueriesData({ queryKey: ["merchants"] }, (old: unknown) =>
    Array.isArray(old) ? old.map((m) => ({ ...m })) : old
  );
  assert.equal(readCompleteCachedMerchantsList(qc, lat, lng, false, "FOOD", 8, FIVE_MIN), null);
});
