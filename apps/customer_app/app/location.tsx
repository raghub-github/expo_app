/**
 * Select a location – GatiMitra. Google-Maps-level search (Mapbox + fuzzy + scoring).
 * Instant autocomplete, area/city/state/distance, highlighted match, recent-location boost.
 */

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  View,
  TextInput,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  LayoutAnimation,
  Alert,
  Share,
  RefreshControl,
} from "react-native";
import { AppText } from "@/components/AppText";
import { useRouter, useLocalSearchParams, useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Location from "expo-location";
import { getFastPosition } from "@gatimitra/expo-location-kit";
import {
  awaitLiveDeviceFix,
  isPlaceholderAddress,
  useLocationStore,
} from "@/store/locationStore";
import { useRecentLocationStore } from "@/store/recentLocationStore";
import {
  searchPlacesEnriched,
  isPincodeSearchMode,
  resolveMapboxEnrichedPlace,
  geocodeAddressToCoord,
  type EnrichedPlaceResult,
  MAPBOX_SEARCH_DEBOUNCE_MS,
  isGenericLocationLabel,
  isUnresolvedReverseResult,
  reverseGeocode,
} from "@/services/location.service";
import { mapboxGeocodeForward } from "@/services/mapboxSearch.service";
import { isValidMapCoordinate } from "@/lib/map-coordinates";
import { addressService, type Address, type LocalSuggestionResult } from "@/services/address.service";
import { shareAddressViaLink } from "@/services/addressShare.service";
import { profileService } from "@/services/profile.service";
import { AndroidBackHandler } from "@/components/AndroidBackHandler";
import { AddressOptionsBottomSheet } from "@/components/address/AddressOptionsBottomSheet";
import { AddressConfirmBottomSheet } from "@/components/address/AddressConfirmBottomSheet";
import { NearbyLocationConfirmBottomSheet } from "@/components/address/NearbyLocationConfirmBottomSheet";
import { LocationWeatherBanner, WeatherDetailsSheet } from "@/components/weather";
import { useLocationWeather } from "@/hooks/useLocationWeather";
import { useAddresses, useActiveLocation, prefetchAddresses } from "@/hooks/useAddresses";
import { hydrateAddressesQuery } from "@/lib/addressesCache";
import { invalidateFoodHomeLocationQueries } from "@/lib/invalidateFoodHomeLocationQueries";
import { SavedAddressLocationCard } from "@/components/address/SavedAddressLocationCard";
import { CURRENT_LOCATION_BADGE_RADIUS_M, distanceMeters } from "@/lib/addressGeo";
import { STATUS_BAR_TO_HEADER_GAP } from "@/constants/layout";
import { GatiMitraColors } from "@/constants/gatimitra";

const BG = "#FAFAFA";
const CARD_BG = "#FFFFFF";
const TITLE_DARK = "#111827";
const TEXT_GRAY = "#6B7280";
const TEXT_MUTED = "#9CA3AF";
const BORDER = "#EEEEEE";
const BORDER_SUBTLE = "rgba(0, 0, 0, 0.08)";
const DIVIDER = "#F3F4F6";
const BRAND = "#14B8A6";
const BRAND_LIGHT = GatiMitraColors.mintSoft;

const SEARCH_DEBOUNCE_MS = MAPBOX_SEARCH_DEBOUNCE_MS;
/**
 * "Use current location" waits up to this long overall for a live fix, rather than act on
 * a cached one. The time the store has already spent waiting counts towards it.
 */
const USE_CURRENT_FIX_WAIT_MS = 4_000;
const INITIAL_SAVED_VISIBLE = 3;
const NEARBY_PLACES_LIMIT = 6;
const NEARBY_MIN_DISTANCE_M = 30;
const NEARBY_MAX_DISTANCE_M = 25_000;

function formatDistanceAway(m: number): string {
  if (m < 50) return "0 m away";
  if (m < 1000) return `${Math.round(m)} m away`;
  return `${(m / 1000).toFixed(1)} km away`;
}

function localSuggestionToEnriched(item: LocalSuggestionResult): EnrichedPlaceResult {
  return {
    primary: item.primary,
    secondary: item.secondary,
    fullAddress: item.fullAddress,
    latitude: item.latitude,
    longitude: item.longitude,
    confidenceScore: 0.75,
    source: "local",
    city: item.city,
    area: item.area,
  };
}

async function fetchNearbyPlacesForAnchor(
  latitude: number,
  longitude: number
): Promise<EnrichedPlaceResult[]> {
  const rg = await reverseGeocode(longitude, latitude);

  const cityCandidates = [
    rg.city,
    rg.primary,
    rg.secondary?.split(",")[0]?.trim(),
    ...rg.fullAddress.split(",").map((p) => p.trim()),
  ].filter(
    (q): q is string =>
      !!q &&
      q.trim().length >= 2 &&
      q.toLowerCase() !== "india" &&
      !isGenericLocationLabel(q) &&
      !/^\d{6}$/.test(q.trim())
  );

  const queryCandidates = [
    rg.primary,
    rg.secondary?.split(",")[0]?.trim(),
    rg.city,
    cityCandidates.find((c) => c.length >= 3),
    "market",
  ].filter((q): q is string => !!q && q.trim().length >= 2 && !isGenericLocationLabel(q));

  const uniqueQueries = [...new Set(queryCandidates.map((q) => q.trim().slice(0, 28)))].slice(0, 4);
  const uniqueCities = [...new Set(cityCandidates.map((c) => c.trim().slice(0, 40)))].slice(0, 3);

  const [mapboxBatches, cityAreaBatches, searchBatches] = await Promise.all([
    Promise.all(
      // Geocoding v6 hits already carry coordinates. This list used to run up to 12
      // sequential Search Box retrieves on every open of this screen.
      uniqueQueries.map((q) =>
        mapboxGeocodeForward(q, {
          proximity: { longitude, latitude },
          limit: 8,
        }).catch(() => [] as EnrichedPlaceResult[])
      )
    ),
    Promise.all(
      uniqueCities.map((city) =>
        addressService.getCityAreaSuggestions(city, 10).catch(() => [] as LocalSuggestionResult[])
      )
    ),
    Promise.all(
      uniqueCities.slice(0, 2).map((city) =>
        addressService.getLocationSearchSuggestions(city, 8).catch(() => [] as LocalSuggestionResult[])
      )
    ),
  ]);

  const merged: EnrichedPlaceResult[] = [];
  const seen = new Set<string>();
  const push = (item: EnrichedPlaceResult) => {
    if (!isValidMapCoordinate(item.latitude, item.longitude)) return;
    const key = `${Math.round(item.latitude * 10000)}_${Math.round(item.longitude * 10000)}`;
    if (seen.has(key)) return;
    const distM = distanceMeters(latitude, longitude, item.latitude, item.longitude);
    if (distM < NEARBY_MIN_DISTANCE_M || distM > NEARBY_MAX_DISTANCE_M) return;
    seen.add(key);
    merged.push({
      ...item,
      distanceKm: distM / 1000,
    });
  };

  for (const place of mapboxBatches.flat()) push(place);

  for (const batch of cityAreaBatches) {
    for (const area of batch) push(localSuggestionToEnriched(area));
  }
  for (const batch of searchBatches) {
    for (const item of batch) push(localSuggestionToEnriched(item));
  }

  return merged
    .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity))
    .slice(0, NEARBY_PLACES_LIMIT);
}

/** Splits text by query (case-insensitive) and returns segments for highlight. */
function highlightSegments(text: string, query: string): { text: string; match: boolean }[] {
  if (!query.trim() || !text) return [{ text, match: false }];
  const q = query.trim().toLowerCase();
  const lower = text.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx < 0) return [{ text, match: false }];
  return [
    { text: text.slice(0, idx), match: false },
    { text: text.slice(idx, idx + q.length), match: true },
    { text: text.slice(idx + q.length), match: false },
  ].filter((s) => s.text.length > 0);
}

function formatLocationLine(
  fullAddress?: string | null,
  secondary?: string | null,
  primary?: string | null,
  state?: string | null
): string {
  const isPincode = (value?: string | null) => !!value && /^\d{6}$/.test(value.trim());
  const fullParts = (fullAddress ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const secondaryParts = (secondary ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const stateCandidate =
    state ??
    [...fullParts].reverse().find((p) => !isPincode(p) && p.toLowerCase() !== "india");
  const normalizedState = stateCandidate?.toLowerCase() ?? "";
  const areaLocalityCandidates = [...secondaryParts, ...fullParts, primary ?? ""]
    .map((p) => p.trim())
    .filter(
      (p) =>
        !!p &&
        !isPincode(p) &&
        p.toLowerCase() !== "india" &&
        p.toLowerCase() !== normalizedState
    );
  const area = Array.from(new Set(areaLocalityCandidates)).slice(0, 2).join(", ") || "Current location";
  return stateCandidate ? `${area} (${stateCandidate})` : area;
}

function isPlaceholderLocationText(value?: string | null): boolean {
  if (!value?.trim()) return true;
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  return (
    trimmed === "—" ||
    trimmed === "-" ||
    lower === "n/a" ||
    lower === "na" ||
    lower === "unknown" ||
    lower === "current location"
  );
}

function parseCityFromFullAddress(fullAddress?: string | null): string | null {
  if (!fullAddress?.trim()) return null;
  const parts = fullAddress
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => p.toLowerCase() !== "india" && !/^\d{6}$/.test(p));
  if (parts.length >= 2) return parts[1];
  return parts[0] ?? null;
}

function extractWeatherAreaLabel(
  currentLocationPreview: string,
  saved: Address | null | undefined
): string | null {
  if (saved?.city && !isPlaceholderLocationText(saved.city)) return saved.city.trim();

  const fromAddress = parseCityFromFullAddress(saved?.fullAddress);
  if (fromAddress && !isPlaceholderLocationText(fromAddress)) return fromAddress;

  const label = (saved?.label ?? "").trim().toLowerCase();
  if (label && !isPlaceholderLocationText(label) && label !== "home" && label !== "work" && label !== "office") {
    return saved!.label!.trim();
  }

  if (!isPlaceholderLocationText(currentLocationPreview)) {
    const first = currentLocationPreview.split(",")[0]?.trim();
    if (first && !isPlaceholderLocationText(first)) return first;
  }

  return null;
}

export default function SelectLocationScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ fromOnboarding?: string; afterSaveReturn?: string; focusSearch?: string }>();
  const insets = useSafeAreaInsets();
  /** Blocks double-tap → duplicate /location-address stack entries. */
  const navLockRef = useRef(false);
  const pushAddressOnce = useCallback(
    (run: () => void) => {
      if (navLockRef.current) return;
      navLockRef.current = true;
      try {
        run();
      } catch {
        navLockRef.current = false;
      }
    },
    []
  );
  useFocusEffect(
    useCallback(() => {
      navLockRef.current = false;
    }, [])
  );
  const address = useLocationStore((s) => s.address);
  const coords = useLocationStore((s) => s.coords);
  const locationSource = useLocationStore((s) => s.locationSource);
  const requestPermissionAndFetch = useLocationStore((s) => s.requestPermissionAndFetch);
  const clearPersistedSelection = useLocationStore((s) => s.clearPersistedSelection);
  const setAddress = useLocationStore((s) => s.setAddress);
  const setAddressAndCoords = useLocationStore((s) => s.setAddressAndCoords);
  const loading = useLocationStore((s) => s.loading);
  const {
    items: recentSearches,
    getRecentLocationKeys,
    addRecentLocation,
    clearRecentLocations,
    hydrate: hydrateRecentLocations,
  } = useRecentLocationStore();
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<EnrichedPlaceResult[]>([]);
  const [resolvingSearchPlace, setResolvingSearchPlace] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchUnavailable, setSearchUnavailable] = useState(false);
  const [searchRetryNonce, setSearchRetryNonce] = useState(0);
  const [savedAddressLoading, setSavedAddressLoading] = useState<number | null>(null);
  const [confirmAddress, setConfirmAddress] = useState<Address | null>(null);
  const [pendingNearbyPlace, setPendingNearbyPlace] = useState<EnrichedPlaceResult | null>(null);
  const [optionsAddress, setOptionsAddress] = useState<Address | null>(null);
  const [weatherSheetVisible, setWeatherSheetVisible] = useState(false);
  const [savedExpanded, setSavedExpanded] = useState(false);
  const [currentLocationPreview, setCurrentLocationPreview] = useState("Current location");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<TextInput>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();
  const safeBack = () => {
    if (params.fromOnboarding === "1") {
      router.replace("/(onboarding)/permissions");
      return;
    }
    if (params.afterSaveReturn === "checkout") {
      router.replace("/checkout");
      return;
    }
    if (params.afterSaveReturn === "parcel") {
      router.replace("/home/service/parcels");
      return;
    }
    if (typeof router.canGoBack === "function" && router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/(tabs)/");
  };

  const forwardParams = {
    ...(params.fromOnboarding === "1" ? { fromOnboarding: "1" as const } : {}),
    ...(params.afterSaveReturn === "checkout" ? { afterSaveReturn: "checkout" as const } : {}),
    ...(params.afterSaveReturn === "parcel" ? { afterSaveReturn: "parcel" as const } : {}),
  };

  useEffect(() => {
    hydrateRecentLocations();
  }, [hydrateRecentLocations]);

  useEffect(() => {
    // Cache-first: seed RQ from disk and refresh in background — never block paint.
    void hydrateAddressesQuery(queryClient);
    void prefetchAddresses(queryClient);
  }, [queryClient]);

  useEffect(() => {
    if (params.focusSearch !== "1") return;
    const timer = setTimeout(() => searchInputRef.current?.focus(), 320);
    return () => clearTimeout(timer);
  }, [params.focusSearch]);

  const {
    data: savedAddressesData,
    isLoading: addressesLoading,
    isError: addressesError,
    refetch: refetchAddresses,
  } = useAddresses();
  const savedAddresses = savedAddressesData ?? [];
  // Hard UI ceiling — never leave the teal spinner up if the request hangs.
  const [addressesLoadTimedOut, setAddressesLoadTimedOut] = useState(false);
  useEffect(() => {
    if (!addressesLoading) {
      setAddressesLoadTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setAddressesLoadTimedOut(true), 6_000);
    return () => clearTimeout(timer);
  }, [addressesLoading]);
  const showAddressesSpinner =
    addressesLoading && !addressesLoadTimedOut && savedAddresses.length === 0;

  useFocusEffect(
    useCallback(() => {
      // Every open: seed cache + kick a network refresh (prefetch no-ops if signed out).
      void hydrateAddressesQuery(queryClient);
      void prefetchAddresses(queryClient);
    }, [queryClient])
  );

  const { data: activeLocation, refetch: refetchActiveLocation } = useActiveLocation();

  const [listRefreshing, setListRefreshing] = useState(false);

  const activeAddressId = useMemo(() => {
    if (activeLocation?.addressId != null && savedAddresses.some((a) => a.id === activeLocation.addressId)) {
      return activeLocation.addressId;
    }
    const selected = savedAddresses.find((a) => a.isSelected);
    if (selected) return selected.id;
    if (
      !activeLocation ||
      activeLocation.latitude == null ||
      activeLocation.longitude == null ||
      savedAddresses.length === 0
    ) {
      return null;
    }
    const { latitude, longitude } = activeLocation;
    let best: { id: number; distance: number } | null = null;
    for (const addr of savedAddresses) {
      const d = distanceMeters(latitude!, longitude!, addr.latitude, addr.longitude);
      if (!best || d < best.distance) {
        best = { id: addr.id, distance: d };
      }
    }
    if (best && best.distance <= 50) return best.id;
    return null;
  }, [activeLocation, savedAddresses]);

  /** SELECTED pill: the saved place the user is standing at, or the one they picked. */
  const matchedSavedIdForPill = useMemo(() => {
    if (coords && savedAddresses.length > 0 && locationSource !== "selected") {
      let best: { id: number; distance: number } | null = null;
      for (const addr of savedAddresses) {
        const d = distanceMeters(coords.latitude, coords.longitude, addr.latitude, addr.longitude);
        if (!best || d < best.distance) best = { id: addr.id, distance: d };
      }
      if (best && best.distance <= CURRENT_LOCATION_BADGE_RADIUS_M) return best.id;
    }
    if (locationSource === "current") return null;
    if (activeLocation?.addressId != null) return activeLocation.addressId;
    const selected = savedAddresses.find((a) => a.isSelected);
    if (selected) return selected.id;
    if (locationSource === "selected" && coords && savedAddresses.length > 0) {
      let best: { id: number; distance: number } | null = null;
      for (const addr of savedAddresses) {
        const d = distanceMeters(coords.latitude, coords.longitude, addr.latitude, addr.longitude);
        if (!best || d < best.distance) best = { id: addr.id, distance: d };
      }
      if (best && best.distance <= 50) return best.id;
    }
    return activeAddressId;
  }, [locationSource, coords, savedAddresses, activeAddressId, activeLocation?.addressId]);

  // Preserve backend MRU order, then pin the selected address to the top.
  const dedupedAndSortedAddresses = useMemo(() => {
    const round4 = (n: number) => Math.round(n * 10000) / 10000;
    const seen = new Set<string>();
    const list = savedAddresses.filter((a) => {
      const key = `${round4(a.latitude)}_${round4(a.longitude)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const selectedId = matchedSavedIdForPill ?? activeAddressId;
    if (selectedId == null) return list;
    const selectedIndex = list.findIndex((a) => a.id === selectedId);
    if (selectedIndex <= 0) return list;
    const next = list.slice();
    const [selected] = next.splice(selectedIndex, 1);
    if (selected) next.unshift(selected);
    return next;
  }, [savedAddresses, matchedSavedIdForPill, activeAddressId]);

  const filteredSaved = useMemo(
    () =>
      !searchQuery.trim()
        ? dedupedAndSortedAddresses
        : dedupedAndSortedAddresses.filter(
            (a) =>
              (a.label ?? "").toLowerCase().includes(searchQuery.toLowerCase()) ||
              a.fullAddress.toLowerCase().includes(searchQuery.toLowerCase())
          ),
    [dedupedAndSortedAddresses, searchQuery]
  );

  const visibleSavedAddresses = useMemo(
    () => (savedExpanded ? filteredSaved : filteredSaved.slice(0, INITIAL_SAVED_VISIBLE)),
    [filteredSaved, savedExpanded]
  );
  const hasMoreSaved = filteredSaved.length > INITIAL_SAVED_VISIBLE;

  /** Reference point for distances + nearby POIs — selected pin, else live GPS (not stale active-location). */
  const referenceCoords = useMemo(() => {
    if (locationSource === "selected" && coords?.latitude != null && coords?.longitude != null) {
      return { latitude: coords.latitude, longitude: coords.longitude };
    }
    if (coords?.latitude != null && coords?.longitude != null) {
      return { latitude: coords.latitude, longitude: coords.longitude };
    }
    if (
      activeLocation?.latitude != null &&
      activeLocation?.longitude != null &&
      Number.isFinite(activeLocation.latitude) &&
      Number.isFinite(activeLocation.longitude)
    ) {
      return { latitude: activeLocation.latitude, longitude: activeLocation.longitude };
    }
    return null;
  }, [locationSource, coords, activeLocation]);

  const selectedSavedForWeather = useMemo(() => {
    if (matchedSavedIdForPill == null) return null;
    return dedupedAndSortedAddresses.find((a) => a.id === matchedSavedIdForPill) ?? null;
  }, [matchedSavedIdForPill, dedupedAndSortedAddresses]);

  const weatherAreaLabel = useMemo(
    () => extractWeatherAreaLabel(currentLocationPreview, selectedSavedForWeather),
    [currentLocationPreview, selectedSavedForWeather]
  );

  const { data: weather } = useLocationWeather({
    lat: referenceCoords?.latitude ?? coords?.latitude,
    lng: referenceCoords?.longitude ?? coords?.longitude,
    city: weatherAreaLabel,
    area: weatherAreaLabel,
  });

  const { data: nearbyPlaces = [], isLoading: nearbyLoading } = useQuery({
    queryKey: ["nearby-places", referenceCoords?.latitude, referenceCoords?.longitude],
    queryFn: () =>
      fetchNearbyPlacesForAnchor(referenceCoords!.latitude, referenceCoords!.longitude),
    enabled: !!referenceCoords && !searchQuery.trim(),
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const refreshCurrentLocationPreview = useCallback(async () => {
    const store = useLocationStore.getState();
    if (store.locationSource === "current" && store.address && !isPlaceholderAddress(store.address)) {
      setCurrentLocationPreview(
        formatLocationLine(
          store.address.fullAddress,
          store.address.secondary,
          store.address.primary,
          store.address.state ?? null
        )
      );
    }
    try {
      const permission = await Location.getForegroundPermissionsAsync();
      if (permission.status !== "granted") return;
      const pos = await getFastPosition({ lastKnownMaxAgeMs: 120_000, quickTimeoutMs: 3_000, mayShowUserSettingsDialog: false });
      const rg = await reverseGeocode(pos.longitude, pos.latitude);
      if (isUnresolvedReverseResult(rg)) return;
      setCurrentLocationPreview(
        formatLocationLine(rg.fullAddress, rg.secondary, rg.primary, rg.state ?? null)
      );
    } catch {
      // Keep previous preview on transient errors.
    }
  }, []);

  useEffect(() => {
    void refreshCurrentLocationPreview();
  }, [refreshCurrentLocationPreview]);

  const onPullRefresh = useCallback(async () => {
    setListRefreshing(true);
    try {
      await hydrateRecentLocations();
      await Promise.all([
        refetchAddresses(),
        refetchActiveLocation(),
        refreshCurrentLocationPreview(),
      ]);
    } finally {
      setListRefreshing(false);
    }
  }, [
    hydrateRecentLocations,
    refetchAddresses,
    refetchActiveLocation,
    refreshCurrentLocationPreview,
  ]);

  // GPS updates must not restart a search in flight; ~1 km of movement is enough to matter.
  const searchProximity = useMemo(
    () =>
      coords?.latitude != null && coords?.longitude != null
        ? { latitude: coords.latitude, longitude: coords.longitude }
        : undefined,
    [coords?.latitude, coords?.longitude]
  );
  const searchProximityRef = useRef(searchProximity);
  searchProximityRef.current = searchProximity;
  const searchProximityKey = searchProximity
    ? `${searchProximity.latitude.toFixed(2)},${searchProximity.longitude.toFixed(2)}`
    : "";

  // Autocomplete debounce; pincode (6 digits) or normal search (2+ chars)
  useEffect(() => {
    const query = searchQuery.trim();
    const isPincode = isPincodeSearchMode(query);
    const minChars = isPincode ? 6 : 2;
    setSearchUnavailable(false);
    if (query.length < minChars) {
      searchAbortRef.current?.abort();
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    // Loading from the first keystroke, so "No places found" never flashes during debounce.
    setSearchLoading(true);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const getLocal = (q: string) => addressService.getLocationSearchSuggestions(q, 10);
      const getCityAreas = (city: string) => addressService.getCityAreaSuggestions(city, 10);
      searchPlacesEnriched(query, {
        signal: controller.signal,
        proximity: searchProximityRef.current,
        sessionContext: "food-delivery",
        recentLocationKeys: getRecentLocationKeys(),
        getLocalSuggestions: getLocal,
        getCityAreas,
        onPartialResults: (partial) => {
          if (!controller.signal.aborted) setSearchResults(partial);
        },
      })
        .then((results) => {
          if (controller.signal.aborted) return;
          LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
          setSearchResults(results);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setSearchResults([]);
          setSearchUnavailable(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearchLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      searchAbortRef.current?.abort();
    };
  }, [searchQuery, searchProximityKey, searchRetryNonce, getRecentLocationKeys]);

  const handleUseCurrentLocation = async () => {
    // Pull a live GPS fix, make it the session location, and close this sheet at once.
    const startedAt = Date.now();
    await requestPermissionAndFetch({ forceDevice: true });
    const osPermission = await Location.getForegroundPermissionsAsync();
    const waitLeft = USE_CURRENT_FIX_WAIT_MS - (Date.now() - startedAt);
    if (waitLeft > 0 && useLocationStore.getState().permissionStatus === "granted" && osPermission.status === "granted") {
      await awaitLiveDeviceFix(waitLeft);
    }
    const {
      permissionStatus,
      coords: latestCoords,
      address: latestAddress,
      locationSource: latestSource,
    } = useLocationStore.getState();
    const hasLocationAccess = permissionStatus === "granted" && osPermission.status === "granted";

    // Still "selected" means no fix arrived: those coords are the old pin, not the device.
    if (!hasLocationAccess || !latestCoords || latestSource === "selected") {
      if (!hasLocationAccess) {
        void profileService.updateProfile({ location_permission: false }).catch(() => {});
      }
      Alert.alert(
        "Location not found",
        "We couldn't detect your location. Try again or search manually."
      );
      return;
    }

    // Local first, so closing never depends on the network. The address itself follows
    // from the store's geocode. A failed write is corrected by the next reconcile.
    setAddressAndCoords(
      latestAddress ?? {
        primary: "Current location",
        secondary: "",
        fullAddress: "Current location",
      },
      latestCoords,
      { source: "current" }
    );
    void invalidateFoodHomeLocationQueries(queryClient);
    safeBack();

    void clearPersistedSelection();
    void addressService
      .setActiveLocation({
        latitude: latestCoords.latitude,
        longitude: latestCoords.longitude,
        address: isPlaceholderAddress(latestAddress)
          ? "Current location"
          : (latestAddress?.fullAddress ?? latestAddress?.primary ?? "Current location"),
        addressId: null,
      })
      .catch(() => {})
      .finally(() => {
        void queryClient.invalidateQueries({ queryKey: ["active-location"] });
      });
    void profileService
      .updateProfile({
        location_permission: true,
        latitude: latestCoords.latitude,
        longitude: latestCoords.longitude,
      })
      .catch(() => {});
  };

  const handleAddAddressDirect = async () => {
    if (navLockRef.current) return;
    navLockRef.current = true;
    try {
      const startedAt = Date.now();
      await requestPermissionAndFetch({ forceDevice: true });
      const waitLeft = USE_CURRENT_FIX_WAIT_MS - (Date.now() - startedAt);
      if (waitLeft > 0 && useLocationStore.getState().permissionStatus === "granted") {
        await awaitLiveDeviceFix(waitLeft);
      }
      const { permissionStatus, coords: latestCoords, address: latestAddress } = useLocationStore.getState();
      if (permissionStatus !== "granted" || !latestCoords) {
        navLockRef.current = false;
        Alert.alert(
          "Location required",
          "Please enable location to add your delivery address directly."
        );
        return;
      }
      router.push({
        pathname: "/location-address",
        params: {
          latitude: String(latestCoords.latitude),
          longitude: String(latestCoords.longitude),
          primary: isPlaceholderAddress(latestAddress)
            ? "Current location"
            : (latestAddress?.primary ?? "Current location"),
          fullAddress: isPlaceholderAddress(latestAddress) ? "" : (latestAddress?.fullAddress ?? ""),
          ...forwardParams,
        },
      });
    } catch {
      navLockRef.current = false;
    }
  };

  const handleSelectSearchResult = async (place: EnrichedPlaceResult) => {
    if (resolvingSearchPlace || navLockRef.current) return;
    navLockRef.current = true;
    setResolvingSearchPlace(true);
    try {
      let resolved = await resolveMapboxEnrichedPlace(place, "food-delivery");
      if (!isValidMapCoordinate(resolved.latitude, resolved.longitude)) {
        const geocoded = await geocodeAddressToCoord(resolved.fullAddress || resolved.primary);
        if (geocoded && isValidMapCoordinate(geocoded.latitude, geocoded.longitude)) {
          resolved = {
            ...resolved,
            latitude: geocoded.latitude,
            longitude: geocoded.longitude,
            pendingRetrieve: false,
          };
        }
      }
      if (!isValidMapCoordinate(resolved.latitude, resolved.longitude)) {
        navLockRef.current = false;
        Alert.alert(
          "Location unavailable",
          "Could not load map coordinates for this place. Try another search result."
        );
        return;
      }
      addRecentLocation({
        latitude: resolved.latitude,
        longitude: resolved.longitude,
        primary: resolved.primary,
        fullAddress: resolved.fullAddress,
      });
      router.push({
        pathname: "/location-map",
        params: {
          latitude: String(resolved.latitude),
          longitude: String(resolved.longitude),
          primary: resolved.primary,
          fullAddress: resolved.fullAddress,
          ...forwardParams,
        },
      });
    } catch {
      navLockRef.current = false;
      Alert.alert("Location unavailable", "Please check your connection and try again.");
    } finally {
      setResolvingSearchPlace(false);
    }
  };

  /** Nearby list: show confirm sheet, then apply location — no map / address edit form. */
  const applyNearbyPlace = async (place: EnrichedPlaceResult) => {
    if (resolvingSearchPlace) return;
    setResolvingSearchPlace(true);
    try {
      let resolved = place;
      if (place.pendingRetrieve || !isValidMapCoordinate(place.latitude, place.longitude)) {
        resolved = await resolveMapboxEnrichedPlace(place, "food-delivery");
        if (!isValidMapCoordinate(resolved.latitude, resolved.longitude)) {
          const geocoded = await geocodeAddressToCoord(resolved.fullAddress || resolved.primary);
          if (geocoded && isValidMapCoordinate(geocoded.latitude, geocoded.longitude)) {
            resolved = {
              ...resolved,
              latitude: geocoded.latitude,
              longitude: geocoded.longitude,
              pendingRetrieve: false,
            };
          }
        }
      }
      if (!isValidMapCoordinate(resolved.latitude, resolved.longitude)) {
        Alert.alert(
          "Location unavailable",
          "Could not load coordinates for this place. Try another nearby location."
        );
        return;
      }

      const fullAddress = resolved.fullAddress || resolved.primary;
      addRecentLocation({
        latitude: resolved.latitude,
        longitude: resolved.longitude,
        primary: resolved.primary,
        fullAddress,
      });
      await addressService.setActiveLocation({
        latitude: resolved.latitude,
        longitude: resolved.longitude,
        address: fullAddress,
        // Map/search pin is not a saved address row — clear any prior binding.
        addressId: null,
      });
      setAddressAndCoords(
        {
          primary: resolved.primary,
          secondary: fullAddress.slice(0, 80),
          fullAddress,
        },
        { latitude: resolved.latitude, longitude: resolved.longitude },
        { source: "selected" }
      );
      void invalidateFoodHomeLocationQueries(queryClient);
      setPendingNearbyPlace(null);
      safeBack();
    } catch {
      Alert.alert("Could not set location", "Please check your connection and try again.");
    } finally {
      setResolvingSearchPlace(false);
    }
  };

  const handleSelectNearbyPlace = (place: EnrichedPlaceResult) => {
    if (resolvingSearchPlace) return;
    setPendingNearbyPlace(place);
  };

  const applySavedAddress = (addr: Address) => {
    // Instant: local pin + navigate back. Backend sync is fire-and-forget inside apply.
    setSavedAddressLoading(addr.id);
    void import("@/lib/applySelectedDeliveryAddress")
      .then(({ applySelectedDeliveryAddress }) =>
        applySelectedDeliveryAddress(addr, queryClient)
      )
      .catch(() => {
        Alert.alert(
          "Could not select address",
          "Please check your connection and try again."
        );
      })
      .finally(() => setSavedAddressLoading(null));
    safeBack();
  };

  const handleSelectSaved = (addr: Address) => {
    // Options menu uses AddressOptionsBottomSheet — no separate menuForId state.
    if (activeAddressId != null && activeAddressId !== addr.id) {
      setConfirmAddress(addr);
      return;
    }
    applySavedAddress(addr);
  };

  const showSearchSection = searchQuery.trim().length >= 2;
  const showRecentSearches = !showSearchSection && recentSearches.length > 0;
  const recentSearchList = useMemo(() => recentSearches.slice(0, 7), [recentSearches]);

  const handleSelectRecentSearch = async (place: {
    primary: string;
    fullAddress?: string;
    latitude: number;
    longitude: number;
  }) => {
    try {
      await addressService.setActiveLocation({
        latitude: place.latitude,
        longitude: place.longitude,
        address: place.fullAddress ?? place.primary,
        addressId: null,
      });
      setAddressAndCoords(
        {
          primary: place.primary,
          secondary: (place.fullAddress ?? "").slice(0, 80),
          fullAddress: place.fullAddress ?? place.primary,
        },
        { latitude: place.latitude, longitude: place.longitude },
        { source: "selected" }
      );
      void invalidateFoodHomeLocationQueries(queryClient);
      safeBack();
    } catch {
      Alert.alert("Could not set location", "Please check your connection and try again.");
    }
  };

  return (
    <>
      <AndroidBackHandler />
      <View style={styles.container}>
        <StatusBar style="dark" backgroundColor="#FFFFFF" />
      {/* Header with integrated search – minimal gap below status bar */}
      <View style={[styles.header, { paddingTop: STATUS_BAR_TO_HEADER_GAP }]}>
        <View style={styles.headerRow}>
          <TouchableOpacity onPress={safeBack} style={styles.backBtn} hitSlop={12}>
            <Ionicons name="chevron-back" size={24} color={TITLE_DARK} />
          </TouchableOpacity>
          <AppText style={styles.headerTitle}>Select a location</AppText>
          <View style={styles.headerRight} />
        </View>
        <View style={styles.searchBarWrap}>
          <View style={styles.searchBar}>
            <Ionicons name="search" size={20} color={BRAND} />
            <TextInput
              ref={searchInputRef}
              style={styles.searchInput}
              placeholder="Search for area, street name..."
              placeholderTextColor={TEXT_GRAY}
              autoCapitalize="none"
              autoCorrect={false}
              value={searchQuery}
              onChangeText={setSearchQuery}
              returnKeyType="search"
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery("")} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={TEXT_GRAY} />
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: Math.max(insets.bottom, 8) }]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={listRefreshing}
            onRefresh={onPullRefresh}
            tintColor={BRAND}
            colors={[BRAND]}
          />
        }
      >
        {/* Search results from API */}
        {showSearchSection && (
          <View style={[styles.sectionHeadRow, { marginTop: 0 }]}>
            <Ionicons name="search" size={14} color={BRAND} />
            <AppText style={styles.sectionHeading}>SEARCH RESULTS</AppText>
          </View>
        )}
        {showSearchSection && searchLoading && (
          <View style={[styles.searchLoadingWrap, styles.sectionBox]}>
            <ActivityIndicator size="small" color={BRAND} />
            <AppText style={styles.searchLoadingText}>Searching for places...</AppText>
          </View>
        )}
        {showSearchSection && !searchLoading && searchResults.length > 0 && (
          <View style={[styles.searchResultsWrap, styles.sectionBox]}>
            {resolvingSearchPlace ? (
              <View style={styles.searchLoadingWrap}>
                <ActivityIndicator size="small" color={BRAND} />
                <AppText style={styles.searchLoadingText}>Loading map location…</AppText>
              </View>
            ) : null}
            {searchResults.map((place, index) => (
              <TouchableOpacity
                key={`${place.mapboxSuggestion?.mapbox_id ?? place.primary}-${index}`}
                style={[styles.addressCard, styles.addressCardBorder]}
                onPress={() => void handleSelectSearchResult(place)}
                disabled={resolvingSearchPlace}
                activeOpacity={0.85}
              >
                <View style={styles.addressCardLeft}>
                  <View style={[styles.addressIconWrap, { backgroundColor: BRAND_LIGHT }]}>
                    <Ionicons name="location" size={22} color={BRAND} />
                  </View>
                  <View style={styles.addressCardContent}>
                    {/* Rule 3: Pincode format — Area, City / Pincode: XXXXX / State */}
                    {place.isPincodeResult ? (
                      <>
                        <AppText style={styles.addressLabel} numberOfLines={1}>
                          {place.primary}
                        </AppText>
                        <AppText style={styles.addressMeta} numberOfLines={1}>
                          {place.secondary}
                        </AppText>
                        {place.state ? (
                          <AppText style={styles.addressLine} numberOfLines={1}>
                            {place.state}
                          </AppText>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <AppText style={styles.addressLabel} numberOfLines={1}>
                          {highlightSegments(place.primary, searchQuery.trim()).map((seg, i) =>
                            seg.match ? (
                              <AppText key={i} style={[styles.addressLabel, styles.addressLabelMatch]}>
                                {seg.text}
                              </AppText>
                            ) : (
                              seg.text
                            )
                          )}
                        </AppText>
                        <View style={styles.addressMetaRow}>
                          {(place.area ?? place.city ?? place.state) && (
                            <AppText style={styles.addressMeta} numberOfLines={1}>
                              {[place.area, place.city, place.state].filter(Boolean).join(" · ")}
                            </AppText>
                          )}
                          {place.distanceKm != null && place.distanceKm < 500 && (
                            <AppText style={styles.distanceBadge}>
                              {place.distanceKm < 1
                                ? `${Math.round(place.distanceKm * 1000)} m`
                                : `${place.distanceKm.toFixed(1)} km`}
                            </AppText>
                          )}
                        </View>
                        <AppText style={styles.addressLine} numberOfLines={2}>
                          {place.fullAddress}
                        </AppText>
                      </>
                    )}
                  </View>
                </View>
                <View style={styles.chevronWrap}>
                  <Ionicons name="chevron-forward" size={20} color={BRAND} />
                </View>
              </TouchableOpacity>
            ))}
          </View>
        )}
        {showSearchSection && searchResults.length === 0 && (
          <View style={styles.emptySaved}>
            {searchLoading ? (
              <>
                <ActivityIndicator size="small" color={BRAND} />
                <AppText style={[styles.emptySavedText, { marginTop: 12 }]}>
                  Searching nearby known places…
                </AppText>
              </>
            ) : searchUnavailable ? (
              <>
                <View style={styles.emptyIconWrap}>
                  <Ionicons name="cloud-offline-outline" size={40} color={BORDER} />
                </View>
                <AppText style={styles.emptySavedText}>
                  Couldn't search right now. Please check your connection.
                </AppText>
                <TouchableOpacity
                  onPress={() => setSearchRetryNonce((n) => n + 1)}
                  hitSlop={10}
                  activeOpacity={0.8}
                >
                  <AppText style={[styles.emptySavedText, { marginTop: 12, color: BRAND }]}>Try again</AppText>
                </TouchableOpacity>
              </>
            ) : isPincodeSearchMode(searchQuery.trim()) ? (
              <>
                <View style={styles.emptyIconWrap}>
                  <Ionicons name="location-outline" size={40} color={BORDER} />
                </View>
                <AppText style={styles.emptySavedText}>
                  We're not delivering here yet — but we're expanding fast. Try another nearby location.
                </AppText>
              </>
            ) : (
              <>
                <View style={styles.emptyIconWrap}>
                  <Ionicons name="search-outline" size={40} color={BORDER} />
                </View>
                <AppText style={styles.emptySavedText}>
                  No places found. Try another spelling or a nearby landmark.
                </AppText>
              </>
            )}
          </View>
        )}

        <View style={styles.actionPanel}>
          {/* Use current location */}
          <TouchableOpacity
            style={styles.actionRow}
            onPress={handleUseCurrentLocation}
            activeOpacity={0.85}
            disabled={loading}
          >
            <View style={styles.actionLeft}>
              <Ionicons name="locate" size={22} color={BRAND} />
              <View style={styles.optionTextWrap}>
                <AppText style={styles.actionTitle}>Use current location</AppText>
                <AppText style={styles.optionSub} numberOfLines={1}>
                  {loading ? "Getting location..." : currentLocationPreview}
                </AppText>
              </View>
            </View>
            <View style={styles.actionRowRight}>
              {loading ? (
                <ActivityIndicator size="small" color={BRAND} />
              ) : (
                <Ionicons name="chevron-forward" size={18} color={TEXT_GRAY} />
              )}
            </View>
          </TouchableOpacity>

          {/* Add Address */}
          <TouchableOpacity
            style={[styles.actionRow, styles.actionRowLast]}
            onPress={handleAddAddressDirect}
            activeOpacity={0.85}
          >
            <View style={styles.actionLeft}>
              <Ionicons name="add" size={22} color={BRAND} />
              <AppText style={styles.actionTitle}>Add Address</AppText>
            </View>
            <Ionicons name="chevron-forward" size={18} color={TEXT_GRAY} />
          </TouchableOpacity>
        </View>

        <LocationWeatherBanner
          weather={weather}
          onPress={() => setWeatherSheetVisible(true)}
        />

        {/* SAVED ADDRESSES */}
        <View style={styles.sectionHeadRow}>
          <AppText style={styles.sectionHeading}>SAVED ADDRESSES</AppText>
        </View>
        {showAddressesSpinner ? (
          <View style={styles.emptySaved}>
            <ActivityIndicator size="small" color={BRAND} />
            <AppText style={[styles.emptySavedText, { marginTop: 12 }]}>Loading saved addresses...</AppText>
          </View>
        ) : (addressesError || addressesLoadTimedOut) && savedAddresses.length === 0 ? (
          <View style={styles.emptySaved}>
            <AppText style={styles.emptySavedText}>
              Could not load saved addresses. Check your connection and try again.
            </AppText>
            <TouchableOpacity
              onPress={() => {
                setAddressesLoadTimedOut(false);
                void refetchAddresses();
              }}
              activeOpacity={0.85}
            >
              <AppText style={[styles.addAddressLink, { marginTop: 12 }]}>Retry</AppText>
            </TouchableOpacity>
          </View>
        ) : filteredSaved.length === 0 ? (
          <View style={styles.emptySaved}>
            <View style={styles.emptyIconWrap}>
              <Ionicons name="location-outline" size={40} color={BORDER} />
            </View>
            <AppText style={styles.emptySavedText}>
              {searchQuery.trim() ? "No addresses match your search." : "No saved addresses yet."}
            </AppText>
            {!searchQuery.trim() && (
              <TouchableOpacity onPress={handleAddAddressDirect}>
                <AppText style={styles.addAddressLink}>Add address</AppText>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <>
            {visibleSavedAddresses.map((saved) => {
              const distM =
                referenceCoords != null
                  ? distanceMeters(
                      referenceCoords.latitude,
                      referenceCoords.longitude,
                      saved.latitude,
                      saved.longitude
                    )
                  : null;
              const isSelected = saved.id === matchedSavedIdForPill;
              const openEdit = () => {
                pushAddressOnce(() => {
                  router.push({
                    pathname: "/location-address",
                    params: {
                      latitude: String(saved.latitude),
                      longitude: String(saved.longitude),
                      addressId: String(saved.id),
                      primary: saved.label ?? saved.fullAddress.slice(0, 40),
                      ...forwardParams,
                    },
                  });
                });
              };
              return (
                <SavedAddressLocationCard
                  key={saved.id}
                  address={saved}
                  distanceM={distM}
                  liveCoords={coords}
                  isSelected={isSelected}
                  loading={savedAddressLoading === saved.id}
                  disabled={savedAddressLoading !== null}
                  onPress={() => handleSelectSaved(saved)}
                  onOptions={() => setOptionsAddress(saved)}
                  onShare={async () => {
                    try {
                      await shareAddressViaLink(saved);
                    } catch {
                      Alert.alert("Share failed", "Could not create address link. Please try again.");
                    }
                  }}
                  onCamera={openEdit}
                />
              );
            })}
            {hasMoreSaved ? (
              <TouchableOpacity
                style={styles.seeMoreBtn}
                onPress={() => setSavedExpanded((v) => !v)}
                activeOpacity={0.85}
              >
                <AppText style={styles.seeMoreText}>{savedExpanded ? "see less" : "see more"}</AppText>
                <Ionicons
                  name={savedExpanded ? "chevron-up" : "chevron-down"}
                  size={16}
                  color={TEXT_GRAY}
                />
              </TouchableOpacity>
            ) : null}
          </>
        )}

        {!searchQuery.trim() && referenceCoords && !nearbyLoading && nearbyPlaces.length > 0 ? (
          <>
            <View style={styles.sectionDividerRow}>
              <AppText style={styles.sectionHeading}>NEARBY LOCATIONS</AppText>
              <View style={styles.sectionDividerLine} />
            </View>
            <View style={styles.nearbyList}>
              {nearbyPlaces.map((place, index) => {
                const distM =
                  place.latitude != null && place.longitude != null
                    ? distanceMeters(
                        referenceCoords.latitude,
                        referenceCoords.longitude,
                        place.latitude,
                        place.longitude
                      )
                    : null;
                return (
                  <TouchableOpacity
                    key={`${place.primary}-${place.latitude}-${index}`}
                    style={[
                      styles.nearbyRow,
                      index === nearbyPlaces.length - 1 && styles.nearbyRowLast,
                    ]}
                    onPress={() => handleSelectNearbyPlace(place)}
                    disabled={resolvingSearchPlace}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="location" size={22} color={BRAND} style={styles.nearbyPin} />
                    <View style={styles.nearbyTextWrap}>
                      <AppText style={styles.nearbySubtitle} numberOfLines={2}>
                        {place.fullAddress || place.primary}
                      </AppText>
                      {distM != null ? (
                        <AppText style={styles.nearbyAwaySubtext}>{formatDistanceAway(distM)}</AppText>
                      ) : null}
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={TEXT_GRAY} />
                  </TouchableOpacity>
                );
              })}
            </View>
          </>
        ) : null}

        {showRecentSearches && (
          <>
            <View style={[styles.sectionHeadRow, { justifyContent: "space-between" }]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Ionicons name="time-outline" size={14} color={BRAND} />
                <AppText style={styles.sectionHeading}>RECENT SEARCHES</AppText>
              </View>
              <TouchableOpacity onPress={clearRecentLocations} hitSlop={8}>
                <AppText style={styles.clearAllText}>Clear All</AppText>
              </TouchableOpacity>
            </View>
            <View style={styles.recentSearchList}>
              {recentSearchList.map((item, index) => (
                <TouchableOpacity
                  key={`${item.latitude}-${item.longitude}-${item.primary}-${index}`}
                  style={[
                    styles.recentSearchRow,
                    index === recentSearchList.length - 1 && styles.recentSearchRowLast,
                  ]}
                  onPress={() => handleSelectRecentSearch(item)}
                  activeOpacity={0.85}
                >
                  <View style={styles.recentSearchLeft}>
                    <Ionicons name="time-outline" size={18} color="#667085" />
                    <View style={styles.recentSearchTextWrap}>
                      <AppText style={styles.recentSearchTitle} numberOfLines={1}>
                        {item.primary}
                      </AppText>
                      <AppText style={styles.recentSearchSubtitle} numberOfLines={2}>
                        {item.fullAddress ?? item.primary}
                      </AppText>
                    </View>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={TEXT_GRAY} />
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}

      </ScrollView>
      </View>
      <WeatherDetailsSheet
        visible={weatherSheetVisible}
        weather={weather}
        onClose={() => setWeatherSheetVisible(false)}
      />
      <AddressOptionsBottomSheet
        visible={optionsAddress != null}
        onClose={() => setOptionsAddress(null)}
        onEdit={() => {
          if (!optionsAddress) return;
          const saved = optionsAddress;
          setOptionsAddress(null);
          pushAddressOnce(() => {
            router.push({
              pathname: "/location-address",
              params: {
                latitude: String(saved.latitude),
                longitude: String(saved.longitude),
                addressId: String(saved.id),
                primary: saved.label ?? saved.fullAddress.slice(0, 40),
                ...forwardParams,
              },
            });
          });
        }}
        onDelete={() => {
          const saved = optionsAddress;
          if (!saved) return;
          setOptionsAddress(null);
          Alert.alert("Delete address?", "Remove this saved address?", [
            { text: "Cancel", style: "cancel" },
            {
              text: "Delete",
              style: "destructive",
              onPress: async () => {
                try {
                  await addressService.deleteAddress(saved.id);
                  await queryClient.invalidateQueries({ queryKey: ["addresses"] });
                  await queryClient.invalidateQueries({ queryKey: ["active-location"] });
                  const { applyActiveLocationFromBackend } = await import(
                    "@/lib/applyActiveLocationFromBackend"
                  );
                  await applyActiveLocationFromBackend(queryClient);
                  const { promptCartIfLocationBrokeServiceability } = await import(
                    "@/lib/promptCartIfLocationBrokeServiceability"
                  );
                  void promptCartIfLocationBrokeServiceability(queryClient);
                } catch {
                  Alert.alert("Could not delete", "Please try again.");
                }
              },
            },
          ]);
        }}
      />
      <AddressConfirmBottomSheet
        visible={!!confirmAddress}
        address={confirmAddress}
        onConfirm={async () => {
          const addr = confirmAddress;
          if (!addr) return;
          setConfirmAddress(null);
          await applySavedAddress(addr);
        }}
        onCancel={() => setConfirmAddress(null)}
      />
      <NearbyLocationConfirmBottomSheet
        visible={!!pendingNearbyPlace}
        place={pendingNearbyPlace}
        loading={resolvingSearchPlace}
        onConfirm={() => {
          const place = pendingNearbyPlace;
          if (!place) return;
          void applyNearbyPlace(place);
        }}
        onCancel={() => setPendingNearbyPlace(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: BG },
  header: {
    backgroundColor: CARD_BG,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
    minHeight: 28,
  },
  backBtn: { width: 32, height: 32, alignItems: "flex-start", justifyContent: "center" },
  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: TITLE_DARK,
    letterSpacing: -0.2,
  },
  headerRight: { width: 32 },
  searchBarWrap: { paddingHorizontal: 0 },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CARD_BG,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderWidth: 1,
    borderColor: BORDER_SUBTLE,
  },
  searchInput: {
    flex: 1,
    marginLeft: 10,
    fontSize: 15,
    color: TITLE_DARK,
    paddingVertical: 0,
  },
  scroll: { flex: 1, backgroundColor: BG },
  scrollContent: { paddingHorizontal: 16, paddingTop: 12 },
  sectionBox: {
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  sectionHeadRowBorder: {
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    marginTop: 16,
  },
  actionPanel: {
    backgroundColor: CARD_BG,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BORDER,
    marginBottom: 10,
    overflow: "hidden",
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: DIVIDER,
  },
  actionRowLast: { borderBottomWidth: 0 },
  actionRowRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  actionLeft: { flexDirection: "row", alignItems: "center", gap: 12, flex: 1, marginRight: 10 },
  selectedPillAction: {
    backgroundColor: BRAND,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  actionTitle: { fontSize: 15, fontWeight: "700", color: TITLE_DARK, lineHeight: 20 },
  optionTextWrap: { flex: 1, marginLeft: 0 },
  optionSub: {
    fontSize: 11,
    color: TEXT_MUTED,
    marginTop: 3,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    lineHeight: 14,
  },
  chevronWrap: { padding: 4 },
  sectionHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
    marginBottom: 10,
  },
  sectionHeading: {
    fontSize: 11,
    fontWeight: "700",
    color: TEXT_MUTED,
    letterSpacing: 0.9,
  },
  sectionDividerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 16,
    marginBottom: 10,
    gap: 12,
  },
  sectionDividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: BORDER,
  },
  savedCard: {
    backgroundColor: CARD_BG,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: BORDER,
  },
  savedCardTop: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  savedCardLeftCol: {
    width: 44,
    alignItems: "center",
    marginRight: 12,
    paddingTop: 2,
  },
  savedDistance: {
    fontSize: 10,
    fontWeight: "600",
    color: TEXT_GRAY,
    marginTop: 6,
    textAlign: "center",
    lineHeight: 13,
  },
  savedCardBody: {
    flex: 1,
    minWidth: 0,
  },
  savedAddressTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: TITLE_DARK,
    flex: 1,
    lineHeight: 20,
  },
  badgeCurrent: {
    alignSelf: "flex-start",
    backgroundColor: "#DCFCE7",
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 5,
  },
  badgeCurrentText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#15803D",
  },
  badgeSaved: {
    alignSelf: "flex-start",
    backgroundColor: "#F1F5F9",
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 5,
  },
  badgeSavedText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#64748B",
  },
  savedAddressLine: {
    fontSize: 13,
    color: TEXT_GRAY,
    marginTop: 4,
    lineHeight: 18,
  },
  savedPhoneLine: {
    fontSize: 12,
    color: TEXT_GRAY,
    marginTop: 8,
    lineHeight: 16,
  },
  savedActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 8,
    marginTop: 12,
  },
  savedActionBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: BORDER_SUBTLE,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: CARD_BG,
  },
  unselectedRadio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: "#D1D5DB",
    backgroundColor: CARD_BG,
  },
  seeMoreBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 12,
    marginBottom: 4,
    borderWidth: 1,
    borderColor: BORDER_SUBTLE,
    borderRadius: 12,
    backgroundColor: CARD_BG,
  },
  seeMoreText: {
    fontSize: 13,
    fontWeight: "500",
    color: TEXT_GRAY,
    textTransform: "lowercase",
  },
  nearbyLoadingWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 16,
    paddingHorizontal: 4,
  },
  nearbyLoadingText: { fontSize: 13, color: TEXT_GRAY },
  nearbyEmptyText: {
    fontSize: 13,
    color: TEXT_GRAY,
    paddingVertical: 12,
    paddingHorizontal: 4,
  },
  nearbyList: {
    marginBottom: 12,
  },
  nearbyRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DIVIDER,
  },
  nearbyRowLast: { borderBottomWidth: 0 },
  nearbyPin: {
    marginRight: 12,
  },
  nearbyTextWrap: { flex: 1, minWidth: 0, marginRight: 8 },
  nearbyAwaySubtext: {
    fontSize: 12,
    color: TEXT_GRAY,
    marginTop: 2,
  },
  nearbySubtitle: {
    fontSize: 14,
    color: TITLE_DARK,
    lineHeight: 20,
  },
  addressCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CARD_BG,
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: BORDER,
  },
  addressCardBorder: {
    borderWidth: 0,
  },
  addressCardLeft: { flex: 1, flexDirection: "row" },
  addressIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  addressCardContent: { flex: 1, marginLeft: 14 },
  addressMetaRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2, flexWrap: "wrap" },
  addressMeta: { fontSize: 12, color: TEXT_GRAY },
  distanceBadge: { fontSize: 12, color: BRAND, fontWeight: "600" },
  distanceRow: { flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 4 },
  addressDistance: { fontSize: 12, color: BRAND, fontWeight: "600" },
  addressLabel: { fontSize: 16, fontWeight: "600", color: TITLE_DARK },
  addressLabelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  cardRight: { alignItems: "flex-end", justifyContent: "flex-start", marginLeft: 8, minWidth: 34 },
  moreBtn: { padding: 2 },
  selectedPillRight: {
    backgroundColor: BRAND,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  selectedPillRightText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  addressLabelMatch: { color: BRAND, textDecorationLine: "underline" },
  addressLine: { fontSize: 13, color: TEXT_GRAY, marginTop: 2, lineHeight: 18 },
  phoneRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 },
  addressPhone: { fontSize: 12, color: TEXT_GRAY },
  searchLoadingWrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 20,
    gap: 10,
  },
  searchLoadingText: { fontSize: 14, color: TEXT_GRAY },
  searchResultsWrap: { marginBottom: 8 },
  emptySaved: { paddingVertical: 32, alignItems: "center" },
  emptyIconWrap: { marginBottom: 12 },
  emptySavedText: { fontSize: 14, color: TEXT_GRAY, textAlign: "center" },
  addAddressLink: { fontSize: 15, color: BRAND, fontWeight: "600", marginTop: 10 },
  clearAllText: { fontSize: 12, fontWeight: "700", color: BRAND },
  recentSearchList: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 12,
    marginBottom: 12,
    overflow: "hidden",
  },
  recentSearchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  recentSearchRowLast: { borderBottomWidth: 0 },
  recentSearchLeft: { flexDirection: "row", alignItems: "center", flex: 1, marginRight: 10 },
  recentSearchTextWrap: { marginLeft: 10, flex: 1 },
  recentSearchTitle: { fontSize: 14, fontWeight: "700", color: "#111827" },
  recentSearchSubtitle: { fontSize: 12, color: "#334155", marginTop: 2 },
});
