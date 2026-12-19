import {
  getAdaptiveDiscoveryPolicy,
  getAdaptiveImagePolicy,
  getAdaptiveTimeouts,
  isNetworkDegraded,
  useNetworkQualityStore,
  type NetworkTier,
} from "@/lib/networkQuality";

export function useNetworkQuality(): {
  tier: NetworkTier;
  isConnected: boolean;
  isDegraded: boolean;
  isOffline: boolean;
} {
  const tier = useNetworkQualityStore((s) => s.tier);
  const isConnected = useNetworkQualityStore((s) => s.isConnected);
  return {
    tier,
    isConnected,
    isDegraded: isNetworkDegraded(tier),
    isOffline: tier === "offline" || !isConnected,
  };
}

export function useAdaptiveTimeouts() {
  const tier = useNetworkQualityStore((s) => s.tier);
  return getAdaptiveTimeouts(tier);
}

export function useAdaptiveImagePolicy() {
  const tier = useNetworkQualityStore((s) => s.tier);
  return getAdaptiveImagePolicy(tier);
}

export function useAdaptiveDiscoveryPolicy() {
  const tier = useNetworkQualityStore((s) => s.tier);
  return getAdaptiveDiscoveryPolicy(tier);
}
