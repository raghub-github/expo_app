/**
 * Item options are warmed for the rows a customer can tap (first rows, then rows
 * scrolling into view) through one bounded queue, instead of one request per
 * customizable item in the whole menu on every cold open.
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
// "web" keeps fastKv (customer scope) on its memory + AsyncStorage path.
mock.module("react-native", { namedExports: { Platform: { OS: "web" } } });

type Pending = { storeId: string; itemId: string; resolve: () => void };
const pending: Pending[] = [];
const requested: string[] = [];

mock.module("@/services/merchant.service", {
  namedExports: {
    merchantService: {
      getMenuItemFullConfig: (storeId: string, itemId: string) => {
        requested.push(itemId);
        return new Promise((resolve) => {
          pending.push({
            storeId,
            itemId,
            resolve: () =>
              resolve({ item: { id: itemId, name: itemId, price: 1 }, variants: [], customizations: [] }),
          });
        });
      },
    },
  },
});

const clients: Array<{ clear: () => void }> = [];
after(() => {
  for (const c of clients) c.clear();
});

async function modules() {
  const { QueryClient } = await import("@tanstack/react-query");
  const q = await import("./menu-item-config-query");
  const rows = await import("../features/merchant-detail/lib/menuConfigWarmRows");
  const qc = new QueryClient();
  clients.push(qc);
  return { qc, ...q, ...rows };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function drain() {
  for (let guard = 0; guard < 200 && pending.length > 0; guard++) {
    pending.shift()!.resolve();
    await tick();
    await tick();
  }
}

function item(id: string, withOptions = true) {
  return { id, name: id, price: 10, hasVariants: withOptions } as never;
}

test("first rows: only the first N items with options, in display order", async () => {
  const { firstMenuItemsWithOptions } = await modules();
  const rows = [
    { type: "hero", key: "hero" },
    {
      type: "past_orders",
      key: "past_orders",
      items: [{ menuItem: item("p1"), orderedAt: "x" }, { menuItem: item("plain", false), orderedAt: "x" }],
    },
    { type: "menu_item", key: "a", item: item("a"), sectionIndex: 0, itemIndex: 0, isLastInSection: false, showDivider: false },
    { type: "menu_masonry", key: "m", title: "t", sectionIndex: 1, items: [item("b"), item("c", false), item("d")] },
    { type: "oos_section", key: "oos_section", items: [item("oos")] },
    { type: "menu_item", key: "e", item: item("e"), sectionIndex: 2, itemIndex: 0, isLastInSection: true, showDivider: false },
  ] as never;
  assert.deepEqual(
    firstMenuItemsWithOptions(rows, 3).map((m: { id: string }) => m.id),
    ["p1", "a", "b"]
  );
  assert.deepEqual(
    firstMenuItemsWithOptions(rows, 99).map((m: { id: string }) => m.id),
    ["p1", "a", "b", "d", "e"]
  );
});

test("never more than 4 requests at once, skips items without options and warm items", async () => {
  const { qc, queueMenuItemFullConfigPrefetch, MENU_CONFIG_PREFETCH_CONCURRENCY } = await modules();
  requested.length = 0;
  const items = Array.from({ length: 10 }, (_, i) => item(`s1-${i}`));
  queueMenuItemFullConfigPrefetch(qc, "S1", [...items, item("plain", false)]);
  await tick();
  assert.equal(requested.length, MENU_CONFIG_PREFETCH_CONCURRENCY);
  await drain();
  assert.equal(requested.length, 10);
  assert.ok(!requested.includes("plain"));

  // Everything is warm now: queuing the same rows again costs nothing.
  queueMenuItemFullConfigPrefetch(qc, "S1", items);
  await tick();
  assert.equal(requested.length, 10);
});

test("rows on screen jump ahead of rows queued earlier", async () => {
  const { qc, queueMenuItemFullConfigPrefetch } = await modules();
  requested.length = 0;
  queueMenuItemFullConfigPrefetch(
    qc,
    "S2",
    Array.from({ length: 8 }, (_, i) => item(`first-${i}`))
  );
  await tick();
  assert.equal(requested.length, 4);
  queueMenuItemFullConfigPrefetch(qc, "S2", [item("visible-a"), item("first-6")], { front: true });
  pending.shift()!.resolve();
  await tick();
  await tick();
  assert.equal(requested[4], "visible-a");
  await drain();
  assert.deepEqual(requested.slice(5), ["first-6", "first-4", "first-5", "first-7"]);
});

test("waiting work is bounded: the oldest queued rows drop first", async () => {
  const { qc, queueMenuItemFullConfigPrefetch, MENU_CONFIG_PREFETCH_QUEUE_MAX } = await modules();
  requested.length = 0;
  queueMenuItemFullConfigPrefetch(
    qc,
    "S3",
    Array.from({ length: MENU_CONFIG_PREFETCH_QUEUE_MAX + 10 }, (_, i) => item(`r-${i}`))
  );
  await drain();
  assert.equal(requested.length, MENU_CONFIG_PREFETCH_QUEUE_MAX);
  assert.deepEqual(
    requested,
    Array.from({ length: MENU_CONFIG_PREFETCH_QUEUE_MAX }, (_, i) => `r-${i}`)
  );
});

test("item options are only handed back to the customer they were fetched for", async () => {
  const { qc, prefetchMenuItemFullConfig, getCachedMenuItemFullConfig, setCachedMenuItemFullConfig } =
    await modules();
  const scope = await import("./customerScope");
  scope.setActiveCustomerScopeId("cust-A");
  void prefetchMenuItemFullConfig(qc, "S4", "dish");
  await tick();
  await drain();
  assert.ok(getCachedMenuItemFullConfig("S4", "dish"));

  scope.setActiveCustomerScopeId("cust-B");
  assert.equal(getCachedMenuItemFullConfig("S4", "dish"), undefined);

  // A response for A that lands after the switch is not cached for B.
  setCachedMenuItemFullConfig("S4", "late", { item: { id: "late" } } as never, "cust-A");
  assert.equal(getCachedMenuItemFullConfig("S4", "late"), undefined);
  scope.setActiveCustomerScopeId(null);
});
