/**
 * Menu snapshot cache: keyed by catalog version, one version per store, bounded
 * memory, per-request copies, single-flight, kill switch. No database or Redis.
 */
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  __resetMenuSnapshotsForTests,
  getMenuSnapshotRows,
  invalidateMenuSnapshot,
  menuSnapshotStats,
} from "./menu-snapshot.cache.js";

type Row = { id: number; selling_price: string; canonical_pricing?: unknown };

const ENV_KEYS = [
  "MENU_SNAPSHOT_CACHE",
  "MENU_SNAPSHOT_TTL_MS",
  "MENU_SNAPSHOT_MAX_STORES",
  "MENU_SNAPSHOT_MAX_BYTES",
  "MENU_SNAPSHOT_REDIS",
  "REDIS_CACHE_ENABLED",
  "REDIS_URL",
];
const saved: Record<string, string | undefined> = {};

function loader(rows: Row[]) {
  let calls = 0;
  const fn = async () => {
    calls += 1;
    return rows.map((r) => ({ ...r }));
  };
  return { fn, calls: () => calls };
}

describe("menu snapshot cache", () => {
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    __resetMenuSnapshotsForTests();
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    __resetMenuSnapshotsForTests();
  });

  test("same version is served from memory; a new version reloads", async () => {
    const l = loader([{ id: 1, selling_price: "100.00" }]);
    await getMenuSnapshotRows(7, "1000", l.fn);
    await getMenuSnapshotRows(7, "1000", l.fn);
    assert.equal(l.calls(), 1);
    await getMenuSnapshotRows(7, "1001", l.fn);
    assert.equal(l.calls(), 2);
    assert.equal(menuSnapshotStats().stores, 1, "one snapshot per store");
  });

  test("callers get copies: pricing a returned row never changes the snapshot", async () => {
    const l = loader([{ id: 1, selling_price: "100.00" }]);
    const a = await getMenuSnapshotRows<Row>(7, "1", l.fn);
    a[0]!.selling_price = "118.00";
    a[0]!.canonical_pricing = { customer: 118 };
    const b = await getMenuSnapshotRows<Row>(7, "1", l.fn);
    assert.equal(b[0]!.selling_price, "100.00");
    assert.equal(b[0]!.canonical_pricing, undefined);
    assert.notEqual(a, b);
    assert.equal(l.calls(), 1);
  });

  test("concurrent misses for one store and version load once", async () => {
    let calls = 0;
    const slow = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return [{ id: 1, selling_price: "1.00" }];
    };
    await Promise.all(Array.from({ length: 50 }, () => getMenuSnapshotRows(9, "5", slow)));
    assert.equal(calls, 1);
  });

  test("a slower load of an older version does not replace a newer snapshot", async () => {
    let releaseOld!: () => void;
    const oldLoad = () =>
      new Promise<Row[]>((resolve) => {
        releaseOld = () => resolve([{ id: 1, selling_price: "old" }]);
      });
    const pOld = getMenuSnapshotRows<Row>(3, "100", oldLoad);
    await getMenuSnapshotRows<Row>(3, "200", async () => [{ id: 1, selling_price: "new" }]);
    releaseOld();
    await pOld;
    let reloaded = false;
    const rows = await getMenuSnapshotRows<Row>(3, "200", async () => {
      reloaded = true;
      return [];
    });
    assert.equal(reloaded, false);
    assert.equal(rows[0]!.selling_price, "new");
  });

  test("entries expire after MENU_SNAPSHOT_TTL_MS", async () => {
    process.env.MENU_SNAPSHOT_TTL_MS = "1000";
    const l = loader([{ id: 1, selling_price: "1.00" }]);
    await getMenuSnapshotRows(1, "1", l.fn);
    await new Promise((r) => setTimeout(r, 1100));
    await getMenuSnapshotRows(1, "1", l.fn);
    assert.equal(l.calls(), 2);
  });

  test("memory bound: least recently used stores are evicted by size and count", async () => {
    const big = Array.from({ length: 200 }, (_, i) => ({ id: i, selling_price: "x".repeat(100) }));
    const one = (await (async () => {
      __resetMenuSnapshotsForTests();
      await getMenuSnapshotRows(1, "1", async () => big);
      return menuSnapshotStats().bytes;
    })());
    __resetMenuSnapshotsForTests();
    process.env.MENU_SNAPSHOT_MAX_BYTES = String(one * 3 + 10);
    for (let s = 1; s <= 5; s++) await getMenuSnapshotRows(s, "1", async () => big);
    const st = menuSnapshotStats();
    assert.equal(st.stores, 3);
    assert.ok(st.bytes <= one * 3 + 10);
    assert.equal(st.evictions, 2);

    __resetMenuSnapshotsForTests();
    delete process.env.MENU_SNAPSHOT_MAX_BYTES;
    process.env.MENU_SNAPSHOT_MAX_STORES = "2";
    for (let s = 1; s <= 4; s++) await getMenuSnapshotRows(s, "1", async () => [{ id: s, selling_price: "1" }]);
    assert.equal(menuSnapshotStats().stores, 2);
  });

  test("invalidateMenuSnapshot drops the store; kill switch bypasses the cache", async () => {
    const l = loader([{ id: 1, selling_price: "1.00" }]);
    await getMenuSnapshotRows(4, "1", l.fn);
    invalidateMenuSnapshot(4);
    await getMenuSnapshotRows(4, "1", l.fn);
    assert.equal(l.calls(), 2);

    process.env.MENU_SNAPSHOT_CACHE = "off";
    await getMenuSnapshotRows(4, "1", l.fn);
    await getMenuSnapshotRows(4, "1", l.fn);
    assert.equal(l.calls(), 4);
    assert.equal(menuSnapshotStats().bypass, 2);
  });

  test("loader errors propagate and are not cached", async () => {
    let n = 0;
    const flaky = async () => {
      n += 1;
      if (n === 1) throw new Error("db down");
      return [{ id: 1, selling_price: "1.00" }];
    };
    await assert.rejects(() => getMenuSnapshotRows(8, "1", flaky), /db down/);
    const rows = await getMenuSnapshotRows(8, "1", flaky);
    assert.equal(rows.length, 1);
    assert.equal(n, 2);
  });
});
