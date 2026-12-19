/**
 * Location global state - permission, coords, reverse-geocoded address.
 *
 * Priority for nearby merchants / home discovery:
 * 1. Live GPS ("current") — default when no bound saved address, or after backend
 *    reconcile switches away from a saved address the user has traveled far from
 * 2. Explicit / backend-kept saved address ("selected") — after user picks Saved/Add New,
 *    or when POST /active-location/reconcile keeps the bound address (GPS still nearby)
 * 3. Server active-location — single source of truth; client applies reconcile responses
 *
 * Cold start clears local AsyncStorage selection; backend reconcile may restore a
 * still-nearby saved address from customer_active_location.address_id.
 */

import { create } from "zustand";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  LOCATION_SIGNIFICANT_MOVE_METERS,
  acquireProgressivePosition,
  coordsMovedSignificantly,
  getDeviceLocationReadiness,
  invalidateDeviceLocationReadiness,
  withTimeout,
  type LocationPermissionStatus,
  type DeviceLocationReadiness,
  type ProgressiveFix,
} from "@gatimitra/expo-location-kit";
import {
  reverseGeocode,
  seedReverseGeocodeCache,
  type ReverseGeocodeResult,
} from "@/services/location.service";
import {
  loadLastKnownLocation,
  peekLastKnownLocation,
  saveLastKnownLocation,
  classifyFreshness,
  type LocationFreshness,
  type PersistedDeviceLocation,
} from "@/lib/lastKnownLocationCache";
import { sameReverseGeocodeCell } from "@/lib/reverseGeocodeCacheKey";
import { metresBetween, pinStillHolds, shouldReplaceFix } from "@/lib/locationFixSelection";
import { startupLaunchLog } from "@/lib/startupPerf";

function isSmsBlockingLocationPrompts(): boolean {
  try {
    // Lazy — locationStore must not import smsPermissionStore at module load
    // (that cycle pulled authStore before it finished initializing).
    return (
      require("@/store/smsPermissionStore") as typeof import("@/store/smsPermissionStore")
    ).isSmsBlockingLocationPrompts();
  } catch {
    return false;
  }
}

export {
  LOCATION_SIGNIFICANT_MOVE_METERS,
  coordsMovedSignificantly,
  getDeviceLocationReadiness,
  invalidateDeviceLocationReadiness,
  withTimeout,
};
export type { LocationPermissionStatus, DeviceLocationReadiness };

/** Precise-address budget. The header paints earlier via a provisional label. */
const GEOCODE_MS = 5_000;
const STORAGE_KEY = "@gatimitra/last_selected_location_v1";
/** Survives cold start — "Device location not enabled" sheet must not reopen on every entry. */
const LOCATION_SHEET_DISMISS_KEY = "@gatimitra/cx_location_enable_sheet_dismissed_v1";
/** Toggle verbose location logging for field debugging (raw coords, accuracy, PIN). */
const LOCATION_DEBUG = __DEV__;

async function readLocationSheetPersistDismissed(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(LOCATION_SHEET_DISMISS_KEY)) === "1";
  } catch {
    return false;
  }
}

function writeLocationSheetPersistDismissed(dismissed: boolean): void {
  if (dismissed) {
    AsyncStorage.setItem(LOCATION_SHEET_DISMISS_KEY, "1").catch(() => {});
  } else {
    AsyncStorage.removeItem(LOCATION_SHEET_DISMISS_KEY).catch(() => {});
  }
}

function hasUsableDeliveryPin(state: {
  coords: { latitude: number; longitude: number } | null;
  address: ReverseGeocodeResult | null;
}): boolean {
  return (
    state.coords != null &&
    state.address != null &&
    !isPlaceholderAddress(state.address)
  );
}

function logLocation(event: string, data: Record<string, unknown>): void {
  if (!LOCATION_DEBUG) return;
  // eslint-disable-next-line no-console
  console.log(`[location] ${event}`, { ...data, ts: new Date().toISOString() });
}

type PersistedSelectedLocation = {
  coords: { latitude: number; longitude: number };
  address: ReverseGeocodeResult;
  savedAt: number;
};

async function geocodeOrFallback(
  longitude: number,
  latitude: number,
  onProvisional?: (result: ReverseGeocodeResult) => void
): Promise<ReverseGeocodeResult> {
  try {
    const result = await withTimeout(
      reverseGeocode(longitude, latitude, onProvisional ? { onProvisional } : undefined),
      GEOCODE_MS
    );
    logLocation("reverse-geocode", {
      latitude,
      longitude,
      provider: result.provider,
      primary: result.primary,
      city: result.city,
      state: result.state,
      pincode: result.pincode,
      distanceM: result.distanceM,
      approximate: result.approximate,
      fullAddress: result.fullAddress,
    });
    if (result.approximate) {
      logLocation("reverse-geocode-approximate", {
        latitude,
        longitude,
        nearestFeatureM: result.distanceM,
        pincode: result.pincode,
        note: "nearest mapped feature is far from GPS — street/PIN is a best-effort approximation for this area",
      });
    }
    return result;
  } catch {
    // Never put raw lat,lng into customer-facing address fields.
    return {
      primary: "Current location",
      secondary: "",
      fullAddress: "Current location",
      city: null,
      state: null,
      pincode: null,
    };
  }
}

/** User-chosen pin vs device GPS – selected wins for listing until explicit "use current location". */
export type LocationSource = "selected" | "current";

/**
 * nearby = GPS was within retention at select time (resume may auto-switch if user travels).
 * remote = intentional "order for someone else" (resume must keep until cold start).
 */
export type SessionSelectionKind = "nearby" | "remote";

/**
 * Monotonic token for live-GPS commits: an explicit address pick bumps it, so a fix still
 * arriving from an in-flight GPS session can never overwrite that intentional choice.
 */
let locationFetchSeq = 0;

/** Per-geocode token: only the newest coordinate's async geocode is applied. */
let addressCommitSeq = 0;

/** Where the visible address was resolved. The label only describes coords near this. */
let addressAnchor: { latitude: number; longitude: number } | null = null;

/**
 * One reverse-geocode in flight. Sharper GPS fixes inside this radius must not cancel
 * it — that restart loop was what left the header on "Detecting address…".
 */
const GEOCODE_COALESCE_M = 80;
let geocodeFlight: { token: number; latitude: number; longitude: number } | null = null;
let geocodeFollowUp: {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  timestampMs?: number;
  source?: PersistedDeviceLocation["source"];
} | null = null;

/** Dev-only performance metrics: app-action → each location milestone (section 26). */
type LocationMetric =
  | "location_permission_ms"
  | "last_known_location_ms"
  | "first_location_fix_ms"
  | "accurate_location_fix_ms"
  | "reverse_geocode_ms"
  | "total_location_ready_ms";

function logMetric(metric: LocationMetric, ms: number): void {
  if (!LOCATION_DEBUG && !__DEV__) return;
  // eslint-disable-next-line no-console
  console.log(`[location:perf] ${metric} = ${Math.round(ms)}ms`);
  if (__DEV__) {
    try {
      const { startupMeasure, startupInc } = require("@/lib/startupPerf") as typeof import("@/lib/startupPerf");
      if (metric === "last_known_location_ms" || metric === "first_location_fix_ms") {
        startupInc("gps_requests");
        startupMeasure(metric, "process_start");
      } else if (metric === "reverse_geocode_ms") {
        startupMeasure("address_resolved", "process_start");
      } else if (metric === "total_location_ready_ms") {
        startupMeasure("cached_or_fresh_location_ready", "process_start");
      }
    } catch {
      // ignore circular/dev load issues
    }
  }
}

type DeviceFix = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  timestampMs: number;
  source: PersistedDeviceLocation["source"];
};

function currentDeviceFix(): DeviceFix | null {
  const s = useLocationStore.getState();
  if (!s.coords) return null;
  return {
    latitude: s.coords.latitude,
    longitude: s.coords.longitude,
    accuracy: s.coordsAccuracy,
    timestampMs: s.coordsUpdatedAt ?? 0,
    source: (s.coordsSource as PersistedDeviceLocation["source"]) ?? "last-known",
  };
}

export function isPlaceholderAddress(address: ReverseGeocodeResult | null | undefined): boolean {
  if (!address) return true;
  const primary = (address.primary ?? "").trim().toLowerCase();
  return (
    (primary === "" || primary === "current location" || primary === DETECTING_ADDRESS.toLowerCase()) &&
    !address.city &&
    !address.state &&
    !address.pincode
  );
}

const DETECTING_ADDRESS = "Detecting address…";
/** Below this the visible label still describes the point: no new geocode needed. */
const ADDRESS_VALID_M = 25;
/** Second chance for a failed geocode: mobile networks often recover within seconds. */
const GEOCODE_RETRY_MS = 400;

function namedPlaceholder(primary: string): ReverseGeocodeResult {
  return { primary, secondary: "", fullAddress: primary, city: null, state: null, pincode: null };
}

/** Metres from `point` to where the visible address was resolved; Infinity when unknown. */
export function distanceFromAddressAnchorM(point: { latitude: number; longitude: number }): number {
  if (!addressAnchor) return Number.POSITIVE_INFINITY;
  return metresBetween(
    addressAnchor.latitude,
    addressAnchor.longitude,
    point.latitude,
    point.longitude
  );
}

/** For code outside the store that has just written a resolved address for this point. */
export function noteAddressResolvedAt(point: { latitude: number; longitude: number }): void {
  addressAnchor = { latitude: point.latitude, longitude: point.longitude };
}

/** Where the visible address was resolved. Null for a selected delivery address. */
export function getAddressAnchor(): { latitude: number; longitude: number } | null {
  return addressAnchor;
}

/**
 * Resolve the address for a device coordinate and apply it, unless a newer coordinate or
 * an explicit pick has superseded it. Retries once. When it still fails, a label from a
 * different place is dropped rather than left describing where the user no longer is.
 */
export function resolveDeviceAddress(point: {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  timestampMs?: number;
  source?: PersistedDeviceLocation["source"];
}): void {
  const cur = useLocationStore.getState();
  // Progressive GPS noise within ~11 m must not re-fire reverse geocode / logs.
  // Approximate labels are not "done" — allow another pass once GPS settles.
  if (
    cur.locationSource !== "selected" &&
    !isPlaceholderAddress(cur.address) &&
    !cur.address?.approximate &&
    addressAnchor &&
    sameReverseGeocodeCell(addressAnchor, point)
  ) {
    return;
  }

  // A lookup for this spot is already running. Restarting it on every sharper GPS
  // sample was cancelling the address that was about to land, so the header stayed
  // on "Detecting address…" for the whole satellite lock.
  if (
    geocodeFlight &&
    cur.locationSource !== "selected" &&
    metresBetween(geocodeFlight.latitude, geocodeFlight.longitude, point.latitude, point.longitude) <
      GEOCODE_COALESCE_M
  ) {
    geocodeFollowUp = point;
    return;
  }

  const token = ++addressCommitSeq;
  geocodeFlight = { token, latitude: point.latitude, longitude: point.longitude };
  const startedAt = Date.now();
  startupLaunchLog("REVERSE_GEOCODE_START", { blocksHome: false });
  const superseded = () =>
    token !== addressCommitSeq || useLocationStore.getState().locationSource === "selected";

  const paint = (address: ReverseGeocodeResult, phase: "provisional" | "final") => {
    if (superseded() || isPlaceholderAddress(address)) return;
    const visible = useLocationStore.getState().address;
    if (
      address.approximate &&
      !isPlaceholderAddress(visible) &&
      !visible?.approximate &&
      distanceFromAddressAnchorM(point) < LABEL_STILL_NEARBY_M
    ) {
      if (phase === "final") {
        useLocationStore.setState({ refining: false, detectingTimedOut: false });
      }
      return;
    }
    addressAnchor = { latitude: point.latitude, longitude: point.longitude };
    useLocationStore.setState({
      address,
      refining: phase === "provisional",
      detectingTimedOut: false,
    });
    if (phase === "provisional") {
      startupLaunchLog("HOME_LOCATION_VISIBLE", {
        reason: "reverse_geocode_provisional",
        durationMs: Date.now() - startedAt,
        blocksHome: false,
      });
    }
  };

  void (async () => {
    try {
      let address = await geocodeOrFallback(point.longitude, point.latitude, (provisional) =>
        paint(provisional, "provisional")
      );
      if (superseded()) return;
      if (isPlaceholderAddress(address)) {
        await new Promise((resolve) => setTimeout(resolve, GEOCODE_RETRY_MS));
        if (superseded()) return;
        address = await geocodeOrFallback(point.longitude, point.latitude, (provisional) =>
          paint(provisional, "provisional")
        );
        if (superseded()) return;
      }
      logMetric("reverse_geocode_ms", Date.now() - startedAt);

      if (isPlaceholderAddress(address)) {
        const visible = useLocationStore.getState().address;
        const visibleStillTrue =
          !isPlaceholderAddress(visible) && distanceFromAddressAnchorM(point) < LABEL_STILL_NEARBY_M;
        useLocationStore.setState({
          address: visibleStillTrue ? visible : namedPlaceholder("Current location"),
          refining: false,
        });
        return;
      }

      const visible = useLocationStore.getState().address;
      if (
        address.approximate &&
        !isPlaceholderAddress(visible) &&
        !visible?.approximate &&
        distanceFromAddressAnchorM(point) < LABEL_STILL_NEARBY_M
      ) {
        logLocation("reverse-geocode-kept-better-nearby", {
          latitude: point.latitude,
          longitude: point.longitude,
          keptPrimary: visible?.primary,
          rejectedPrimary: address.primary,
          rejectedDistanceM: address.distanceM,
        });
        addressAnchor = { latitude: point.latitude, longitude: point.longitude };
        useLocationStore.setState({ refining: false, detectingTimedOut: false });
        startupLaunchLog("HOME_LOCATION_VISIBLE", {
          reason: "kept_better_nearby",
          durationMs: Date.now() - startedAt,
          blocksHome: false,
        });
        return;
      }

      addressAnchor = { latitude: point.latitude, longitude: point.longitude };
      useLocationStore.setState({ address, refining: false, detectingTimedOut: false });
      startupLaunchLog("REVERSE_GEOCODE_DONE", {
        durationMs: Date.now() - startedAt,
        hasPrimary: Boolean(address.primary),
        approximate: Boolean(address.approximate),
        blocksHome: false,
      });
      startupLaunchLog("HOME_LOCATION_VISIBLE", {
        reason: "reverse_geocode",
        durationMs: Date.now() - startedAt,
        blocksHome: false,
      });
      saveLastKnownLocation({
        lat: point.latitude,
        lon: point.longitude,
        accuracy: point.accuracy ?? useLocationStore.getState().coordsAccuracy,
        updatedAt: point.timestampMs ?? Date.now(),
        source: point.source ?? "accurate",
        // Keep even a coarse label so the next open paints a place immediately.
        // approximate stays set, so the next session still re-resolves with Mapbox.
        address,
      });
    } finally {
      if (geocodeFlight?.token === token) geocodeFlight = null;
      const follow = geocodeFollowUp;
      geocodeFollowUp = null;
      if (!follow || superseded()) return;
      if (
        metresBetween(point.latitude, point.longitude, follow.latitude, follow.longitude) <
        ADDRESS_VALID_M
      ) {
        return;
      }
      resolveDeviceAddress(follow);
    }
  })();
}

/** A failed geocode keeps the old label only if the user is still roughly in that place. */
const LABEL_STILL_NEARBY_M = 300;

/**
 * Auto-matched saved label for a fresh GPS pin.
 * The saved address row is never rewritten; only the on-screen label is borrowed
 * while the user is still standing next to that saved point.
 */
export type GpsSavedMatch = {
  id: number;
  label: string;
  latitude: number;
  longitude: number;
};
let gpsSavedMatch: GpsSavedMatch | null = null;

/** Reliable auto-match only. A coarse fix must not silently pick Home/Work. */
export const GPS_SAVED_MATCH_MAX_ACCURACY_M = 60;
export const GPS_SAVED_MATCH_MAX_DISTANCE_M = 80;

export function getGpsSavedMatch(): GpsSavedMatch | null {
  return gpsSavedMatch;
}

export function setGpsSavedMatch(match: GpsSavedMatch | null): void {
  gpsSavedMatch = match;
}

/**
 * Commit device coordinates immediately: the coordinate is live before its address is
 * known, so listings react at once. The address follows asynchronously, and only when the
 * user has actually moved away from where the current label was resolved.
 */
/** Start the nearby store list as soon as a pin exists, without waiting for the address. */
function prefetchNearbyStores(lat: number, lng: number): void {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  try {
    const { queryClient } = require("@/lib/queryClient") as typeof import("@/lib/queryClient");
    const { prefetchMerchantsList } =
      require("@/lib/merchantsListCache") as typeof import("@/lib/merchantsListCache");
    const { useDietaryPreferenceStore } =
      require("@/store/dietaryPreferenceStore") as typeof import("@/store/dietaryPreferenceStore");
    const vegOnly = useDietaryPreferenceStore.getState().vegOnly === true;
    void prefetchMerchantsList(queryClient, lat, lng, vegOnly, "FOOD").catch(() => {});
    void prefetchMerchantsList(queryClient, lat, lng, false, "GROCERY").catch(() => {});
    const { prefetchFoodHomeLayout } =
      require("@/lib/foodHomeLayoutCache") as typeof import("@/lib/foodHomeLayoutCache");
    const address = useLocationStore.getState().address;
    void prefetchFoodHomeLayout(queryClient, address, { latitude: lat, longitude: lng }).catch(
      () => {}
    );
  } catch {
    // Listing prefetch must never block a location commit.
  }
}

function commitDeviceFix(fix: DeviceFix): void {
  const prev = useLocationStore.getState();
  const wasSelected = prev.locationSource === "selected";
  if (wasSelected) addressAnchor = null;
  AsyncStorage.removeItem(STORAGE_KEY).catch(() => {}); // drop any stale selected pin

  const match = gpsSavedMatch;
  const matchStillHolds =
    match != null &&
    fix.accuracy != null &&
    fix.accuracy <= GPS_SAVED_MATCH_MAX_ACCURACY_M &&
    metresBetween(match.latitude, match.longitude, fix.latitude, fix.longitude) <=
      GPS_SAVED_MATCH_MAX_DISTANCE_M;
  if (!matchStillHolds) gpsSavedMatch = null;

  const labelIsReal = !wasSelected && !isPlaceholderAddress(prev.address);
  // A coarse on-device label is good enough to show, but not good enough to stop refining.
  const labelIsExact = labelIsReal && prev.address?.approximate !== true;
  // Same object when the pin holds: zustand subscribers and coordinate-keyed queries see
  // no change, and only the accuracy and age below are updated.
  const heldPin = !wasSelected && prev.coords && pinStillHolds(prev.coords, fix) ? prev.coords : null;
  const needsGeocode = matchStillHolds
    ? false
    : !labelIsExact || (heldPin == null && distanceFromAddressAnchorM(fix) >= ADDRESS_VALID_M);

  useLocationStore.setState({
    coords: heldPin ?? { latitude: fix.latitude, longitude: fix.longitude },
    coordsAccuracy: fix.accuracy,
    coordsUpdatedAt: fix.timestampMs,
    coordsSource: fix.source,
    locationFreshness: classifyFreshness(fix.timestampMs),
    locationSource: "current",
    sessionSelectionKind: matchStillHolds ? "nearby" : null,
    sessionBoundAddressId: matchStillHolds ? match!.id : null,
    loading: false,
    refining: needsGeocode,
    detectingTimedOut: false,
    error: null,
    // Keep the last real label on screen while the geocode runs: never flash a spinner
    // over a usable address. A saved label stays only while GPS is still at that place.
    address: matchStillHolds
      ? prev.address
      : labelIsReal
        ? prev.address
        : namedPlaceholder(DETECTING_ADDRESS),
  });

  // Keep the last real label on disk while a refine runs, so a relaunch still paints
  // a place instead of "Detecting address…". A moved pin with no label stores none.
  saveLastKnownLocation({
    lat: fix.latitude,
    lon: fix.longitude,
    accuracy: fix.accuracy,
    updatedAt: fix.timestampMs,
    source: fix.source,
    address: labelIsReal ? prev.address : null,
  });

  if (needsGeocode) resolveDeviceAddress(fix);
  const pin = useLocationStore.getState().coords;
  if (pin) prefetchNearbyStores(pin.latitude, pin.longitude);
}

/** Accuracy good enough that a fix under 2 minutes old needs no new GPS session (metres). */
const ACCEPTABLE_ACCURACY_M = 100;

/** How long a caller with nothing on screen waits for the first fix. */
const FIRST_FIX_WAIT_MS = 3_500;

/** A fix this sharp may drive decisions like un-binding a saved address (metres). */
const TRUSTED_FIX_ACCURACY_M = 200;

/**
 * True when the store already has a just-acquired, sharp "current" pin, so a new GPS
 * session would learn nothing (e.g. tab switches, a quick resume).
 */
function hasFreshUsableCurrentCoords(): boolean {
  const s = useLocationStore.getState();
  if (s.locationSource === "selected") return false;
  if (!s.coords) return false;
  if (classifyFreshness(s.coordsUpdatedAt) !== "FRESH") return false;
  if (s.coordsAccuracy != null && s.coordsAccuracy > ACCEPTABLE_ACCURACY_M) return false;
  return true;
}

function toDeviceFix(fix: ProgressiveFix): DeviceFix {
  return {
    latitude: fix.latitude,
    longitude: fix.longitude,
    accuracy: fix.accuracy,
    // iOS reports fractional ms; the backend's capturedAtMs only accepts an integer.
    timestampMs: Math.round(fix.timestampMs),
    source: fix.source === "gps" ? "accurate" : fix.source,
  };
}

function commitIfBetter(fix: DeviceFix): void {
  const s = useLocationStore.getState();
  // A saved/searched pin is not a device fix: comparing against it (or its timestamp)
  // would reject the user's real position as an impossible jump.
  if (s.locationSource !== "selected") {
    const current = currentDeviceFix();
    // An older reading than the one held. (Not if that one is dated in the future: a clock
    // change must not freeze the pin.)
    if (current && fix.timestampMs < current.timestampMs && current.timestampMs <= Date.now()) return;
    if (!shouldReplaceFix(current, fix)) return;
  }
  commitDeviceFix(fix);
}

type DeviceAcquisition = {
  firstFix: Promise<DeviceFix | null>;
  done: Promise<DeviceFix | null>;
  /** First fix accurate enough to decide on; null if the session ends without one. */
  trusted: Promise<DeviceFix | null>;
  best: () => DeviceFix | null;
  /** Commits apply only while this matches locationFetchSeq. */
  commitSeq: number;
  /** May replace a selected pin: the user asked for "current location". */
  force: boolean;
};

let hydrateInflight: Promise<void> | null = null;
let activeAcquisition: DeviceAcquisition | null = null;
let lastAcquisition: DeviceAcquisition | null = null;

/**
 * Start the one GPS session, or join the running one. App open fires several callers
 * (bootstrap, reconcile, home, the permission host); they all share a single session
 * rather than each holding the GPS.
 */
function startDeviceAcquisition(force: boolean): DeviceAcquisition {
  if (activeAcquisition) {
    activeAcquisition.commitSeq = ++locationFetchSeq;
    activeAcquisition.force = activeAcquisition.force || force;
    return activeAcquisition;
  }
  const t0 = Date.now();
  let sawOsLastKnown = false;
  let sawFirstFresh = false;
  let resolveTrusted!: (fix: DeviceFix | null) => void;
  const trusted = new Promise<DeviceFix | null>((resolve) => (resolveTrusted = resolve));
  let loggedTrusted = false;
  const session = acquireProgressivePosition({
    log: logLocation,
    // Slightly tighter session so first usable fix lands sooner on Home.
    settleMs: 800,
    budgetMs: 5_500,
    onFix: (raw) => {
      const fix = toDeviceFix(raw);
      const elapsed = Date.now() - t0;
      const isOsLastKnown = raw.source === "last-known";
      if (isOsLastKnown) {
        if (!sawOsLastKnown) {
          sawOsLastKnown = true;
          logMetric("last_known_location_ms", elapsed);
          startupLaunchLog("OS_LAST_KNOWN_FIX", {
            durationMs: elapsed,
            accuracyM: fix.accuracy,
            source: fix.source,
            isLiveGps: false,
            blocksHome: false,
          });
          startupLaunchLog("HOME_LOCATION_VISIBLE", {
            reason: "os_last_known_progressive",
            durationMs: elapsed,
            accuracyM: fix.accuracy,
            freshness: classifyFreshness(fix.timestampMs),
            blocksHome: false,
          });
        }
      } else if (!sawFirstFresh) {
        sawFirstFresh = true;
        logMetric("first_location_fix_ms", elapsed);
        startupLaunchLog("FIRST_FRESH_GPS_FIX", {
          durationMs: elapsed,
          accuracyM: fix.accuracy,
          source: fix.source,
          isLiveGps: true,
          blocksHome: false,
        });
        startupLaunchLog("HOME_LOCATION_VISIBLE", {
          reason: "first_fresh_gps",
          durationMs: elapsed,
          accuracyM: fix.accuracy,
          freshness: classifyFreshness(fix.timestampMs),
          blocksHome: false,
        });
      }
      if (fix.accuracy != null && fix.accuracy <= TRUSTED_FIX_ACCURACY_M && !isOsLastKnown) {
        resolveTrusted(fix);
        if (!loggedTrusted) {
          loggedTrusted = true;
          logMetric("accurate_location_fix_ms", elapsed);
          startupLaunchLog("ACCURATE_GPS_FIX", {
            durationMs: elapsed,
            accuracyM: fix.accuracy,
            source: fix.source,
            isLiveGps: true,
            blocksHome: false,
          });
        }
      }
      const owner = acquisition;
      if (owner.commitSeq !== locationFetchSeq) return;
      if (useLocationStore.getState().locationSource === "selected" && !owner.force) return;
      // Commit immediately — reverse geocode stays async and must never delay the pin.
      commitIfBetter(fix);
    },
  });
  const acquisition: DeviceAcquisition = {
    firstFix: session.firstFix.then((fix) => (fix ? toDeviceFix(fix) : null)),
    trusted,
    best: () => {
      const fix = session.best();
      return fix ? toDeviceFix(fix) : null;
    },
    done: session.done.then((fix) => {
      if (activeAcquisition === acquisition) activeAcquisition = null;
      resolveTrusted(null);
      logMetric("accurate_location_fix_ms", Date.now() - t0);
      const deviceFix = fix ? toDeviceFix(fix) : null;
      if (deviceFix) {
        startupLaunchLog("GPS_SESSION_DONE", {
          durationMs: Date.now() - t0,
          accuracyM: deviceFix.accuracy,
          source: deviceFix.source,
          isLiveGps: deviceFix.source !== "last-known",
          blocksHome: false,
        });
        // Final sharp fix: if the header still shows a weak approximate, re-resolve once.
        const s = useLocationStore.getState();
        if (
          acquisition.commitSeq === locationFetchSeq &&
          s.locationSource === "current" &&
          (isPlaceholderAddress(s.address) || s.address?.approximate)
        ) {
          addressAnchor = null;
          resolveDeviceAddress(deviceFix);
        }
      }
      return deviceFix;
    }),
    commitSeq: ++locationFetchSeq,
    force,
  };
  activeAcquisition = acquisition;
  lastAcquisition = acquisition;
  return acquisition;
}

/**
 * A live device fix for a caller that must not act on a stale coordinate: the store's
 * own fix when it is just-acquired, otherwise the first fix of the shared GPS session,
 * bounded by `timeoutMs`. Null when nothing arrives in time.
 */
export async function awaitLiveDeviceFix(timeoutMs: number): Promise<DeviceFix | null> {
  if (hasFreshUsableCurrentCoords()) return currentDeviceFix();
  const { firstFix } = startDeviceAcquisition(false);
  return withTimeout(firstFix, timeoutMs).catch(() => null);
}

/**
 * Like awaitLiveDeviceFix, for decisions a rough fix could get wrong: waits for a fix
 * within TRUSTED_FIX_ACCURACY_M, and at the deadline returns the best fix so far (which
 * may be coarse: check with fixIsConclusive).
 */
export async function awaitTrustedDeviceFix(timeoutMs: number): Promise<DeviceFix | null> {
  if (hasFreshUsableCurrentCoords()) return currentDeviceFix();
  const acquisition = startDeviceAcquisition(false);
  const trusted = await withTimeout(acquisition.trusted, timeoutMs).catch(() => null);
  return trusted ?? acquisition.best();
}

/**
 * Can this fix be believed over `reference`? A sharp one can. A coarse one (a cell tower
 * can be kilometres out) only if it lands outside its own error radius of the reference:
 * inside it, the fix is no evidence the user has gone anywhere.
 */
export function fixIsConclusive(
  fix: { latitude: number; longitude: number; accuracy: number | null },
  reference: { latitude: number; longitude: number }
): boolean {
  if (fix.accuracy != null && fix.accuracy <= TRUSTED_FIX_ACCURACY_M) return true;
  const moved = metresBetween(reference.latitude, reference.longitude, fix.latitude, fix.longitude);
  return moved > (fix.accuracy ?? TRUSTED_FIX_ACCURACY_M);
}

/** The best fix of the latest GPS session, once that session has ended. */
export function awaitFinalDeviceFix(): Promise<DeviceFix | null> {
  return lastAcquisition?.done ?? Promise.resolve(null);
}

async function paintCachedDeviceLocationIfEmpty(): Promise<void> {
  const cur = useLocationStore.getState();
  if (cur.locationSource === "selected") return;
  if (cur.coords) return;
  let cached: PersistedDeviceLocation | null = null;
  try {
    cached = await loadLastKnownLocation();
  } catch {
    cached = null;
  }
  if (!cached) return;
  const next = useLocationStore.getState();
  if (next.locationSource === "selected" || next.coords) return;
  if (!isPlaceholderAddress(cached.address)) {
    addressAnchor = { latitude: cached.lat, longitude: cached.lon };
  }
  useLocationStore.setState({
    coords: { latitude: cached.lat, longitude: cached.lon },
    address: cached.address,
    coordsAccuracy: cached.accuracy,
    coordsUpdatedAt: cached.updatedAt,
    coordsSource: cached.source,
    locationFreshness: classifyFreshness(cached.updatedAt),
    locationSource: "current",
    refining: true,
    loading: false,
  });
}

/**
 * Show what we know instantly, and always go and check. The cached pin is only a
 * placeholder: yesterday's address must not stand in for today's position.
 *
 * - Fix under 2 min old and sharp: nothing to do.
 * - Anything on screen (cache): unblock the caller now, the session updates it in place.
 * - Nothing on screen: the caller waits for the first fix, up to FIRST_FIX_WAIT_MS.
 *
 * Returns true when a usable pin is available.
 */
async function progressiveDeviceFetch(force = false): Promise<boolean> {
  const t0 = Date.now();
  await paintCachedDeviceLocationIfEmpty();

  // A pin with no address (last session died before its geocode, or the network failed)
  // gets one now. A new fix may never come, if the user has not moved.
  const shown = useLocationStore.getState();
  if (shown.coords && shown.locationSource === "current" && isPlaceholderAddress(shown.address)) {
    resolveDeviceAddress(shown.coords);
  }

  const pinOnScreen = () => {
    const s = useLocationStore.getState();
    return s.locationSource !== "selected" && s.coords != null;
  };

  // Cached/FRESH coords must still start a progressive session — otherwise cold
  // start kept yesterday's pin and never refreshed the address for minutes.
  const acquisition = startDeviceAcquisition(force);

  if (hasFreshUsableCurrentCoords()) {
    useLocationStore.setState({ loading: false, refining: pinOnScreen() });
    logMetric("total_location_ready_ms", Date.now() - t0);
    void acquisition.done.then(() => {
      const s = useLocationStore.getState();
      if (s.refining && !isPlaceholderAddress(s.address)) {
        useLocationStore.setState({ refining: false });
      }
    });
    return true;
  }

  if (!pinOnScreen()) {
    await withTimeout(acquisition.firstFix, FIRST_FIX_WAIT_MS).catch(() => null);
  }
  const ok = pinOnScreen();
  if (ok) {
    useLocationStore.setState({ loading: false });
    logMetric("total_location_ready_ms", Date.now() - t0);
  }
  void acquisition.done.then(() => {
    const s = useLocationStore.getState();
    if (s.refining && !isPlaceholderAddress(s.address)) {
      useLocationStore.setState({ refining: false });
    }
    // The GPS has given up with nothing to show: offer the user a way forward.
    if (!s.coords) useLocationStore.setState({ detectingTimedOut: true, loading: false });
  });
  return ok;
}

type LocationState = {
  permissionStatus: LocationPermissionStatus;
  loading: boolean;
  error: string | null;
  coords: { latitude: number; longitude: number } | null;
  address: ReverseGeocodeResult | null;
  /** Accuracy (m) of the current device coordinate, when known. */
  coordsAccuracy: number | null;
  /** ms epoch the current coordinate was captured (freshness + outlier checks). */
  coordsUpdatedAt: number | null;
  /** How the current coordinate was obtained (last-known / balanced / accurate / watch). */
  coordsSource: string | null;
  /** Freshness bucket for the current coordinate (FRESH / RECENT / STALE / UNKNOWN). */
  locationFreshness: LocationFreshness;
  /** True while a higher-accuracy fix is being acquired in the background (header hint). */
  refining: boolean;
  /** null until first fetch; then reflects last explicit source (GPS vs user selection). */
  locationSource: LocationSource | null;
  /**
   * In-session classification of the last Saved Address pick.
   * Cleared on cold start hydrate and when switching to Current Location.
   */
  sessionSelectionKind: SessionSelectionKind | null;
  /** Bound saved address id for this session selection (for remote restore after resume). */
  sessionBoundAddressId: number | null;
  /** True after initial in-memory bootstrap attempt (success or empty). */
  locationHydrated: boolean;
  showPermissionModal: boolean;
  /**
   * User closed the enable sheet — in-memory for this process.
   * Also mirrored to AsyncStorage so cold starts do not re-nag.
   */
  locationSheetDismissedSession: boolean;
  /** True after detecting watchdog — stop endless "Detecting location…". */
  detectingTimedOut: boolean;
  hydrate: () => Promise<void>;
  clearPersistedSelection: () => Promise<void>;
  requestPermissionAndFetch: (options?: {
    forceDevice?: boolean;
    /** When true, may open the enable sheet. Default false — Home GPS kick must not nag. */
    openSheet?: boolean;
  }) => Promise<void>;
  setShowPermissionModal: (show: boolean) => void;
  /**
   * Auto sheet: first-time undetermined permission only (unless dismissed).
   * Services-off / denied never auto-open — header tap uses forceFromUser.
   */
  promptLocationPermissionIfNeeded: (options?: {
    /** @deprecated Ignored for sheet open; use forceFromUser. */
    force?: boolean;
    /** Explicit user action (header tap) — always allow opening the sheet. */
    forceFromUser?: boolean;
    skipDeviceFetch?: boolean;
  }) => Promise<void>;
  setAddress: (address: ReverseGeocodeResult | null) => void;
  setAddressAndCoords: (
    address: ReverseGeocodeResult,
    coords: { latitude: number; longitude: number },
    meta?: {
      source?: LocationSource;
      selectionKind?: SessionSelectionKind | null;
      boundAddressId?: number | null;
    }
  ) => void;
  refetchLocation: (options?: { forceDevice?: boolean }) => Promise<void>;
};

const bootCachedLocation = peekLastKnownLocation();
if (bootCachedLocation?.address) {
  seedReverseGeocodeCache(bootCachedLocation.lon, bootCachedLocation.lat, bootCachedLocation.address);
  if (!isPlaceholderAddress(bootCachedLocation.address)) {
    addressAnchor = { latitude: bootCachedLocation.lat, longitude: bootCachedLocation.lon };
  }
}

export const useLocationStore = create<LocationState>((set, get) => ({
  permissionStatus: "undetermined",
  loading: false,
  error: null,
  coords: bootCachedLocation
    ? { latitude: bootCachedLocation.lat, longitude: bootCachedLocation.lon }
    : null,
  address: bootCachedLocation?.address ?? null,
  coordsAccuracy: bootCachedLocation?.accuracy ?? null,
  coordsUpdatedAt: bootCachedLocation?.updatedAt ?? null,
  coordsSource: bootCachedLocation?.source ?? null,
  locationFreshness: classifyFreshness(bootCachedLocation?.updatedAt),
  refining: false,
  locationSource: bootCachedLocation ? "current" : null,
  sessionSelectionKind: null,
  sessionBoundAddressId: null,
  locationHydrated: !!bootCachedLocation,
  showPermissionModal: false,
  locationSheetDismissedSession: false,
  detectingTimedOut: false,

  hydrate: async () => {
    if (hydrateInflight) return hydrateInflight;
    hydrateInflight = (async () => {
    const persistDismissedPromise = readLocationSheetPersistDismissed();
    const already = get();
    if (
      already.locationHydrated &&
      already.coords &&
      !isPlaceholderAddress(already.address)
    ) {
      AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
      prefetchNearbyStores(already.coords.latitude, already.coords.longitude);
      const persistDismissed = await persistDismissedPromise;
      if (persistDismissed && !already.locationSheetDismissedSession) {
        set({ locationSheetDismissedSession: true });
      }
      return;
    }
    // Clear any previously persisted *selected* pin so cold start cannot lock onto an old city.
    // Explicit selections are session-scoped; live GPS is the default for discovery.
    AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
    // Prefer sync MMKV/memory peek — AsyncStorage load was the 20s+ LAST_KNOWN path on Expo Go.
    let cached: PersistedDeviceLocation | null = peekLastKnownLocation();
    if (!cached) {
      try {
        cached = await Promise.race([
          loadLastKnownLocation(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 350)),
        ]);
      } catch {
        cached = null;
      }
      if (!cached) {
        // Do not hold GPS or the store list behind a slow disk read.
        set({ locationHydrated: true });
        void loadLastKnownLocation()
          .then((late) => {
            if (!late) return;
            const next = get();
            if (next.locationSource === "selected" || next.coords) return;
            if (late.address) {
              seedReverseGeocodeCache(late.lon, late.lat, late.address);
              if (!addressAnchor && !isPlaceholderAddress(late.address)) {
                addressAnchor = { latitude: late.lat, longitude: late.lon };
              }
            }
            set({
              coords: { latitude: late.lat, longitude: late.lon },
              address: late.address,
              coordsAccuracy: late.accuracy,
              coordsUpdatedAt: late.updatedAt,
              coordsSource: late.source,
              locationFreshness: classifyFreshness(late.updatedAt),
              locationSource: "current",
              locationHydrated: true,
            });
            prefetchNearbyStores(late.lat, late.lon);
          })
          .catch(() => {});
      }
    }
    if (cached?.address) {
      seedReverseGeocodeCache(cached.lon, cached.lat, cached.address);
      if (!addressAnchor && !isPlaceholderAddress(cached.address)) {
        addressAnchor = { latitude: cached.lat, longitude: cached.lon };
      }
    }
    const cur = get();
    const canApplyCache = cached != null && cur.locationSource !== "selected";
    const fillMissingAddress =
      canApplyCache && cached && isPlaceholderAddress(cur.address) && !isPlaceholderAddress(cached.address);
    const fillMissingCoords = canApplyCache && cached && cur.coords == null;
    set({
      locationHydrated: true,
      sessionSelectionKind: null,
      sessionBoundAddressId: null,
      detectingTimedOut: false,
      ...(fillMissingCoords && cached
        ? {
            coords: { latitude: cached.lat, longitude: cached.lon },
            address: cached.address,
            coordsAccuracy: cached.accuracy,
            coordsUpdatedAt: cached.updatedAt,
            coordsSource: cached.source,
            locationFreshness: classifyFreshness(cached.updatedAt),
            locationSource: "current",
          }
        : fillMissingAddress && cached
          ? { address: cached.address, locationSource: cur.locationSource ?? "current" }
          : cur.coords
            ? { locationSource: cur.locationSource ?? "current" }
            : {}),
    });
    const painted = get().coords;
    if (painted) prefetchNearbyStores(painted.latitude, painted.longitude);
    const persistDismissed = await persistDismissedPromise;
    if (persistDismissed && !get().locationSheetDismissedSession) {
      set({ locationSheetDismissedSession: true });
    }
    })().finally(() => {
      hydrateInflight = null;
    });
    return hydrateInflight;
  },

  clearPersistedSelection: async () => {
    AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
  },

  setShowPermissionModal: (show) => {
    if (!show) {
      writeLocationSheetPersistDismissed(true);
      set({
        showPermissionModal: false,
        locationSheetDismissedSession: true,
      });
      return;
    }
    // Opening from UI — do not clear persist dismiss (auto paths still stay quiet).
    set({ showPermissionModal: true });
  },

  promptLocationPermissionIfNeeded: async (options) => {
    // SMS step owns the screen first — never open location sheet or GPS dialogs over it.
    if (isSmsBlockingLocationPrompts()) {
      return;
    }
    try {
      const readiness = await getDeviceLocationReadiness(
        options?.force || options?.forceFromUser ? { force: true } : undefined
      );
      if (readiness.isReady) {
        writeLocationSheetPersistDismissed(false);
        set({
          permissionStatus: "granted",
          showPermissionModal: false,
          locationSheetDismissedSession: false,
        });
        if (options?.skipDeviceFetch) {
          return;
        }
        const { locationSource, coords, address } = get();
        // Keep an explicit in-session selection; otherwise always refresh live GPS.
        if (locationSource === "selected" && coords && address) {
          return;
        }
        await get().requestPermissionAndFetch({ forceDevice: true });
        return;
      }

      const state = get();
      const persistDismissed = await readLocationSheetPersistDismissed();
      if (persistDismissed && !state.locationSheetDismissedSession) {
        set({ locationSheetDismissedSession: true });
      }

      // Header / explicit tap — always allow the sheet.
      if (options?.forceFromUser) {
        set({
          permissionStatus: readiness.permissionStatus,
          showPermissionModal: true,
        });
        return;
      }

      // Sheet already visible (Enable poll / resume) — keep it; only refresh status.
      if (state.showPermissionModal) {
        set({ permissionStatus: readiness.permissionStatus });
        return;
      }

      // Dismissed this session or a prior cold start — stay quiet (do not open).
      if (state.locationSheetDismissedSession || persistDismissed) {
        set({ permissionStatus: readiness.permissionStatus });
        return;
      }

      // Saved / last-known delivery pin already works — don't nag for GPS.
      if (hasUsableDeliveryPin(state)) {
        set({ permissionStatus: readiness.permissionStatus });
        return;
      }

      // Auto-open ONLY for first-time undetermined permission.
      // "Device location not enabled" (services off / denied) must not appear on every entry.
      if (readiness.permissionStatus === "undetermined") {
        set({
          permissionStatus: "undetermined",
          showPermissionModal: true,
        });
        return;
      }

      set({ permissionStatus: readiness.permissionStatus });
    } catch {
      if (options?.forceFromUser) {
        set({ showPermissionModal: true });
        return;
      }
      const state = get();
      if (state.showPermissionModal) return;
      const persistDismissed = await readLocationSheetPersistDismissed();
      if (state.locationSheetDismissedSession || persistDismissed) return;
      if (hasUsableDeliveryPin(state)) return;
      // Fail closed without nagging services-off users on every launch.
    }
  },

  setAddress: (address) => set({ address }),

  setAddressAndCoords: (address, coords, meta) => {
    const source: LocationSource = meta?.source ?? "selected";
    // A selected pin supersedes any in-flight GPS session: bump the token so its later
    // fixes can never overwrite this intentional choice. A "current" write is the same
    // live pin, and must not stop the session from sharpening it.
    if (source === "selected") {
      locationFetchSeq++;
      addressAnchor = null;
      gpsSavedMatch = null;
      // An earlier "use current location" no longer speaks for the user.
      if (activeAcquisition) activeAcquisition.force = false;
    }
    const prev = get();
    const selectionKind =
      meta?.selectionKind !== undefined
        ? meta.selectionKind
        : source === "selected"
          ? (prev.sessionSelectionKind ?? "nearby")
          : null;
    const boundAddressId =
      meta?.boundAddressId !== undefined
        ? meta.boundAddressId
        : source === "selected"
          ? prev.sessionBoundAddressId
          : null;
    const sameCoords =
      prev.coords != null &&
      Math.abs(prev.coords.latitude - coords.latitude) < 1e-6 &&
      Math.abs(prev.coords.longitude - coords.longitude) < 1e-6;
    const sameAddress =
      prev.address?.fullAddress === address.fullAddress &&
      prev.address?.primary === address.primary &&
      prev.address?.secondary === address.secondary &&
      prev.address?.city === address.city &&
      prev.address?.state === address.state &&
      prev.address?.pincode === address.pincode;
    if (
      sameCoords &&
      sameAddress &&
      prev.locationSource === source &&
      prev.sessionSelectionKind === selectionKind &&
      prev.sessionBoundAddressId === boundAddressId
    ) {
      return;
    }
    set({
      address,
      coords,
      locationSource: source,
      sessionSelectionKind: selectionKind,
      sessionBoundAddressId: boundAddressId,
    });
    prefetchNearbyStores(coords.latitude, coords.longitude);
    if (source === "selected") {
      const payload: PersistedSelectedLocation = {
        coords,
        address,
        savedAt: Date.now(),
      };
      // Session backup only — hydrate() clears this on next cold start.
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(payload)).catch(() => {});
    } else {
      AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
    }
  },

  requestPermissionAndFetch: async (options) => {
    const forceDevice = options?.forceDevice === true;
    const openSheetRequested = options?.openSheet === true;
    // Mark hydrated on first attempt; hydration may also come from AsyncStorage clear.
    if (!get().locationHydrated) set({ locationHydrated: true });

    // If user explicitly selected a location this session, do not override with GPS unless forced.
    if (!forceDevice && get().locationSource === "selected" && get().coords && get().address) {
      return;
    }

    set({ loading: true, error: null });
    try {
      // Last-known / hydrate already painted — don't block the header on a
      // native permission round-trip; refine GPS in the background.
      if (get().coords && get().locationSource === "current") {
        set({ loading: false });
        // Already-granted GPS refine must not wait on SMS sheet.
        void progressiveDeviceFetch(forceDevice);
        return;
      }
      const permT0 = Date.now();
      const readiness = await getDeviceLocationReadiness();
      logMetric("location_permission_ms", Date.now() - permT0);
      if (readiness.isReady) {
        writeLocationSheetPersistDismissed(false);
        set({
          permissionStatus: "granted",
          showPermissionModal: false,
          locationSheetDismissedSession: false,
        });
        // Permission already granted — fetch even if SMS sheet is up (no OS dialog).
        const ok = await progressiveDeviceFetch(forceDevice);
        if (!ok) set({ loading: false });
        return;
      }
      // Need to show permission UI — never over the SMS sheet.
      if (isSmsBlockingLocationPrompts()) {
        set({ loading: false });
        return;
      }

      const persistDismissed = await readLocationSheetPersistDismissed();
      if (persistDismissed) {
        set({ locationSheetDismissedSession: true });
      }
      const suppressed =
        get().locationSheetDismissedSession || persistDismissed || hasUsableDeliveryPin(get());

      // Home GPS kick / Stage B must NOT open "Device location not enabled" every entry.
      // Only first-time undetermined (never asked) may auto-open, unless openSheet was set.
      const mayAutoOpenUndetermined =
        readiness.permissionStatus === "undetermined" && !suppressed;
      const openSheet = openSheetRequested || mayAutoOpenUndetermined;

      if (readiness.permissionStatus === "denied") {
        set({
          permissionStatus: "denied",
          showPermissionModal: openSheet,
          loading: false,
        });
        return;
      }
      if (readiness.permissionStatus === "undetermined") {
        set({
          permissionStatus: "undetermined",
          showPermissionModal: openSheet,
          loading: false,
        });
        return;
      }
      // App permission granted but device location toggle is off — no auto nag.
      set({
        permissionStatus: "granted",
        showPermissionModal: openSheetRequested,
        loading: false,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Location error";
      set({
        error: message,
        loading: false,
        // Never pop the sheet from a background GPS failure.
        showPermissionModal: false,
      });
    }
  },

  refetchLocation: async (options) => {
    if (isSmsBlockingLocationPrompts()) {
      return;
    }
    const forceDevice = options?.forceDevice === true;
    if (!forceDevice && get().locationSource === "selected") return;

    const { permissionStatus } = get();
    if (permissionStatus !== "granted") return;
    set({ loading: true, error: null });
    try {
      const ok = await progressiveDeviceFetch(forceDevice);
      if (!ok) set({ loading: false, error: "Location error" });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Location error";
      set({ error: message, loading: false, refining: false });
    }
  },
}));
