/**
 * getMenuPriceInputs: one load per store per memo window, shared by concurrent
 * callers; failures are not memoised; the per-customer flash filter never
 * changes the shared list. No database: the three loaders are mocked.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test("getMenuPriceInputs: single-flight, memoised for MENU_PRICE_INPUTS_MEMO_MS, errors not memoised", async (t) => {
  const calls = { commission: 0, offers: 0, flash: 0, used: 0 };
  let fail = false;
  let percent = 18;
  t.mock.module("../commission/commission.resolver.js", {
    namedExports: {
      resolveStoreCommission: async (_store: number, opts: { authoritative?: boolean }) => {
        calls.commission++;
        assert.equal(opts?.authoritative, true, "menu prices read the authoritative commission");
        await sleep(15);
        if (fail) throw new Error("db unavailable");
        return { percent, source: "test" };
      },
    },
  });
  t.mock.module("../pricing/loadMerchantOffersForPricing.js", {
    namedExports: { loadMerchantOffersForPricing: async () => (calls.offers++, []) },
  });
  t.mock.module("../billing/flashSaleRedemption.service.js", {
    namedExports: {
      loadActiveFoodFlashSalesForStore: async (_s: number, customerId: number | null) => {
        calls.flash++;
        assert.equal(customerId, null, "the shared list is loaded without a customer");
        return [{ id: 7, conditions: { flash_sale_items: [{ menu_item_id: "10", flash_price: 9 }] } }, { id: 8, conditions: {} }];
      },
      usedFoodFlashOfferIdsForCustomerStore: async (customerId: number) => (calls.used++, new Set(customerId === 41 ? [7] : [])),
    },
  });
  t.mock.module("../../db/client.js", {
    namedExports: {
      getSql: () => {
        throw new Error("no database in this test");
      },
    },
  });
  const M = await import(`./menu-price-inputs.js?memo=${Math.random()}`);
  t.mock.timers.enable({ apis: ["Date"], now: 1_766_300_000_000 });

  const burst = await Promise.all(Array.from({ length: 8 }, () => M.getMenuPriceInputs(5)));
  assert.equal(calls.commission, 1, "concurrent callers share one load");
  assert.ok(burst.every((b) => b === burst[0]));
  assert.equal(burst[0]!.commissionPercent, 18);
  assert.match(burst[0]!.fingerprint, /^[0-9a-f]{32}$/);

  await M.getMenuPriceInputs(6);
  assert.equal(calls.commission, 2, "memo is per store");

  percent = 20;
  t.mock.timers.tick(M.MENU_PRICE_INPUTS_MEMO_MS - 1);
  assert.equal((await M.getMenuPriceInputs(5)).commissionPercent, 18, "inside the window: memoised");
  t.mock.timers.tick(1);
  const fresh = await M.getMenuPriceInputs(5);
  assert.equal(fresh.commissionPercent, 20, "window passed: reloaded");
  assert.notEqual(fresh.fingerprint, burst[0]!.fingerprint);

  fail = true;
  t.mock.timers.tick(M.MENU_PRICE_INPUTS_MEMO_MS);
  await assert.rejects(M.getMenuPriceInputs(5), /db unavailable/);
  fail = false;
  const afterFailure = await M.getMenuPriceInputs(5);
  assert.equal(afterFailure.commissionPercent, 20, "a failure is not memoised");

  // Per-customer flash filtering works on a copy.
  const shared = afterFailure.flashShared;
  const forUsed = await M.flashOffersForCustomer(afterFailure, 5, 41);
  assert.deepEqual(forUsed.map((o: { id: number }) => o.id), [8]);
  assert.equal(shared.length, 2, "shared list untouched");
  assert.equal(await M.flashOffersForCustomer(afterFailure, 5, 42), shared, "nothing used: the shared list");
  const usedBefore = calls.used;
  assert.equal(await M.flashOffersForCustomer(afterFailure, 5, null), shared, "signed out: no lookup");
  assert.equal(calls.used, usedBefore);

  // Same fingerprint as stored: no database round trip (getSql would throw).
  assert.equal(await M.settleMenuPriceChangedAtMs(5, "abc", { fingerprint: "abc", changedAtMs: 123 }), 123);
  M.__resetMenuPriceInputsForTests();
});
