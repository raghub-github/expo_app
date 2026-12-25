/**
 * Live-status patches that change nothing (realtime schedule heartbeats, repeated
 * GET /live-status answers) neither touch the store page's query nor rewrite the
 * persisted menu blob.
 */
import { mock, test } from "node:test";
import assert from "node:assert/strict";

type Detail = Record<string, unknown> & { menu: Array<{ id: string }> };

const persisted = new Map<string, Detail>();
const diskWrites: string[] = [];

mock.module("@/lib/merchantMenuCache", {
  namedExports: {
    MERCHANT_DETAIL_QUERY_KEY: (id: string) => ["merchant", id] as const,
    readSyncMerchantMenu: (id: string) => persisted.get(id),
    updateCachedMerchantMenu: async (id: string, detail: Detail) => {
      diskWrites.push(id);
      persisted.set(id, detail);
    },
  },
});

function detail(overrides: Record<string, unknown> = {}): Detail {
  return {
    id: "GMMC1",
    name: "Store",
    menu: [{ id: "i1" }],
    liveStatus: "OPEN",
    isOpen: true,
    nextOpenAt: null,
    nextCloseAt: "2026-12-25T16:30:00.000Z",
    rushActive: false,
    rushEndsAt: null,
    rushRemainingMinutes: null,
    ...overrides,
  };
}

async function setup() {
  const { QueryClient } = await import("@tanstack/react-query");
  const mod = await import("./patchMerchantLiveStatus");
  const queryClient = new QueryClient();
  persisted.clear();
  diskWrites.length = 0;
  return { queryClient, mod };
}

const sameSnapshot = { liveStatus: "OPEN" as const, nextOpenAt: null, nextCloseAt: "2026-12-25T16:30:00.000Z" };

test("an unchanged snapshot leaves the page query and the disk cache alone", async () => {
  const { queryClient, mod } = await setup();
  const d = detail();
  queryClient.setQueryData(["merchant", "GMMC1"], d);
  persisted.set("GMMC1", detail());
  const before = queryClient.getQueryState(["merchant", "GMMC1"])?.dataUpdatedAt;
  let notified = 0;
  const unsub = queryClient.getQueryCache().subscribe((e) => {
    if (e.type === "updated") notified += 1;
  });

  for (let i = 0; i < 10; i += 1) mod.patchMerchantDetailLiveStatus(queryClient, "GMMC1", sameSnapshot);

  unsub();
  assert.equal(notified, 0, "no query update");
  assert.equal(queryClient.getQueryData(["merchant", "GMMC1"]), d, "same object");
  assert.equal(queryClient.getQueryState(["merchant", "GMMC1"])?.dataUpdatedAt, before);
  assert.deepEqual(diskWrites, [], "no disk write");
  queryClient.clear();
});

test("a status flip or new closing time is applied to both, once", async () => {
  const { queryClient, mod } = await setup();
  queryClient.setQueryData(["merchant", "GMMC1"], detail());
  persisted.set("GMMC1", detail());

  const closed = { liveStatus: "CLOSED" as const, nextOpenAt: "2026-12-26T04:30:00.000Z", nextCloseAt: null };
  mod.patchMerchantDetailLiveStatus(queryClient, "GMMC1", closed);
  mod.patchMerchantDetailLiveStatus(queryClient, "GMMC1", closed);
  const page = queryClient.getQueryData<Detail>(["merchant", "GMMC1"]);
  assert.equal(page?.liveStatus, "CLOSED");
  assert.equal(page?.isOpen, false);
  assert.equal(page?.nextOpenAt, "2026-12-26T04:30:00.000Z");
  assert.deepEqual(diskWrites, ["GMMC1"], "one disk write for one change");

  const later = { liveStatus: "CLOSED" as const, nextOpenAt: "2026-12-26T05:00:00.000Z" };
  mod.patchMerchantDetailLiveStatus(queryClient, "GMMC1", later);
  assert.equal(queryClient.getQueryData<Detail>(["merchant", "GMMC1"])?.nextOpenAt, "2026-12-26T05:00:00.000Z");
  assert.deepEqual(diskWrites, ["GMMC1", "GMMC1"]);
  queryClient.clear();
});

test("a rush change is a change", async () => {
  const { queryClient, mod } = await setup();
  persisted.set("GMMC1", detail());
  mod.patchMerchantDetailLiveStatus(queryClient, "GMMC1", { ...sameSnapshot, rushActive: true, rushRemainingMinutes: 12 });
  assert.equal(persisted.get("GMMC1")?.rushActive, true);
  assert.deepEqual(diskWrites, ["GMMC1"]);
  queryClient.clear();
});

test("no cached detail and no persisted menu: nothing to patch", async () => {
  const { queryClient, mod } = await setup();
  mod.patchMerchantDetailLiveStatus(queryClient, "GMMC9", sameSnapshot);
  assert.equal(queryClient.getQueryData(["merchant", "GMMC9"]), undefined);
  assert.deepEqual(diskWrites, []);
  queryClient.clear();
});

test("liveStatusFieldsEqual treats missing optional fields as their defaults", async () => {
  const { mod } = await setup();
  const a = detail({ rushActive: undefined, rushEndsAt: undefined, nextOpenAt: undefined });
  const b = detail({ rushActive: false, rushEndsAt: null, nextOpenAt: null });
  assert.equal(mod.liveStatusFieldsEqual(a as never, b as never), true);
  assert.equal(mod.liveStatusFieldsEqual(a as never, detail({ isOpen: false }) as never), false);
});
