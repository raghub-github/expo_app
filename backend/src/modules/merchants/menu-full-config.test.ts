/**
 * Item-options snapshot (menu-full-config.ts) without a database: the SQL client
 * is a fake that answers the version read and the config load and counts them.
 *
 * Pins: a burst for one store costs one version read and one store load
 * (single flight); the version memo window; a new version reloads; a slower
 * load of an older version never replaces a newer snapshot; callers get copies;
 * the kill switch and a missing version table (migration 0666 not applied)
 * load only the requested item from the database, every time.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

type Q = { text: string; values: unknown[] };

function source(pk: number, itemId: string, name = `Item ${pk}`) {
  return {
    item: {
      id: pk,
      item_id: itemId,
      item_name: name,
      short_name: null,
      item_description: null,
      item_image_url: null,
      food_type: "veg",
      base_price: 100,
      selling_price: 100,
      packaging_charges: 0,
      item_size_value: null,
      item_size_unit: null,
      size_preset: null,
      has_customizations: true,
      has_addons: true,
      has_variants: false,
    },
    visibleImageUrl: null,
    variants: [],
    customizations: [{ id: pk * 10, customization_id: null, customization_title: "Extras", customization_type: null, is_required: false, min_selection: 0, max_selection: 1, display_order: 0 }],
    addons: [{ id: pk * 100, customization_id: pk * 10, addon_name: "Cheese", addon_price: "20.00", display_order: 0, in_stock: true }],
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test("item options snapshot: single flight, version memo, reload on change, copies, kill switch, no migration", async (t) => {
  const calls = { version: 0, store: 0, item: 0 };
  let version: string | "missing" = "1000";
  let storeRows = [source(1, "it-1"), source(2, "it-2"), source(3, "33")];
  let storeDelayMs = 20;
  let nextStoreDelayMs: number | null = null;

  const isFragment = (v: unknown): v is Q => typeof v === "object" && v != null && "text" in v;
  const fake: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    const q: Q & { then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise<unknown> } = {
      text,
      values,
      then(res, rej) {
        return (async () => {
          if (text.includes("store_menu_config_versions")) {
            calls.version++;
            if (version === "missing") throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
            return [{ ms: version }];
          }
          if (text.includes("json_build_object")) {
            const filter = values.find((v) => isFragment(v) && v.text.includes("m.item_id")) as Q | undefined;
            if (filter) {
              calls.item++;
              const [itemId, pk] = filter.values as [string, number | undefined];
              return storeRows
                .filter((r) => r.item.item_id === itemId || (pk != null && r.item.id === pk))
                .map((r) => ({ cfg: JSON.stringify(r) }));
            }
            calls.store++;
            const wait = nextStoreDelayMs ?? storeDelayMs;
            nextStoreDelayMs = null;
            const snapshotRows = storeRows.map((r) => ({ cfg: structuredClone(r) }));
            await sleep(wait);
            return snapshotRows;
          }
          throw new Error(`unexpected query: ${text.slice(0, 80)}`);
        })().then(res, rej);
      },
    };
    return q;
  };
  fake.unsafe = (text: string) => ({ text, values: [] });
  t.mock.module("../../db/client.js", { namedExports: { getSql: () => fake } });
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
  delete process.env.MENU_FULL_CONFIG_CACHE;
  delete process.env.MENU_FULL_CONFIG_VERSION_MEMO_MS; // default 2 s

  const M = await import(`./menu-full-config.js?unit=${Math.random()}`);
  M.__resetMenuFullConfigForTests();
  // Only Date is mocked: the fake loads still take real time, the memo window moves with tick().
  t.mock.timers.enable({ apis: ["Date"], now: 1_766_300_000_000 });

  // Burst: 6 requests for 3 items of one store.
  const burst = await Promise.all(["it-1", "it-2", "33", "it-1", "2", "nope"].map((id) => M.getFullConfigSource(7, id)));
  assert.deepEqual(calls, { version: 1, store: 1, item: 0 }, "one version read and one store load for the whole burst");
  assert.deepEqual(burst.map((s: any) => s?.item.id ?? null), [1, 2, 3, 1, 2, null], "item_id first, then numeric id; unknown → null");
  assert.equal((await M.getFullConfigSource(7, "3"))?.item.item_id, "33", "numeric id when no item_id matches");

  // Copies: a caller changing its result never changes the next one.
  (burst[0] as any).item.item_name = "changed by caller";
  (burst[0] as any).addons.push({ id: 999 });
  const again = await M.getFullConfigSource(7, "it-1");
  assert.equal(again.item.item_name, "Item 1");
  assert.equal(again.addons.length, 1);
  assert.equal(calls.store, 1);

  // Inside the memo window the version is not re-read; after it, it is (and the same version reuses the snapshot).
  assert.equal(calls.version, 1);
  t.mock.timers.tick(1_999);
  await M.getFullConfigSource(7, "it-2");
  assert.equal(calls.version, 1, "inside the 2 s window");
  t.mock.timers.tick(1);
  await M.getFullConfigSource(7, "it-2");
  assert.deepEqual([calls.version, calls.store], [2, 1], "same version: snapshot reused");

  // A write moves the version: the next request after the window loads the new rows.
  storeRows = [source(1, "it-1", "Renamed"), source(2, "it-2")];
  version = "2000";
  assert.equal((await M.getFullConfigSource(7, "it-1")).item.item_name, "Item 1", "within the memo window: previous version");
  t.mock.timers.tick(2_000);
  assert.equal((await M.getFullConfigSource(7, "it-1")).item.item_name, "Renamed");
  assert.equal(await M.getFullConfigSource(7, "33"), null, "an item gone in the new version is gone");
  assert.equal(calls.store, 2);

  // An older version's slow load must not replace the newer snapshot.
  M.__resetMenuFullConfigForTests();
  calls.version = calls.store = calls.item = 0;
  version = "3000";
  storeRows = [source(1, "it-1", "v3000-old")];
  nextStoreDelayMs = 200;
  const slowOld = M.getFullConfigSource(8, "it-1");
  await sleep(5);
  M.invalidateMenuFullConfig(8);
  version = "4000";
  storeRows = [source(1, "it-1", "v4000-new")];
  // The version flight for 3000 already finished; a new version read starts.
  const fresh = await M.getFullConfigSource(8, "it-1");
  assert.equal(fresh.item.item_name, "v4000-new");
  assert.equal((await slowOld).item.item_name, "v3000-old", "the slow caller still gets its own answer");
  assert.equal((await M.getFullConfigSource(8, "it-1")).item.item_name, "v4000-new", "and the newer snapshot stays");
  assert.equal(M.menuFullConfigStats().stores, 1);

  // Kill switch: only the requested item, from the database, every time; no version read.
  process.env.MENU_FULL_CONFIG_CACHE = "off";
  calls.version = calls.store = calls.item = 0;
  assert.equal((await M.getFullConfigSource(8, "it-1")).item.item_name, "v4000-new");
  assert.equal((await M.getFullConfigSource(8, "1")).item.item_id, "it-1");
  assert.deepEqual(calls, { version: 0, store: 0, item: 2 });
  delete process.env.MENU_FULL_CONFIG_CACHE;

  // Migration 0666 missing: no version → per-item loads, and the table is not probed again for a minute.
  M.__resetMenuFullConfigForTests();
  calls.version = calls.store = calls.item = 0;
  version = "missing";
  assert.equal((await M.getFullConfigSource(9, "it-1")).item.item_name, "v4000-new");
  assert.equal((await M.getFullConfigSource(9, "it-1")).item.item_name, "v4000-new");
  assert.deepEqual(calls, { version: 1, store: 0, item: 2 });

  // Version memo 0: read on every request.
  M.__resetMenuFullConfigForTests();
  version = "5000";
  process.env.MENU_FULL_CONFIG_VERSION_MEMO_MS = "0";
  calls.version = calls.store = calls.item = 0;
  await M.getFullConfigSource(10, "it-1");
  await M.getFullConfigSource(10, "it-1");
  assert.deepEqual(calls, { version: 2, store: 1, item: 0 });

  // Memory bound: a snapshot over the byte budget is answered but not kept.
  M.__resetMenuFullConfigForTests();
  process.env.MENU_FULL_CONFIG_MAX_BYTES = "10";
  calls.version = calls.store = calls.item = 0;
  await M.getFullConfigSource(11, "it-1");
  await M.getFullConfigSource(11, "it-1");
  assert.equal(calls.store, 2);
  assert.equal(M.menuFullConfigStats().stores, 0);
  delete process.env.MENU_FULL_CONFIG_MAX_BYTES;
  delete process.env.MENU_FULL_CONFIG_VERSION_MEMO_MS;
});

test("pickFullConfigSource: item_id wins over a numeric id match", async () => {
  const M = await import(`./menu-full-config.js?pick=${Math.random()}`);
  const a = source(5, "9");
  const b = source(9, "x-9");
  assert.equal(M.pickFullConfigSource([b, a], "9"), a, "item_id '9' beats the row whose id is 9");
  assert.equal(M.pickFullConfigSource([b], "9"), b);
  assert.equal(M.pickFullConfigSource([b], "09x"), null);
});
