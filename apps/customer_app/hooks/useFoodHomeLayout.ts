import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { layoutHintsForCurrentPin } from "@/lib/layoutHintsForCurrentPin";
import {
  DEFAULT_GRID_FIRST_SUBSCRIPTION_ROW,
  DEFAULT_GRID_FIRST_UNDER_250,
  parseGridFirstSubscriptionRowBgColor,
  parseGridFirstSubscriptionRowEnabled,
  parseGridFirstUnder250Enabled,
  parseGridFirstUnder250ImageUrl,
  parseGridFirstUnder250MaxPrice,
  parseGridFirstUnder250Title,
  parseDiscoveryCtaConfig,
  type FoodHomeLayoutKey,
} from "@/lib/foodHomeLayout";
import {
  buildFoodHomeLayoutQueryKey,
  fetchFoodHomeLayoutWithCache,
  FOOD_HOME_LAYOUT_GC_MS,
  FOOD_HOME_LAYOUT_STALE_MS,
  getSyncFoodHomeLayoutFromQueryClient,
  hydrateFoodHomeLayoutForHints,
  readSyncFoodHomeLayout,
} from "@/lib/foodHomeLayoutCache";
import { prefetchGridFirstHeroMedia } from "@/lib/prefetchGridFirstHeroMedia";
import { prefetchMealsUnder250HeroMedia } from "@/lib/prefetchMealsUnder250HeroMedia";
import type { ReverseGeocodeResult } from "@/services/location.service";
import type { FoodHomeLayoutResult } from "@/services/foodHomeLayout.service";

export function useFoodHomeLayout(
  address: ReverseGeocodeResult | null | undefined,
  coords?: { latitude: number; longitude: number } | null
) {
  const queryClient = useQueryClient();
  // Round coords so GPS jitter doesn't spawn a new query (and a new network
  // call) on every location tick. ~4 dp ≈ 11 m, far finer than a home layout
  // needs. Memoise hints + queryKey so their references are STABLE across
  // renders — otherwise the useFocusEffect below is recreated every render and
  // re-fires in a tight loop (which is what hammered /v1/geo/food-home-layout).
  const lat = coords?.latitude != null ? Math.round(coords.latitude * 1e4) / 1e4 : null;
  const lng = coords?.longitude != null ? Math.round(coords.longitude * 1e4) / 1e4 : null;
  const roundedCoords = lat != null && lng != null ? { latitude: lat, longitude: lng } : null;
  const pincodeHint = address?.pincode ?? null;
  const stateHint = address?.state ?? null;

  const hints = useMemo(
    () => layoutHintsForCurrentPin(address, roundedCoords),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pincodeHint, stateHint, address?.fullAddress, address?.secondary, lat, lng]
  );
  const canQuery = !!(hints.pincode || hints.state || (hints.lat != null && hints.lng != null));
  const queryKey = useMemo(() => buildFoodHomeLayoutQueryKey(hints), [hints]);

  const syncCached = canQuery
    ? (getSyncFoodHomeLayoutFromQueryClient(queryClient, hints) ??
      readSyncFoodHomeLayout(hints))
    : undefined;
  const [bootLayout, setBootLayout] = useState<FoodHomeLayoutResult | undefined>(() => syncCached);

  useLayoutEffect(() => {
    if (!canQuery) {
      setBootLayout(undefined);
      return;
    }
    const memoryHit =
      getSyncFoodHomeLayoutFromQueryClient(queryClient, hints) ?? readSyncFoodHomeLayout(hints);
    if (memoryHit?.layoutKey) {
      setBootLayout(memoryHit);
      queryClient.setQueryData(queryKey, (prev) => prev ?? memoryHit);
      prefetchGridFirstHeroMedia(memoryHit.gridFirstHeroMedia);
      prefetchMealsUnder250HeroMedia(memoryHit);
      return;
    }
    // New place has no cached layout yet. Do not keep the previous location's layout.
    setBootLayout(undefined);
  }, [canQuery, hints, queryClient, queryKey]);

  useEffect(() => {
    if (!canQuery) return;
    void hydrateFoodHomeLayoutForHints(queryClient, hints);
  }, [canQuery, queryClient, hints]);

  const query = useQuery({
    queryKey,
    queryFn: () => fetchFoodHomeLayoutWithCache(hints),
    enabled: canQuery,
    staleTime: FOOD_HOME_LAYOUT_STALE_MS,
    gcTime: FOOD_HOME_LAYOUT_GC_MS,
    retry: 1,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    placeholderData: (previousData, previousQuery) => {
      const cached = readSyncFoodHomeLayout(hints);
      if (cached?.layoutKey) return cached;
      const prevKey = previousQuery?.queryKey;
      // Keep the current layout only while the same place is refining its pin.
      if (
        previousData &&
        Array.isArray(prevKey) &&
        prevKey[1] === hints.pincode &&
        prevKey[2] === hints.state &&
        (hints.pincode || hints.state)
      ) {
        return previousData;
      }
      return undefined;
    },
    // Only the cache for this place. Seeding the previous layout would stick for the stale window.
    initialData: syncCached,
  });

  const effectiveLayout = (query.data ?? bootLayout) as FoodHomeLayoutResult | undefined;
  const layoutReady = !canQuery || effectiveLayout != null || query.isError;
  /**
   * Never invent `classic` here — callers resolve cache/peek themselves.
   * Forcing DEFAULT classic while GPS/layout is still loading made grid_first
   * homes briefly run classic meals-under fetches.
   */
  const layoutKey: FoodHomeLayoutKey | null = effectiveLayout?.layoutKey ?? null;

  return {
    ...query,
    data: effectiveLayout,
    layoutKey,
    cachedLayoutKey: effectiveLayout?.layoutKey ?? null,
    layoutReady,
    canQuery,
    gridFirstHeroMedia: effectiveLayout?.gridFirstHeroMedia ?? [],
    gridFirstSubscriptionRowEnabled: parseGridFirstSubscriptionRowEnabled(
      effectiveLayout?.gridFirstSubscriptionRowEnabled
    ),
    gridFirstSubscriptionRowText:
      effectiveLayout?.gridFirstSubscriptionRowText ?? DEFAULT_GRID_FIRST_SUBSCRIPTION_ROW.text,
    gridFirstSubscriptionRowBgColor: parseGridFirstSubscriptionRowBgColor(
      effectiveLayout?.gridFirstSubscriptionRowBgColor
    ),
    gridFirstUnder250Enabled: parseGridFirstUnder250Enabled(
      effectiveLayout?.gridFirstUnder250Enabled
    ),
    gridFirstUnder250MaxPrice: parseGridFirstUnder250MaxPrice(
      effectiveLayout?.gridFirstUnder250MaxPrice
    ),
    gridFirstUnder250Title: parseGridFirstUnder250Title(
      effectiveLayout?.gridFirstUnder250Title,
      DEFAULT_GRID_FIRST_UNDER_250.title
    ),
    gridFirstUnder250FilterLabel: parseGridFirstUnder250Title(
      effectiveLayout?.gridFirstUnder250FilterLabel,
      DEFAULT_GRID_FIRST_UNDER_250.filterLabel
    ),
    gridFirstUnder250TabImageUrl: parseGridFirstUnder250ImageUrl(
      effectiveLayout?.gridFirstUnder250TabImageUrl
    ),
    gridFirstUnder250HeroImageUrl: parseGridFirstUnder250ImageUrl(
      effectiveLayout?.gridFirstUnder250HeroImageUrl
    ),
    classicUnder250Enabled: parseGridFirstUnder250Enabled(
      effectiveLayout?.classicUnder250Enabled ?? effectiveLayout?.gridFirstUnder250Enabled
    ),
    classicUnder250MaxPrice: parseGridFirstUnder250MaxPrice(
      effectiveLayout?.classicUnder250MaxPrice ?? effectiveLayout?.gridFirstUnder250MaxPrice
    ),
    classicUnder250Title: parseGridFirstUnder250Title(
      effectiveLayout?.classicUnder250Title ?? effectiveLayout?.gridFirstUnder250Title,
      DEFAULT_GRID_FIRST_UNDER_250.title
    ),
    classicUnder250FilterLabel: parseGridFirstUnder250Title(
      effectiveLayout?.classicUnder250FilterLabel ??
        effectiveLayout?.gridFirstUnder250FilterLabel,
      DEFAULT_GRID_FIRST_UNDER_250.filterLabel
    ),
    classicUnder250TabImageUrl: parseGridFirstUnder250ImageUrl(
      effectiveLayout?.classicUnder250TabImageUrl ??
        effectiveLayout?.gridFirstUnder250TabImageUrl
    ),
    classicUnder250HeroImageUrl: parseGridFirstUnder250ImageUrl(
      effectiveLayout?.classicUnder250HeroImageUrl ??
        effectiveLayout?.gridFirstUnder250HeroImageUrl
    ),
    discoveryDealsAtMaxPrice: parseDiscoveryCtaConfig(effectiveLayout).dealsAtMaxPrice,
    discoveryDealsAtImageUrl: parseDiscoveryCtaConfig(effectiveLayout).dealsAtImageUrl,
    discoveryDealsAtHeroImageUrl: parseDiscoveryCtaConfig(effectiveLayout).dealsAtHeroImageUrl,
    discoveryCrazyDealsImageUrl: parseDiscoveryCtaConfig(effectiveLayout).crazyDealsImageUrl,
    discoveryFreePackagingImageUrl: parseDiscoveryCtaConfig(effectiveLayout).freePackagingImageUrl,
    discoveryDealsAtLabel: parseDiscoveryCtaConfig(effectiveLayout).dealsAtLabel,
    discoveryCrazyDealsLabel: parseDiscoveryCtaConfig(effectiveLayout).crazyDealsLabel,
    discoveryFreePackagingLabel: parseDiscoveryCtaConfig(effectiveLayout).freePackagingLabel,
    discoveryCtaTiles: parseDiscoveryCtaConfig(effectiveLayout).tiles,
  };
}
