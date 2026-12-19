/**
 * Parcel book (inner) screen — map + vehicle sheet after pickup & drop are set.
 * Vehicles from parcel category assignments; fares from geo parcel_customer_pricing slabs.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  StyleSheet,
  TouchableOpacity,
  Image,
  ActivityIndicator,
  Dimensions,
} from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import { AppText } from "@/components/AppText";
import { AppAssetImage } from "@/components/AppAssetImage";
import { RideBookMap } from "@/components/maps/RideBookMap";
import type { CustomerMapRef } from "@/lib/customer-map-handle";
import { RideRouteMapPillOverlay } from "@/features/ride/RideRouteMapPillOverlay";
import {
  rideMapFitPadding,
  rideMapFitMaxZoom,
  endpointsBoundsFitPoints,
  routeBoundsFitPoints,
  RIDE_BOOK_SHEET_HEIGHT_RATIO,
  type InwardBias,
} from "@/features/ride/ride-map-pill-layout";
import { useRideRouteSnapshot } from "@/hooks/useRideRouteSnapshot";
import { haversineKm } from "@/lib/billSummary";
import { resolveRideImage } from "@/features/ride/rideOptionAssets";
import { RideServiceUnavailableSheet } from "@/features/ride/RideServiceUnavailableSheet";
import { GatiMitraColors } from "@/constants/gatimitra";
import { CX } from "@/lib/appAssetKeys";
import { useScreenChromeStore } from "@/store/screenChromeStore";
import { useParcelBookingStore } from "./parcelBookingStore";
import { ParcelReceiverDetailsBottomSheet } from "./ParcelReceiverDetailsBottomSheet";
import { ParcelPaymentModeSheet, type ParcelPaymentMode } from "./ParcelPaymentModeSheet";
import { ParcelOffersSheet } from "./ParcelOffersSheet";
import {
  FALLBACK_PARCEL_CATEGORY_CODES,
  parcelCategoryBookMeta,
  type ParcelVehicleCategoryCode,
} from "./parcelGuidelinesConfig";
import { fetchParcelBookVehicleCodes } from "./parcelVehicleAssignments";
import { parcelVehicleTotalEtaMins, hasNearbyParcelCaptainSupply, parcelCategoryHasNearbySupply } from "./parcelVehicleEta";
import { getParcelFareQuoteBatch } from "@/services/parcelQuote.service";
import { useNearbyRideAvailability } from "@/hooks/useNearbyRideAvailability";
import { useFeaturedOffersParcel } from "@/hooks/useFeaturedOffersParcel";
import { estimateMatchingRidePlatformOffer, mapFeaturedOffersToRideBookOffers } from "@/lib/ride-offers";
import { normalizeGeoHint } from "@/lib/ride-geo-hints";
import { getCachedParcelFares, setCachedParcelFares } from "@/lib/parcelQuoteCache";

const HERO_MINT = GatiMitraColors.mintSoft;
const FARE_QUOTE_MAX_ATTEMPTS = 4;
/** Short gap between quick failures; network/timeouts use the longer backoff below. */
const FARE_QUOTE_RETRY_MS = 900;
const FARE_QUOTE_NETWORK_RETRY_MS = 2_500;
/** Tiny coalesce only — haversine is ready on first paint; don't add a visible wait. */
const FARE_QUOTE_DEBOUNCE_MS = 40;
/**
 * Ignore only tiny GPS/route jitter (≈50 m). Was 0.8 km and kept stale fares while
 * the UI showed a newer distance — billing must track displayed trip km.
 */
const FARE_KM_REQUOTE_DELTA = 0.05;
/** Bucket availability tripKm so haversine→road refine does not remount the query. */
const AVAILABILITY_KM_BUCKET = 0.1;

const INDIA_STATE_HINTS = new Set(
  [
    "andhra pradesh",
    "arunachal pradesh",
    "assam",
    "bihar",
    "chhattisgarh",
    "goa",
    "gujarat",
    "haryana",
    "himachal pradesh",
    "jharkhand",
    "karnataka",
    "kerala",
    "madhya pradesh",
    "maharashtra",
    "manipur",
    "meghalaya",
    "mizoram",
    "nagaland",
    "odisha",
    "punjab",
    "rajasthan",
    "sikkim",
    "tamil nadu",
    "telangana",
    "tripura",
    "uttar pradesh",
    "uttarakhand",
    "west bengal",
    "delhi",
    "nct of delhi",
    "jammu and kashmir",
    "ladakh",
    "chandigarh",
    "puducherry",
  ].map((s) => s.toLowerCase())
);

function geoHintsFromParcelStop(stop: {
  fullAddress?: string | null;
  primary?: string | null;
} | null): { pickupPincode?: string; pickupState?: string } {
  if (!stop) return {};
  const text = `${stop.fullAddress ?? ""} ${stop.primary ?? ""}`.trim();
  const pin = text.match(/\b(\d{6})\b/)?.[1];
  let state: string | undefined;
  for (const part of text.split(",")) {
    const t = part.trim();
    if (t && INDIA_STATE_HINTS.has(t.toLowerCase())) {
      state = t;
      break;
    }
  }
  return {
    ...(pin ? { pickupPincode: pin } : {}),
    ...(normalizeGeoHint(state) ? { pickupState: normalizeGeoHint(state) } : {}),
  };
}

async function waitForQuoteRetry(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return !signal.aborted;
}

type ParcelVehicleOption = {
  id: ParcelVehicleCategoryCode;
  name: string;
  imageKey: "bike" | "auto" | "van";
  weightLabel: string;
  blurb: string;
  capacityRow: string;
};

function truncateAddress(text: string, max = 22): string {
  const t = text.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}

function optionsFromCodes(codes: ParcelVehicleCategoryCode[]): ParcelVehicleOption[] {
  return codes.map((id) => {
    const meta = parcelCategoryBookMeta(id);
    return { id, ...meta };
  });
}

export function ParcelBookScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const mapRef = useRef<CustomerMapRef | null>(null);
  const setStatusBarBackground = useScreenChromeStore((s) => s.setStatusBarBackground);
  const markVisitedInnerPage = useParcelBookingStore((s) => s.markVisitedInnerPage);
  const setReceiver = useParcelBookingStore((s) => s.setReceiver);
  const receiver = useParcelBookingStore((s) => s.receiver);
  const pickup = useParcelBookingStore((s) => s.pickup);
  const drop = useParcelBookingStore((s) => s.drop);

  /** Seed fallback immediately so quote-batch can start without waiting on assignments API. */
  const [vehicleCodes, setVehicleCodes] = useState<ParcelVehicleCategoryCode[]>([
    ...FALLBACK_PARCEL_CATEGORY_CODES,
  ]);
  const [vehicleCodesReady, setVehicleCodesReady] = useState(true);
  const [selectedVehicleId, setSelectedVehicleId] = useState<ParcelVehicleCategoryCode | null>(
    null
  );
  const [fareByVehicle, setFareByVehicle] = useState<Record<string, number>>({});
  const [faresLoading, setFaresLoading] = useState(false);
  const [faresSettled, setFaresSettled] = useState(false);
  /** Bumped after a network quote failure so we quietly re-hit quote-batch. */
  const [fareRetryTick, setFareRetryTick] = useState(0);
  const [serviceUnavailableVisible, setServiceUnavailableVisible] = useState(false);
  const [receiverSheetOpen, setReceiverSheetOpen] = useState(false);
  const [payAt, setPayAt] = useState<"pickup" | "drop">("pickup");
  const [paymentMode, setPaymentMode] = useState<ParcelPaymentMode>("cash");
  const [paymentSheetOpen, setPaymentSheetOpen] = useState(false);
  const [offersSheetOpen, setOffersSheetOpen] = useState(false);
  const lastOkQuoteKeyRef = useRef<string | null>(null);
  const fareQuoteRequestRef = useRef(0);
  const fareQuoteAbortRef = useRef<AbortController | null>(null);
  const committedFareKmRef = useRef<number | null>(null);
  const fareByVehicleRef = useRef(fareByVehicle);
  fareByVehicleRef.current = fareByVehicle;
  const vehicleCodesRef = useRef(vehicleCodes);
  vehicleCodesRef.current = vehicleCodes;
  const [bottomSheetHeight, setBottomSheetHeight] = useState(
    Math.round(Dimensions.get("window").height * RIDE_BOOK_SHEET_HEIGHT_RATIO)
  );
  const [mapSyncToken, setMapSyncToken] = useState(0);
  const [mapFrameTick, setMapFrameTick] = useState(0);

  const vehicleCodesKey = vehicleCodes.join(",");

  const allVehicles = useMemo(() => optionsFromCodes(vehicleCodes), [vehicleCodes]);

  useFocusEffect(
    useCallback(() => {
      setStatusBarBackground(HERO_MINT, "dark");
      markVisitedInnerPage();
    }, [setStatusBarBackground, markVisitedInnerPage])
  );

  useEffect(() => {
    if (useParcelBookingStore.getState().searchInFlight) return;
    if (!pickup || !drop) {
      useParcelBookingStore.getState().markPreserveDraftOnNextFocus();
      router.replace("/home/service/parcels" as never);
    }
  }, [pickup, drop, router]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const codes = await fetchParcelBookVehicleCodes();
      if (cancelled) return;
      const next = codes.length > 0 ? codes : [...FALLBACK_PARCEL_CATEGORY_CODES];
      const nextKey = next.join(",");
      setVehicleCodes((prev) => (prev.join(",") === nextKey ? prev : next));
      setVehicleCodesReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const pickupPoint = useMemo(
    () =>
      pickup
        ? { latitude: pickup.latitude, longitude: pickup.longitude }
        : null,
    [pickup]
  );
  const dropPoint = useMemo(
    () => (drop ? { latitude: drop.latitude, longitude: drop.longitude } : null),
    [drop]
  );

  const { routeCoordinates, routeEtaMins, tripKm: routeTripKm, loading: routeLoading } =
    useRideRouteSnapshot({
      pickup: pickupPoint,
      drop: dropPoint,
      enabled: !!(pickupPoint && dropPoint),
    });

  const tripKm = useMemo(() => {
    if (routeTripKm != null && Number.isFinite(routeTripKm) && routeTripKm > 0) {
      return routeTripKm;
    }
    if (!pickupPoint || !dropPoint) return null;
    return haversineKm(
      pickupPoint.latitude,
      pickupPoint.longitude,
      dropPoint.latitude,
      dropPoint.longitude
    );
  }, [routeTripKm, pickupPoint, dropPoint]);

  /** Same 2-dp km as place-order / searching — must match billed distance. */
  const fareTripKmRaw = useMemo(() => {
    if (tripKm == null || !(tripKm > 0)) return null;
    return Math.round(tripKm * 100) / 100;
  }, [tripKm]);

  useEffect(() => {
    committedFareKmRef.current = null;
    lastOkQuoteKeyRef.current = null;
  }, [
    pickupPoint?.latitude,
    pickupPoint?.longitude,
    dropPoint?.latitude,
    dropPoint?.longitude,
  ]);

  /**
   * Stable fare km on the same render as haversine/route — avoid a useState tick
   * that deferred quote-batch by a frame and left the sheet on a spinner.
   */
  const fareTripKm = useMemo(() => {
    if (fareTripKmRaw == null) {
      committedFareKmRef.current = null;
      return null;
    }
    const committed = committedFareKmRef.current;
    if (
      committed != null &&
      Math.abs(committed - fareTripKmRaw) < FARE_KM_REQUOTE_DELTA
    ) {
      return committed;
    }
    committedFareKmRef.current = fareTripKmRaw;
    return fareTripKmRaw;
  }, [fareTripKmRaw]);

  // When endpoints change, also clear sticky fares so we don't show the previous trip's price.
  useEffect(() => {
    setFareByVehicle({});
    setFaresSettled(false);
  }, [
    pickupPoint?.latitude,
    pickupPoint?.longitude,
    dropPoint?.latitude,
    dropPoint?.longitude,
  ]);

  const pickupGeoHints = useMemo(() => geoHintsFromParcelStop(pickup), [pickup]);

  /** Coarse km for supply — avoids refetch when Mapbox refines haversine by <100 m. */
  const availabilityTripKm = useMemo(() => {
    if (fareTripKm == null || !(fareTripKm > 0)) return null;
    return Math.round(fareTripKm / AVAILABILITY_KM_BUCKET) * AVAILABILITY_KM_BUCKET;
  }, [fareTripKm]);

  const {
    data: availability,
    isLoading: availabilityLoading,
    isError: availabilityError,
    isFetched: availabilityFetched,
  } = useNearbyRideAvailability(
    pickupPoint?.latitude ?? null,
    pickupPoint?.longitude ?? null,
    availabilityTripKm,
    {
      serviceType: "parcel",
      pickupPincode: pickupGeoHints.pickupPincode,
      pickupState: pickupGeoHints.pickupState,
    }
  );
  const nearbyRiders = availability?.riders ?? [];
  const supplyReady =
    availability != null || availabilityFetched || availabilityError;

  const { data: parcelOffersData, isSuccess: parcelOffersReady } = useFeaturedOffersParcel(
    {
      lat: pickupPoint?.latitude,
      lng: pickupPoint?.longitude,
    },
    !!pickupPoint
  );
  const parcelFeaturedOffers = parcelOffersReady ? parcelOffersData?.offers ?? [] : [];
  const parcelBookOffers = useMemo(
    () => mapFeaturedOffersToRideBookOffers(parcelFeaturedOffers),
    [parcelFeaturedOffers]
  );

  const etaByVehicle = useMemo(() => {
    const next: Record<string, number> = {};
    for (const v of allVehicles) {
      next[v.id] = parcelVehicleTotalEtaMins({
        category: v.id,
        routeEtaMins,
        tripKm,
        riders: nearbyRiders,
      });
    }
    return next;
  }, [allVehicles, routeEtaMins, tripKm, nearbyRiders]);

  useEffect(() => {
    if (!pickupPoint || vehicleCodesKey.length === 0) {
      return;
    }
    if (fareTripKm == null) {
      // Haversine unavailable — keep fare slot in loading (not a permanent empty).
      setFaresLoading(true);
      return;
    }
    // Absurd long-haul (e.g. 1000+ km) — skip quote-batch hammering; show unavailable fast.
    if (fareTripKm > 500) {
      lastOkQuoteKeyRef.current = null;
      setFareByVehicle({});
      setFaresLoading(false);
      setFaresSettled(true);
      return;
    }

    const quoteKey = [
      pickupPoint.latitude.toFixed(5),
      pickupPoint.longitude.toFixed(5),
      dropPoint?.latitude.toFixed(5) ?? "",
      dropPoint?.longitude.toFixed(5) ?? "",
      fareTripKm,
      vehicleCodesKey,
      paymentMode,
      pickupGeoHints.pickupPincode ?? "",
      pickupGeoHints.pickupState ?? "",
    ].join("\u0000");

    if (quoteKey === lastOkQuoteKeyRef.current) {
      setFaresLoading(false);
      setFaresSettled(true);
      return;
    }

    const cached = getCachedParcelFares(quoteKey);
    if (cached) {
      lastOkQuoteKeyRef.current = quoteKey;
      setFareByVehicle(cached);
      setFaresLoading(false);
      setFaresSettled(true);
      return;
    }

    const abort = new AbortController();
    fareQuoteAbortRef.current?.abort();
    fareQuoteAbortRef.current = abort;
    const requestId = ++fareQuoteRequestRef.current;
    const codes = vehicleCodesRef.current;
    // Sticky: keep prior fares visible; only spin cards that have no fare yet.
    setFaresLoading(true);

    const timer = setTimeout(() => {
      if (abort.signal.aborted || requestId !== fareQuoteRequestRef.current) return;
      void (async () => {
        let lastError: string | null = null;
        for (let attempt = 0; attempt < FARE_QUOTE_MAX_ATTEMPTS; attempt++) {
          if (abort.signal.aborted || requestId !== fareQuoteRequestRef.current) return;
          const result = await getParcelFareQuoteBatch({
            pickupLat: pickupPoint.latitude,
            pickupLng: pickupPoint.longitude,
            ...(dropPoint ? { dropLat: dropPoint.latitude, dropLng: dropPoint.longitude } : {}),
            tripKm: fareTripKm,
            vehicleTypes: codes,
            pickupPincode: pickupGeoHints.pickupPincode,
            pickupState: pickupGeoHints.pickupState,
            paymentMode,
            signal: abort.signal,
          });
          if (abort.signal.aborted || requestId !== fareQuoteRequestRef.current) return;
          if (!result.ok) {
            if (result.code === "ABORTED") return;
            lastError = result.error;
            const networkish =
              /network|timeout|econn|unavailable|fetch/i.test(String(result.error ?? "")) ||
              result.code === "PARCEL_QUOTE_FAILED" ||
              result.code === "ECONNABORTED";
            if (attempt + 1 < FARE_QUOTE_MAX_ATTEMPTS) {
              const delay = networkish ? FARE_QUOTE_NETWORK_RETRY_MS : FARE_QUOTE_RETRY_MS;
              const shouldRetry = await waitForQuoteRetry(delay, abort.signal);
              if (!shouldRetry) return;
              continue;
            }
            if (__DEV__) {
              // eslint-disable-next-line no-console
              console.warn("[parcel-book] fare quote failed", {
                error: lastError,
                code: result.code,
                tripKm: fareTripKm,
                vehicles: codes,
              });
            }
            // Keep sticky fares if we had any. Soft-retry a few more times so a
            // transient Network Error does not leave the card stuck on "—".
            if (requestId === fareQuoteRequestRef.current) {
              setFaresLoading(false);
              const hadSticky = Object.keys(fareByVehicleRef.current).length > 0;
              setFaresSettled(hadSticky);
              if (fareRetryTick < 4) {
                setTimeout(() => setFareRetryTick((n) => n + 1), networkish ? 3_000 : 1_500);
              }
            }
            return;
          }
          const next: Record<string, number> = {};
          for (const [code, q] of Object.entries(result.quotes)) {
            // finalFare already includes active PARCEL billing charges (platform/surge/tax/…).
            next[code] = Math.round(q.finalFare);
          }
          if (__DEV__ && Object.keys(next).length === 0) {
            // eslint-disable-next-line no-console
            console.warn("[parcel-book] fare quote returned no eligible vehicles", {
              tripKm: fareTripKm,
              vehicles: codes,
              rawKeys: Object.keys(result.quotes),
              geo: pickupGeoHints,
            });
          }
          if (requestId !== fareQuoteRequestRef.current) return;
          lastOkQuoteKeyRef.current = quoteKey;
          setCachedParcelFares(quoteKey, next);
          setFareByVehicle(next);
          setFaresLoading(false);
          setFaresSettled(true);
          if (fareRetryTick !== 0) setFareRetryTick(0);
          return;
        }
      })();
    }, FARE_QUOTE_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [
    pickupPoint?.latitude,
    pickupPoint?.longitude,
    dropPoint?.latitude,
    dropPoint?.longitude,
    fareTripKm,
    vehicleCodesKey,
    paymentMode,
    pickupGeoHints.pickupPincode,
    pickupGeoHints.pickupState,
    fareRetryTick,
  ]);

  /**
   * Catalog is ready immediately (fallback codes). Do NOT block the list on
   * availabilityFetched — tripKm key churn used to keep "Finding available…" forever.
   */
  const vehiclesFilterReady = vehicleCodesReady;

  // Show catalog right away; apply supply filter once availability settles.
  // Fare filter applies after quotes settle (cards still show with fare spinner before that).
  const displayVehicles = useMemo(() => {
    if (!vehiclesFilterReady) return [];
    let list = allVehicles;
    if (supplyReady) {
      list = list.filter((v) =>
        parcelCategoryHasNearbySupply(nearbyRiders, v.id as ParcelVehicleCategoryCode)
      );
    }
    if (faresSettled) {
      list = list.filter((v) => (fareByVehicle[v.id] ?? 0) > 0);
    }
    return list;
  }, [
    vehiclesFilterReady,
    allVehicles,
    fareByVehicle,
    faresSettled,
    nearbyRiders,
    supplyReady,
  ]);

  const showVehiclesLoading =
    !vehiclesFilterReady ||
    (displayVehicles.length === 0 && availabilityLoading && !supplyReady);

  const selectedVehicle =
    displayVehicles.find((v) => v.id === selectedVehicleId) ?? displayVehicles[0] ?? null;

  const selectedEtaMins = selectedVehicle
    ? etaByVehicle[selectedVehicle.id] ?? null
    : null;

  const parcelCategories = useMemo(
    () => allVehicles.map((v) => v.id as ParcelVehicleCategoryCode),
    [allVehicles]
  );

  const hasCaptainSupply = useMemo(
    () => hasNearbyParcelCaptainSupply(nearbyRiders, parcelCategories),
    [nearbyRiders, parcelCategories]
  );

  /** Same gate as ride-book: no book UI until supply (and fares, once settled) allow it. */
  const noVehiclesAvailable = useMemo(() => {
    if (!pickupPoint || !dropPoint) return false;
    if (!vehiclesFilterReady) return false;
    // Still waiting on first supply response — don't flash unavailable.
    if (!supplyReady || availabilityLoading) return false;

    if (allVehicles.length > 0 && !hasCaptainSupply) {
      return true;
    }

    // While fares are still loading, keep waiting — don't flash "unavailable".
    if (!faresSettled && fareTripKm != null) return false;

    if (displayVehicles.length === 0) return true;

    return false;
  }, [
    pickupPoint,
    dropPoint,
    vehiclesFilterReady,
    displayVehicles.length,
    allVehicles.length,
    hasCaptainSupply,
    faresSettled,
    fareTripKm,
    supplyReady,
    availabilityLoading,
  ]);

  const unavailableMessage = useMemo(() => {
    if (fareTripKm != null && fareTripKm > 0) {
      return "Oops! No parcel vehicles are available for this route right now. The trip may be too long for nearby vehicles, or no captains are online. Try a different pickup or drop.";
    }
    return "Oops! No riders available near your pickup location. Please select a different pickup or try again shortly.";
  }, [fareTripKm]);

  useEffect(() => {
    // Captains nearby without a payable fare still means the book sheet is unusable.
    if (displayVehicles.length > 0) {
      setServiceUnavailableVisible(false);
      return;
    }
    if (!noVehiclesAvailable) return;
    // Short delay so brief refetch flicker doesn't flash the sheet.
    const t = setTimeout(() => setServiceUnavailableVisible(true), 280);
    return () => clearTimeout(t);
  }, [displayVehicles.length, noVehiclesAvailable]);

  useEffect(() => {
    if (displayVehicles.length === 0) return;
    if (selectedVehicleId && displayVehicles.some((v) => v.id === selectedVehicleId)) return;
    setSelectedVehicleId(displayVehicles[0]!.id);
  }, [displayVehicles, selectedVehicleId]);

  const pickupLabel = truncateAddress(pickup?.primary || pickup?.fullAddress || "Pickup");
  const dropLabel = truncateAddress(drop?.primary || drop?.fullAddress || "Drop");

  const mapCenter = useMemo(() => {
    if (pickupPoint && dropPoint) {
      return {
        latitude: (pickupPoint.latitude + dropPoint.latitude) / 2,
        longitude: (pickupPoint.longitude + dropPoint.longitude) / 2,
      };
    }
    if (pickupPoint) return pickupPoint;
    return { latitude: 28.6139, longitude: 77.209 };
  }, [pickupPoint, dropPoint]);

  const fitMap = useCallback(() => {
    const map = mapRef.current;
    if (!map || !pickupPoint || !dropPoint) return;
    const padding = rideMapFitPadding({ topInset: insets.top });
    const pts =
      routeCoordinates.length > 1
        ? routeBoundsFitPoints(routeCoordinates, [pickupPoint, dropPoint])
        : endpointsBoundsFitPoints([pickupPoint, dropPoint]);
    map.fitToCoordinates(pts, {
      edgePadding: padding,
      animated: true,
      maxZoom: rideMapFitMaxZoom(tripKm),
    });
    setMapSyncToken((t) => t + 1);
  }, [pickupPoint, dropPoint, routeCoordinates, insets.top, tripKm]);

  useEffect(() => {
    const t = setTimeout(fitMap, 280);
    return () => clearTimeout(t);
  }, [fitMap]);

  const pillBias: { pickup: InwardBias; drop: InwardBias } = {
    pickup: "right",
    drop: "left",
  };

  const openSearch = (field: "pickup" | "drop") => {
    useParcelBookingStore.getState().markPreserveDraftOnNextFocus();
    router.push({
      pathname: "/home/service/parcel-location",
      params: { field },
    } as never);
  };

  const goToParcelSearching = useCallback(() => {
    if (noVehiclesAvailable || serviceUnavailableVisible) return;
    if (!selectedVehicle) return;
    const fare = fareByVehicle[selectedVehicle.id];
    if (!(fare != null && fare > 0)) return;
    // Require a matching nearby captain for the chosen category (ride-parity).
    if (!hasNearbyParcelCaptainSupply(nearbyRiders, [selectedVehicle.id as ParcelVehicleCategoryCode])) {
      useParcelBookingStore.getState().markGuidelinesShown();
      setServiceUnavailableVisible(true);
      return;
    }
    const offerPreview = estimateMatchingRidePlatformOffer({
      fare,
      vehicleId: selectedVehicle.id,
      offers: parcelFeaturedOffers,
    });
    const displayPayable = offerPreview.discount >= 1 ? offerPreview.payable : fare;
    useParcelBookingStore.getState().setSearchInFlight(true);
    useParcelBookingStore.getState().markGuidelinesShown();
    useParcelBookingStore.getState().markPreserveDraftOnNextFocus();
    router.push({
      pathname: "/home/service/parcel-searching",
      params: {
        vehicleId: selectedVehicle.id,
        vehicleName: selectedVehicle.name,
        imageKey: selectedVehicle.imageKey,
        fare: String(fare),
        quotedGrandTotal: String(displayPayable),
        ...(offerPreview.offerId != null && offerPreview.discount >= 1
          ? { selectedPlatformOfferId: String(offerPreview.offerId) }
          : { forceNoAutoOffer: "true" }),
        // Pass the same km the quote used so searching distance + place payload match fare.
        ...(fareTripKm != null
          ? { tripKm: String(fareTripKm) }
          : tripKm != null
            ? { tripKm: String(Math.round(tripKm * 100) / 100) }
            : {}),
        ...(selectedEtaMins != null ? { routeEtaMins: String(selectedEtaMins) } : {}),
        payAt,
        paymentMethod: paymentMode,
      },
    } as never);
  }, [
    noVehiclesAvailable,
    serviceUnavailableVisible,
    selectedVehicle,
    fareByVehicle,
    nearbyRiders,
    parcelFeaturedOffers,
    fareTripKm,
    tripKm,
    selectedEtaMins,
    payAt,
    paymentMode,
    router,
  ]);

  const mapNearbyRiders = useMemo(() => {
    if (!selectedVehicle) return nearbyRiders;
    return nearbyRiders.filter((r) =>
      parcelCategoryHasNearbySupply([r], selectedVehicle.id as ParcelVehicleCategoryCode)
    );
  }, [nearbyRiders, selectedVehicle]);

  const effectiveBottomSheetHeight = bottomSheetHeight;
  const selectedFare = selectedVehicle ? fareByVehicle[selectedVehicle.id] : undefined;
  const showBookSheet = !serviceUnavailableVisible;

  if (!pickup || !drop) {
    return <View style={styles.root} />;
  }

  return (
    <View style={styles.root}>
      <StatusBar style="dark" backgroundColor={HERO_MINT} />
      <View style={styles.mapWrap}>
        <RideBookMap
          ref={mapRef}
          center={mapCenter}
          routeCoordinates={routeCoordinates}
          showRoadPolyline={routeCoordinates.length > 1}
          stopCoords={[]}
          nearbyRiders={mapNearbyRiders}
          style={StyleSheet.absoluteFill}
          onMapReady={fitMap}
          onRegionChange={() => setMapFrameTick((n) => n + 1)}
          onRegionChangeComplete={() => setMapSyncToken((t) => t + 1)}
        />

        <RideRouteMapPillOverlay
          mapRef={mapRef}
          pickupPoint={pickupPoint}
          dropPoint={dropPoint}
          pickupLabel={pickupLabel}
          dropLabel={dropLabel}
          pickupBias={pillBias.pickup}
          dropBias={pillBias.drop}
          syncToken={mapSyncToken}
          mapFrameTick={mapFrameTick}
          editable={false}
          onEditPickup={() => openSearch("pickup")}
          onEditDrop={() => openSearch("drop")}
        />

        {routeLoading ? (
          <View
            style={[
              styles.routeLoadingPill,
              { bottom: effectiveBottomSheetHeight + 16 },
            ]}
          >
            <ActivityIndicator size="small" color={GatiMitraColors.primaryMint} />
            <AppText style={styles.routeLoadingText}>Calculating route…</AppText>
          </View>
        ) : null}

        <View style={styles.mapOverlay} pointerEvents="box-none">
          <TouchableOpacity
            style={[styles.locateFab, { bottom: effectiveBottomSheetHeight + 16 }]}
            onPress={fitMap}
            activeOpacity={0.88}
          >
            <Ionicons name="locate" size={22} color="#2563EB" />
          </TouchableOpacity>
        </View>
      </View>

      {showBookSheet ? (
        <View
          style={[styles.bottomSheet, { paddingBottom: Math.max(insets.bottom, 12) }]}
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            if (h > 0 && Math.abs(h - bottomSheetHeight) > 2) {
              setBottomSheetHeight(h);
            }
          }}
        >
          <View style={styles.sheetHandle} />

          {receiver ? (
            <TouchableOpacity
              style={styles.receiverRow}
              onPress={() => setReceiverSheetOpen(true)}
              activeOpacity={0.85}
            >
              <View style={styles.receiverIcon}>
                <Ionicons name="person" size={16} color={GatiMitraColors.deepMintStart} />
              </View>
              <View style={styles.receiverBody}>
                <AppText style={styles.receiverName} numberOfLines={1}>
                  {receiver.name}
                </AppText>
                <AppText style={styles.receiverMobile} numberOfLines={1}>
                  +91 {receiver.mobile}
                </AppText>
              </View>
              <AppText style={styles.receiverEdit}>Edit</AppText>
            </TouchableOpacity>
          ) : null}

          <View style={styles.vehicleList}>
            {showVehiclesLoading ? (
              <View style={styles.vehiclesLoading}>
                <ActivityIndicator size="small" color={GatiMitraColors.deepMintStart} />
                <AppText style={styles.vehiclesLoadingText}>Finding available vehicles…</AppText>
              </View>
            ) : null}
            {!showVehiclesLoading
              ? displayVehicles.map((vehicle) => {              const selected = vehicle.id === selectedVehicle?.id;
              const img =
                vehicle.imageKey === "van" ? null : resolveRideImage(vehicle.imageKey);
              const fare = fareByVehicle[vehicle.id];
              const offerPreview =
                fare != null && fare > 0
                  ? estimateMatchingRidePlatformOffer({
                      fare,
                      vehicleId: vehicle.id,
                      offers: parcelFeaturedOffers,
                    })
                  : { discount: 0, payable: fare ?? 0 };
              const offerMatches = offerPreview.discount >= 1 && fare != null;
              const payable = offerMatches ? offerPreview.payable : fare;
              return (
                <TouchableOpacity
                  key={vehicle.id}
                  style={[styles.optionCard, selected && styles.optionCardSelected]}
                  activeOpacity={0.88}
                  onPress={() => setSelectedVehicleId(vehicle.id)}
                >
                  {vehicle.imageKey === "van" ? (
                    <AppAssetImage
                      assetKey={CX.home.serviceParcel}
                      style={styles.optionImg}
                      contentFit="contain"
                    />
                  ) : img ? (
                    <Image source={img} style={styles.optionImg} resizeMode="contain" />
                  ) : (
                    <View style={styles.optionImgFallback}>
                      <Ionicons
                        name="bicycle"
                        size={28}
                        color={GatiMitraColors.deepMintStart}
                      />
                    </View>
                  )}
                  <View style={styles.optionBody}>
                    <View style={styles.optionTopRow}>
                      <View style={styles.optionTextCol}>
                        <View style={styles.optionTitleRow}>
                          <AppText style={styles.optionTitle}>{vehicle.name}</AppText>
                          {offerMatches ? (
                            <View style={styles.offBadge}>
                              <AppText style={styles.offBadgeText}>₹{offerPreview.discount} OFF</AppText>
                            </View>
                          ) : null}
                        </View>
                        <AppText style={styles.optionSub} numberOfLines={2}>
                          {vehicle.blurb}
                        </AppText>
                      </View>
                      {faresLoading && fare == null ? (
                        <ActivityIndicator size="small" color={GatiMitraColors.deepMintStart} />
                      ) : payable != null && payable > 0 ? (
                        <View style={styles.optionFareCol}>
                          {offerMatches && fare != null && fare > payable ? (
                            <AppText style={styles.optionFareStrike}>₹{fare}</AppText>
                          ) : null}
                          <AppText style={styles.optionFare}>₹{payable}</AppText>
                        </View>
                      ) : (
                        <AppText style={styles.optionFareMuted}>—</AppText>
                      )}
                    </View>
                    <View style={styles.capacityRow}>
                      <Ionicons name="cube-outline" size={14} color="#64748B" />
                      <AppText style={styles.capacityText} numberOfLines={1}>
                        {vehicle.capacityRow}
                      </AppText>
                      <AppText style={styles.capacityEta} numberOfLines={1}>
                        · {etaByVehicle[vehicle.id] ?? "—"} mins
                      </AppText>
                    </View>
                  </View>
                </TouchableOpacity>
              );
            })
              : null}
          </View>

          {/* 2-col grid: left = PAY AT + Cash, right = Pickup/Drop + Offers (edge-aligned). */}
          <View style={styles.payGrid}>
            {paymentMode === "cash" ? (
              <View style={styles.payGridRow}>
                <View style={styles.payGridLeft}>
                  <AppText style={styles.payAtLabel}>PAY AT</AppText>
                </View>
                <View style={styles.payGridRight}>
                  <View style={styles.payAtToggle}>
                    <TouchableOpacity
                      style={[styles.payAtOpt, payAt === "pickup" && styles.payAtOptOn]}
                      onPress={() => setPayAt("pickup")}
                      activeOpacity={0.85}
                    >
                      <AppText
                        style={[
                          styles.payAtOptText,
                          payAt === "pickup" && styles.payAtOptTextOn,
                        ]}
                      >
                        Pickup
                      </AppText>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.payAtOpt, payAt === "drop" && styles.payAtOptOn]}
                      onPress={() => setPayAt("drop")}
                      activeOpacity={0.85}
                    >
                      <AppText
                        style={[styles.payAtOptText, payAt === "drop" && styles.payAtOptTextOn]}
                      >
                        Drop
                      </AppText>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ) : null}

            <View style={[styles.payGridRow, styles.payOffersRow]}>
              <TouchableOpacity
                style={styles.payGridLeft}
                activeOpacity={0.85}
                onPress={() => setPaymentSheetOpen(true)}
              >
                <Ionicons
                  name={paymentMode === "online" ? "card-outline" : "wallet-outline"}
                  size={18}
                  color="#111827"
                />
                <AppText style={styles.payOffersText}>
                  {paymentMode === "online" ? "Online" : "Cash"}
                </AppText>
                <Ionicons name="chevron-forward" size={14} color="#9CA3AF" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.payGridRight}
                activeOpacity={0.85}
                onPress={() => setOffersSheetOpen(true)}
              >
                <Ionicons name="pricetag-outline" size={18} color="#111827" />
                <AppText style={styles.payOffersText}>
                  Offers{parcelBookOffers.length > 0 ? ` (${parcelBookOffers.length})` : ""}
                </AppText>
                <Ionicons name="chevron-forward" size={14} color="#9CA3AF" />
              </TouchableOpacity>
            </View>
          </View>

          <TouchableOpacity
            style={[
              styles.bookBtn,
              (!selectedVehicle || !(selectedFare != null && selectedFare > 0)) &&
                styles.bookBtnDisabled,
            ]}
            activeOpacity={0.9}
            disabled={!selectedVehicle || !(selectedFare != null && selectedFare > 0)}
            onPress={() => {
              // Receiver confirm must NOT auto-book — user taps Book again after confirm.
              if (!receiver) {
                setReceiverSheetOpen(true);
                return;
              }
              goToParcelSearching();
            }}
          >
            <AppText style={styles.bookBtnText}>
              Book Parcel on {selectedVehicle?.name ?? "…"}
            </AppText>
          </TouchableOpacity>
        </View>
      ) : null}

      <RideServiceUnavailableSheet
        visible={serviceUnavailableVisible}
        message={unavailableMessage}
        onOkay={() => {
          useParcelBookingStore.getState().markGuidelinesShown();
          setServiceUnavailableVisible(false);
          router.back();
        }}
      />

      <ParcelPaymentModeSheet
        visible={paymentSheetOpen}
        onClose={() => setPaymentSheetOpen(false)}
        selected={paymentMode}
        onSelect={setPaymentMode}
      />

      <ParcelOffersSheet
        visible={offersSheetOpen}
        onClose={() => setOffersSheetOpen(false)}
        offers={parcelBookOffers}
      />

      <ParcelReceiverDetailsBottomSheet
        visible={receiverSheetOpen}
        onClose={() => setReceiverSheetOpen(false)}
        vehicleName={selectedVehicle?.name ?? "Parcel"}
        initialName={receiver?.name ?? drop?.contactName ?? ""}
        initialMobile={receiver?.mobile ?? drop?.contactMobile ?? ""}
        onConfirm={({ name, mobile }) => {
          setReceiver({ name, mobile });
          setReceiverSheetOpen(false);
          // Stay on book sheet — booking starts only when user taps
          // "Book Parcel on {vehicle}" again.
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#F8FAFC",
  },
  mapWrap: {
    flex: 1,
  },
  mapOverlay: {
    ...StyleSheet.absoluteFillObject,
  },
  locateFab: {
    position: "absolute",
    right: 14,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
    elevation: 3,
    shadowColor: "#000",
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  routeLoadingPill: {
    position: "absolute",
    alignSelf: "center",
    left: 24,
    right: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#fff",
    borderRadius: 20,
    paddingVertical: 10,
    elevation: 2,
  },
  routeLoadingText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#334155",
  },
  bottomSheet: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 12,
    elevation: 8,
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -2 },
  },
  sheetHandle: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#E2E8F0",
    marginBottom: 4,
  },
  vehicleList: {
    gap: 10,
  },
  vehiclesLoading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 28,
  },
  vehiclesLoadingText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#64748B",
  },
  receiverRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: GatiMitraColors.mintSoft,
    borderWidth: 1,
    borderColor: GatiMitraColors.mintHighlight,
  },
  receiverIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
  },
  receiverBody: {
    flex: 1,
    minWidth: 0,
  },
  receiverName: {
    fontSize: 14,
    fontWeight: "800",
    color: "#0F172A",
  },
  receiverMobile: {
    marginTop: 1,
    fontSize: 12,
    fontWeight: "600",
    color: "#64748B",
  },
  receiverEdit: {
    fontSize: 13,
    fontWeight: "700",
    color: GatiMitraColors.deepMintStart,
  },
  optionCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    borderWidth: 1.5,
    borderColor: "#E2E8F0",
    borderRadius: 14,
    padding: 12,
  },
  optionCardSelected: {
    borderColor: "#0F172A",
  },
  optionImg: {
    width: 56,
    height: 56,
    marginTop: 2,
  },
  optionImgFallback: {
    width: 56,
    height: 56,
    borderRadius: 12,
    backgroundColor: GatiMitraColors.mintSoft,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  optionBody: {
    flex: 1,
    minWidth: 0,
    gap: 8,
  },
  optionTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  optionTextCol: {
    flex: 1,
    minWidth: 0,
  },
  optionTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: "#0F172A",
  },
  optionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  offBadge: {
    paddingHorizontal: 6,
    height: 18,
    borderRadius: 9,
    backgroundColor: GatiMitraColors.primaryMint,
    alignItems: "center",
    justifyContent: "center",
  },
  offBadgeText: {
    fontSize: 9,
    fontWeight: "800",
    color: "#FFFFFF",
    letterSpacing: 0.2,
  },
  optionSub: {
    marginTop: 2,
    fontSize: 12,
    color: "#64748B",
    lineHeight: 16,
  },
  capacityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  capacityText: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "600",
    color: "#64748B",
  },
  capacityEta: {
    fontSize: 12,
    fontWeight: "600",
    color: "#94A3B8",
  },
  optionFare: {
    fontSize: 18,
    fontWeight: "900",
    color: "#0F172A",
  },
  optionFareCol: {
    alignItems: "flex-end",
  },
  optionFareStrike: {
    fontSize: 12,
    fontWeight: "700",
    color: "#94A3B8",
    textDecorationLine: "line-through",
  },
  optionFareMuted: {
    fontSize: 18,
    fontWeight: "700",
    color: "#94A3B8",
  },
  /**
   * Same horizontal inset as optionCard padding (12) so PAY AT / Cash / Offers
   * line up with vehicle card content (bike … ₹fare), not outside the card.
   */
  payGrid: {
    gap: 4,
    paddingHorizontal: 12,
  },
  payGridRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  /** Left column — PAY AT + Cash, left edge matches vehicle card content. */
  payGridLeft: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 6,
    minWidth: 0,
  },
  /** Right column — Pickup/Drop + Offers, right edge matches vehicle card. */
  payGridRight: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  payOffersRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: "#E2E8F0",
    paddingVertical: 10,
  },
  payOffersDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: "stretch",
    backgroundColor: "#E2E8F0",
  },
  payOffersText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#111827",
  },
  payAtLabel: {
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.6,
    color: "#64748B",
  },
  payAtToggle: {
    flexDirection: "row",
    backgroundColor: "#F1F5F9",
    borderRadius: 10,
    padding: 3,
  },
  payAtOpt: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
  },
  payAtOptOn: {
    backgroundColor: "#1E3A5F",
  },
  payAtOptText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#64748B",
  },
  payAtOptTextOn: {
    color: "#fff",
  },
  bookBtn: {
    backgroundColor: GatiMitraColors.deepMintStart,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: "center",
  },
  bookBtnDisabled: {
    opacity: 0.45,
  },
  bookBtnText: {
    fontSize: 16,
    fontWeight: "800",
    color: "#fff",
  },
});
