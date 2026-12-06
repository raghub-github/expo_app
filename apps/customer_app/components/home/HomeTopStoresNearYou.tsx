/**
 * Top Stores Near You — food only, in the listing ranking order.
 * The rail shows at most 10; View all opens the food home.
 */

import { useMemo } from "react";
import { View, ScrollView, StyleSheet, Pressable } from "react-native";
import Animated, { FadeInDown, FadeOutUp, LinearTransition } from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useLocationStore } from "@/store/locationStore";
import { useStoreStatusStore } from "@/store/storeStatusStore";
import { useDebouncedCoords } from "@/hooks/useDebouncedCoords";
import { useAddresses, useActiveLocation } from "@/hooks/useAddresses";
import { resolveMerchantListingCoords } from "@/lib/resolveMerchantListingCoords";
import { filterAndSortMerchants } from "@/lib/merchantListing";
import {
  fetchAndCacheMerchantsList,
  MERCHANTS_LIST_STALE_MS,
  merchantsQueryKey,
  readSyncMerchantsList,
} from "@/lib/merchantsListCache";
import type { MerchantSummary } from "@/services/merchant.service";
import { NATURAL_HORIZONTAL_SCROLL_PROPS } from "@/lib/naturalScrollProps";
import { AppText } from "@/components/AppText";
import { navigateToFoodHome } from "@/lib/navigateToFoodHome";
import {
  MerchantGridCard,
  MERCHANT_RAIL_CARD_W,
  MERCHANT_RAIL_GAP,
} from "@/components/home/MerchantGridCard";

const PAD = 16;
const RAIL_LIMIT = 10;
const PIN_GRAY = "#6B7280";

/** Same food verticals the food home lists. Missing type is kept — the FOOD query already scoped it. */
const FOOD_STORE_TYPES = new Set(["RESTAURANT", "CLOUD_KITCHEN", "BAKERY", "CAFE", "FOOD"]);

function isFoodStore(merchant: MerchantSummary): boolean {
  const storeType = merchant.storeType?.trim().toUpperCase() ?? "";
  if (!storeType) return true;
  return FOOD_STORE_TYPES.has(storeType);
}

export function useTopStoresNearYou() {
  const coords = useLocationStore((s) => s.coords);
  const locationSource = useLocationStore((s) => s.locationSource);
  const statusMap = useStoreStatusStore((s) => s.statusMap);
  const debouncedCoords = useDebouncedCoords(coords);
  const { data: addresses = [] } = useAddresses();
  const { data: activeLocation } = useActiveLocation();
  const listingCoords = locationSource === "selected" ? coords : debouncedCoords;
  const servicePin = useMemo(
    () =>
      resolveMerchantListingCoords({
        locationSource,
        listingCoords,
        addresses,
        activeLocation,
      }),
    [locationSource, listingCoords, addresses, activeLocation]
  );

  const lat = servicePin?.latitude;
  const lng = servicePin?.longitude;
  const canQuery = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng);
  const cached = canQuery ? readSyncMerchantsList(lat!, lng!, false, "FOOD") : undefined;

  const query = useQuery({
    queryKey: canQuery
      ? merchantsQueryKey(lat!, lng!, false, "FOOD")
      : (["merchants", "top-stores-pending"] as const),
    queryFn: () => fetchAndCacheMerchantsList(lat!, lng!, false, "FOOD"),
    enabled: canQuery,
    staleTime: MERCHANTS_LIST_STALE_MS,
    initialData: cached && cached.length > 0 ? cached : undefined,
    placeholderData: undefined,
  });

  const stores = useMemo(() => {
    const food = (query.data ?? []).filter(isFoodStore);
    // Default sort keeps the ranking-engine order and only lifts open stores ahead of closed ones.
    return filterAndSortMerchants(food, statusMap, { openNow: false, sortBy: "default" }).slice(
      0,
      RAIL_LIMIT
    );
  }, [query.data, statusMap]);

  return {
    stores,
    /** Location is known and the nearby food list has finished, with nothing in it. */
    noStores: canQuery && query.isFetched && (query.data ?? []).filter(isFoodStore).length === 0,
  };
}

export function HomeTopStoresNearYou() {
  const router = useRouter();
  const { stores } = useTopStoresNearYou();
  if (stores.length === 0) return null;

  return (
    <Animated.View
      style={styles.wrap}
      layout={LinearTransition.duration(340)}
      entering={FadeInDown.duration(340)}
      exiting={FadeOutUp.duration(340)}
    >
      <View style={styles.titleRow}>
        <Ionicons name="location" size={16} color={PIN_GRAY} />
        <AppText bold style={styles.title} numberOfLines={1}>
          Top Stores Near You
        </AppText>
        <Pressable
          hitSlop={8}
          onPress={() => navigateToFoodHome(router)}
          accessibilityRole="button"
          accessibilityLabel="View all stores"
        >
          <AppText bold style={styles.viewAll}>
            View all
          </AppText>
        </Pressable>
      </View>
      <ScrollView {...NATURAL_HORIZONTAL_SCROLL_PROPS} contentContainerStyle={styles.rail}>
        {stores.map((merchant) => (
          <View key={merchant.id} style={styles.cardSlot}>
            <MerchantGridCard
              merchant={merchant}
              width={MERCHANT_RAIL_CARD_W}
              eager
              onPress={() => router.push(`/home/merchant/${merchant.id}` as never)}
            />
          </View>
        ))}
      </ScrollView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginTop: 18,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: PAD,
  },
  title: {
    flex: 1,
    fontSize: 18,
    lineHeight: 24,
    color: "#111111",
    includeFontPadding: false,
  },
  viewAll: {
    fontSize: 13,
    lineHeight: 18,
    color: "#16A34A",
    includeFontPadding: false,
  },
  rail: {
    paddingHorizontal: PAD,
    paddingTop: 18,
    gap: MERCHANT_RAIL_GAP,
  },
  cardSlot: {
    width: MERCHANT_RAIL_CARD_W,
  },
});
