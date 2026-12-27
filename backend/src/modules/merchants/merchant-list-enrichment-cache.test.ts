/**
 * Store-list card enrichment cache (GET /v1/merchants): with the loaders and the
 * database client mocked, so each database call can be counted and failed on demand.
 */
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

type Row = Record<string, unknown>;
const db = { fail: false, calls: [] as string[] };
const BUFFERS: Record<number, number> = { 1: 7, 2: 0 };
const AVERAGES: Record<number, number> = { 1: 22 };
const PHOTOS: Record<number, string> = { 1: "https://cdn.example.test/dish-1.webp", 2: "https://cdn.example.test/logo.png" };

function fakeSql(strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> {
  const text = strings.join("?");
  const ids = (values[0] as number[]) ?? [];
  if (text.includes("merchant_store_settings")) db.calls.push("prep-buffers");
  else if (text.includes("AVG(m.preparation_time_minutes)")) db.calls.push("menu-prep-averages");
  else if (text.includes("DISTINCT ON (m.store_id)")) db.calls.push("menu-hero-photos");
  else throw new Error(`unexpected query: ${text.slice(0, 80)}`);
  if (db.fail) return Promise.reject(Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }));
  const last = db.calls[db.calls.length - 1];
  if (last === "prep-buffers") {
    return Promise.resolve(ids.filter((id) => id in BUFFERS).map((id) => ({ store_id: id, preparation_buffer_minutes: BUFFERS[id] })));
  }
  if (last === "menu-prep-averages") {
    return Promise.resolve(ids.filter((id) => id in AVERAGES).map((id) => ({ store_id: id, avg_prep: AVERAGES[id] })));
  }
  return Promise.resolve(ids.filter((id) => id in PHOTOS).map((id) => ({ store_id: id, item_image_url: PHOTOS[id] })));
}

mock.module("../../db/client.js", { namedExports: { getSql: () => fakeSql, getDb: () => ({}) } });
mock.module("./merchant-store-ratings.js", {
  namedExports: {
    getStoreRatingsForStores: async (ids: number[]) => {
      db.calls.push("ratings");
      if (db.fail) throw Object.assign(new Error("boom"), { code: "57014" });
      return new Map(ids.filter((id) => id === 1).map((id) => [id, { avgRating: 4.3, totalReviews: 12 }]));
    },
  },
});
mock.module("./merchant-store-order-stats.js", {
  namedExports: {
    getCompletedOrderCountsForStores: async (ids: number[]) => {
      db.calls.push("order-counts");
      if (db.fail) throw Object.assign(new Error("boom"), { code: "57014" });
      return new Map(ids.filter((id) => id !== 3).map((id) => [id, id * 10]));
    },
  },
});

const C = await import("./merchant-list-enrichment-cache.js");
const P = await import("./merchant-menu-prep.js");

const IDS = [1, 2, 3];

async function loadAll() {
  const e = C.storeListEnrichments;
  const [ratings, orderCounts, menuPrepAverages, prepBuffers, menuHeroPhotos] = await Promise.all([
    e.ratings.get(IDS),
    e.orderCounts.get(IDS),
    e.menuPrepAverages.get(IDS),
    e.prepBuffers.get(IDS),
    e.menuHeroPhotos.get(IDS),
  ]);
  const plain = <V>(m: Map<number, V>) => [...m.entries()].sort((a, b) => a[0] - b[0]);
  return {
    ratings: plain(ratings),
    orderCounts: plain(orderCounts),
    menuPrepAverages: plain(menuPrepAverages),
    prepBuffers: plain(prepBuffers),
    menuHeroPhotos: plain(menuHeroPhotos),
  };
}

const EXPECTED = {
  ratings: [[1, { avgRating: 4.3, totalReviews: 12 }]],
  orderCounts: [[1, 10], [2, 20]],
  menuPrepAverages: [[1, 22]],
  prepBuffers: [[1, 7], [2, 0]],
  menuHeroPhotos: [[1, "https://cdn.example.test/dish-1.webp"]], // the logo is never a hero photo
};

beforeEach(() => {
  delete process.env.STORE_LIST_ENRICHMENT_CACHE;
  C.clearStoreListEnrichmentCaches();
  db.fail = false;
  db.calls = [];
});
afterEach(() => {
  delete process.env.STORE_LIST_ENRICHMENT_CACHE;
});

test("first list call loads each value once for all stores; a repeat call makes no database call", async () => {
  assert.deepEqual(await loadAll(), EXPECTED);
  assert.deepEqual([...db.calls].sort(), ["menu-hero-photos", "menu-prep-averages", "order-counts", "prep-buffers", "ratings"]);
  db.calls = [];
  assert.deepEqual(await loadAll(), EXPECTED, "same values from the cache");
  assert.deepEqual(db.calls, [], "stores without a value (no rating, no photo) are not reloaded either");
});

test("a failed load is not cached: the next request loads again", async () => {
  db.fail = true;
  for (const c of Object.values(C.storeListEnrichments)) {
    await assert.rejects(c.get(IDS), "the route's settle wrapper sees the failure and shows nothing for this request");
  }
  db.fail = false;
  db.calls = [];
  assert.deepEqual(await loadAll(), EXPECTED);
  assert.equal(db.calls.length, 5, "every value loaded again after the failure");
});

test("kill switch STORE_LIST_ENRICHMENT_CACHE=off: every request goes to the database", async () => {
  process.env.STORE_LIST_ENRICHMENT_CACHE = "off";
  assert.deepEqual(await loadAll(), EXPECTED);
  assert.deepEqual(await loadAll(), EXPECTED);
  assert.equal(db.calls.length, 10);
});

test("the old prep functions keep their behaviour: empty on failure, never throw", async () => {
  db.fail = true;
  const warn = mock.method(console, "warn", () => undefined);
  try {
    assert.deepEqual([...(await P.getPreparationBufferMinutesForStores(IDS)).entries()], []);
    assert.deepEqual([...(await P.getAverageMenuPrepMinutesForStores(IDS)).entries()], []);
    assert.equal(warn.mock.callCount(), 2);
    await assert.rejects(P.loadPreparationBufferMinutesForStores(IDS), { code: "57014" });
    await assert.rejects(P.loadAverageMenuPrepMinutesForStores(IDS), { code: "57014" });
  } finally {
    warn.mock.restore();
  }
  db.fail = false;
  assert.deepEqual([...(await P.getPreparationBufferMinutesForStores(IDS)).entries()], [[1, 7], [2, 0]]);
});

test("stats report per-cache hits and loads (counters are cumulative)", async () => {
  const before = new Map(C.storeListEnrichmentStats().map((s) => [s.name, s]));
  await loadAll();
  await loadAll();
  const stats = C.storeListEnrichmentStats();
  assert.equal(stats.length, 5);
  for (const s of stats) {
    const b = before.get(s.name)!;
    assert.equal(s.loads - b.loads, 1, s.name);
    assert.equal(s.misses - b.misses, 3, s.name);
    assert.equal(s.hits - b.hits, 3, s.name);
    assert.equal(s.entries, 3, s.name);
  }
});
