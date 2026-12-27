/**
 * Meals-under-price grouped query: one key for the screen and the Food-home prefetch, and a
 * placeholder that applies within one veg mode only.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { geoQueryBucket } from "./geoQueryBucket";
import {
  MEALS_UNDER_PRICE_GROUPED_ITEMS_PER_STORE,
  MEALS_UNDER_PRICE_GROUPED_MAX_STORES,
  mealsUnderPriceGroupedQueryKey,
  mealsUnderPricePlaceholder,
} from "./mealsUnderPriceGroupedQuery";

const stores = [{ storePublicId: "s1" }];

describe("mealsUnderPriceGroupedQueryKey", () => {
  it("keys the ~110 m cell, not the raw fix", () => {
    const a = mealsUnderPriceGroupedQueryKey(25.61211, 85.14311, 250, false);
    const b = mealsUnderPriceGroupedQueryKey(25.61249, 85.14349, 250, false);
    assert.deepEqual(a, b);
    assert.equal(a[2], geoQueryBucket(25.61211, 85.14311));
    assert.notDeepEqual(a, mealsUnderPriceGroupedQueryKey(25.62, 85.14311, 250, false));
  });

  it("separates price caps and veg modes", () => {
    const base = mealsUnderPriceGroupedQueryKey(25.6, 85.1, 250, false);
    assert.notDeepEqual(base, mealsUnderPriceGroupedQueryKey(25.6, 85.1, 150, false));
    assert.notDeepEqual(base, mealsUnderPriceGroupedQueryKey(25.6, 85.1, 250, true));
  });

  it("request shape is unchanged (8 items for up to 15 stores)", () => {
    assert.equal(MEALS_UNDER_PRICE_GROUPED_ITEMS_PER_STORE, 8);
    assert.equal(MEALS_UNDER_PRICE_GROUPED_MAX_STORES, 15);
  });
});

describe("mealsUnderPricePlaceholder", () => {
  it("keeps the previous list when only the cell or the price cap changed", () => {
    const prevKey = mealsUnderPriceGroupedQueryKey(25.6, 85.1, 250, false);
    assert.equal(mealsUnderPricePlaceholder(false, stores, { queryKey: prevKey }), stores);
    const prevVegKey = mealsUnderPriceGroupedQueryKey(25.6, 85.1, 150, true);
    assert.equal(mealsUnderPricePlaceholder(true, stores, { queryKey: prevVegKey }), stores);
  });

  it("drops the previous list across a veg-mode change", () => {
    const nonVeg = mealsUnderPriceGroupedQueryKey(25.6, 85.1, 250, false);
    assert.equal(mealsUnderPricePlaceholder(true, stores, { queryKey: nonVeg }), undefined);
    const veg = mealsUnderPriceGroupedQueryKey(25.6, 85.1, 250, true);
    assert.equal(mealsUnderPricePlaceholder(false, stores, { queryKey: veg }), undefined);
  });

  it("never borrows data from another key family or from nothing", () => {
    assert.equal(
      mealsUnderPricePlaceholder(false, stores, { queryKey: ["merchants", "25.600:85.100", false, "FOOD"] }),
      undefined
    );
    assert.equal(mealsUnderPricePlaceholder(false, stores, undefined), undefined);
    const prevKey = mealsUnderPriceGroupedQueryKey(25.6, 85.1, 250, false);
    assert.equal(mealsUnderPricePlaceholder(false, undefined, { queryKey: prevKey }), undefined);
  });
});
