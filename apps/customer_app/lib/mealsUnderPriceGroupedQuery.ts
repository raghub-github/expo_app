import { geoQueryBucket } from "./geoQueryBucket";

/**
 * One query key for `GET /v1/food-home/items-under-price/grouped`, shared by the Meals-under-price
 * screen and the Food-home prefetch so both fill the same cache entry with the same request.
 *
 * The location is the ~110 m cell used by every other discovery key (`geoQueryBucket`); the
 * request itself still sends the exact coordinates.
 */
export const MEALS_UNDER_PRICE_GROUPED_MAX_STORES = 15;
export const MEALS_UNDER_PRICE_GROUPED_ITEMS_PER_STORE = 8;

const MEALS_UNDER_PRICE_GROUPED_ROOT = "meals-under-price-grouped";

export function mealsUnderPriceGroupedQueryKey(
  lat: number | null | undefined,
  lng: number | null | undefined,
  maxPrice: number,
  vegOnly: boolean
) {
  return [MEALS_UNDER_PRICE_GROUPED_ROOT, "food-only", geoQueryBucket(lat, lng), maxPrice, vegOnly] as const;
}

/** The veg flag of a key built by `mealsUnderPriceGroupedQueryKey` (always its last element). */
function vegOnlyOfMealsUnderPriceKey(key: readonly unknown[] | undefined): unknown {
  if (!key || key[0] !== MEALS_UNDER_PRICE_GROUPED_ROOT) return undefined;
  return key[key.length - 1];
}

/**
 * `placeholderData` for the grouped query: keep showing the previous list while a new cell or
 * price cap loads, but never across a veg-mode change (non-veg items must not show in veg mode).
 *
 * The screen used to read the veg flag at a fixed index (4); a later key change moved it to 5,
 * so the comparison was always unequal and the placeholder never applied.
 */
export function mealsUnderPricePlaceholder<T>(
  vegOnly: boolean,
  previousData: T | undefined,
  previousQuery: { queryKey: readonly unknown[] } | undefined
): T | undefined {
  if (previousData === undefined) return undefined;
  if (vegOnlyOfMealsUnderPriceKey(previousQuery?.queryKey) !== vegOnly) return undefined;
  return previousData;
}
