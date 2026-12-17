/**
 * Confirm location on map – pin fixed at center, map draggable.
 * Coordinates and address update as the user moves the map.
 */

import { useState, useCallback, useRef, useMemo, useEffect } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Platform,
} from "react-native";
import { AppText } from "@/components/AppText";
import { useRouter, useLocalSearchParams, useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import { MapboxWebPannableMap } from "@/components/maps/MapboxWebPannableMap";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AndroidBackHandler } from "@/components/AndroidBackHandler";
import { useLocationStore } from "@/store/locationStore";
import { useRecentLocationStore } from "@/store/recentLocationStore";
import { isUnresolvedReverseResult, reverseGeocode } from "@/services/location.service";
import {
  isValidMapCoordinate,
  parseMapCoordParam,
  resolveMapCenter,
} from "@/lib/map-coordinates";
import { createPinAddressLookup } from "@/lib/pinAddressLookup";
import { invalidateFoodHomeLocationQueries } from "@/lib/invalidateFoodHomeLocationQueries";
import { useQueryClient } from "@tanstack/react-query";
// Full address is collected on a separate screen after map confirm.

const TEAL = "#14b8a6";
const CARD_BG = "#FFFFFF";
const TITLE_DARK = "#1A1A1A";
const TEXT_GRAY = "#6B7280";
const BORDER = "#E5E7EB";

const DEFAULT_LAT = 20.5937;
const DEFAULT_LNG = 78.9629;

const PIN_RANGE_RADIUS_METERS = 120;
const NO_ADDRESS_HINT = "No address found here. You can add the details on the next step.";

function AddressRowSkeleton() {
  return (
    <View style={styles.addressSkeletonWrap}>
      <View style={[styles.skeletonLine, { width: "68%", height: 16, marginBottom: 8 }]} />
      <View style={[styles.skeletonLine, { width: "92%", height: 13 }]} />
    </View>
  );
}

export default function LocationMapScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    latitude?: string;
    longitude?: string;
    primary?: string;
    fullAddress?: string;
    fromOnboarding?: string;
    afterSaveReturn?: string;
  }>();

  const addRecentLocation = useRecentLocationStore((s) => s.addRecentLocation);

  const hasPassedAddress = Boolean(params.fullAddress?.trim() || params.primary?.trim());

  const fallbackCenter = { latitude: DEFAULT_LAT, longitude: DEFAULT_LNG };
  const parsedLat = parseMapCoordParam(params.latitude, DEFAULT_LAT);
  const parsedLng = parseMapCoordParam(params.longitude, DEFAULT_LNG);
  const { latitude: lat, longitude: lng } = resolveMapCenter(parsedLat, parsedLng, fallbackCenter);

  const [centerCoord, setCenterCoord] = useState({ latitude: lat, longitude: lng });
  const centerCoordRef = useRef(centerCoord);
  const [address, setAddress] = useState({
    primary: params.primary ?? "Selected location",
    secondary: params.fullAddress ?? "",
    fullAddress: params.fullAddress ?? "",
  });
  const [loading, setLoading] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const coordRafRef = useRef<number | null>(null);
  const lookupRef = useRef<ReturnType<typeof createPinAddressLookup> | null>(null);
  const leavingConfirmedRef = useRef(false);
  const locationSnapshotRef = useRef(useLocationStore.getState());

  const initialRegion = useMemo(
    () => ({
      latitude: lat,
      longitude: lng,
      latitudeDelta: 0.008,
      longitudeDelta: 0.008,
    }),
    [lat, lng]
  );

  const applyCenterCoord = useCallback((latitude: number, longitude: number) => {
    centerCoordRef.current = { latitude, longitude };
    setCenterCoord({ latitude, longitude });
  }, []);

  const handleRegionChange = useCallback((region: { latitude: number; longitude: number }) => {
    const { latitude, longitude } = region;
    if (!isValidMapCoordinate(latitude, longitude)) return;
    centerCoordRef.current = { latitude, longitude };
    if (coordRafRef.current != null) return;
    coordRafRef.current = requestAnimationFrame(() => {
      coordRafRef.current = null;
      setCenterCoord({ ...centerCoordRef.current });
    });
  }, []);

  const handleRegionChangeComplete = useCallback(
    (region: { latitude: number; longitude: number }) => {
      const { latitude, longitude } = region;
      if (!isValidMapCoordinate(latitude, longitude)) return;
      if (coordRafRef.current != null) {
        cancelAnimationFrame(coordRafRef.current);
        coordRafRef.current = null;
      }
      applyCenterCoord(latitude, longitude);
      lookupRef.current?.settle({ latitude, longitude });
    },
    [applyCenterCoord]
  );

  useFocusEffect(
    useCallback(() => {
      locationSnapshotRef.current = useLocationStore.getState();
      leavingConfirmedRef.current = false;
    }, [])
  );

  useEffect(() => {
    const lookup = createPinAddressLookup({
      lookup: (latitude, longitude) => reverseGeocode(longitude, latitude),
      isUnresolved: isUnresolvedReverseResult,
      onBusy: setGeocoding,
      onResolved: (result) => setAddress(result),
      // The old name belongs to another place. Showing it here would mislabel the pin.
      onUnresolved: () =>
        setAddress({ primary: "Pinned location", secondary: NO_ADDRESS_HINT, fullAddress: "" }),
    });
    lookupRef.current = lookup;
    const opening = { latitude: lat, longitude: lng };
    if (hasPassedAddress) lookup.seed(opening);
    else lookup.settle(opening, { immediate: true });
    return () => {
      lookup.dispose();
      if (lookupRef.current === lookup) lookupRef.current = null;
      if (coordRafRef.current != null) cancelAnimationFrame(coordRafRef.current);
      if (!leavingConfirmedRef.current) {
        const snap = locationSnapshotRef.current;
        if (snap.coords && snap.address) {
          useLocationStore
            .getState()
            .setAddressAndCoords(snap.address, snap.coords, {
              source: snap.locationSource ?? "selected",
            });
        }
      }
    };
  }, [hasPassedAddress, lat, lng]);

  const restoreSnapshotLocation = useCallback(() => {
    const snap = locationSnapshotRef.current;
    if (snap.coords && snap.address) {
      useLocationStore.getState().setAddressAndCoords(snap.address, snap.coords, {
        source: snap.locationSource ?? "selected",
      });
    }
  }, []);

  const handleConfirm = useCallback(async () => {
    setLoading(true);
    const { latitude, longitude } = centerCoordRef.current;
    try {
      const addressMatchesPin = lookupRef.current?.matches({ latitude, longitude }) ?? false;
      let result: { primary: string; secondary?: string; fullAddress: string } = {
        primary: address.primary,
        secondary: address.secondary,
        fullAddress: address.fullAddress || address.secondary,
      };
      if (!addressMatchesPin) {
        const geocoded = await reverseGeocode(longitude, latitude);
        // The next screen lets the user type the details, so a failed lookup never blocks.
        result = isUnresolvedReverseResult(geocoded)
          ? { primary: "Selected location", fullAddress: "" }
          : geocoded;
      }
      leavingConfirmedRef.current = true;
      addRecentLocation({
        latitude,
        longitude,
        primary: result.primary,
        fullAddress: result.fullAddress,
      });
      void invalidateFoodHomeLocationQueries(queryClient);
      router.push({
        pathname: "/location-address",
        params: {
          latitude: String(latitude),
          longitude: String(longitude),
          primary: result.primary,
          fullAddress: result.fullAddress,
          fromOnboarding: params.fromOnboarding === "1" ? "1" : undefined,
          afterSaveReturn: params.afterSaveReturn === "checkout" ? "checkout" : undefined,
        },
      });
    } catch (e) {
      Alert.alert("Error", "Could not set location. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [
    addRecentLocation,
    address,
    queryClient,
    router,
    params.fromOnboarding,
    params.afterSaveReturn,
  ]);

  const handleBack = useCallback(() => {
    restoreSnapshotLocation();
    router.back();
  }, [restoreSnapshotLocation, router]);

  return (
    <>
      <AndroidBackHandler />
      <View style={styles.container}>
        <StatusBar style="dark" backgroundColor="#FFFFFF" />
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity onPress={handleBack} style={styles.backBtn} hitSlop={12}>
            <Ionicons name="arrow-back" size={24} color={TITLE_DARK} />
          </TouchableOpacity>
        <AppText style={styles.headerTitle}>Confirm location</AppText>
        <View style={styles.headerRight} />
      </View>

      {/* Map – draggable; pin is fixed at center via overlay */}
      <View style={styles.mapWrap}>
        <MapboxWebPannableMap
          style={styles.map}
          initialRegion={initialRegion}
          circleRadiusMeters={PIN_RANGE_RADIUS_METERS}
          onRegionChange={handleRegionChange}
          onRegionChangeComplete={handleRegionChangeComplete}
        />
        {/* Fixed center pin */}
        <View style={styles.pinOverlay} pointerEvents="none">
          <View style={styles.pinOuter}>
            <Ionicons name="location" size={36} color={TEAL} />
          </View>
        </View>
      </View>

      {/* Coordinates – update instantly */}
      <View style={styles.coordsBar}>
        <Text style={styles.coordsText}>
          {centerCoord.latitude.toFixed(5)}, {centerCoord.longitude.toFixed(5)}
        </Text>
      </View>

      {/* Hint */}
      <View style={styles.hintWrap}>
        <Ionicons name="move-outline" size={18} color={TEXT_GRAY} />
        <AppText style={styles.hintText}>Drag the map to move the pin to the correct location</AppText>
      </View>

      {/* Address card */}
      <View style={[styles.addressCard, { paddingBottom: insets.bottom + 16 }]}>
        {/* The skeleton covers the text instead of replacing it: the panel must not change
            height while loading, because that resizes the map above it. */}
        <View style={styles.addressBlock}>
          <View style={geocoding ? styles.addressTextHidden : null}>
            <AppText style={styles.addressPrimary} numberOfLines={1}>
              {address.primary}
            </AppText>
            <AppText style={styles.addressFull} numberOfLines={2}>
              {address.fullAddress || address.secondary}
            </AppText>
          </View>
          {geocoding ? <AddressRowSkeleton /> : null}
        </View>
        <TouchableOpacity
          style={[styles.confirmBtn, loading && styles.confirmBtnDisabled]}
          onPress={handleConfirm}
          disabled={loading}
        >
          {loading ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <>
              <AppText style={styles.confirmBtnText}>Confirm location</AppText>
              <Ionicons name="checkmark-circle" size={20} color="#fff" />
            </>
          )}
        </TouchableOpacity>
      </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F5F7FA" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: CARD_BG,
    paddingHorizontal: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  backBtn: { padding: 4 },
  headerTitle: { fontSize: 18, fontWeight: "700", color: TITLE_DARK },
  headerRight: { width: 36 },
  mapWrap: {
    flex: 1,
    position: "relative",
  },
  map: {
    ...StyleSheet.absoluteFillObject,
    width: "100%",
    height: "100%",
  },
  pinOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
  },
  pinOuter: {
    marginTop: -24,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: CARD_BG,
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 4,
  },
  coordsBar: {
    backgroundColor: CARD_BG,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: BORDER,
  },
  coordsText: {
    fontSize: 12,
    ...(Platform.OS === "ios" ? { fontFamily: "Menlo" } : { fontFamily: "monospace" }),
    color: TEXT_GRAY,
  },
  hintWrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 8,
    backgroundColor: CARD_BG,
    borderTopWidth: 1,
    borderTopColor: BORDER,
  },
  hintText: { fontSize: 13, color: TEXT_GRAY },
  addressCard: {
    backgroundColor: CARD_BG,
    paddingHorizontal: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: BORDER,
  },
  /** Room for a title and two address lines, so a longer address does not move the map either. */
  addressBlock: { minHeight: 62 },
  addressTextHidden: { opacity: 0 },
  addressSkeletonWrap: { ...StyleSheet.absoluteFillObject, paddingTop: 4 },
  skeletonLine: {
    backgroundColor: "#E2E8F0",
    borderRadius: 6,
  },
  addressPrimary: { fontSize: 16, fontWeight: "700", color: TITLE_DARK },
  addressFull: { fontSize: 13, color: TEXT_GRAY, marginTop: 4 },
  confirmBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: TEAL,
    paddingVertical: 14,
    borderRadius: 12,
    marginTop: 16,
  },
  confirmBtnDisabled: { opacity: 0.7 },
  confirmBtnText: { fontSize: 16, fontWeight: "600", color: "#fff" },
});
