/**
 * Network-adaptive performance — single source of truth for link tier.
 *
 * Maps NetInfo (wifi / cellular gen / reachability) into a coarse tier used by
 * API timeouts, image quality, prefetch concurrency, location hedges, and
 * home discovery page size. Defaults to "4g" until the first NetInfo event so
 * cold start does not wait on the adapter.
 */

import { create } from "zustand";

export type NetworkTier = "offline" | "2g" | "3g" | "4g" | "wifi";

export type NetworkQualityState = {
  tier: NetworkTier;
  isConnected: boolean;
  isInternetReachable: boolean | null;
  type: string;
  /** Milliseconds of the last observed NetInfo update. */
  updatedAt: number;
  setFromNetInfo: (snapshot: NetInfoLike) => void;
  setTierForTests: (tier: NetworkTier) => void;
};

/** Minimal shape so unit tests do not need the native NetInfo module. */
export type NetInfoLike = {
  type?: string | null;
  isConnected?: boolean | null;
  isInternetReachable?: boolean | null;
  details?: {
    cellularGeneration?: "2g" | "3g" | "4g" | "5g" | null;
    isConnectionExpensive?: boolean | null;
  } | null;
};

export type AdaptiveTimeouts = {
  apiMs: number;
  otpMs: number;
  geocodeMs: number;
  /** Multiplier for Mapbox hedge stagger (higher = wait longer before racing next). */
  hedgeScale: number;
};

export type AdaptiveImagePolicy = {
  quality: 60 | 72 | 82;
  /** Cap device-pixel multiplier when building sized URLs. */
  maxDpr: number;
  prefetchInFlight: number;
  prefetchBatchLimit: number;
};

export type AdaptiveDiscoveryPolicy = {
  merchantsLimit: number;
  startupApiParallel: number;
};

const DEFAULT_TIER: NetworkTier = "4g";

export function classifyNetworkTier(snapshot: NetInfoLike): NetworkTier {
  const connected = snapshot.isConnected !== false;
  const reachable = snapshot.isInternetReachable;
  if (!connected || reachable === false) return "offline";

  const type = String(snapshot.type ?? "unknown").toLowerCase();
  if (type === "none" || type === "unknown") {
    // Unknown while "connected" — keep a mid default so we do not starve wifi paint.
    return connected ? "3g" : "offline";
  }
  if (type === "wifi" || type === "ethernet" || type === "vpn") return "wifi";
  if (type === "cellular") {
    const gen = String(snapshot.details?.cellularGeneration ?? "").toLowerCase();
    if (gen === "2g") return "2g";
    if (gen === "3g") return "3g";
    // 4g / 5g / missing generation → treat as 4g (fast enough for full payloads).
    return "4g";
  }
  // Bluetooth / wimax / other — conservative mid tier.
  return "3g";
}

export function getAdaptiveTimeouts(tier: NetworkTier = getNetworkTier()): AdaptiveTimeouts {
  switch (tier) {
    case "offline":
      return { apiMs: 12_000, otpMs: 12_000, geocodeMs: 1_200, hedgeScale: 2.2 };
    case "2g":
      return { apiMs: 55_000, otpMs: 28_000, geocodeMs: 5_000, hedgeScale: 2.0 };
    case "3g":
      return { apiMs: 40_000, otpMs: 20_000, geocodeMs: 3_500, hedgeScale: 1.5 };
    case "wifi":
      return { apiMs: 22_000, otpMs: 12_000, geocodeMs: 2_200, hedgeScale: 0.85 };
    case "4g":
    default:
      return { apiMs: 30_000, otpMs: 15_000, geocodeMs: 2_500, hedgeScale: 1.0 };
  }
}

export function getAdaptiveImagePolicy(tier: NetworkTier = getNetworkTier()): AdaptiveImagePolicy {
  switch (tier) {
    case "offline":
    case "2g":
      return { quality: 60, maxDpr: 1, prefetchInFlight: 2, prefetchBatchLimit: 4 };
    case "3g":
      return { quality: 60, maxDpr: 1.5, prefetchInFlight: 4, prefetchBatchLimit: 8 };
    case "wifi":
      // Same quality as 4G: the quality is part of the image URL, so a different one
      // here made every photo cached on Wi-Fi download again on mobile data.
      return { quality: 72, maxDpr: 2, prefetchInFlight: 12, prefetchBatchLimit: 24 };
    case "4g":
    default:
      return { quality: 72, maxDpr: 2, prefetchInFlight: 8, prefetchBatchLimit: 16 };
  }
}

export function getAdaptiveDiscoveryPolicy(
  tier: NetworkTier = getNetworkTier()
): AdaptiveDiscoveryPolicy {
  switch (tier) {
    case "offline":
    case "2g":
      return { merchantsLimit: 16, startupApiParallel: 2 };
    case "3g":
      return { merchantsLimit: 24, startupApiParallel: 3 };
    case "wifi":
      return { merchantsLimit: 50, startupApiParallel: 8 };
    case "4g":
    default:
      return { merchantsLimit: 40, startupApiParallel: 6 };
  }
}

/** Transport retries: more patience on weak links, still capped to avoid storms. */
export function getAdaptiveMaxRetries(tier: NetworkTier = getNetworkTier()): number {
  if (tier === "2g" || tier === "offline") return 3;
  if (tier === "3g") return 2;
  return 2;
}

export const useNetworkQualityStore = create<NetworkQualityState>((set) => ({
  tier: DEFAULT_TIER,
  isConnected: true,
  isInternetReachable: null,
  type: "unknown",
  updatedAt: 0,
  setFromNetInfo: (snapshot) => {
    const tier = classifyNetworkTier(snapshot);
    set({
      tier,
      isConnected: snapshot.isConnected !== false && snapshot.isInternetReachable !== false,
      isInternetReachable:
        snapshot.isInternetReachable === undefined ? null : snapshot.isInternetReachable,
      type: String(snapshot.type ?? "unknown"),
      updatedAt: Date.now(),
    });
  },
  setTierForTests: (tier) => {
    set({
      tier,
      isConnected: tier !== "offline",
      isInternetReachable: tier === "offline" ? false : true,
      type: tier === "wifi" ? "wifi" : tier === "offline" ? "none" : "cellular",
      updatedAt: Date.now(),
    });
  },
}));

export function getNetworkTier(): NetworkTier {
  return useNetworkQualityStore.getState().tier;
}

export function isNetworkDegraded(tier: NetworkTier = getNetworkTier()): boolean {
  return tier === "offline" || tier === "2g" || tier === "3g";
}

let monitorStarted = false;
let unsubscribeNetInfo: (() => void) | null = null;

/**
 * Start once from root layout. Safe to call repeatedly.
 * Lazy-requires NetInfo so unit tests / web stubs do not crash on import.
 */
export function startNetworkQualityMonitor(): () => void {
  if (monitorStarted) {
    return () => {
      unsubscribeNetInfo?.();
      unsubscribeNetInfo = null;
      monitorStarted = false;
    };
  }
  monitorStarted = true;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const NetInfo = require("@react-native-community/netinfo") as {
      fetch: () => Promise<NetInfoLike>;
      addEventListener: (listener: (state: NetInfoLike) => void) => () => void;
    };
    void NetInfo.fetch()
      .then((state) => useNetworkQualityStore.getState().setFromNetInfo(state))
      .catch(() => undefined);
    unsubscribeNetInfo = NetInfo.addEventListener((state) => {
      useNetworkQualityStore.getState().setFromNetInfo(state);
    });
  } catch {
    // Native module missing (Expo Go / tests) — keep default 4g tier.
    monitorStarted = false;
  }

  return () => {
    unsubscribeNetInfo?.();
    unsubscribeNetInfo = null;
    monitorStarted = false;
  };
}
