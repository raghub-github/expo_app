/**
 * Category browse – GatiMitra inner page.
 * Header with search, horizontal category chips, filter/offer pills,
 * Recommended For You grid, All Restaurants section.
 */

import { useState, useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { AppText } from "@/components/AppText";

import { View, TextInput, ScrollView, TouchableOpacity, StyleSheet, Dimensions, Image, Modal, Pressable, ActivityIndicator, useWindowDimensions, Platform, StatusBar as RNStatusBar, type ImageSourcePropType, type ImageStyle } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { merchantService, type MerchantSummary } from "@/services/merchant.service";
import { prefetchMerchantCardImages } from "@/lib/imageEngine";
import { prefetchMerchantBanners } from "@/lib/prefetchMerchantBanners";
import { type UserAppCategoryItem } from "@/services/userAppCategory.service";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import { useLocationStore } from "@/store/locationStore";
import { useDebouncedCoords } from "@/hooks/useDebouncedCoords";
import { navigateToMerchant } from "@/lib/navigateToMerchant";
import { navigateToMealsUnderPrice } from "@/lib/navigateToMealsUnderPrice";
import { useFoodHomeLayout } from "@/hooks/useFoodHomeLayout";
import { DEFAULT_GRID_FIRST_UNDER_250 } from "@/lib/foodHomeLayout";
import { FOOD_HOME_FALLBACK, safeRouterBack } from "@/lib/safeRouterBack";
import {
  markFoodHomeListScrollActive,
  markFoodHomeListScrollEnded,
  resetFoodHomeListScrollGuard,
} from "@/lib/foodHomeScrollGuard";
import {
  NATURAL_DECELERATION_RATE,
  NATURAL_HORIZONTAL_SCROLL_PROPS,
  SCROLL_FLING_VELOCITY_EPS,
} from "@/lib/naturalScrollProps";
import { LovedMerchantsGridSkeleton, RestaurantListSkeleton } from "@/components/ShimmerSkeleton";
import { EmptyRestaurantsNearby } from "@/components/EmptyRestaurantsNearby";
import { FlashList, type ListRenderItem } from "@shopify/flash-list";
import { GMRestaurantCardV2 } from "@/components/GMRestaurantCardV2";
import { LovedMerchantsHorizontal } from "@/components/home/LovedMerchantsHorizontal";
import { UserAppCategoryImage } from "@/components/category/UserAppCategoryImage";
import { BrandingFooter } from "@/components/BrandingFooter";
import { DiscoveryRestaurantCard } from "@/features/discovery-home/DiscoveryRestaurantCard";
import { DiscoveryColors } from "@/features/discovery-home/discoveryTheme";
import {
  fetchUserAppCategoriesWithCache,
  getUserAppCategoriesCachedAt,
  prefetchUserAppCategoryImagesAwait,
  readSyncUserAppCategories,
  USER_APP_CATEGORIES_QUERY_OPTIONS,
  userAppCategoriesQueryKey,
} from "@/lib/userAppCategoryCache";
import { GatiMitraColors } from "@/constants/gatimitra";
import { useStoreStatusStore } from "@/store/storeStatusStore";
import {
  filterAndSortMerchants,
  resolveMerchantLiveStatus,
  type DeliveryFilter,
  type MerchantListSort,
} from "@/lib/merchantListing";
import { useDietaryPreferenceStore } from "@/store/dietaryPreferenceStore";
import { filterPureVegMerchants, filterVegSafeCategories } from "@/lib/pureVegFilter";
import { appAssetSource } from "@/components/AppAssetImage";
import { CX } from "@/lib/appAssetKeys";
import { useScreenChromeStore } from "@/store/screenChromeStore";
import { resolveTopSafeInset, STATUS_BAR_TO_HEADER_GAP } from "@/constants/layout";
import { parseGroceryMenuCategorySlug } from "@/lib/groceryMenuCategorySlug";
import { anyTextIncludes, textIncludes } from "@/lib/safe-text";
import { displayImageUri } from "@/lib/imageSizing";
import { foodListCardPrefetchWidth } from "@/lib/imageEngine";

const { width, height: WINDOW_HEIGHT } = Dimensions.get("window");
/** Cuisines bottom sheet height (~72% screen): taller drawer, still leaves header/chips visible. */
const SHEET_MAX_HEIGHT = Math.round(WINDOW_HEIGHT * 0.72);
/** Stable identity so an empty list never re-triggers FlashList's data diff. */
const EMPTY_MERCHANTS: MerchantSummary[] = [];
/** Vertical for user_app_category rows (FOOD / GROCERY). */
const DEFAULT_SHEET_STORE_TYPE = "FOOD";
/** Max category icons on the top rail before "See all" (full list stays in the sheet). */
const RAIL_MAX_CATEGORY_ITEMS = 14;
/** First screen: try to fit this many rail chips without horizontal clip. */
const CATEGORY_BROWSE_RAIL_COLS = 5;
const PAD = 16;
const TEAL = "#14b8a6";
const TITLE_DARK = "#1A1A1A";
const TEXT_GRAY = "#6B7280";
const BORDER = "#E5E7EB";
const CARD_BG = "#FFFFFF";
const BG = GatiMitraColors.softBackground;
const SHADOW = { shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 3 };

type BrowseCategoryChip =
  | { kind: "all"; id: "all"; name: string; remoteUri?: string | null }
  | { kind: "item"; id: string; name: string; remoteUri: string | null };

/** De-dupe API rows (same id or same display name; keep lowest display_order). */
function dedupeUserAppCategories(rows: UserAppCategoryItem[]): UserAppCategoryItem[] {
  const byId = new Map<number, UserAppCategoryItem>();
  for (const r of rows) {
    if (!byId.has(r.id)) byId.set(r.id, r);
  }
  const byName = new Map<string, UserAppCategoryItem>();
  for (const r of byId.values()) {
    const key = r.name.trim().toLowerCase();
    const cur = byName.get(key);
    if (!cur || r.displayOrder < cur.displayOrder || (r.displayOrder === cur.displayOrder && r.id < cur.id)) {
      byName.set(key, r);
    }
  }
  return [...byName.values()].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.id - b.id
  );
}

/** Single source of truth with the `[slug]` route segment. */
function normalizeCategorySlugParam(raw: string | string[] | undefined): string {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (typeof s !== "string" || s.trim().length === 0) return "all";
  const t = s.trim();
  if (t.toLowerCase() === "all") return "all";
  return t;
}

function computeCategoryBrowseRailMetrics(windowWidth: number): {
  chipW: number;
  gap: number;
  icon: number;
  iconInner: number;
} {
  const usable = Math.max(0, windowWidth - PAD * 2 - 4);
  const n = CATEGORY_BROWSE_RAIL_COLS;
  let gap = 12;
  let chipW = (usable - (n - 1) * gap) / n;
  if (chipW < 64) {
    gap = 8;
    chipW = (usable - (n - 1) * gap) / n;
  }
  if (chipW < 58) {
    gap = 5;
    chipW = (usable - (n - 1) * gap) / n;
  }
  chipW = Math.floor(Math.max(56, Math.min(72, chipW)));
  const icon = Math.min(56, Math.max(48, Math.round(chipW * (56 / 72))));
  const iconInner = Math.max(44, Math.round(icon * (50 / 56)));
  return { chipW, gap, icon, iconInner };
}

type OfferPill = {
  id: string;
  label: string;
  icon?: "flash";
  tag?: string;
  mealsPromo?: boolean;
};

const BASE_OFFER_PILLS: OfferPill[] = [
  { id: "fast", label: "Near & Fast", icon: "flash" },
  { id: "flat50", label: "Flat 50% OFF" },
  { id: "hyderabadi", label: "Hyderabadi" },
];

type VegPageOverride = "use_global" | "force_on" | "force_off";
const DELIVERY_OPTIONS: { id: DeliveryFilter; label: string }[] = [
  { id: "any", label: "Any" },
  { id: "30", label: "Under 30 min" },
  { id: "45", label: "Under 45 min" },
  { id: "60", label: "Under 60 min" },
];
const CUISINE_OPTIONS = ["North Indian", "South Indian", "Chinese", "Fast Food", "Bakery", "Desserts"];

function defaultMerchantImage(): ImageSourcePropType | null {
  return appAssetSource(CX.common.defaultImage);
}

function CuisinesSheetTileImage({
  remoteUri,
  localSource,
  style,
  cacheKey,
}: {
  remoteUri: string | null;
  localSource: ImageSourcePropType | null;
  style: ImageStyle;
  cacheKey?: string;
}) {
  if (remoteUri?.trim()) {
    return (
      <UserAppCategoryImage
        imageUrl={remoteUri}
        style={style}
        cacheKey={cacheKey}
      />
    );
  }
  if (localSource) {
    return <Image source={localSource} style={style} resizeMode="contain" />;
  }
  const fallback = defaultMerchantImage();
  if (!fallback) return null;
  return <Image source={fallback} style={style} resizeMode="contain" />;
}

/** Same hero as home cards: displayImage / banner_url from GET /merchants (not legacy imageUrl). */
function merchantCardImageUri(m: MerchantSummary): string | undefined {
  return toAbsoluteImageUrl(m.displayImage ?? m.banner_url ?? null) ?? undefined;
}

const SHEET_COLUMNS = 4;
/** Same horizontal inset as sheet panel → equal gap from screen left/right. */
const SHEET_GRID_WIDTH = width - PAD * 2;
const SHEET_COL_GAP = 14;
const SHEET_ROW_GAP = 20;
/** Column width: 4 tiles + 3 gaps = full inner width (no skewed margins). */
const SHEET_TILE =
  (SHEET_GRID_WIDTH - SHEET_COL_GAP * (SHEET_COLUMNS - 1)) / SHEET_COLUMNS;
/** Photo slightly narrower than column for clear separation; no grey ring (transparent). */
const SHEET_IMG_SIZE = Math.round(SHEET_TILE - 6);

export default function CategoryBrowseScreen() {
  const { slug: slugParam, storeType: storeTypeParam } = useLocalSearchParams<{
    slug?: string | string[];
    storeType?: string | string[];
  }>();
  const sheetStoreType = useMemo(() => {
    const raw = Array.isArray(storeTypeParam) ? storeTypeParam[0] : storeTypeParam;
    const st = String(raw ?? DEFAULT_SHEET_STORE_TYPE).trim().toUpperCase();
    return st === "GROCERY" ? "GROCERY" : "FOOD";
  }, [storeTypeParam]);
  const router = useRouter();
  const queryClient = useQueryClient();
  const openMerchantPage = useCallback(
    (id: string, merchant?: MerchantSummary) => {
      navigateToMerchant(router, queryClient, id, merchant);
    },
    [queryClient, router]
  );
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const goFoodHome = useCallback(() => safeRouterBack(router, FOOD_HOME_FALLBACK), [router]);

  const activeCategory = useMemo(() => normalizeCategorySlugParam(slugParam), [slugParam]);
  const railMetrics = useMemo(
    () => computeCategoryBrowseRailMetrics(windowWidth),
    [windowWidth]
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [cuisinesSheetOpen, setCuisinesSheetOpen] = useState(false);
  const [filterSheetVisible, setFilterSheetVisible] = useState(false);
  const [deliveryFilter, setDeliveryFilter] = useState<DeliveryFilter>("any");
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>([]);
  const [filterHasOffers, setFilterHasOffers] = useState(false);
  const [openNow, setOpenNow] = useState(true);
  const [nearFast, setNearFast] = useState(false);
  const [sortBy, setSortBy] = useState<MerchantListSort>("default");
  const [vegPageOverride, setVegPageOverride] = useState<VegPageOverride>("use_global");
  const vegOnly = useDietaryPreferenceStore((s) => s.vegOnly);
  const hydrateDietaryPreferences = useDietaryPreferenceStore((s) => s.hydrate);
  const effectiveVegOnly =
    vegPageOverride === "force_on"
      ? true
      : vegPageOverride === "force_off"
        ? false
        : vegOnly;

  const setCategoryRoute = useCallback(
    (slug: string) => {
      try {
        router.setParams({ slug });
      } catch {
        router.replace({ pathname: "/home/category/[slug]", params: { slug } });
      }
    },
    [router]
  );

  const closeCuisinesSheet = useCallback(() => setCuisinesSheetOpen(false), []);

  const applyCuisineFromSheet = useCallback(
    (categoryId: string) => {
      setCuisinesSheetOpen(false);
      setCategoryRoute(categoryId);
    },
    [setCategoryRoute]
  );

  const coords = useLocationStore((s) => s.coords);
  const address = useLocationStore((s) => s.address);
  const debouncedCoords = useDebouncedCoords(coords, 400);
  const {
    layoutKey,
    cachedLayoutKey,
    gridFirstUnder250Enabled,
    gridFirstUnder250FilterLabel,
    gridFirstUnder250MaxPrice,
  } = useFoodHomeLayout(address, coords);
  const isDiscoveryDark = (layoutKey ?? cachedLayoutKey) === "discovery";
  const accent = isDiscoveryDark ? DiscoveryColors.teal : TEAL;
  const pageBg = isDiscoveryDark ? DiscoveryColors.bg : BG;
  const cardBg = isDiscoveryDark ? DiscoveryColors.card : CARD_BG;
  const textPrimary = isDiscoveryDark ? DiscoveryColors.text : TITLE_DARK;
  const textMuted = isDiscoveryDark ? DiscoveryColors.textMuted : TEXT_GRAY;
  const borderColor = isDiscoveryDark ? DiscoveryColors.border : BORDER;
  const searchBg = isDiscoveryDark ? DiscoveryColors.search : BG;

  useFocusEffect(
    useCallback(() => {
      const bg = isDiscoveryDark ? DiscoveryColors.bg : "#FFFFFF";
      useScreenChromeStore.setState({
        statusBarBackground: bg,
        statusBarStyle: isDiscoveryDark ? "light" : "dark",
        hideStatusBarSpacer: true,
      });
      if (Platform.OS === "android") {
        RNStatusBar.setHidden(false, "none");
      }
      return () => {
        useScreenChromeStore.getState().resetStatusBarBackground();
      };
    }, [isDiscoveryDark])
  );

  const offerPills = useMemo((): OfferPill[] => {
    if (sheetStoreType === "GROCERY") return [];
    const pills = [...BASE_OFFER_PILLS];
    if (!gridFirstUnder250Enabled) return pills;
    const label =
      gridFirstUnder250FilterLabel.trim() ||
      `Meals under ₹${gridFirstUnder250MaxPrice || DEFAULT_GRID_FIRST_UNDER_250.maxPrice}`;
    pills.splice(1, 0, {
      id: "meals",
      label,
      tag: "New",
      mealsPromo: true,
    });
    return pills;
  }, [
    sheetStoreType,
    gridFirstUnder250Enabled,
    gridFirstUnder250FilterLabel,
    gridFirstUnder250MaxPrice,
  ]);
  // API max is 50 — higher values 400 and empty the whole category list.
  const categoryListLimit = activeCategory !== "all" ? 50 : 20;
  const { data, isLoading } = useQuery({
    // The category is not sent to /v1/merchants (it is applied client-side below), so it is
    // not part of the key: switching category tabs reuses one list instead of refetching an
    // identical one. The limit is what actually changes the request ("all" asks for 20).
    queryKey: [
      "merchants",
      "category-browse",
      categoryListLimit,
      debouncedCoords?.latitude,
      debouncedCoords?.longitude,
      effectiveVegOnly,
      sheetStoreType,
    ],
    queryFn: () =>
      merchantService.getMerchants({
        limit: categoryListLimit,
        ...(debouncedCoords?.latitude != null && debouncedCoords?.longitude != null
          ? { lat: debouncedCoords.latitude, lng: debouncedCoords.longitude }
          : {}),
        vegOnly: effectiveVegOnly,
        storeType: sheetStoreType,
      }),
    enabled: debouncedCoords?.latitude != null && debouncedCoords?.longitude != null,
    staleTime: 60 * 1000,
    placeholderData: (previousData, previousQuery) => {
      const prevVeg = previousQuery?.queryKey?.[5];
      if (prevVeg !== effectiveVegOnly) return undefined;
      return previousData;
    },
  });

  useLayoutEffect(() => {
    const list = Array.isArray(data) ? data : [];
    if (list.length > 0) {
      prefetchMerchantCardImages(list);
      prefetchMerchantBanners(list);
    }
  }, [data]);

  useEffect(() => {
    void hydrateDietaryPreferences();
  }, [hydrateDietaryPreferences]);

  useEffect(() => () => resetFoodHomeListScrollGuard(), []);

  const { data: sheetCategoriesResponse, isSuccess: sheetCategoriesReady, isFetching: sheetCategoriesFetching } =
    useQuery({
      queryKey: userAppCategoriesQueryKey(sheetStoreType),
      queryFn: () => fetchUserAppCategoriesWithCache(sheetStoreType),
      ...USER_APP_CATEGORIES_QUERY_OPTIONS,
      initialData: () => readSyncUserAppCategories(sheetStoreType),
      initialDataUpdatedAt: () => getUserAppCategoriesCachedAt(sheetStoreType),
      placeholderData: (previousData) => previousData,
    });

  const apiSheetCategories = filterVegSafeCategories(
    sheetCategoriesResponse?.items ?? [],
    effectiveVegOnly
  );
  const sheetCategoryAllTab = sheetCategoriesResponse?.allTab ?? { label: "All", imageUrl: null };

  useEffect(() => {
    if (apiSheetCategories.length > 0 || sheetCategoryAllTab.imageUrl) {
      void prefetchUserAppCategoryImagesAwait(apiSheetCategories, sheetCategoryAllTab.imageUrl);
    }
  }, [apiSheetCategories, sheetCategoryAllTab.imageUrl]);

  const cuisinesSheetRows = useMemo(() => {
    if (!sheetCategoriesReady) return [];
    const deduped = dedupeUserAppCategories(apiSheetCategories ?? []);
    return deduped.map((r) => ({
      key: String(r.id),
      slug: String(r.id),
      label: r.name,
      remoteUri: r.imageUrl,
    }));
  }, [sheetCategoriesReady, apiSheetCategories]);

  /** Top rail: All always first; selected category (if any) second; then the rest. */
  const browseCategoryChips = useMemo((): BrowseCategoryChip[] => {
    const allChip: BrowseCategoryChip = {
      kind: "all",
      id: "all",
      name: sheetCategoryAllTab.label?.trim() || "All",
      remoteUri: sheetCategoryAllTab.imageUrl,
    };
    if (!sheetCategoriesReady) return [allChip];
    const deduped = dedupeUserAppCategories(apiSheetCategories ?? []);

    const rowToChip = (r: UserAppCategoryItem): BrowseCategoryChip => ({
      kind: "item",
      id: String(r.id),
      name: r.name,
      remoteUri: r.imageUrl,
    });

    const limited = deduped.slice(0, RAIL_MAX_CATEGORY_ITEMS);
    const limitedChips = limited.map(rowToChip);

    if (activeCategory === "all") return [allChip, ...limitedChips];

    const menuCatName = parseGroceryMenuCategorySlug(activeCategory);
    if (menuCatName && sheetStoreType === "GROCERY") {
      const selectedChip: BrowseCategoryChip = {
        kind: "item",
        id: activeCategory,
        name: menuCatName,
        remoteUri: null,
      };
      return [allChip, selectedChip, ...limitedChips];
    }

    const selRow = deduped.find((r) => String(r.id) === activeCategory);
    if (!selRow) return [allChip, ...limitedChips];

    const selectedChip = rowToChip(selRow);
    const othersChips = deduped
      .filter((r) => String(r.id) !== activeCategory)
      .slice(0, RAIL_MAX_CATEGORY_ITEMS)
      .map(rowToChip);

    return [allChip, selectedChip, ...othersChips];
  }, [sheetCategoriesReady, apiSheetCategories, activeCategory, sheetCategoryAllTab.label, sheetCategoryAllTab.imageUrl, sheetStoreType]);

  const merchants = filterPureVegMerchants(Array.isArray(data) ? data : [], effectiveVegOnly);
  const searchQ = searchQuery.trim().toLowerCase();
  const filteredMerchants = useMemo(() => {
    if (!searchQ) return merchants;
    return merchants.filter((m) => {
      if (textIncludes(m.name, searchQ)) return true;
      if (anyTextIncludes(m.cuisines, searchQ)) return true;
      return false;
    });
  }, [merchants, searchQ]);

  const seedStatusesFromApi = useStoreStatusStore((s) => s.seedStatusesFromApi);
  const statusMap = useStoreStatusStore((s) => s.statusMap);

  useEffect(() => {
    seedStatusesFromApi(
      merchants.map((m) => {
        const liveStatus = resolveMerchantLiveStatus(m, {});
        return { storeId: m.id, isOpen: liveStatus === "OPEN", liveStatus };
      })
    );
  }, [merchants, seedStatusesFromApi]);

  const selectedCategoryLabel = useMemo(() => {
    if (activeCategory === "all") return null;
    const menuCat = parseGroceryMenuCategorySlug(activeCategory);
    if (menuCat && sheetStoreType === "GROCERY") return menuCat;
    const deduped = dedupeUserAppCategories(apiSheetCategories ?? []);
    return deduped.find((r) => String(r.id) === activeCategory)?.name?.trim() ?? null;
  }, [activeCategory, apiSheetCategories, sheetStoreType]);

  /** Match kitchens that sell this dish / have this menu section — not only cuisine tags. */
  const { data: categoryDishSearch } = useQuery({
    queryKey: [
      "category-dish-stores",
      selectedCategoryLabel,
      debouncedCoords?.latitude,
      debouncedCoords?.longitude,
      effectiveVegOnly,
      sheetStoreType,
    ],
    queryFn: () =>
      merchantService.listStoresByDishCategory({
        q: selectedCategoryLabel!,
        limit: 50,
        maxDistanceKm: 15,
        storeType: sheetStoreType,
        ...(debouncedCoords?.latitude != null && debouncedCoords?.longitude != null
          ? { lat: debouncedCoords.latitude, lng: debouncedCoords.longitude }
          : {}),
        vegOnly: effectiveVegOnly,
      }),
    enabled:
      Boolean(selectedCategoryLabel) &&
      debouncedCoords?.latitude != null &&
      debouncedCoords?.longitude != null,
    staleTime: 60 * 1000,
  });

  const categoryScopedMerchants = useMemo(() => {
    if (activeCategory === "all" || !selectedCategoryLabel) return filteredMerchants;

    const nearbyById = new Map(filteredMerchants.map((m) => [m.id, m]));
    const fromApi = categoryDishSearch?.stores ?? [];

    // Primary: stores that sell this dish OR have a matching menu section.
    if (fromApi.length > 0) {
      return fromApi
        .filter((s) => {
          const st = (s.storeType ?? "").trim().toUpperCase();
          if (!st) return true;
          if (sheetStoreType === "GROCERY") return st === "GROCERY";
          return st !== "GROCERY";
        })
        .map((s) => {
          const existing = nearbyById.get(s.id);
          if (existing) {
            return {
              ...existing,
              distanceKm: existing.distanceKm ?? s.distanceKm ?? undefined,
              storeType: existing.storeType ?? s.storeType ?? undefined,
            };
          }
          return {
            id: s.id,
            name: s.name || s.id,
            displayImage: s.bannerUrl ?? null,
            banner_url: s.bannerUrl ?? null,
            galleryImages: undefined,
            cuisines: s.cuisines ?? undefined,
            distanceKm: s.distanceKm ?? undefined,
            isOpen: true,
            storeType: s.storeType ?? sheetStoreType,
          } as MerchantSummary;
        });
    }

    // Fallback while API empty: soft cuisine / name match on nearby list.
    const needle = selectedCategoryLabel.toLowerCase();
    return filteredMerchants.filter((m) => {
      if (anyTextIncludes(m.cuisines, needle)) return true;
      if (textIncludes(m.name, needle)) return true;
      return false;
    });
  }, [
    filteredMerchants,
    activeCategory,
    selectedCategoryLabel,
    categoryDishSearch?.stores,
    sheetStoreType,
  ]);

  const displayMerchants = useMemo(
    () =>
      filterAndSortMerchants(categoryScopedMerchants, statusMap, {
        openNow,
        sortBy,
        filterHasOffers,
        deliveryFilter,
        selectedCuisines,
        nearFast,
        hideClosed: false,
      }),
    [
      categoryScopedMerchants,
      statusMap,
      openNow,
      sortBy,
      deliveryFilter,
      selectedCuisines,
      filterHasOffers,
      nearFast,
    ]
  );

  useLayoutEffect(() => {
    if (displayMerchants.length > 0) {
      prefetchMerchantCardImages(displayMerchants);
    }
  }, [displayMerchants]);

  const isCategoryFocus = activeCategory !== "all";
  const recommended = displayMerchants.slice(0, 6);
  const allRestaurants = displayMerchants;

  const toggleCuisine = useCallback((c: string) => {
    setSelectedCuisines((prev) =>
      prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]
    );
  }, []);

  const hasActiveFilters =
    deliveryFilter !== "any" || selectedCuisines.length > 0 || filterHasOffers || nearFast;

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (deliveryFilter !== "any") n += 1;
    n += selectedCuisines.length;
    if (filterHasOffers) n += 1;
    if (nearFast) n += 1;
    return n;
  }, [deliveryFilter, selectedCuisines, filterHasOffers, nearFast]);

  const clearFilters = useCallback(() => {
    setDeliveryFilter("any");
    setSelectedCuisines([]);
    setFilterHasOffers(false);
    setNearFast(false);
    setSortBy("default");
  }, []);

  const applyFilters = useCallback(() => setFilterSheetVisible(false), []);

  const openFullSearch = useCallback(() => {
    const q = searchQuery.trim();
    if (q) router.push({ pathname: "/search", params: { q, storeType: "FOOD" } });
    else router.push({ pathname: "/search", params: { storeType: "FOOD" } });
  }, [router, searchQuery]);

  // ── Virtualised restaurant list ────────────────────────────────────────────
  const listData = useMemo(
    () => (isLoading ? EMPTY_MERCHANTS : allRestaurants),
    [isLoading, allRestaurants]
  );

  const merchantKeyExtractor = useCallback((m: MerchantSummary) => m.id, []);

  const renderMerchant = useCallback<ListRenderItem<MerchantSummary>>(
    ({ item }) => {
      if (isDiscoveryDark) {
        return <DiscoveryRestaurantCard merchant={item} />;
      }
      if (isCategoryFocus) {
        return (
          <View style={styles.fullBleedList}>
            <GMRestaurantCardV2 merchant={item} />
          </View>
        );
      }
      const featuredHero = merchantCardImageUri(item);
      const fallback = defaultMerchantImage();
      return (
        <TouchableOpacity
          style={styles.featuredCard}
          onPress={() => openMerchantPage(item.id, item)}
          activeOpacity={0.9}
        >
          <View style={styles.featuredImageWrap}>
            {featuredHero ? (
              <Image source={{ uri: displayImageUri(featuredHero, foodListCardPrefetchWidth()) }} style={styles.featuredImage} resizeMode="cover" />
            ) : fallback ? (
              <Image source={fallback} style={styles.featuredImage} resizeMode="cover" />
            ) : null}
            <View style={styles.featuredOfferTag}>
              <AppText style={styles.featuredOfferText}>Flat 50% OFF</AppText>
            </View>
            <View style={styles.featuredOverlay}>
              <AppText style={styles.featuredTitle} numberOfLines={1}>
                {item.name}
              </AppText>
              <AppText style={styles.featuredPrice}>
                ₹{(item as MerchantSummary & { costForTwo?: number }).costForTwo ?? 299} for two
              </AppText>
            </View>
          </View>
        </TouchableOpacity>
      );
    },
    [isCategoryFocus, openMerchantPage, isDiscoveryDark]
  );

  const listExtraData = `${isCategoryFocus}:${isDiscoveryDark}:${openNow}:${nearFast}:${sortBy}:${deliveryFilter}:${selectedCuisines.join(",")}:${filterHasOffers}:${effectiveVegOnly}`;
  const darkChip = isDiscoveryDark
    ? { backgroundColor: DiscoveryColors.pill, borderColor: DiscoveryColors.border }
    : null;
  const darkChipText = isDiscoveryDark ? { color: DiscoveryColors.text } : null;
  const darkSheetLabel = isDiscoveryDark ? { color: DiscoveryColors.textMuted } : null;
  const darkSheetRow = isDiscoveryDark
    ? { backgroundColor: DiscoveryColors.pill, borderColor: DiscoveryColors.border }
    : null;

  return (
    <View style={[styles.container, { backgroundColor: pageBg }]}>
      <StatusBar style={isDiscoveryDark ? "light" : "dark"} hidden={false} />
      <Modal
        visible={cuisinesSheetOpen}
        animationType="slide"
        transparent
        presentationStyle="overFullScreen"
        statusBarTranslucent
        onRequestClose={closeCuisinesSheet}
      >
        <View style={styles.modalRoot}>
          <Pressable style={styles.modalBackdrop} onPress={closeCuisinesSheet} accessibilityRole="button" />
          <View style={styles.sheetShell} pointerEvents="box-none">
            <View style={styles.sheetFloatingCloseWrap} pointerEvents="box-none">
              <TouchableOpacity
                onPress={closeCuisinesSheet}
                style={styles.sheetFloatingClose}
                hitSlop={14}
                accessibilityLabel="Close"
                activeOpacity={0.85}
              >
                <Ionicons name="close" size={22} color="#fff" />
              </TouchableOpacity>
            </View>
            <View
              style={[
                styles.sheetPanel,
                isDiscoveryDark && {
                  backgroundColor: DiscoveryColors.card,
                  shadowOpacity: 0,
                  elevation: 0,
                },
                { paddingBottom: Math.max(insets.bottom, 12), height: SHEET_MAX_HEIGHT },
              ]}
            >
            <View style={styles.sheetHeaderRow}>
              <AppText style={[styles.sheetTitle, isDiscoveryDark && { color: DiscoveryColors.text }]}>
                Cuisines & Dishes
              </AppText>
            </View>
            <ScrollView
              style={styles.sheetScroll}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[
                styles.sheetGrid,
                cuisinesSheetRows.length === 0 ? styles.sheetGridEmpty : null,
              ]}
              nestedScrollEnabled
            >
              {sheetCategoriesFetching && cuisinesSheetRows.length === 0 ? (
                <View style={styles.sheetStateBlock}>
                  <ActivityIndicator size="large" color={accent} />
                </View>
              ) : cuisinesSheetRows.length === 0 ? (
                <View style={styles.sheetStateBlock}>
                  <AppText style={[styles.sheetEmptyText, isDiscoveryDark && { color: DiscoveryColors.text }]}>
                    No cuisines to show yet.
                  </AppText>
                  <AppText style={[styles.sheetEmptyHint, isDiscoveryDark && { color: DiscoveryColors.textMuted }]}>
                    Add rows in user_app_category (FOOD, active).
                  </AppText>
                </View>
              ) : (
                cuisinesSheetRows.map((item) => {
                  const sheetTileActive =
                    activeCategory !== "all" && item.slug === activeCategory;
                  const sheetRing = sheetTileActive ? 2 : 0;
                  const sheetImgSz = Math.max(36, SHEET_IMG_SIZE - sheetRing * 2);
                  return (
                  <TouchableOpacity
                    key={item.key}
                    style={styles.sheetTile}
                    onPress={() => applyCuisineFromSheet(item.slug)}
                    activeOpacity={0.88}
                  >
                    <View
                      style={[
                        styles.sheetTileImageWrap,
                        {
                          borderWidth: sheetRing,
                          borderColor: sheetTileActive ? accent : "transparent",
                          backgroundColor: sheetTileActive
                            ? "rgba(45, 212, 191, 0.12)"
                            : "transparent",
                        },
                      ]}
                    >
                      <CuisinesSheetTileImage
                        remoteUri={item.remoteUri}
                        localSource={null}
                        cacheKey={`category-${item.key}`}
                        style={{
                          width: sheetImgSz,
                          height: sheetImgSz,
                          borderRadius: sheetImgSz / 2,
                        }}
                      />
                    </View>
                    <AppText
                      style={[
                        styles.sheetTileLabel,
                        { color: isDiscoveryDark ? DiscoveryColors.textMuted : TEXT_GRAY },
                        sheetTileActive ? { color: accent, fontWeight: "700" } : null,
                      ]}
                      numberOfLines={2}
                    >
                      {item.label}
                    </AppText>
                  </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
            </View>
          </View>
        </View>
      </Modal>
      {/* Header: back, search (no cart on food) */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: isDiscoveryDark ? DiscoveryColors.bg : CARD_BG,
            borderBottomColor: borderColor,
            borderBottomWidth: StyleSheet.hairlineWidth,
            paddingTop: resolveTopSafeInset(insets.top) + STATUS_BAR_TO_HEADER_GAP,
            shadowOpacity: 0,
            elevation: 0,
          },
        ]}
      >
        <TouchableOpacity onPress={goFoodHome} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={24} color={textPrimary} />
        </TouchableOpacity>
        <View style={[styles.searchWrap, { backgroundColor: searchBg, borderColor }]}>
          <Ionicons name="search" size={20} color={textMuted} />
          <TextInput
            style={[styles.searchInput, { color: textPrimary }]}
            placeholder="Restaurant name or a dish..."
            placeholderTextColor={textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
            returnKeyType="search"
            onSubmitEditing={openFullSearch}
            blurOnSubmit
          />
          <TouchableOpacity
            style={styles.micBtn}
            hitSlop={8}
            onPress={() => router.push({ pathname: "/search", params: { voice: "1", storeType: "FOOD" } })}
            accessibilityLabel="Voice search"
          >
            <Ionicons name="mic-outline" size={22} color={accent} />
          </TouchableOpacity>
        </View>
      </View>

      {/**
       * Virtualised. This screen previously rendered every merchant in the
       * response (`limit: 50`) inside a plain ScrollView via `.map()`, so all 50
       * `GMRestaurantCardV2`s stayed mounted at once — each running an infinite
       * Ken Burns loop, an auto-rotating banner carousel and two ticker
       * `setInterval`s. That was ~50 concurrent GPU animations and ~150 live
       * timers on a single screen, none of it gated on visibility.
       */}
      <FlashList
        data={listData}
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { backgroundColor: pageBg }]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        delaysContentTouches={false}
        nestedScrollEnabled
        decelerationRate={NATURAL_DECELERATION_RATE}
        overScrollMode="never"
        drawDistance={480}
        onScrollBeginDrag={markFoodHomeListScrollActive}
        onMomentumScrollBegin={markFoodHomeListScrollActive}
        onScrollEndDrag={(e) => {
          const vy = e.nativeEvent.velocity?.y ?? 0;
          if (Math.abs(vy) < SCROLL_FLING_VELOCITY_EPS) {
            markFoodHomeListScrollEnded();
          }
        }}
        onMomentumScrollEnd={markFoodHomeListScrollEnded}
        ListHeaderComponent={
          <>
        {/* Category chips – horizontal */}
        <ScrollView
          {...NATURAL_HORIZONTAL_SCROLL_PROPS}
          contentContainerStyle={[
            styles.categoryChipsWrap,
            { gap: railMetrics.gap, paddingRight: PAD + railMetrics.gap },
          ]}
          style={styles.categoryChipsScroll}
        >
          {browseCategoryChips.map((c) => {
            const chipKey = c.kind === "all" ? "all" : c.id;
            const allActive = c.kind === "all" && activeCategory === "all";
            const itemActive = c.kind === "item" && activeCategory === c.id;
            const ringW = allActive || itemActive ? 2 : 0;
            const imgSide = Math.max(40, railMetrics.icon - ringW * 2);
            const ringColor =
              allActive || itemActive ? accent : "transparent";

            return (
            <TouchableOpacity
              key={chipKey}
              onPress={() => {
                if (c.kind === "all") {
                  setCategoryRoute("all");
                  setCuisinesSheetOpen(true);
                  return;
                }
                setCuisinesSheetOpen(false);
                setCategoryRoute(c.id);
              }}
              style={[styles.categoryChip, { width: railMetrics.chipW }]}
              activeOpacity={0.8}
            >
              {c.kind === "all" ? (
                <View
                  style={{
                    width: railMetrics.icon,
                    height: railMetrics.icon,
                    marginBottom: 6,
                    borderRadius: railMetrics.icon / 2,
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                    borderWidth: ringW,
                    borderColor: ringColor,
                    backgroundColor: allActive ? "rgba(20, 184, 166, 0.06)" : "transparent",
                  }}
                >
                  {c.remoteUri?.trim() ? (
                    <UserAppCategoryImage
                      imageUrl={c.remoteUri}
                      cacheKey="browse-category-all"
                      style={{ width: imgSide, height: imgSide }}
                    />
                  ) : (
                    <Ionicons
                      name="storefront"
                      size={Math.round(26 * (imgSide / 56))}
                      color={allActive ? accent : textPrimary}
                    />
                  )}
                </View>
              ) : (
                <View
                  collapsable={Platform.OS === "android" ? false : undefined}
                  style={{
                    width: railMetrics.icon,
                    height: railMetrics.icon,
                    marginBottom: 6,
                    borderRadius: railMetrics.icon / 2,
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                    borderWidth: ringW,
                    borderColor: ringColor,
                    backgroundColor: itemActive ? "rgba(20, 184, 166, 0.06)" : "transparent",
                  }}
                >
                  <CuisinesSheetTileImage
                    remoteUri={c.remoteUri}
                    localSource={null}
                    cacheKey={c.kind === "item" ? `category-${c.id}` : undefined}
                    style={{
                      width: imgSide,
                      height: imgSide,
                      borderRadius: imgSide / 2,
                      backgroundColor: "transparent",
                    }}
                  />
                </View>
              )}
              <AppText
                style={[
                  styles.categoryChipText,
                  { color: textMuted, width: railMetrics.chipW },
                  allActive || itemActive ? { color: accent, fontWeight: "700" } : null,
                ]}
                numberOfLines={2}
              >
                {c.name}
              </AppText>
            </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Filter / offer pills */}
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          delaysContentTouches={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.pillsWrap}
        >
          {effectiveVegOnly ? (
            <View style={styles.vegModePill}>
              <Ionicons name="leaf" size={14} color={accent} />
              <AppText style={[styles.vegModePillText, { color: accent }]}>Pure Veg</AppText>
            </View>
          ) : null}
          <TouchableOpacity
            style={[styles.vegOverridePill, { backgroundColor: cardBg, borderColor }]}
            activeOpacity={0.85}
            onPress={() =>
              setVegPageOverride((prev) =>
                prev === "use_global"
                  ? "force_on"
                  : prev === "force_on"
                    ? "force_off"
                    : "use_global"
              )
            }
          >
            <Ionicons name="options-outline" size={14} color={textMuted} />
            <AppText style={[styles.vegOverridePillText, { color: textMuted }]}>
              {vegPageOverride === "use_global"
                ? `Diet: Global (${vegOnly ? "Pure Veg" : "All"})`
                : vegPageOverride === "force_on"
                  ? "Diet: Force Pure Veg"
                  : "Diet: Show All (Temp)"}
            </AppText>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.filterBtn,
              { backgroundColor: cardBg, borderColor },
              hasActiveFilters && styles.filterBtnActive,
            ]}
            activeOpacity={0.8}
            onPress={() => setFilterSheetVisible(true)}
          >
            <Ionicons name="options-outline" size={18} color={hasActiveFilters ? "#fff" : textPrimary} />
            <AppText style={[styles.filterBtnText, { color: textPrimary }, hasActiveFilters && styles.filterBtnTextActive]}>
              {activeFilterCount > 0 ? `Filters · ${activeFilterCount}` : "Filters"}
            </AppText>
            <Ionicons name="chevron-down" size={14} color={hasActiveFilters ? "#fff" : textMuted} />
          </TouchableOpacity>
          {offerPills.map((p) => {
            const pillOn =
              (p.id === "fast" && nearFast) ||
              (p.id === "flat50" && filterHasOffers) ||
              (p.id === "hyderabadi" &&
                selectedCuisines.some((c) => c.toLowerCase() === "hyderabadi"));
            return (
            <TouchableOpacity
              key={p.id}
              style={[
                styles.pill,
                { backgroundColor: cardBg, borderColor },
                p.mealsPromo && styles.pillMeals,
                pillOn && {
                  backgroundColor: isDiscoveryDark ? "rgba(45,212,191,0.12)" : "rgba(20,184,166,0.12)",
                  borderColor: accent,
                },
              ]}
              activeOpacity={0.8}
              onPress={() => {
                if (p.id === "meals") {
                  navigateToMealsUnderPrice(router, queryClient);
                  return;
                }
                if (p.id === "fast") {
                  setNearFast((v) => {
                    const next = !v;
                    setSortBy(next ? "distance" : "default");
                    return next;
                  });
                  return;
                }
                if (p.id === "flat50") {
                  setFilterHasOffers((v) => !v);
                  return;
                }
                if (p.id === "hyderabadi") {
                  toggleCuisine("Hyderabadi");
                }
              }}
            >
              {p.tag ? (
                <View style={styles.pillMealsTag}>
                  <AppText style={styles.pillMealsTagText}>{p.tag}</AppText>
                </View>
              ) : null}
              {p.icon === "flash" ? (
                <Ionicons name="flash" size={14} color={pillOn ? accent : "#16A34A"} />
              ) : null}
              <AppText
                style={[
                  styles.pillText,
                  { color: textPrimary },
                  p.mealsPromo && styles.pillTextMeals,
                ]}
                numberOfLines={1}
              >
                {p.label}
              </AppText>
            </TouchableOpacity>
            );
          })}
        </ScrollView>

        {isCategoryFocus ? (
          <>
            <AppText style={[styles.sectionHeading, { color: textMuted }]}>ALL RESTAURANTS</AppText>
            {selectedCategoryLabel ? (
              <AppText style={[styles.sectionSub, styles.sectionSubAccent, { color: accent }]}>
                {selectedCategoryLabel}
              </AppText>
            ) : null}
          </>
        ) : (
          <>
            <AppText style={styles.sectionHeading}>RECOMMENDED FOR YOU</AppText>
            {isLoading ? (
              <View style={styles.skeletonListWrap}>
                <LovedMerchantsGridSkeleton count={4} dark={isDiscoveryDark} />
              </View>
            ) : (
              <LovedMerchantsHorizontal
                merchants={recommended}
                onPressMerchant={openMerchantPage}
              />
            )}

            <AppText style={styles.sectionHeading}>ALL RESTAURANTS</AppText>
            <AppText style={styles.sectionSub}>Featured</AppText>
          </>
        )}
          </>
        }
        renderItem={renderMerchant}
        keyExtractor={merchantKeyExtractor}
        extraData={listExtraData}
        ListEmptyComponent={
          isLoading ? (
            <View style={styles.skeletonListWrap}>
              <RestaurantListSkeleton
                count={isCategoryFocus ? 5 : 4}
                dark={isDiscoveryDark}
                layout={isDiscoveryDark ? "row" : "poster"}
              />
            </View>
          ) : (
            <EmptyRestaurantsNearby
              ctaLabel="Back to home"
              onPress={goFoodHome}
              dark={isDiscoveryDark}
            />
          )
        }
        ListFooterComponent={<BrandingFooter />}
      />

      <Modal
        visible={filterSheetVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setFilterSheetVisible(false)}
        statusBarTranslucent
      >
        <Pressable style={styles.filterOverlay} onPress={() => setFilterSheetVisible(false)}>
          <Pressable style={styles.filterSheetStack} onPress={() => {}}>
            <View
              style={[
                styles.filterSheetCard,
                isDiscoveryDark && { backgroundColor: DiscoveryColors.card, elevation: 0 },
                { maxHeight: windowHeight * 0.9 },
              ]}
            >
              <LinearGradient
                colors={
                  isDiscoveryDark
                    ? [DiscoveryColors.card, DiscoveryColors.card]
                    : [GatiMitraColors.mintSoft, "#FFFFFF"]
                }
                locations={[0, 0.35]}
                style={StyleSheet.absoluteFillObject}
                pointerEvents="none"
              />
              <View style={styles.filterSheetHandleWrap}>
                <View
                  style={[
                    styles.filterSheetHandle,
                    isDiscoveryDark && { backgroundColor: "rgba(45, 212, 191, 0.45)" },
                  ]}
                />
              </View>
              <View style={styles.filterSheetHeader}>
                <View style={styles.filterSheetTitleBlock}>
                  <AppText style={[styles.filterSheetTitle, isDiscoveryDark && { color: DiscoveryColors.text }]}>
                    Filters
                  </AppText>
                  <AppText style={[styles.filterSheetSubtitle, isDiscoveryDark && { color: DiscoveryColors.textMuted }]}>
                    {activeFilterCount > 0
                      ? `${activeFilterCount} active — tap Apply to update the list`
                      : "Refine delivery time, cuisine, and offers"}
                  </AppText>
                </View>
                <TouchableOpacity
                  onPress={clearFilters}
                  hitSlop={12}
                  disabled={!hasActiveFilters}
                  accessibilityRole="button"
                  accessibilityLabel="Clear all filters"
                  accessibilityState={{ disabled: !hasActiveFilters }}
                >
                  <AppText style={[styles.filterSheetClear, !hasActiveFilters && styles.filterSheetClearDisabled]}>
                    Clear all
                  </AppText>
                </TouchableOpacity>
              </View>
              <ScrollView
                style={{ maxHeight: Math.min(440, windowHeight * 0.5) }}
                contentContainerStyle={styles.filterSheetScrollContent}
                showsVerticalScrollIndicator
                keyboardShouldPersistTaps="handled"
                bounces={false}
              >
                <AppText style={[styles.filterSectionLabel, darkSheetLabel]}>Delivery time</AppText>
                <View style={styles.filterChipsRow}>
                  {DELIVERY_OPTIONS.map((opt) => (
                    <TouchableOpacity
                      key={opt.id}
                      style={[
                        styles.filterSheetChip,
                        darkChip,
                        deliveryFilter === opt.id && styles.filterSheetChipActive,
                      ]}
                      onPress={() => setDeliveryFilter(opt.id)}
                      activeOpacity={0.85}
                    >
                      <AppText
                        style={[
                          styles.filterSheetChipText,
                          darkChipText,
                          deliveryFilter === opt.id && styles.filterSheetChipTextActive,
                        ]}
                      >
                        {opt.label}
                      </AppText>
                    </TouchableOpacity>
                  ))}
                </View>
                <AppText style={[styles.filterSectionLabel, darkSheetLabel]}>Cuisine</AppText>
                <View style={styles.filterChipsRow}>
                  {CUISINE_OPTIONS.map((c) => (
                    <TouchableOpacity
                      key={c}
                      style={[
                        styles.filterSheetChip,
                        darkChip,
                        selectedCuisines.includes(c) && styles.filterSheetChipActive,
                      ]}
                      onPress={() => toggleCuisine(c)}
                      activeOpacity={0.85}
                    >
                      <AppText
                        style={[
                          styles.filterSheetChipText,
                          darkChipText,
                          selectedCuisines.includes(c) && styles.filterSheetChipTextActive,
                        ]}
                      >
                        {c}
                      </AppText>
                    </TouchableOpacity>
                  ))}
                </View>
                <AppText style={[styles.filterSectionLabel, darkSheetLabel]}>Other</AppText>
                <TouchableOpacity
                  style={[
                    styles.filterSheetRow,
                    darkSheetRow,
                    openNow && styles.filterSheetRowActive,
                  ]}
                  onPress={() => setOpenNow((v) => !v)}
                  activeOpacity={0.88}
                >
                  <View
                    style={[
                      styles.filterSheetRowIconWrap,
                      openNow && styles.filterSheetRowIconWrapActive,
                    ]}
                  >
                    <Ionicons
                      name="storefront-outline"
                      size={20}
                      color={openNow ? "#fff" : GatiMitraColors.primaryMint}
                    />
                  </View>
                  <AppText
                    style={[
                      styles.filterSheetRowText,
                      darkChipText,
                      openNow && styles.filterSheetRowTextOnMint,
                    ]}
                  >
                    Open Now — open first, closed below
                  </AppText>
                  {openNow ? (
                    <Ionicons name="checkmark-circle" size={22} color="#fff" style={styles.filterSheetRowTrailing} />
                  ) : null}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.filterSheetRow,
                    darkSheetRow,
                    filterHasOffers && styles.filterSheetRowActive,
                  ]}
                  onPress={() => setFilterHasOffers((v) => !v)}
                  activeOpacity={0.88}
                >
                  <View
                    style={[
                      styles.filterSheetRowIconWrap,
                      filterHasOffers && styles.filterSheetRowIconWrapActive,
                    ]}
                  >
                    <Ionicons
                      name="pricetag-outline"
                      size={20}
                      color={filterHasOffers ? "#fff" : GatiMitraColors.primaryMint}
                    />
                  </View>
                  <AppText
                    style={[
                      styles.filterSheetRowText,
                      darkChipText,
                      filterHasOffers && styles.filterSheetRowTextOnMint,
                    ]}
                  >
                    Has offers
                  </AppText>
                  {filterHasOffers ? (
                    <Ionicons name="checkmark-circle" size={22} color="#fff" style={styles.filterSheetRowTrailing} />
                  ) : null}
                </TouchableOpacity>
              </ScrollView>
              <View style={[styles.filterSheetFooter, { paddingBottom: Math.max(insets.bottom, 14) }]}>
                <TouchableOpacity style={styles.filterApplyBtnOuter} onPress={applyFilters} activeOpacity={0.92}>
                  <LinearGradient
                    colors={GatiMitraColors.checkoutGradient}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.filterApplyBtnGradient}
                  >
                    <AppText style={styles.filterApplyBtnText}>Apply</AppText>
                  </LinearGradient>
                </TouchableOpacity>
              </View>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  /** Pinned to bottom; height cap matches SHEET_MAX_HEIGHT so it reads as a drawer, not full bleed. */
  sheetShell: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    maxHeight: SHEET_MAX_HEIGHT,
    zIndex: 2,
  },
  sheetFloatingCloseWrap: {
    position: "absolute",
    top: -26,
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 10,
  },
  sheetFloatingClose: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#4b5563",
    alignItems: "center",
    justifyContent: "center",
    ...SHADOW,
    elevation: 6,
  },
  sheetPanel: {
    backgroundColor: CARD_BG,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 20,
    paddingHorizontal: PAD,
    ...SHADOW,
  },
  sheetScroll: {
    flex: 1,
  },
  sheetHeaderRow: {
    marginBottom: 16,
    paddingTop: 4,
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: TITLE_DARK,
  },
  sheetGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: SHEET_COL_GAP,
    rowGap: SHEET_ROW_GAP,
    width: SHEET_GRID_WIDTH,
    alignSelf: "center",
    paddingBottom: 24,
  },
  sheetGridEmpty: {
    flexGrow: 1,
    minHeight: 200,
    justifyContent: "center",
    alignItems: "center",
  },
  sheetStateBlock: {
    width: SHEET_GRID_WIDTH,
    paddingVertical: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetEmptyText: {
    fontSize: 16,
    fontWeight: "700",
    color: TITLE_DARK,
    textAlign: "center",
  },
  sheetEmptyHint: {
    fontSize: 13,
    color: TEXT_GRAY,
    textAlign: "center",
    marginTop: 8,
    paddingHorizontal: 12,
  },
  sheetTile: {
    width: SHEET_TILE,
    alignItems: "center",
  },
  /** Transparent — no grey circle; optional soft clip only. */
  sheetTileImageWrap: {
    width: SHEET_IMG_SIZE,
    height: SHEET_IMG_SIZE,
    borderRadius: SHEET_IMG_SIZE / 2,
    overflow: "hidden",
    backgroundColor: "transparent",
    marginBottom: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetTileLabel: {
    fontSize: 10,
    fontWeight: "600",
    color: TEXT_GRAY,
    textAlign: "center",
    lineHeight: 13,
    width: SHEET_TILE,
    paddingHorizontal: 2,
  },
  sheetTileLabelActive: {
    color: TEAL,
    fontWeight: "700",
  },
  seeAllChipCircle: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ECFEFF",
    borderWidth: 1,
    borderColor: "rgba(20, 184, 166, 0.35)",
    borderRadius: 28,
  },
  container: { flex: 1, backgroundColor: BG },
  header: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CARD_BG,
    paddingHorizontal: PAD,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    gap: 10,
  },
  backBtn: { padding: 6 },
  searchWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: BG,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: BORDER,
  },
  searchInput: {
    flex: 1,
    marginLeft: 10,
    fontSize: 15,
    color: TITLE_DARK,
    paddingVertical: 0,
  },
  micBtn: { padding: 4 },
  cartBtn: { padding: 6, position: "relative" },
  cartBadge: {
    position: "absolute",
    top: 2,
    right: 2,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#dc2626",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  cartBadgeText: { color: "#fff", fontSize: 10, fontWeight: "700" },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: 40 },
  categoryChipsScroll: { marginBottom: 8 },
  categoryChipsWrap: {
    paddingHorizontal: PAD,
    paddingVertical: 12,
    gap: 16,
  },
  categoryChip: {
    alignItems: "center",
    justifyContent: "flex-start",
  },
  categoryChipImage: {
    width: 56,
    height: 56,
    marginBottom: 6,
    backgroundColor: "transparent",
  },
  categoryChipText: {
    fontSize: 12,
    fontWeight: "600",
    color: TEXT_GRAY,
    textAlign: "center",
    lineHeight: 15,
    minHeight: 30,
    textDecorationLine: "none",
    ...(Platform.OS === "android" ? { includeFontPadding: false } : {}),
  },
  categoryChipTextActive: {
    color: TEAL,
    fontWeight: "700",
    textDecorationLine: "none",
  },
  pillsWrap: {
    paddingHorizontal: PAD,
    paddingBottom: 8,
    marginBottom: 12,
    gap: 10,
  },
  filterBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
  },
  filterBtnActive: {
    backgroundColor: GatiMitraColors.primaryMint,
    borderColor: GatiMitraColors.primaryMint,
  },
  filterBtnText: { fontSize: 14, fontWeight: "600", color: TITLE_DARK },
  filterBtnTextActive: { color: "#fff" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
  },
  pillMeals: {
    backgroundColor: "#DCFCE7",
    borderColor: "#86EFAC",
  },
  pillMealsTag: {
    backgroundColor: GatiMitraColors.primaryMint,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  pillMealsTagText: { fontSize: 10, fontWeight: "700", color: "#fff" },
  pillText: { fontSize: 13, fontWeight: "600", color: TITLE_DARK },
  pillTextMeals: { color: "#15803D" },
  vegModePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "rgba(20, 184, 166, 0.35)",
  },
  vegModePillText: {
    fontSize: 13,
    fontWeight: "700",
    color: TEAL,
  },
  vegOverridePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
  },
  vegOverridePillText: {
    fontSize: 12,
    fontWeight: "600",
    color: TEXT_GRAY,
  },
  sectionHeading: {
    fontSize: 14,
    fontWeight: "800",
    color: TEXT_GRAY,
    letterSpacing: 0.5,
    marginHorizontal: PAD,
    marginTop: 20,
    /** Match Swiggy title → row gap. */
    marginBottom: 14,
  },
  sectionSub: {
    fontSize: 13,
    color: TEXT_GRAY,
    marginHorizontal: PAD,
    marginBottom: 12,
  },
  sectionSubAccent: {
    color: GatiMitraColors.primaryMint,
    fontWeight: "700",
  },
  fullBleedList: {
    paddingBottom: 8,
  },
  dishGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: PAD,
    gap: 10,
    overflow: "visible",
  },
  gridPlaceholder: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: PAD,
    gap: 12,
  },
  skeletonListWrap: { marginBottom: 16 },
  emptyWrap: {
    paddingVertical: 32,
    alignItems: "center",
    marginHorizontal: PAD,
  },
  emptyText: { fontSize: 15, color: TEXT_GRAY, marginTop: 8 },
  featuredCard: {
    marginHorizontal: PAD,
    marginBottom: 16,
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
  },
  featuredImageWrap: {
    height: 160,
    position: "relative",
    backgroundColor: "#eee",
  },
  featuredImage: { width: "100%", height: "100%" },
  featuredOfferTag: {
    position: "absolute",
    top: 12,
    left: 12,
    backgroundColor: "#3b82f6",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  featuredOfferText: { fontSize: 12, fontWeight: "700", color: "#fff" },
  featuredOverlay: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    padding: 12,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  featuredTitle: { fontSize: 16, fontWeight: "700", color: "#fff" },
  featuredPrice: { fontSize: 13, color: "rgba(255,255,255,0.9)", marginTop: 2 },
  filterOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
    justifyContent: "flex-end",
  },
  filterSheetStack: {
    width: "100%",
    paddingHorizontal: 0,
    paddingBottom: 0,
  },
  filterSheetCard: {
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: "hidden",
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: -4 },
        shadowOpacity: 0.12,
        shadowRadius: 18,
      },
      android: { elevation: 16 },
    }),
  },
  filterSheetHandleWrap: {
    paddingTop: 10,
    paddingBottom: 6,
    alignItems: "center",
  },
  filterSheetHandle: {
    width: 44,
    height: 5,
    borderRadius: 3,
    backgroundColor: "rgba(34, 197, 94, 0.35)",
  },
  filterSheetHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingHorizontal: PAD,
    paddingBottom: 16,
    gap: 12,
  },
  filterSheetTitleBlock: {
    flex: 1,
    minWidth: 0,
  },
  filterSheetTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: GatiMitraColors.textPrimaryNew,
    letterSpacing: -0.3,
  },
  filterSheetSubtitle: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    color: GatiMitraColors.textSecondary,
  },
  filterSheetClear: {
    fontSize: 14,
    fontWeight: "700",
    color: GatiMitraColors.primaryMint,
    paddingTop: 4,
  },
  filterSheetClearDisabled: {
    color: GatiMitraColors.textSecondary,
    opacity: 0.5,
  },
  filterSheetScrollContent: {
    paddingHorizontal: PAD,
    paddingBottom: 8,
  },
  filterSectionLabel: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.1,
    textTransform: "uppercase",
    color: GatiMitraColors.textSecondary,
    marginBottom: 12,
    marginTop: 6,
  },
  filterChipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginBottom: 8,
  },
  filterSheetChip: {
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: GatiMitraColors.mintSoft,
    borderWidth: 1,
    borderColor: "rgba(34, 197, 94, 0.22)",
  },
  filterSheetChipActive: {
    backgroundColor: GatiMitraColors.primaryMint,
    borderColor: GatiMitraColors.primaryMint,
  },
  filterSheetChipText: {
    fontSize: 14,
    fontWeight: "600",
    color: GatiMitraColors.textPrimaryNew,
  },
  filterSheetChipTextActive: {
    color: "#fff",
  },
  filterSheetRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 16,
    backgroundColor: GatiMitraColors.mintSoft,
    borderWidth: 1,
    borderColor: "rgba(34, 197, 94, 0.22)",
    marginBottom: 8,
  },
  filterSheetRowActive: {
    backgroundColor: GatiMitraColors.primaryMint,
    borderColor: GatiMitraColors.primaryMint,
  },
  filterSheetRowIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.85)",
    alignItems: "center",
    justifyContent: "center",
  },
  filterSheetRowIconWrapActive: {
    backgroundColor: "rgba(255,255,255,0.2)",
  },
  filterSheetRowText: {
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
    color: GatiMitraColors.textPrimaryNew,
  },
  filterSheetRowTextOnMint: {
    color: "#fff",
  },
  filterSheetRowTrailing: {
    marginLeft: 4,
  },
  filterSheetFooter: {
    paddingTop: 12,
    paddingHorizontal: PAD,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GatiMitraColors.border,
    backgroundColor: "#FFFFFF",
    ...Platform.select({
      android: { elevation: 10 },
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: -3 },
        shadowOpacity: 0.06,
        shadowRadius: 10,
      },
    }),
  },
  filterApplyBtnOuter: {
    borderRadius: 16,
    overflow: "hidden",
    width: "100%",
    ...Platform.select({
      android: { elevation: 3 },
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
      },
    }),
  },
  filterApplyBtnGradient: {
    paddingVertical: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  filterApplyBtnText: {
    fontSize: 17,
    fontWeight: "800",
    color: "#fff",
    letterSpacing: 0.2,
  },
});
