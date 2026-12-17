/**
 * Full address form after confirming pin on map.
 * Reverse-geocode auto-fills city/state/pincode; Home/Work uniqueness; 500m nearby check; double-tap guard.
 */

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { AppText } from "@/components/AppText";

import { View, TextInput, TouchableOpacity, StyleSheet, KeyboardAvoidingView, Keyboard, Platform, ScrollView, FlatList, ActivityIndicator, Alert, Modal, Pressable, Animated, Easing, Image, useWindowDimensions, Dimensions, type KeyboardEvent, type NativeSyntheticEvent, type NativeScrollEvent } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Contacts from "expo-contacts";
import * as Location from "expo-location";
import {
  acquireProgressivePosition,
  getFastPosition,
  withTimeout,
  type ProgressiveAcquisition,
} from "@gatimitra/expo-location-kit";
import { MapboxWebPannableMap, type MapRegion } from "@/components/maps/MapboxWebPannableMap";
import type { CustomerMapRef } from "@/lib/customer-map-handle";
import { addressService, type Address } from "@/services/address.service";
import {
  reverseGeocode,
  searchPlacesEnriched,
  resolveMapboxEnrichedPlace,
  geocodeAddressToCoord,
  MAPBOX_SEARCH_DEBOUNCE_MS,
  isPincodeSearchMode,
  getRoadDistance,
  getRoadDistancesFrom,
  isUnresolvedReverseResult,
  type EnrichedPlaceResult,
  type ReverseGeocodeResult,
} from "@/services/location.service";
import { profileService } from "@/services/profile.service";
import { getStoreDeliveryQuote } from "@/services/distance.service";
import { useLocationStore, type LocationSource } from "@/store/locationStore";
import { useCheckoutAddressHandoffStore } from "@/store/checkoutAddressHandoffStore";
import { useCartStore } from "@/store/cartStore";
import { invalidateFoodHomeLocationQueries } from "@/lib/invalidateFoodHomeLocationQueries";
import { isValidMapCoordinate, parseMapCoordParam, resolveMapCenter } from "@/lib/map-coordinates";
import { textIncludes } from "@/lib/safe-text";
import { useRecentLocationStore } from "@/store/recentLocationStore";
import { GatiMitraColors } from "@/constants/gatimitra";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import { useCookingSheetKeyboardDock } from "@/hooks/useCookingSheetKeyboardDock";

const NEARBY_RADIUS_METERS = 500;
const CHECKOUT_QUOTE_WAIT_MS = 2_500;
const PIN_UPDATE_WAIT_MS = 2_500;
/** A better fix moves the pin only if it differs by at least this. */
const USE_CURRENT_MIN_MOVE_M = 15;
/** The pin counts as moved by the user once it leaves where we last put it by this much. */
const USE_CURRENT_USER_MOVED_M = 30;
const USE_CURRENT_FIRST_FIX_WAIT_MS = 8_000;
const BRAND = GatiMitraColors.splashMint;
/** Fixed map strip height inside the scrollable address sheet (not sticky/compact). */
const MAP_STRIP_HEIGHT = 220;
/** Fallback until sticky CTA `onLayout` (btn + pads). */
const STICKY_CTA_FALLBACK_H = 88;

/** Best-effort split of saved `fullAddress` into flat/area lines using structured fields. */
function splitSavedAddressLines(addr: Address): { line1: string; line2: string } {
  const city = (addr.city ?? "").trim();
  const state = (addr.state ?? "").trim();
  const pin = (addr.pincode ?? "").trim();
  let rest = (addr.fullAddress ?? "").trim();
  if (city && state && pin) {
    const tail = `, ${city}, ${state}, ${pin}`.replace(/\s+/g, " ");
    const lower = rest.toLowerCase();
    const t = tail.toLowerCase();
    if (lower.endsWith(t)) rest = rest.slice(0, rest.length - tail.length).replace(/,\s*$/, "").trim();
  }
  const parts = rest.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return { line1: (addr.fullAddress || "—").trim(), line2: "" };
  return { line1: parts[0]!, line2: parts.slice(1).join(", ") };
}

/** Parse city/state/pincode from comma-separated Mapbox full address when context fields are missing. */
function inferAddressPartsFromFullAddress(
  fullAddress: string,
  hints?: { city?: string | null; state?: string | null; pincode?: string | null }
): { city?: string; state?: string; pincode?: string } {
  const parts = fullAddress
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && p !== "—" && p !== "-");
  const isPincode = (p: string) => /^\d{6}$/.test(p);
  const pinIdx = parts.findIndex(isPincode);
  const pincode = hints?.pincode?.trim() || (pinIdx >= 0 ? parts[pinIdx] : undefined);

  let state = hints?.state?.trim() || undefined;
  if (!state && pinIdx > 0) {
    const beforePin = parts[pinIdx - 1]!;
    const cityHint = hints?.city?.trim().toLowerCase();
    if (beforePin.toLowerCase() !== "india") {
      if (!cityHint || beforePin.toLowerCase() !== cityHint) {
        state = beforePin;
      } else if (pinIdx > 1) {
        state = parts[pinIdx - 2];
      }
    }
  }

  let city = hints?.city?.trim() || undefined;
  if (!city && state) {
    const stateIdx = parts.findIndex((p) => p.toLowerCase() === state!.toLowerCase());
    if (stateIdx > 0) city = parts[stateIdx - 1];
  }

  return { city, state, pincode };
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const BG = "#F5F7FA";
const CARD_BG = "#FFFFFF";
const TITLE_DARK = "#1A1A1A";
const TEXT_GRAY = "#6B7280";
const BORDER = "#E5E7EB";
const TEAL = "#14b8a6";
const DEFAULT_LAT = 20.5937;
const DEFAULT_LNG = 78.9629;
const INDIA_FALLBACK = { latitude: DEFAULT_LAT, longitude: DEFAULT_LNG };

function looksLikeBareCoordinates(text: string): boolean {
  return /^-?\d+\.\d{2,},\s*-?\d+\.\d{2,}$/.test(text.trim());
}

function formatDistanceShort(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "";
  if (meters < 1000) return `${Math.max(1, Math.round(meters))} m`;
  return `${(meters / 1000).toFixed(1)} km`;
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

function cleanDisplayName(value?: string | null): string | null {
  const text = value?.trim();
  if (!text || looksLikeBareCoordinates(text) || isPlaceholderLocationText(text)) return null;
  return text;
}

function formatCurrentLocationAddress(result: ReverseGeocodeResult | null | undefined): string | null {
  if (!result) return null;
  const candidates = [
    result.fullAddress,
    result.secondary,
    [result.primary, result.city, result.state].filter(Boolean).join(", "),
  ];
  for (const candidate of candidates) {
    const text = cleanDisplayName(candidate);
    if (text) return text;
  }
  return null;
}

type PrefilledField = "line2" | "city" | "state" | "pincode";
type DeviceContact = { id: string; name: string; phone: string };
type LocationListItem = {
  key: string;
  kind: "search" | "recent";
  title: string;
  subtitle: string;
  latitude: number;
  longitude: number;
  icon: "location-outline" | "time-outline";
  place?: EnrichedPlaceResult;
};

function SheetSkeleton({ opacity }: { opacity: Animated.AnimatedInterpolation<number> }) {
  return (
    <View>
      <Animated.View style={[styles.skeletonLine, { opacity, width: "44%", height: 14, marginBottom: 12 }]} />
      <Animated.View style={[styles.skeletonLine, { opacity, height: 44, marginBottom: 10 }]} />
      <Animated.View style={[styles.skeletonLine, { opacity, height: 44, marginBottom: 10 }]} />
      <Animated.View style={[styles.skeletonLine, { opacity, height: 44, marginBottom: 10 }]} />
      <Animated.View style={[styles.skeletonLine, { opacity, height: 44, marginBottom: 10 }]} />
      <Animated.View style={[styles.skeletonLine, { opacity, height: 44, marginBottom: 10 }]} />
      <Animated.View style={[styles.skeletonLine, { opacity, height: 44, marginBottom: 10 }]} />
    </View>
  );
}

export default function LocationAddressScreen() {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const mapStripHeight = Math.round(Math.min(260, Math.max(200, windowHeight * 0.28)));
  const sheetScrollRef = useRef<ScrollView>(null);
  const fieldAnchorRefs = useRef<Record<string, View | null>>({});
  const scrollOffsetRef = useRef(0);
  const stickyCtaHeightRef = useRef(STICKY_CTA_FALLBACK_H);
  const formKeyboardInsetRef = useRef(0);
  /** Extra bottom inset when OS did not already resize the window for the keyboard. */
  const [formKeyboardInset, setFormKeyboardInset] = useState(0);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [stickyCtaHeight, setStickyCtaHeight] = useState(STICKY_CTA_FALLBACK_H);
  const router = useRouter();
  const queryClient = useQueryClient();
  const submittingRef = useRef(false);
  const storeCoords = useLocationStore((s) => s.coords);
  const locationSource = useLocationStore((s) => s.locationSource);
  const storeAddress = useLocationStore((s) => s.address);

  const params = useLocalSearchParams<{
    latitude?: string;
    longitude?: string;
    primary?: string;
    fullAddress?: string;
    fromOnboarding?: string;
    afterSaveReturn?: string;
    addressId?: string;
  }>();

  const editAddressId = useMemo(() => {
    const raw = params.addressId;
    if (raw == null || raw === "") return null;
    const n = parseInt(String(raw), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [params.addressId]);

  const isEditMode = editAddressId != null;

  const fallbackCenter = resolveMapCenter(
    storeCoords?.latitude ?? DEFAULT_LAT,
    storeCoords?.longitude ?? DEFAULT_LNG,
    INDIA_FALLBACK
  );
  const parsedLat = parseMapCoordParam(params.latitude, fallbackCenter.latitude);
  const parsedLng = parseMapCoordParam(params.longitude, fallbackCenter.longitude);
  const { latitude: initialLat, longitude: initialLon } = resolveMapCenter(
    parsedLat,
    parsedLng,
    fallbackCenter
  );
  const fromOnboarding = params.fromOnboarding === "1";
  const returnToCheckout = params.afterSaveReturn === "checkout";

  const finishAddressFlow = () => {
    if (fromOnboarding) {
      router.replace("/(onboarding)/permissions");
      return;
    }
    if (returnToCheckout) {
      router.replace("/checkout");
      return;
    }
    if (params.afterSaveReturn === "parcel") {
      router.replace("/home/service/parcels");
      return;
    }
    router.replace("/(tabs)/");
  };
  const mapRef = useRef<CustomerMapRef | null>(null);
  const editSeedAppliedRef = useRef(false);
  const editBaselineRef = useRef<{ lat: number; lon: number } | null>(null);
  const addressSavedRef = useRef(false);
  const locationSnapshotRef = useRef<{
    address: ReverseGeocodeResult;
    coords: { latitude: number; longitude: number };
    source: LocationSource | null;
  } | null>(null);
  const [mapCenter, setMapCenter] = useState({ latitude: initialLat, longitude: initialLon });
  const mapCenterRef = useRef(mapCenter);
  mapCenterRef.current = mapCenter;
  const mapCoordRafRef = useRef<number | null>(null);
  const mapInitialRegion = useRef({
    latitude: initialLat,
    longitude: initialLon,
    latitudeDelta: 0.008,
    longitudeDelta: 0.008,
  }).current;
  /** When true, skip reverse-geocode so saved city/state/pin are not overwritten until the user moves the pin. */
  const [editGeoLocked, setEditGeoLocked] = useState(isEditMode);

  useEffect(() => {
    setEditGeoLocked(isEditMode);
    if (!isEditMode) {
      editSeedAppliedRef.current = false;
      editBaselineRef.current = null;
    }
  }, [isEditMode]);

  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [pincode, setPincode] = useState("");
  const [landmark, setLandmark] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactMobile, setContactMobile] = useState("");
  const [label, setLabel] = useState<"Home" | "Work" | "Other">("Home");
  const [customLabel, setCustomLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [geocodeLoading, setGeocodeLoading] = useState(true);
  const [error, setError] = useState("");
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [prefilled, setPrefilled] = useState<Record<PrefilledField, boolean>>({
    line2: false,
    city: false,
    state: false,
    pincode: false,
  });
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsModalVisible, setContactsModalVisible] = useState(false);
  const [deviceContacts, setDeviceContacts] = useState<DeviceContact[]>([]);
  const [contactSearch, setContactSearch] = useState("");
  const [locationSearchVisible, setLocationSearchVisible] = useState(false);
  const { keyboardLift: locationSearchKeyboardLift, reset: resetLocationSearchKeyboard } =
    useCookingSheetKeyboardDock(locationSearchVisible);

  useEffect(() => {
    formKeyboardInsetRef.current = formKeyboardInset;
  }, [formKeyboardInset]);

  useEffect(() => {
    stickyCtaHeightRef.current = stickyCtaHeight;
  }, [stickyCtaHeight]);

  useEffect(() => {
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const onShow = (e: KeyboardEvent) => {
      if (locationSearchVisible || contactsModalVisible) return;
      setKeyboardOpen(true);

      const kbH = Math.max(0, Math.round(e.endCoordinates?.height ?? 0));
      // iOS never resizes the window for the keyboard — always lift the sticky Save bar.
      // Android adjustResize already shrinks the window; only lift when it did not.
      if (Platform.OS === "ios") {
        setFormKeyboardInset(kbH);
        return;
      }
      const winH = Dimensions.get("window").height;
      const screenH = Dimensions.get("screen").height;
      const alreadyResized = screenH - winH >= kbH * 0.55;
      setFormKeyboardInset(alreadyResized ? 0 : kbH);
    };
    const onHide = () => {
      setKeyboardOpen(false);
      setFormKeyboardInset(0);
    };

    const showSub = Keyboard.addListener(showEvt, onShow);
    const hideSub = Keyboard.addListener(hideEvt, onHide);
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [locationSearchVisible, contactsModalVisible]);

  const scrollFocusedFieldIntoView = useCallback((field: string) => {
    const run = () => {
      const anchor = fieldAnchorRefs.current[field];
      if (!anchor || !sheetScrollRef.current) return;
      anchor.measureInWindow((_x, y, _w, h) => {
        const winH = Dimensions.get("window").height;
        const kbInset = formKeyboardInsetRef.current;
        // Leave room above sticky Save (+ keyboard lift) so the field is fully editable.
        const clearGap = 28;
        const visibleBottom = winH - kbInset - stickyCtaHeightRef.current - clearGap;
        // Prefer the field in the upper half of the remaining viewport (not flush on Save).
        const comfortBottom = Math.min(visibleBottom, Math.round(winH * 0.42));
        const fieldBottom = y + h;
        const fieldTop = y;
        if (fieldBottom <= comfortBottom && fieldTop >= 12) return;
        const delta =
          fieldBottom > comfortBottom
            ? fieldBottom - comfortBottom
            : fieldTop < 12
              ? fieldTop - 12
              : 0;
        if (delta === 0) return;
        const nextY = Math.max(0, scrollOffsetRef.current + delta);
        sheetScrollRef.current?.scrollTo({ y: nextY, animated: true });
      });
    };
    requestAnimationFrame(() => {
      setTimeout(run, Platform.OS === "ios" ? 320 : 280);
    });
  }, []);

  // After keyboard opens / inset lands, re-scroll so the focused field clears Save + keypad.
  useEffect(() => {
    if (!focusedField || !keyboardOpen) return;
    scrollFocusedFieldIntoView(focusedField);
  }, [keyboardOpen, formKeyboardInset, focusedField, scrollFocusedFieldIntoView]);

  const focusAddressField = useCallback(
    (field: string) => {
      setFocusedField(field);
      scrollFocusedFieldIntoView(field);
    },
    [scrollFocusedFieldIntoView]
  );

  const onSheetScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
  }, []);

  const onStickyCtaLayout = useCallback((e: { nativeEvent: { layout: { height: number } } }) => {
    const h = Math.ceil(e.nativeEvent.layout.height);
    if (h > 0 && Math.abs(h - stickyCtaHeightRef.current) > 1) {
      stickyCtaHeightRef.current = h;
      setStickyCtaHeight(h);
    }
  }, []);

  const setFieldAnchorRef = useCallback((field: string, node: View | null) => {
    fieldAnchorRefs.current[field] = node;
  }, []);

  const stickyBottomPad = Math.max(insets.bottom, 12) + 5;
  /** Extra scroll room so Landmark / contact / Save-as can rise above the sticky Save (+ keyboard). */
  const formScrollBottomPad =
    stickyCtaHeight +
    Math.round(Math.max(160, windowHeight * (keyboardOpen ? 0.38 : 0.28))) +
    (formKeyboardInset > 0 ? Math.min(formKeyboardInset, 220) : 0);
  const [locationSearchQuery, setLocationSearchQuery] = useState("");
  const [locationSearchResults, setLocationSearchResults] = useState<EnrichedPlaceResult[]>([]);
  const [locationSearchLoading, setLocationSearchLoading] = useState(false);
  const [locationSearchUnavailable, setLocationSearchUnavailable] = useState(false);
  const [resolvingSearchPlace, setResolvingSearchPlace] = useState(false);
  const [resultRoadDistances, setResultRoadDistances] = useState<Record<string, number>>({});
  const [isCurrentLocationSheetLoading, setIsCurrentLocationSheetLoading] = useState(false);
  const [sheetCurrentLocationLabel, setSheetCurrentLocationLabel] = useState<string | null>(null);
  const [sheetCurrentLocationLoading, setSheetCurrentLocationLoading] = useState(false);
  const [distanceOrigin, setDistanceOrigin] = useState<{
    latitude: number;
    longitude: number;
    label: string;
  } | null>(null);
  const [pinDistance, setPinDistance] = useState<{
    meters: number;
    kind: "road" | "straight";
  } | null>(null);
  const [pinDistanceLoading, setPinDistanceLoading] = useState(false);
  const [pinnedPlaceName, setPinnedPlaceName] = useState<string | null>(() =>
    cleanDisplayName(typeof params.primary === "string" ? params.primary : "")
  );
  const [pinnedPlaceAddress, setPinnedPlaceAddress] = useState<string | null>(() =>
    cleanDisplayName(typeof params.fullAddress === "string" ? params.fullAddress : "")
  );
  const searchSelectionLockRef = useRef<{ lat: number; lon: number } | null>(
    cleanDisplayName(typeof params.primary === "string" ? params.primary : "") &&
      isValidMapCoordinate(initialLat, initialLon)
      ? { lat: initialLat, lon: initialLon }
      : null
  );

  const applyMapCenter = useCallback((latitude: number, longitude: number) => {
    mapCenterRef.current = { latitude, longitude };
    setMapCenter({ latitude, longitude });
    const lock = searchSelectionLockRef.current;
    if (lock && haversineMeters(lock.lat, lock.lon, latitude, longitude) >= 8) {
      searchSelectionLockRef.current = null;
    }
  }, []);

  const handleMapRegionChange = useCallback((region: MapRegion) => {
    const { latitude, longitude } = region;
    if (!isValidMapCoordinate(latitude, longitude)) return;
    mapCenterRef.current = { latitude, longitude };
    if (mapCoordRafRef.current != null) return;
    mapCoordRafRef.current = requestAnimationFrame(() => {
      mapCoordRafRef.current = null;
      applyMapCenter(mapCenterRef.current.latitude, mapCenterRef.current.longitude);
    });
  }, [applyMapCenter]);

  const handleMapRegionChangeComplete = useCallback(
    (region: MapRegion) => {
      const { latitude, longitude } = region;
      if (!isValidMapCoordinate(latitude, longitude)) return;
      if (mapCoordRafRef.current != null) {
        cancelAnimationFrame(mapCoordRafRef.current);
        mapCoordRafRef.current = null;
      }
      // User finished moving the pin — unlock edit geo lock and drop stale summary
      // so reverse-geocode can refresh street/city/state/pin (not only the map visual).
      if (isEditMode) setEditGeoLocked(false);
      setGeocodeLoading(true);
      setPinnedPlaceAddress(null);
      applyMapCenter(latitude, longitude);
    },
    [applyMapCenter, isEditMode]
  );
  const [doorImageLocalUri, setDoorImageLocalUri] = useState<string | null>(null);
  const [doorImageRemoteUrl, setDoorImageRemoteUrl] = useState<string | null>(null);
  const [doorImageUploading, setDoorImageUploading] = useState(false);
  const selectedLat = mapCenter.latitude;
  const selectedLon = mapCenter.longitude;
  const shimmer = useRef(new Animated.Value(0.45)).current;

  const canSaveAddress = useMemo(() => {
    if (isCurrentLocationSheetLoading) return false;
    if (!line1.trim()) return false;
    if (!city.trim() || !state.trim()) return false;
    const pc = pincode.trim();
    if (!pc || !/^\d{6}$/.test(pc)) return false;
    if (label === "Other" && !customLabel.trim()) return false;
    if (!Number.isFinite(selectedLat) || !Number.isFinite(selectedLon)) return false;
    return true;
  }, [
    isCurrentLocationSheetLoading,
    line1,
    city,
    state,
    pincode,
    label,
    customLabel,
    selectedLat,
    selectedLon,
  ]);
  const locationSearchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locationSearchAbortRef = useRef<AbortController | null>(null);
  const useCurrentSessionRef = useRef<ProgressiveAcquisition | null>(null);
  const programmaticCenterRef = useRef<{ latitude: number; longitude: number } | null>(null);
  const roadDistanceInflightRef = useRef<Set<string>>(new Set());
  const {
    items: recentLocations,
    addRecentLocation,
    getRecentLocationKeys,
    hydrate: hydrateRecentLocations,
    clearRecentLocations,
  } = useRecentLocationStore();

  const { data: savedAddresses = [] } = useQuery({
    queryKey: ["addresses"],
    queryFn: () => addressService.getAddresses(),
    retry: false,
  });

  const editTarget = useMemo(
    () => (editAddressId != null ? savedAddresses.find((a) => a.id === editAddressId) : undefined),
    [savedAddresses, editAddressId]
  );

  const hasHome = savedAddresses.some(
    (a) => (a.label ?? "").toLowerCase() === "home" && (!isEditMode || a.id !== editAddressId)
  );
  const hasWork = savedAddresses.some(
    (a) => (a.label ?? "").toLowerCase() === "work" && (!isEditMode || a.id !== editAddressId)
  );
  const liveMapAddress = [line2.trim(), city.trim(), state.trim(), pincode.trim()].filter(Boolean).join(", ");
  const getDistanceKey = (lat: number, lon: number) => `${lat.toFixed(5)},${lon.toFixed(5)}`;

  useEffect(() => {
    const state = useLocationStore.getState();
    if (state.coords && state.address) {
      locationSnapshotRef.current = {
        address: state.address,
        coords: state.coords,
        source: state.locationSource,
      };
    }
    return () => {
      if (!addressSavedRef.current && locationSnapshotRef.current) {
        const snap = locationSnapshotRef.current;
        useLocationStore.getState().setAddressAndCoords(snap.address, snap.coords, {
          source: snap.source ?? "selected",
        });
      }
    };
  }, []);

  const applyReverseResult = (result: ReverseGeocodeResult) => {
    const inferred = inferAddressPartsFromFullAddress(result.fullAddress, {
      city: result.city,
      state: result.state,
      pincode: result.pincode,
    });
    const resolvedCity = result.city?.trim() || inferred.city || "";
    const resolvedState = result.state?.trim() || inferred.state || "";
    const resolvedPincode = result.pincode?.trim() || inferred.pincode || "";

    if (resolvedCity) {
      setCity(resolvedCity);
      setPrefilled((p) => ({ ...p, city: true }));
    }
    if (resolvedState) {
      setState(resolvedState);
      setPrefilled((p) => ({ ...p, state: true }));
    }
    if (resolvedPincode) {
      setPincode(resolvedPincode);
      setPrefilled((p) => ({ ...p, pincode: true }));
    }
    if (result.secondary && result.secondary !== "—" && !looksLikeBareCoordinates(result.secondary)) {
      setLine2(result.secondary);
      setPrefilled((p) => ({ ...p, line2: true }));
    }
  };

  useEffect(() => {
    if (isEditMode && editGeoLocked) {
      setGeocodeLoading(false);
      return;
    }
    if (!isValidMapCoordinate(mapCenter.latitude, mapCenter.longitude)) {
      setGeocodeLoading(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setGeocodeLoading(true);
      reverseGeocode(mapCenter.longitude, mapCenter.latitude)
        .then((result) => {
          if (cancelled) return;
          // No answer: leave what is on screen, the form can still be filled in by hand.
          if (isUnresolvedReverseResult(result)) return;
          applyReverseResult(result);
          const lock = searchSelectionLockRef.current;
          const stillLocked =
            lock != null &&
            haversineMeters(lock.lat, lock.lon, mapCenter.latitude, mapCenter.longitude) < 8;
          // Always refresh the summary address from the new pin. Only keep the
          // search-picked primary title when the map barely moved (<8m).
          if (!stillLocked) {
            searchSelectionLockRef.current = null;
            const name = cleanDisplayName(result.primary);
            if (name) setPinnedPlaceName(name);
            else setPinnedPlaceName(null);
          }
          const addr = cleanDisplayName(result.fullAddress);
          if (addr) setPinnedPlaceAddress(addr);
          else setPinnedPlaceAddress(null);
        })
        .catch(() => {
          if (!cancelled) setError("Could not fetch location details.");
        })
        .finally(() => {
          if (!cancelled) setGeocodeLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mapCenter.latitude, mapCenter.longitude, isEditMode, editGeoLocked]);

  useEffect(() => {
    if (!isEditMode || editSeedAppliedRef.current) return;
    const addr = editTarget;
    if (!addr) return;
    editSeedAppliedRef.current = true;
    editBaselineRef.current = { lat: addr.latitude, lon: addr.longitude };
    setMapCenter({ latitude: addr.latitude, longitude: addr.longitude });
    const lines = splitSavedAddressLines(addr);
    setLine1(lines.line1);
    setLine2(lines.line2);
    if (addr.city) {
      setCity(addr.city);
      setPrefilled((p) => ({ ...p, city: true }));
    }
    if (addr.state) {
      setState(addr.state);
      setPrefilled((p) => ({ ...p, state: true }));
    }
    if (addr.pincode) {
      setPincode(addr.pincode);
      setPrefilled((p) => ({ ...p, pincode: true }));
    }
    setLandmark(addr.landmark ?? "");
    if (addr.contactName) setContactName(addr.contactName);
    if (addr.contactMobile) setContactMobile(addr.contactMobile);
    if (addr.deliveryDoorImageUrl) setDoorImageRemoteUrl(addr.deliveryDoorImageUrl);
    const lb = (addr.label ?? "").trim();
    if (lb.toLowerCase() === "home") setLabel("Home");
    else if (lb.toLowerCase() === "work") setLabel("Work");
    else {
      setLabel("Other");
      setCustomLabel(lb);
    }
    setGeocodeLoading(false);
    setError("");
    // An address saved with a broken pin stays unset until the user places it.
    if (!isValidMapCoordinate(addr.latitude, addr.longitude)) return;
    requestAnimationFrame(() => {
      mapRef.current?.animateToRegion?.(
        {
          latitude: addr.latitude,
          longitude: addr.longitude,
          latitudeDelta: 0.008,
          longitudeDelta: 0.008,
        }
      );
    });
  }, [isEditMode, editTarget]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const profile = await profileService.getProfile();
        if (cancelled) return;
        setContactName((prev) => (prev.trim() ? prev : (profile.full_name ?? "").trim()));
        setContactMobile((prev) => (prev.trim() ? prev : (profile.mobile_number ?? "").trim()));
      } catch {
        // Non-blocking fallback: user can still enter manually.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void hydrateRecentLocations();
  }, [hydrateRecentLocations]);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(shimmer, {
          toValue: 1,
          duration: 650,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(shimmer, {
          toValue: 0.45,
          duration: 650,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [shimmer]);

  const locationSearchProximity =
    distanceOrigin && isValidMapCoordinate(distanceOrigin.latitude, distanceOrigin.longitude)
      ? { latitude: distanceOrigin.latitude, longitude: distanceOrigin.longitude }
      : storeCoords && isValidMapCoordinate(storeCoords.latitude, storeCoords.longitude)
        ? { latitude: storeCoords.latitude, longitude: storeCoords.longitude }
        : isValidMapCoordinate(selectedLat, selectedLon)
          ? { latitude: selectedLat, longitude: selectedLon }
          : fallbackCenter;
  const locationSearchProximityRef = useRef(locationSearchProximity);
  locationSearchProximityRef.current = locationSearchProximity;
  // Rounded: a GPS wobble or a map pan must not restart a search in flight.
  const locationSearchProximityKey = `${locationSearchProximity.latitude.toFixed(2)},${locationSearchProximity.longitude.toFixed(2)}`;

  useEffect(() => {
    if (!locationSearchVisible) return;
    const query = locationSearchQuery.trim();
    const isPincode = isPincodeSearchMode(query);
    const minChars = isPincode ? 6 : 2;
    setLocationSearchUnavailable(false);

    if (query.length < minChars) {
      locationSearchAbortRef.current?.abort();
      setLocationSearchResults([]);
      setLocationSearchLoading(false);
      return;
    }

    // Loading from the first keystroke, so "No location found" never flashes during debounce.
    setLocationSearchLoading(true);
    if (locationSearchDebounceRef.current) clearTimeout(locationSearchDebounceRef.current);
    locationSearchDebounceRef.current = setTimeout(() => {
      locationSearchDebounceRef.current = null;
      locationSearchAbortRef.current?.abort();
      const controller = new AbortController();
      locationSearchAbortRef.current = controller;

      searchPlacesEnriched(query, {
        signal: controller.signal,
        proximity: locationSearchProximityRef.current,
        sessionContext: "add-address",
        recentLocationKeys: getRecentLocationKeys(),
        getLocalSuggestions: (text) => addressService.getLocationSearchSuggestions(text, 10),
        getCityAreas: (cityName) => addressService.getCityAreaSuggestions(cityName, 10),
        onPartialResults: (partial) => {
          if (!controller.signal.aborted) setLocationSearchResults(partial);
        },
      })
        .then((results) => {
          if (controller.signal.aborted) return;
          setLocationSearchResults(results);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setLocationSearchResults([]);
          setLocationSearchUnavailable(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLocationSearchLoading(false);
        });
    }, MAPBOX_SEARCH_DEBOUNCE_MS);

    return () => {
      if (locationSearchDebounceRef.current) clearTimeout(locationSearchDebounceRef.current);
      locationSearchAbortRef.current?.abort();
    };
  }, [locationSearchVisible, locationSearchQuery, locationSearchProximityKey, getRecentLocationKeys]);

  /** Baseline for "how far is this pin from the user": device GPS when allowed, else last coordinates in the app store. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { status } = await Location.getForegroundPermissionsAsync();
        if (status === "granted") {
          const pos = await getFastPosition({ lastKnownMaxAgeMs: 120_000, quickTimeoutMs: 3_000, mayShowUserSettingsDialog: false });
          if (!cancelled) {
            setDistanceOrigin({
              latitude: pos.latitude,
              longitude: pos.longitude,
              label: "your current location",
            });
            return;
          }
        }
      } catch {
        // fall through to store
      }
      if (cancelled) return;
      if (storeCoords?.latitude != null && storeCoords?.longitude != null) {
        setDistanceOrigin({
          latitude: storeCoords.latitude,
          longitude: storeCoords.longitude,
          label:
            locationSource === "selected"
              ? "your location in the app"
              : "your last used location",
        });
        return;
      }
      setDistanceOrigin(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [storeCoords?.latitude, storeCoords?.longitude, locationSource]);

  useEffect(() => {
    if (!locationSearchVisible) return;
    let cancelled = false;
    (async () => {
      setSheetCurrentLocationLoading(true);
      const instantLabel =
        locationSource === "current" ? formatCurrentLocationAddress(storeAddress) : null;
      if (instantLabel) setSheetCurrentLocationLabel(instantLabel);
      try {
        let lat: number | undefined = distanceOrigin?.latitude;
        let lon: number | undefined = distanceOrigin?.longitude;
        if (
          typeof lat !== "number" ||
          typeof lon !== "number" ||
          !isValidMapCoordinate(lat, lon)
        ) {
          const { status } = await Location.getForegroundPermissionsAsync();
          if (status === "granted") {
            const pos = await getFastPosition({ lastKnownMaxAgeMs: 120_000, quickTimeoutMs: 3_000, mayShowUserSettingsDialog: false });
            lat = pos.latitude;
            lon = pos.longitude;
            if (!cancelled && isValidMapCoordinate(lat, lon)) {
              setDistanceOrigin({
                latitude: lat,
                longitude: lon,
                label: "your current location",
              });
            }
          }
        }
        if (
          typeof lat !== "number" ||
          typeof lon !== "number" ||
          !isValidMapCoordinate(lat, lon) ||
          cancelled
        ) {
          return;
        }
        const result = await reverseGeocode(lon, lat);
        if (!cancelled && !isUnresolvedReverseResult(result)) {
          setSheetCurrentLocationLabel(
            formatCurrentLocationAddress(result) ?? instantLabel
          );
        }
      } catch {
        if (!cancelled) setSheetCurrentLocationLabel(instantLabel);
      } finally {
        if (!cancelled) setSheetCurrentLocationLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Only refresh the GPS address when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationSearchVisible]);

  useEffect(() => {
    if (
      !distanceOrigin ||
      !isValidMapCoordinate(selectedLat, selectedLon) ||
      !isValidMapCoordinate(distanceOrigin.latitude, distanceOrigin.longitude)
    ) {
      setPinDistance(null);
      setPinDistanceLoading(false);
      return;
    }
    let cancelled = false;
    setPinDistanceLoading(true);
    setPinDistance(null);
    getRoadDistance(
      distanceOrigin.longitude,
      distanceOrigin.latitude,
      selectedLon,
      selectedLat
    )
      .then(({ distanceMeters }) => {
        if (!cancelled) {
          setPinDistance({ meters: distanceMeters, kind: "road" });
        }
      })
      .catch(() => {
        if (cancelled) return;
        const meters = haversineMeters(
          distanceOrigin.latitude,
          distanceOrigin.longitude,
          selectedLat,
          selectedLon
        );
        setPinDistance({ meters, kind: "straight" });
      })
      .finally(() => {
        if (!cancelled) setPinDistanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    distanceOrigin?.latitude,
    distanceOrigin?.longitude,
    selectedLat,
    selectedLon,
  ]);

  const listDistanceOrigin = useMemo(() => {
    if (distanceOrigin && isValidMapCoordinate(distanceOrigin.latitude, distanceOrigin.longitude)) {
      return { latitude: distanceOrigin.latitude, longitude: distanceOrigin.longitude };
    }
    if (storeCoords && isValidMapCoordinate(storeCoords.latitude, storeCoords.longitude)) {
      return { latitude: storeCoords.latitude, longitude: storeCoords.longitude };
    }
    return null;
  }, [distanceOrigin, storeCoords]);

  const showingRecentLocations = locationSearchQuery.trim().length < 2;

  useEffect(() => {
    if (!locationSearchVisible || !listDistanceOrigin) return;
    const items =
      locationSearchQuery.trim().length >= 2
        ? locationSearchResults.slice(0, 8)
        : recentLocations
            .filter((item) => isValidMapCoordinate(item.latitude, item.longitude))
            .slice(0, 7);
    // One Matrix request for the whole list, not a Directions call per row.
    const pending = items.filter((item) => {
      if (!isValidMapCoordinate(item.latitude, item.longitude)) return false;
      const key = getDistanceKey(item.latitude, item.longitude);
      return resultRoadDistances[key] == null && !roadDistanceInflightRef.current.has(key);
    });
    if (pending.length === 0) return;
    const keys = pending.map((item) => getDistanceKey(item.latitude, item.longitude));
    keys.forEach((key) => roadDistanceInflightRef.current.add(key));
    void getRoadDistancesFrom(
      listDistanceOrigin,
      pending.map((item) => ({ longitude: item.longitude, latitude: item.latitude }))
    )
      .then((distances) => {
        const found: Record<string, number> = {};
        distances.forEach((meters, i) => {
          // Haversine still fills the label when routing has no answer.
          if (meters != null) found[keys[i]!] = meters;
        });
        if (Object.keys(found).length > 0) {
          setResultRoadDistances((prev) => ({ ...prev, ...found }));
        }
      })
      .finally(() => {
        keys.forEach((key) => roadDistanceInflightRef.current.delete(key));
      });
  }, [
    locationSearchVisible,
    locationSearchQuery,
    locationSearchResults,
    recentLocations,
    listDistanceOrigin,
    resultRoadDistances,
  ]);

  const handleSave = async () => {
    if (submittingRef.current) return;
    if (!line1.trim()) {
      setError("Please enter flat / house / building details.");
      return;
    }
    if (!isValidMapCoordinate(selectedLat, selectedLon)) {
      setError("The map pin is not set. Move the map to your exact location, then save.");
      return;
    }
    const cityVal = city.trim() || "—";
    const stateVal = state.trim() || "—";
    const pincodeVal = pincode.trim() || "—";

    const finalLabel = label === "Other" && customLabel.trim() ? customLabel.trim() : label;
    const fullAddress = [line1.trim(), line2.trim(), cityVal !== "—" ? cityVal : "", stateVal !== "—" ? stateVal : "", pincodeVal !== "—" ? pincodeVal : ""]
      .filter(Boolean)
      .join(", ");

    // Straight-line, on purpose. This ran one Directions request per saved address,
    // in sequence, before the save even started and with no spinner on screen.
    let savedWithin500m: Address | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const addr of savedAddresses) {
      if (isEditMode && addr.id === editAddressId) continue;
      const distanceMeters = haversineMeters(selectedLat, selectedLon, addr.latitude, addr.longitude);
      if (distanceMeters <= NEARBY_RADIUS_METERS && distanceMeters < bestDistance) {
        bestDistance = distanceMeters;
        savedWithin500m = addr;
      }
    }

    if (savedWithin500m) {
      Alert.alert(
        "Address nearby",
        `You already have a saved address "${savedWithin500m.label ?? "Address"}" very close to this location. Do you want to use it instead?`,
        [
          { text: "Use saved address", onPress: async () => {
            try {
              await addressService.setActiveLocation({
                latitude: savedWithin500m.latitude,
                longitude: savedWithin500m.longitude,
                address: savedWithin500m.fullAddress,
                addressId: savedWithin500m.id,
              });
              const primary = savedWithin500m.label ?? "Address";
              addressSavedRef.current = true;
              useLocationStore.getState().setAddressAndCoords(
                {
                  primary,
                  secondary: savedWithin500m.fullAddress.slice(0, 80),
                  fullAddress: savedWithin500m.fullAddress,
                },
                { latitude: savedWithin500m.latitude, longitude: savedWithin500m.longitude },
                { source: "selected" }
              );
              queryClient.invalidateQueries({ queryKey: ["addresses"] });
              queryClient.invalidateQueries({ queryKey: ["active-location"] });
              finishAddressFlow();
            } catch {
              setError("Could not set location.");
            }
          } },
          { text: "Save as new", style: "cancel", onPress: () => doSave(finalLabel, fullAddress, cityVal, stateVal, pincodeVal) },
        ]
      );
      return;
    }

    await doSave(finalLabel, fullAddress, cityVal, stateVal, pincodeVal);
  };

  const pickDoorImage = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("Permission required", "Allow photo access to add a door/building image.");
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.85,
        allowsMultipleSelection: false,
      });
      if (res.canceled || !res.assets?.[0]) return;
      setDoorImageLocalUri(res.assets[0].uri);
    } catch {
      Alert.alert("Could not open gallery", "Try again or choose another image.");
    }
  };

  /**
   * Runs after the address is saved and does not hold up leaving the screen. A failed
   * photo must never report a successful save as failed: a retry would create a duplicate.
   */
  const uploadPendingDoorImage = (addressId: number) => {
    if (!doorImageLocalUri) return;
    const filename =
      doorImageLocalUri.split("/").pop() || `door-${Date.now()}.jpg`;
    setDoorImageUploading(true);
    void addressService
      .uploadDoorImage(addressId, {
        uri: doorImageLocalUri,
        name: filename,
        mimeType: "image/jpeg",
      })
      .then((url) => {
        setDoorImageRemoteUrl(url);
        setDoorImageLocalUri(null);
        void queryClient.invalidateQueries({ queryKey: ["addresses"] });
      })
      .catch(() => {
        Alert.alert(
          "Photo not uploaded",
          "Your address was saved, but the door photo could not be uploaded. You can add it by editing the address."
        );
      })
      .finally(() => setDoorImageUploading(false));
  };

  /** Lists refresh behind the navigation; the user should not wait on six refetches. */
  const refreshAfterSave = () => {
    for (const queryKey of [
      ["addresses"],
      ["active-location"],
      ["store-delivery-quote"],
      ["billing-calculate"],
      ["billing-checkout-offers"],
      ["checkout-route-distance"],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  /**
   * Wait for the server pin, so the refresh that follows reads the new address, but never
   * for long and never failing: the save has already succeeded by this point.
   */
  const settlePinUpdate = (pending: Promise<unknown>) =>
    withTimeout(pending, PIN_UPDATE_WAIT_MS).catch(() => undefined);

  /** Checkout can quote the address itself, so a slow answer here is not worth waiting on. */
  const settleServiceability = (pending: Promise<boolean | undefined>) =>
    withTimeout(pending, CHECKOUT_QUOTE_WAIT_MS).catch(() => undefined);

  const doSave = async (
    finalLabel: string,
    fullAddress: string,
    cityVal: string,
    stateVal: string,
    pincodeVal: string
  ) => {
    if (submittingRef.current) return;
    setError("");
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const checkoutMerchantId = returnToCheckout
        ? useCartStore.getState().merchantId
        : null;
      // Resolve serviceability in parallel with save so checkout can select the
      // new address immediately after navigation without another blocking quote.
      const checkoutServiceabilityPromise: Promise<boolean | undefined> =
        checkoutMerchantId
          ? getStoreDeliveryQuote({
              storeId: checkoutMerchantId,
              drop: {
                lat: selectedLat,
                lng: selectedLon,
                pincode: pincodeVal === "—" ? null : pincodeVal,
                city: cityVal === "—" ? null : cityVal,
              },
              serviceType: "FOOD",
              skipCache: true,
            })
              .then((quote) => quote.serviceable)
              .catch(() => undefined)
          : Promise.resolve(undefined);

      if (isEditMode && editAddressId != null) {
        await addressService.updateAddress(editAddressId, {
          label: finalLabel,
          fullAddress,
          landmark: landmark.trim() || null,
          city: cityVal === "—" ? null : cityVal,
          state: stateVal === "—" ? null : stateVal,
          pincode: pincodeVal === "—" ? null : pincodeVal,
          country: "IN",
          latitude: selectedLat,
          longitude: selectedLon,
          contactName: contactName.trim() || null,
          contactMobile: contactMobile.trim() || null,
        });
        uploadPendingDoorImage(editAddressId);
        const boundLocally = useLocationStore.getState().sessionBoundAddressId === editAddressId;
        const activeLoc = boundLocally
          ? null
          : await addressService.getActiveLocation().catch(() => null);
        const isEditingActive = boundLocally || activeLoc?.addressId === editAddressId;
        if (isEditingActive) {
          // The edit itself is saved. A locked or failed pin update must not undo that.
          await settlePinUpdate(
            addressService.setActiveLocation({
              latitude: selectedLat,
              longitude: selectedLon,
              address: fullAddress,
              addressId: editAddressId,
            })
          );
          useLocationStore.getState().setAddressAndCoords(
            {
              primary: finalLabel,
              secondary: fullAddress.slice(0, 80),
              fullAddress,
              city: cityVal === "—" ? null : cityVal,
              state: stateVal === "—" ? null : stateVal,
              pincode: pincodeVal === "—" ? null : pincodeVal,
            },
            { latitude: selectedLat, longitude: selectedLon },
            {
              source: "selected",
              boundAddressId: editAddressId,
            }
          );
          void invalidateFoodHomeLocationQueries(queryClient);
          const { promptCartIfLocationBrokeServiceability } = await import(
            "@/lib/promptCartIfLocationBrokeServiceability"
          );
          void promptCartIfLocationBrokeServiceability(queryClient);
        }
        // Update the address cache synchronously before checkout regains focus.
        queryClient.setQueryData<Address[]>(["addresses"], (current = []) => {
          const next: Address = {
            id: editAddressId,
            label: finalLabel,
            fullAddress,
            landmark: landmark.trim() || null,
            city: cityVal === "—" ? null : cityVal,
            state: stateVal === "—" ? null : stateVal,
            pincode: pincodeVal === "—" ? null : pincodeVal,
            country: "IN",
            latitude: selectedLat,
            longitude: selectedLon,
            contactName: contactName.trim() || null,
            contactMobile: contactMobile.trim() || null,
            isDefault: current.find((a) => a.id === editAddressId)?.isDefault ?? true,
            isLastUsed: current.find((a) => a.id === editAddressId)?.isLastUsed ?? false,
            deliveryInstructionsList:
              current.find((a) => a.id === editAddressId)?.deliveryInstructionsList ?? [],
          };
          return current.some((a) => a.id === editAddressId)
            ? current.map((a) => (a.id === editAddressId ? { ...a, ...next } : a))
            : [next, ...current];
        });
        if (returnToCheckout) {
          useCheckoutAddressHandoffStore.getState().setPending({
            addressId: editAddressId,
            merchantId: checkoutMerchantId ?? null,
            serviceable: await settleServiceability(checkoutServiceabilityPromise),
            ts: Date.now(),
          });
        }
        refreshAfterSave();
        if (isEditingActive) {
          void invalidateFoodHomeLocationQueries(queryClient);
        }
        addressSavedRef.current = true;
        if (returnToCheckout) {
          finishAddressFlow();
        } else {
          router.back();
        }
        return;
      }

      const created = await addressService.addAddress({
        label: finalLabel,
        fullAddress,
        landmark: landmark.trim() || null,
        city: cityVal === "—" ? null : cityVal,
        state: stateVal === "—" ? null : stateVal,
        pincode: pincodeVal === "—" ? null : pincodeVal,
        country: "IN",
        latitude: selectedLat,
        longitude: selectedLon,
        // Newly-added addresses are ALWAYS marked default — the customer just
        // explicitly chose this location, so every consumer (home header,
        // checkout) should immediately use it without an extra tap. The server
        // automatically un-defaults the previous row in the same transaction.
        isDefault: true,
        contactName: contactName.trim() || null,
        contactMobile: contactMobile.trim() || null,
      });
      uploadPendingDoorImage(created.id);
      // The address now exists. A locked or failed pin update must not surface as a failed
      // save: the user would retry and create a duplicate. The local pin applies regardless.
      await settlePinUpdate(
        addressService.setActiveLocation({
          latitude: selectedLat,
          longitude: selectedLon,
          address: fullAddress,
          addressId: created.id,
        })
      );
      const reverseResult: ReverseGeocodeResult = {
        primary: line1.trim(),
        secondary: line2.trim(),
        fullAddress,
        city: cityVal === "—" ? null : cityVal,
        state: stateVal === "—" ? null : stateVal,
        pincode: pincodeVal === "—" ? null : pincodeVal,
      };
      addressSavedRef.current = true;
      useLocationStore.getState().setAddressAndCoords(
        reverseResult,
        { latitude: selectedLat, longitude: selectedLon },
        { source: "selected", boundAddressId: created.id }
      );
      const optimisticAddress: Address = {
        id: created.id,
        label: finalLabel,
        fullAddress,
        landmark: landmark.trim() || null,
        city: cityVal === "—" ? null : cityVal,
        state: stateVal === "—" ? null : stateVal,
        pincode: pincodeVal === "—" ? null : pincodeVal,
        country: "IN",
        latitude: selectedLat,
        longitude: selectedLon,
        contactName: contactName.trim() || null,
        contactMobile: contactMobile.trim() || null,
        deliveryInstructionsList: [],
        isDefault: true,
        isLastUsed: false,
      };
      queryClient.setQueryData<Address[]>(["addresses"], (current = []) => [
        optimisticAddress,
        ...current
          .filter((a) => a.id !== created.id)
          .map((a) => ({ ...a, isDefault: false })),
      ]);
      if (returnToCheckout) {
        useCheckoutAddressHandoffStore.getState().setPending({
          addressId: created.id,
          merchantId: checkoutMerchantId ?? null,
          serviceable: await settleServiceability(checkoutServiceabilityPromise),
          ts: Date.now(),
        });
      }
      refreshAfterSave();
      void invalidateFoodHomeLocationQueries(queryClient);
      finishAddressFlow();
    } catch (e: unknown) {
      const response = (e as { response?: { data?: { message?: string } } })?.response;
      setError(
        response?.data?.message ??
          (response
            ? "Could not save address. Please try again."
            : "No connection. Please check your internet and try again.")
      );
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  };

  const getInputStyle = (field: string, isPrefilled = false) => [
    styles.input,
    focusedField === field && styles.inputFocused,
    isPrefilled && styles.inputPrefilled,
  ];
  const filteredContacts = deviceContacts.filter((c) => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return true;
    return textIncludes(c.name, q) || textIncludes(c.phone, q);
  });
  const handleUseCurrentLocationOnMap = async () => {
    setIsCurrentLocationSheetLoading(true);
    useCurrentSessionRef.current?.stop();
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== "granted") {
        Alert.alert("Location not found", "Please enable location and try again.");
        return;
      }
      searchSelectionLockRef.current = null;
      programmaticCenterRef.current = null;

      // The pin moves on the first fix and sharpens as better ones arrive, unless the user
      // has started dragging it. This used to block on one Highest-accuracy reading, with
      // no timeout. The address labels follow from the map-center effect.
      const session = acquireProgressivePosition({
        lastKnownMaxAgeMs: 30_000,
        onFix: (fix) => {
          const placed = programmaticCenterRef.current;
          if (placed) {
            const center = mapCenterRef.current;
            const userMoved =
              haversineMeters(placed.latitude, placed.longitude, center.latitude, center.longitude) >
              USE_CURRENT_USER_MOVED_M;
            if (userMoved) {
              session.stop();
              return;
            }
            const improved =
              haversineMeters(placed.latitude, placed.longitude, fix.latitude, fix.longitude) >=
              USE_CURRENT_MIN_MOVE_M;
            if (!improved) return;
          }
          const next = { latitude: fix.latitude, longitude: fix.longitude };
          programmaticCenterRef.current = next;
          setDistanceOrigin({ ...next, label: "your current location" });
          setMapCenter(next);
          if (isEditMode) setEditGeoLocked(false);
          mapRef.current?.animateToRegion?.({
            ...next,
            latitudeDelta: 0.008,
            longitudeDelta: 0.008,
          });
        },
      });
      useCurrentSessionRef.current = session;
      const first = await withTimeout(session.firstFix, USE_CURRENT_FIRST_FIX_WAIT_MS).catch(() => null);
      if (!first) {
        setError("Could not get your location. Please try again or move the pin on the map.");
      }
    } catch {
      setError("Could not fetch current location details.");
    } finally {
      setIsCurrentLocationSheetLoading(false);
    }
  };

  useEffect(() => () => useCurrentSessionRef.current?.stop(), []);

  const handlePickFromContacts = async () => {
    setContactsModalVisible(true);
    try {
      setContactsLoading(true);
      const { status } = await Contacts.requestPermissionsAsync();
      if (status !== "granted") {
        setContactsModalVisible(false);
        Alert.alert("Permission required", "Please allow contacts permission to pick a contact.");
        return;
      }
      try {
        await profileService.updateProfile({ contacts_permission: true });
      } catch {
        // Non-blocking: contact picker should still work even if profile sync fails.
      }
      const res = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.PhoneNumbers],
        pageSize: 150,
      });
      const mapped: DeviceContact[] = (res.data ?? [])
        .map((c) => {
          const phone = c.phoneNumbers?.[0]?.number?.trim() ?? "";
          return {
            id: c.id,
            name: c.name?.trim() || "Unnamed contact",
            phone,
          };
        })
        .filter((c) => !!c.phone)
        .slice(0, 80);

      if (mapped.length === 0) {
        setContactsModalVisible(false);
        Alert.alert("No contacts", "No contacts with phone numbers found.");
        return;
      }
      setDeviceContacts(mapped);
    } catch {
      setContactsModalVisible(false);
      Alert.alert("Could not open contacts", "Please try again.");
    } finally {
      setContactsLoading(false);
    }
  };

  const applySearchedLocation = async (item: LocationListItem) => {
    if (resolvingSearchPlace) return;
    setResolvingSearchPlace(true);
    try {
      let latitude = item.latitude;
      let longitude = item.longitude;
      if (item.place) {
        let resolved = await resolveMapboxEnrichedPlace(item.place, "add-address");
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
        latitude = resolved.latitude;
        longitude = resolved.longitude;
      }
      if (!isValidMapCoordinate(latitude, longitude)) {
        Alert.alert(
          "Location unavailable",
          "Could not load map coordinates for this place. Try another search result."
        );
        return;
      }
      setIsCurrentLocationSheetLoading(false);
      const placeName =
        cleanDisplayName(item.title) ||
        cleanDisplayName(item.place?.primary) ||
        cleanDisplayName(item.subtitle);
      const placeAddress = cleanDisplayName(item.subtitle) || placeName;
      searchSelectionLockRef.current = { lat: latitude, lon: longitude };
      setPinnedPlaceName(placeName);
      setPinnedPlaceAddress(placeAddress);
      setMapCenter({ latitude, longitude });
      if (isEditMode) setEditGeoLocked(false);
      mapRef.current?.animateToRegion?.({
        latitude,
        longitude,
        latitudeDelta: 0.008,
        longitudeDelta: 0.008,
      });
      addRecentLocation({ latitude, longitude, primary: item.title, fullAddress: item.subtitle });
      closeLocationSearch();
    } finally {
      setResolvingSearchPlace(false);
    }
  };

  const closeLocationSearch = () => {
    Keyboard.dismiss();
    resetLocationSearchKeyboard();
    setLocationSearchVisible(false);
    setLocationSearchQuery("");
    setLocationSearchResults([]);
  };

  const locationListData: LocationListItem[] =
    locationSearchQuery.trim().length >= 2
      ? locationSearchResults.map((item, index) => ({
          key: `search-${index}-${item.primary}`,
          kind: "search" as const,
          title: item.primary,
          subtitle: item.fullAddress,
          latitude: item.latitude,
          longitude: item.longitude,
          icon: "location-outline" as const,
          place: item,
        }))
      : recentLocations
          .filter((item) => isValidMapCoordinate(item.latitude, item.longitude))
          .slice(0, 7)
          .map((item) => ({
            key: `recent-${item.latitude.toFixed(6)}-${item.longitude.toFixed(6)}-${item.primary}`,
            kind: "recent" as const,
            title: item.primary,
            subtitle: item.fullAddress || "Recent location",
            latitude: item.latitude,
            longitude: item.longitude,
            icon: "time-outline" as const,
          }));

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} hitSlop={12}>
          <Ionicons name="arrow-back" size={22} color={TITLE_DARK} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerSearchBar} onPress={() => setLocationSearchVisible(true)} activeOpacity={0.85}>
          <Ionicons name="search" size={18} color={TEAL} />
          <AppText style={styles.headerSearchText}>Search for area, street name...</AppText>
        </TouchableOpacity>
      </View>
      <View style={styles.sheet}>
        <ScrollView
          ref={sheetScrollRef}
          style={styles.sheetScroll}
          contentContainerStyle={[
            styles.sheetScrollContent,
            // Tall pad so Landmark / contact / Save-as can scroll fully above sticky Save + keyboard.
            { paddingBottom: formScrollBottomPad },
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="none"
          showsVerticalScrollIndicator={false}
          onScroll={onSheetScroll}
          scrollEventThrottle={16}
          nestedScrollEnabled
          automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        >
          <View style={styles.mapCard}>
            <View style={[styles.mapSlot, { height: mapStripHeight || MAP_STRIP_HEIGHT }]}>
              <MapboxWebPannableMap
                key={isEditMode && editAddressId != null ? `edit-addr-${editAddressId}` : "new-address-map"}
                ref={mapRef}
                style={StyleSheet.absoluteFillObject}
                initialRegion={mapInitialRegion}
                onRegionChange={handleMapRegionChange}
                onRegionChangeComplete={handleMapRegionChangeComplete}
              />
              <View style={styles.mapTooltipWrap} pointerEvents="none">
                <View style={styles.mapTooltip}>
                  <AppText style={styles.mapTooltipText}>Move pin to your exact delivery location</AppText>
                </View>
              </View>
              <View pointerEvents="none" style={styles.mapPinOverlay}>
                <Ionicons name="location" size={34} color={TEAL} />
              </View>
              <TouchableOpacity style={styles.mapUseCurrentPill} onPress={handleUseCurrentLocationOnMap} activeOpacity={0.85}>
                <Ionicons name="locate" size={15} color={TEAL} />
                <AppText style={styles.mapUseCurrentText}>Use current location</AppText>
              </TouchableOpacity>
            </View>
            <AppText style={styles.mapHint}>Move map to set exact delivery location</AppText>
          </View>

          <View style={styles.card}>
          <View style={styles.sheetHandle} />
          {isCurrentLocationSheetLoading ? (
            <SheetSkeleton opacity={shimmer.interpolate({ inputRange: [0.45, 1], outputRange: [0.45, 1] })} />
          ) : (
            <>
              <View style={styles.sectionHeadRow}>
                <Ionicons name="home-outline" size={15} color={TEAL} />
                <AppText style={styles.sectionTitle}>Address details</AppText>
              </View>

              <TouchableOpacity
                style={styles.summaryBox}
                onPress={() => setLocationSearchVisible(true)}
                activeOpacity={0.85}
              >
                <View style={styles.summaryRow}>
                  <Ionicons name="location" size={20} color={TEAL} style={styles.summaryPin} />
                  <View style={styles.summaryTextCol}>
                    {pinnedPlaceName &&
                    pinnedPlaceName !== (pinnedPlaceAddress || liveMapAddress) ? (
                      <AppText style={styles.summaryTitle} numberOfLines={1}>
                        {pinnedPlaceName}
                      </AppText>
                    ) : null}
                    <AppText style={styles.summaryText} numberOfLines={3}>
                      {geocodeLoading
                        ? "Updating location…"
                        : pinnedPlaceAddress || liveMapAddress || "Selected on map"}
                    </AppText>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={TEXT_GRAY} />
                </View>
              </TouchableOpacity>
              {pinDistanceLoading ? (
                <AppText style={styles.summaryDistanceTextMuted}>Calculating distance…</AppText>
              ) : pinDistance != null && distanceOrigin && pinDistance.meters >= 50 ? (
                <View style={styles.awayBanner}>
                  <AppText style={styles.awayBannerText}>
                    This address is{" "}
                    <AppText style={styles.awayBannerDistance}>
                      {formatDistanceShort(pinDistance.meters)}
                    </AppText>{" "}
                    away from your current location
                  </AppText>
                  <TouchableOpacity
                    style={styles.awayBannerAction}
                    onPress={() => void handleUseCurrentLocationOnMap()}
                    activeOpacity={0.85}
                  >
                    <AppText style={styles.awayBannerActionText}>Use current location</AppText>
                    <Ionicons name="chevron-forward" size={14} color={TEAL} />
                  </TouchableOpacity>
                </View>
              ) : !distanceOrigin ? (
                <AppText style={styles.summaryDistanceTextMuted}>
                  Allow location access to see distance from you to this pin.
                </AppText>
              ) : null}

              <View ref={(n) => setFieldAnchorRef("line1", n)} collapsable={false}>
              <AppText style={styles.label}>Flat / House / Building *</AppText>
          <TextInput
            style={getInputStyle("line1")}
            placeholder="e.g. Flat 501, Shyam Residency"
            placeholderTextColor={TEXT_GRAY}
            autoCapitalize="words"
            value={line1}
            onChangeText={setLine1}
            editable={!submitting}
            onFocus={() => focusAddressField("line1")}
            onBlur={() => setFocusedField(null)}
          />
              </View>

              <View ref={(n) => setFieldAnchorRef("line2", n)} collapsable={false}>
              <AppText style={styles.label}>Street / Area (optional)</AppText>
          <TextInput
            style={getInputStyle("line2", prefilled.line2)}
            placeholder="Area, street name"
            placeholderTextColor={TEXT_GRAY}
            autoCapitalize="words"
            value={line2}
            onChangeText={(text) => {
              setLine2(text);
              if (!text.trim()) setPrefilled((p) => ({ ...p, line2: false }));
            }}
            editable={!submitting}
            onFocus={() => focusAddressField("line2")}
            onBlur={() => setFocusedField(null)}
          />
              </View>

              <View style={styles.row}>
                <View style={styles.col} ref={(n) => setFieldAnchorRef("city", n)} collapsable={false}>
                  <AppText style={styles.label}>City *</AppText>
                  <TextInput
                    style={getInputStyle("city", prefilled.city)}
                    placeholder="City"
                    placeholderTextColor={TEXT_GRAY}
                    autoCapitalize="words"
                    value={city}
                    onChangeText={(text) => {
                      setCity(text);
                      if (!text.trim()) setPrefilled((p) => ({ ...p, city: false }));
                    }}
                    editable={!submitting}
                    onFocus={() => focusAddressField("city")}
                    onBlur={() => setFocusedField(null)}
                  />
                </View>
                <View style={styles.col} ref={(n) => setFieldAnchorRef("state", n)} collapsable={false}>
                  <AppText style={styles.label}>State *</AppText>
                  <TextInput
                    style={getInputStyle("state", prefilled.state)}
                    placeholder="State"
                    placeholderTextColor={TEXT_GRAY}
                    autoCapitalize="words"
                    value={state}
                    onChangeText={(text) => {
                      setState(text);
                      if (!text.trim()) setPrefilled((p) => ({ ...p, state: false }));
                    }}
                    editable={!submitting}
                    onFocus={() => focusAddressField("state")}
                    onBlur={() => setFocusedField(null)}
                  />
                </View>
              </View>

              <View style={styles.row}>
                <View style={styles.col} ref={(n) => setFieldAnchorRef("pincode", n)} collapsable={false}>
                  <AppText style={styles.label}>Pincode *</AppText>
                  <TextInput
                    style={getInputStyle("pincode", prefilled.pincode)}
                    placeholder="Pincode"
                    placeholderTextColor={TEXT_GRAY}
                    value={pincode}
                    onChangeText={(text) => {
                      setPincode(text);
                      if (!text.trim()) setPrefilled((p) => ({ ...p, pincode: false }));
                    }}
                    keyboardType="number-pad"
                    editable={!submitting}
                    onFocus={() => focusAddressField("pincode")}
                    onBlur={() => setFocusedField(null)}
                  />
                </View>
                <View style={styles.col} ref={(n) => setFieldAnchorRef("landmark", n)} collapsable={false}>
                  <AppText style={styles.label}>Landmark (optional)</AppText>
                  <TextInput
                    style={getInputStyle("landmark")}
                    placeholder="Nearby landmark"
                    placeholderTextColor={TEXT_GRAY}
                    autoCapitalize="words"
                    value={landmark}
                    onChangeText={setLandmark}
                    editable={!submitting}
                    onFocus={() => focusAddressField("landmark")}
                    onBlur={() => setFocusedField(null)}
                  />
                </View>
              </View>

              <View style={styles.sectionHeadRow}>
            <Ionicons name="person-outline" size={15} color={TEAL} />
            <AppText style={styles.sectionTitle}>Delivery contact</AppText>
            <TouchableOpacity
              style={styles.contactsBtn}
              onPress={handlePickFromContacts}
              disabled={contactsLoading || submitting}
            >
              {contactsLoading ? (
                <ActivityIndicator size="small" color={TEAL} />
              ) : (
                <AppText style={styles.contactsBtnText}>Pick from contacts</AppText>
              )}
            </TouchableOpacity>
              </View>

              <View style={styles.row}>
                <View style={styles.col} ref={(n) => setFieldAnchorRef("contactName", n)} collapsable={false}>
                  <AppText style={styles.label}>Contact name</AppText>
                  <TextInput
                    style={getInputStyle("contactName")}
                    placeholder="Receiver name"
                    placeholderTextColor={TEXT_GRAY}
                    autoCapitalize="words"
                    value={contactName}
                    onChangeText={setContactName}
                    editable={!submitting}
                    onFocus={() => focusAddressField("contactName")}
                    onBlur={() => setFocusedField(null)}
                  />
                </View>
                <View style={styles.col} ref={(n) => setFieldAnchorRef("contactMobile", n)} collapsable={false}>
                  <AppText style={styles.label}>Contact mobile</AppText>
                  <TextInput
                    style={getInputStyle("contactMobile")}
                    placeholder="Mobile number"
                    placeholderTextColor={TEXT_GRAY}
                    value={contactMobile}
                    onChangeText={setContactMobile}
                    keyboardType="phone-pad"
                    editable={!submitting}
                    onFocus={() => focusAddressField("contactMobile")}
                    onBlur={() => setFocusedField(null)}
                  />
                </View>
              </View>


              <AppText style={styles.doorImageLabel}>Door/building image (optional)</AppText>
              <Pressable style={styles.doorImageDashed} onPress={pickDoorImage} disabled={submitting || doorImageUploading}>
                {doorImageLocalUri || doorImageRemoteUrl ? (
                  <Image
                    source={{
                      uri:
                        doorImageLocalUri ??
                        toAbsoluteImageUrl(doorImageRemoteUrl) ??
                        undefined,
                    }}
                    style={styles.doorImagePreview}
                  />
                ) : (
                  <>
                    <Ionicons name="camera-outline" size={22} color={BRAND} />
                    <AppText style={styles.doorImageCta}>Add an image</AppText>
                  </>
                )}
                {doorImageUploading ? (
                  <View style={styles.doorImageUploading}>
                    <ActivityIndicator size="small" color={BRAND} />
                  </View>
                ) : null}
              </Pressable>
              <AppText style={styles.doorImageHelp}>
                This helps our delivery partners find your exact location faster
              </AppText>

              <View ref={(n) => setFieldAnchorRef("customLabel", n)} collapsable={false}>
              <AppText style={styles.label}>Save as</AppText>
              <View style={styles.chipRow}>
            {(["Home", "Work", "Other"] as const).map((opt) => {
              const disabled = (opt === "Home" && hasHome) || (opt === "Work" && hasWork) || submitting;
              return (
                <TouchableOpacity
                  key={opt}
                  style={[styles.chip, label === opt && styles.chipActive, disabled && styles.chipDisabled]}
                  onPress={() => !disabled && setLabel(opt)}
                  disabled={disabled}
                >
                  <AppText style={[styles.chipText, label === opt && styles.chipTextActive, disabled && styles.chipTextDisabled]}>
                    {opt}
                  </AppText>
                </TouchableOpacity>
              );
            })}
              </View>
              {label === "Other" && (
            <TextInput
              style={[...getInputStyle("customLabel"), { marginTop: 8 }]}
              placeholder="Label name (e.g. Mom's house)"
              placeholderTextColor={TEXT_GRAY}
              autoCapitalize="words"
              value={customLabel}
              onChangeText={setCustomLabel}
              editable={!submitting}
              onFocus={() => focusAddressField("customLabel")}
              onBlur={() => setFocusedField(null)}
            />
              )}
              </View>

          </>
          )}

          {error ? <AppText style={styles.errorText}>{error}</AppText> : null}

          </View>
        </ScrollView>
        <View
          style={[
            styles.stickyCtaWrap,
            {
              paddingBottom: stickyBottomPad,
              bottom: formKeyboardInset,
            },
          ]}
          onLayout={onStickyCtaLayout}
        >
          <TouchableOpacity
            style={[styles.primaryBtn, (submitting || !canSaveAddress) && styles.primaryBtnDisabled]}
            onPress={handleSave}
            disabled={submitting || !canSaveAddress}
            activeOpacity={0.82}
          >
            {submitting ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <AppText style={styles.primaryBtnText}>{isEditMode ? "Update address" : "Save address"}</AppText>
            )}
          </TouchableOpacity>
        </View>
      </View>
      <Modal
        visible={locationSearchVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        presentationStyle={Platform.OS === "ios" ? "overFullScreen" : undefined}
        onRequestClose={closeLocationSearch}
      >
        <Animated.View
          style={[styles.locationSearchOverlay, { paddingBottom: locationSearchKeyboardLift }]}
        >
          <View style={[styles.locationSearchTopChrome, { paddingTop: Math.max(insets.top, 10) }]}>
            <Pressable style={StyleSheet.absoluteFill} onPress={closeLocationSearch} />
            <TouchableOpacity
              style={styles.locationSearchCloseBtn}
              onPress={closeLocationSearch}
              hitSlop={8}
            >
              <Ionicons name="close" size={18} color={TEXT_GRAY} />
            </TouchableOpacity>
          </View>
          <View style={styles.locationSearchSheet}>
            <View style={styles.modalHeader}>
              <AppText style={styles.modalTitle}>Select a location</AppText>
            </View>
            <View style={styles.modalSearchWrap}>
              <Ionicons name="search" size={18} color={TEAL} />
              <TextInput
                style={styles.modalSearchInput}
                placeholder="Search for area, street name..."
                placeholderTextColor={TEXT_GRAY}
                value={locationSearchQuery}
                onChangeText={setLocationSearchQuery}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
              />
              {locationSearchQuery.length > 0 && (
                <TouchableOpacity onPress={() => setLocationSearchQuery("")} hitSlop={8}>
                  <Ionicons name="close-circle" size={16} color={TEXT_GRAY} />
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity
              style={styles.locationSearchActionRow}
              onPress={async () => {
                closeLocationSearch();
                await handleUseCurrentLocationOnMap();
              }}
              activeOpacity={0.85}
            >
              <Ionicons name="locate" size={20} color={TEAL} />
              <View style={styles.locationSearchActionTextWrap}>
                <AppText style={styles.locationSearchActionTitle}>Use current location</AppText>
                {sheetCurrentLocationLoading && !sheetCurrentLocationLabel ? (
                  <AppText style={styles.locationSearchActionSub} numberOfLines={1}>
                    Getting location...
                  </AppText>
                ) : sheetCurrentLocationLabel ? (
                  <AppText style={styles.locationSearchActionSub} numberOfLines={2}>
                    {sheetCurrentLocationLabel}
                  </AppText>
                ) : null}
              </View>
              {sheetCurrentLocationLoading && !sheetCurrentLocationLabel ? (
                <ActivityIndicator size="small" color={TEAL} />
              ) : (
                <Ionicons name="chevron-forward" size={16} color={TEXT_GRAY} />
              )}
            </TouchableOpacity>
            {showingRecentLocations && locationListData.length > 0 ? (
              <View style={styles.locationSearchSectionHead}>
                <AppText style={styles.locationSearchSectionLabel}>RECENT LOCATIONS</AppText>
                <TouchableOpacity onPress={() => clearRecentLocations()} hitSlop={8}>
                  <AppText style={styles.locationSearchClearText}>Clear</AppText>
                </TouchableOpacity>
              </View>
            ) : locationSearchQuery.trim().length >= 2 ? (
              <AppText style={[styles.locationSearchSectionLabel, { marginBottom: 6, marginTop: 2 }]}>
                SEARCH RESULTS
              </AppText>
            ) : null}

            <FlatList
              data={locationListData}
              style={styles.modalList}
              keyExtractor={(item) => item.key}
              removeClippedSubviews
              initialNumToRender={8}
              maxToRenderPerBatch={8}
              windowSize={7}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="none"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 12) }}
              renderItem={({ item }) => {
                const key = getDistanceKey(item.latitude, item.longitude);
                const roadMeters = resultRoadDistances[key];
                const straightMeters =
                  listDistanceOrigin && isValidMapCoordinate(item.latitude, item.longitude)
                    ? haversineMeters(
                        listDistanceOrigin.latitude,
                        listDistanceOrigin.longitude,
                        item.latitude,
                        item.longitude
                      )
                    : null;
                const suggestMeters =
                  item.place?.distanceKm != null && Number.isFinite(item.place.distanceKm)
                    ? item.place.distanceKm * 1000
                    : null;
                const meters = roadMeters ?? straightMeters ?? suggestMeters;
                const distanceLabel =
                  meters != null && Number.isFinite(meters) && meters >= 0
                    ? formatDistanceShort(meters)
                    : "";
                return (
                  <TouchableOpacity
                    style={styles.locationResultRow}
                    onPress={() => void applySearchedLocation(item)}
                  >
                    <View style={styles.locationResultIconCol}>
                      <Ionicons name={item.icon} size={18} color="#64748B" />
                      {distanceLabel ? (
                      <AppText style={styles.locationResultDistance} numberOfLines={1}>
                        {distanceLabel}
                      </AppText>
                      ) : null}
                    </View>
                    <View style={styles.locationResultTextWrap}>
                      <AppText style={styles.locationResultTitle} numberOfLines={1}>
                        {item.title}
                      </AppText>
                      <AppText style={styles.locationResultSubtitle} numberOfLines={2}>
                        {item.subtitle}
                      </AppText>
                    </View>
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                locationSearchLoading ? (
                  <View style={styles.emptyContactsWrap}>
                    <ActivityIndicator size="small" color={TEAL} />
                    <AppText style={[styles.emptyContactsText, { marginTop: 8 }]}>Searching locations...</AppText>
                  </View>
                ) : (
                  <View style={styles.emptyContactsWrap}>
                    <AppText style={styles.emptyContactsText}>
                      {locationSearchUnavailable
                        ? "Couldn't search right now. Please check your connection."
                        : locationSearchQuery.trim().length >= 2
                          ? "No location found."
                          : "No recent locations."}
                    </AppText>
                  </View>
                )
              }
            />
          </View>
        </Animated.View>
      </Modal>
      <Modal visible={contactsModalVisible} transparent animationType="fade" statusBarTranslucent>
        <View style={styles.modalOverlay}>
          <Pressable style={styles.modalTopSpace} onPress={() => setContactsModalVisible(false)} />
          <KeyboardAvoidingView
            style={styles.modalBottomWrap}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            keyboardVerticalOffset={Platform.OS === "ios" ? 8 : 0}
          >
            <View style={styles.modalCard}>
              <TouchableOpacity style={styles.floatingCutBtn} onPress={() => setContactsModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={18} color={TEXT_GRAY} />
              </TouchableOpacity>
              <View style={styles.modalHeader}>
                <AppText style={styles.modalTitle}>Select contact</AppText>
              </View>
              <View style={styles.modalSearchWrap}>
                <Ionicons name="search" size={16} color={TEXT_GRAY} />
                <TextInput
                  style={styles.modalSearchInput}
                  placeholder="Search contact name or number"
                  placeholderTextColor={TEXT_GRAY}
                  value={contactSearch}
                  onChangeText={setContactSearch}
                />
                {contactSearch.length > 0 && (
                  <TouchableOpacity onPress={() => setContactSearch("")} hitSlop={8}>
                    <Ionicons name="close-circle" size={16} color={TEXT_GRAY} />
                  </TouchableOpacity>
                )}
              </View>
              <FlatList
                data={filteredContacts}
                keyExtractor={(item) => item.id}
                style={styles.modalList}
                removeClippedSubviews
                initialNumToRender={12}
                maxToRenderPerBatch={12}
                windowSize={8}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="none"
                renderItem={({ item: c }) => (
                  <TouchableOpacity
                    style={styles.contactRow}
                    onPress={() => {
                      setContactName(c.name);
                      setContactMobile(c.phone);
                      setContactSearch("");
                      setContactsModalVisible(false);
                    }}
                  >
                    <View style={styles.contactIcon}>
                      <Ionicons name="person" size={16} color={TEAL} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <AppText style={styles.contactName} numberOfLines={1}>
                        {c.name}
                      </AppText>
                      <AppText style={styles.contactPhone} numberOfLines={1}>
                        {c.phone}
                      </AppText>
                    </View>
                  </TouchableOpacity>
                )}
                ListEmptyComponent={
                  contactsLoading ? (
                    <View style={styles.emptyContactsWrap}>
                      <ActivityIndicator size="small" color={TEAL} />
                      <AppText style={[styles.emptyContactsText, { marginTop: 8 }]}>Loading contacts...</AppText>
                    </View>
                  ) : (
                    <View style={styles.emptyContactsWrap}>
                      <AppText style={styles.emptyContactsText}>No contacts found.</AppText>
                    </View>
                  )
                }
              />
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: BG },
  header: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CARD_BG,
    paddingHorizontal: 12,
    paddingBottom: 10,
    paddingTop: 10,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  backBtn: { padding: 4 },
  headerSearchBar: {
    flex: 1,
    marginLeft: 8,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  headerSearchText: { color: TEXT_GRAY, fontSize: 15, fontWeight: "500" },
  sheet: {
    flex: 1,
    backgroundColor: CARD_BG,
  },
  sheetScroll: { flex: 1 },
  /** flexGrow:0 — content height drives scroll; large paddingBottom unlocks lower fields. */
  sheetScrollContent: { flexGrow: 0, paddingHorizontal: 0 },
  mapCard: {
    flexShrink: 0,
    backgroundColor: CARD_BG,
    borderRadius: 0,
    overflow: "hidden",
    marginBottom: 0,
  },
  mapSlot: {
    width: "100%",
    position: "relative",
    overflow: "hidden",
    backgroundColor: "#E5E7EB",
  },
  mapPinOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    marginTop: -14,
  },
  mapHint: {
    fontSize: 12,
    color: TEXT_GRAY,
    textAlign: "center",
    paddingVertical: 8,
    backgroundColor: "#FFFFFF",
  },
  mapTooltipWrap: {
    position: "absolute",
    top: 12,
    width: "100%",
    alignItems: "center",
  },
  mapTooltip: {
    backgroundColor: "rgba(15,23,42,0.92)",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  mapTooltipText: { color: "#fff", fontSize: 12, fontWeight: "600" },
  mapUseCurrentPill: {
    position: "absolute",
    bottom: 34,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#99F6E4",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  mapUseCurrentText: { color: TEAL, fontSize: 13, fontWeight: "600" },
  card: {
    backgroundColor: CARD_BG,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 8,
  },
  sheetHandle: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#CBD5E1",
    marginBottom: 10,
  },
  sectionHeadRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8, marginTop: 2 },
  sectionTitle: { fontSize: 13, fontWeight: "700", color: TEAL },
  contactsBtn: {
    marginLeft: "auto",
    borderWidth: 1,
    borderColor: "#99F6E4",
    backgroundColor: "#F0FDFA",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  contactsBtnText: { fontSize: 11, fontWeight: "700", color: TEAL },
  label: { fontSize: 12, fontWeight: "600", color: TITLE_DARK, marginBottom: 3 },
  row: { flexDirection: "row", gap: 10 },
  col: { flex: 1 },
  input: {
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: TITLE_DARK,
    marginBottom: 8,
    backgroundColor: "#F9FAFB",
  },
  inputFocused: {
    borderColor: TEAL,
    backgroundColor: "#FFFFFF",
    shadowColor: TEAL,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
    elevation: 1,
  },
  inputPrefilled: {
    borderColor: "#2DD4BF",
    backgroundColor: "#F0FDFA",
  },
  skeletonLine: {
    backgroundColor: "#E2E8F0",
    borderRadius: 8,
  },
  chipRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: "#FFF",
  },
  chipActive: { borderColor: TEAL, backgroundColor: "#E0F2F1" },
  chipDisabled: { opacity: 0.5 },
  chipText: { fontSize: 13, color: TITLE_DARK },
  chipTextActive: { fontWeight: "600", color: TEAL },
  chipTextDisabled: { color: TEXT_GRAY },
  summaryBox: {
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    backgroundColor: "#FFFFFF",
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  summaryPin: { marginTop: 2 },
  summaryTextCol: { flex: 1, minWidth: 0 },
  summaryTitle: { fontSize: 14, fontWeight: "700", color: TITLE_DARK, marginBottom: 4 },
  summaryText: { fontSize: 13, color: TEXT_GRAY, lineHeight: 18 },
  summaryDistanceTextMuted: { fontSize: 12, color: TEXT_GRAY, fontWeight: "500", marginBottom: 12 },
  awayBanner: {
    backgroundColor: "#FFF6D9",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 12,
  },
  awayBannerText: {
    fontSize: 13,
    color: TITLE_DARK,
    lineHeight: 19,
  },
  awayBannerDistance: {
    fontSize: 13,
    fontWeight: "800",
    color: TITLE_DARK,
  },
  awayBannerAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    marginTop: 8,
    alignSelf: "flex-start",
  },
  awayBannerActionText: {
    fontSize: 13,
    fontWeight: "700",
    color: TEAL,
  },
  errorText: { fontSize: 13, color: "#DC2626", marginTop: 4, marginBottom: 4 },
  primaryBtn: {
    backgroundColor: TEAL,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 52,
    overflow: "hidden",
    elevation: 3,
  },
  primaryBtnDisabled: { opacity: 0.7 },
  primaryBtnText: { color: "#FFF", fontSize: 16, fontWeight: "700" },
  doorImageLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: TITLE_DARK,
    marginTop: 14,
    marginBottom: 8,
  },
  doorImageDashed: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: BORDER,
    borderRadius: 12,
    minHeight: 96,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 16,
    paddingHorizontal: 12,
    backgroundColor: "#FAFAFA",
    overflow: "hidden",
  },
  doorImageCta: {
    marginTop: 6,
    fontSize: 14,
    fontWeight: "700",
    color: BRAND,
  },
  doorImageHelp: {
    fontSize: 12,
    color: TEXT_GRAY,
    marginTop: 8,
    lineHeight: 17,
  },
  doorImagePreview: {
    width: "100%",
    height: 120,
    borderRadius: 8,
    resizeMode: "cover",
  },
  doorImageUploading: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(255,255,255,0.65)",
    alignItems: "center",
    justifyContent: "center",
  },
  stickyCtaWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: CARD_BG,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingHorizontal: 14,
    paddingTop: 12,
    zIndex: 2,
    elevation: 8,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "transparent",
  },
  locationSearchOverlay: {
    flex: 1,
    backgroundColor: "rgba(15,23,42,0.5)",
  },
  locationSearchTopChrome: {
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 10,
    minHeight: 52,
  },
  locationSearchCloseBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: BORDER,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
    elevation: 3,
  },
  locationSearchSheet: {
    flex: 1,
    backgroundColor: "#fff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 14,
    width: "100%",
    minHeight: 0,
  },
  locationSearchSectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
    marginTop: 2,
  },
  locationSearchSectionLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: TEXT_GRAY,
    letterSpacing: 0.6,
  },
  locationSearchClearText: {
    fontSize: 12,
    fontWeight: "700",
    color: TEAL,
  },
  modalTopSpace: { flex: 1 },
  modalBottomWrap: { justifyContent: "flex-end" },
  locationSearchCard: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 18,
    paddingBottom: 8,
    minHeight: "62%",
    maxHeight: "78%",
    width: "100%",
  },
  locationSearchActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 10,
  },
  locationSearchActionTextWrap: { flex: 1, minWidth: 0 },
  locationSearchActionTitle: { fontSize: 15, fontWeight: "700", color: TEAL },
  locationSearchActionSub: {
    fontSize: 12,
    color: TEXT_GRAY,
    marginTop: 3,
    lineHeight: 16,
  },
  locationResultRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 2,
    marginVertical: 2,
    borderBottomWidth: 1,
    borderBottomColor: "#EEF2F7",
  },
  locationResultIconCol: {
    width: 52,
    alignItems: "center",
    paddingTop: 2,
  },
  locationResultDistance: {
    fontSize: 10,
    color: "#475569",
    marginTop: 4,
    fontWeight: "700",
    textAlign: "center",
    minWidth: 44,
  },
  locationResultTextWrap: { flex: 1, minWidth: 0 },
  locationResultTitle: { fontSize: 14, fontWeight: "700", color: TITLE_DARK },
  locationResultSubtitle: { fontSize: 13, color: TEXT_GRAY, marginTop: 2 },
  modalCard: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    paddingHorizontal: 14,
    paddingTop: 18,
    paddingBottom: 8,
    height: "78%",
    width: "100%",
  },
  floatingCutBtn: {
    position: "absolute",
    top: -20,
    alignSelf: "center",
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: BORDER,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
    elevation: 3,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  modalTitle: { fontSize: 16, fontWeight: "700", color: TITLE_DARK },
  modalSearchWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: "#F8FAFC",
    borderRadius: 12,
    paddingHorizontal: 10,
    marginBottom: 10,
  },
  modalSearchInput: {
    flex: 1,
    fontSize: 14,
    color: TITLE_DARK,
    marginLeft: 8,
    paddingVertical: 9,
  },
  modalList: { flex: 1 },
  contactRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    marginVertical: 2,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  contactIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#E6FFFA",
  },
  contactName: { fontSize: 14, fontWeight: "600", color: TITLE_DARK },
  contactPhone: { fontSize: 12, color: TEXT_GRAY, marginTop: 2 },
  emptyContactsWrap: { alignItems: "center", justifyContent: "center", paddingVertical: 20 },
  emptyContactsText: { color: TEXT_GRAY, fontSize: 13 },
});
