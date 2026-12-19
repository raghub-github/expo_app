/**
 * Compact connectivity strip — offline / very slow links only.
 * Hides the instant the link is healthy again (no sticky "Back online" pill).
 */

import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { AppText } from "@/components/AppText";
import { useNetworkQuality } from "@/hooks/useNetworkQuality";

export function NetworkStatusBanner() {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { tier, isOffline, isDegraded } = useNetworkQuality();

  // Only warn while actually offline / 2G — never linger after recovery.
  if (!isOffline && !(isDegraded && tier === "2g")) {
    return null;
  }

  const message = isOffline
    ? "No internet — showing saved data"
    : "Slow network — optimising for 2G";

  const onRetry = () => {
    void queryClient.invalidateQueries();
  };

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { paddingTop: Math.max(insets.top, 6) }]}
    >
      <Pressable
        onPress={onRetry}
        style={[styles.banner, isOffline ? styles.bannerOff : styles.bannerSlow]}
        accessibilityRole="button"
        accessibilityLabel={message}
      >
        <AppText style={styles.text} numberOfLines={1}>
          {message} · Tap to retry
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 80,
    alignItems: "center",
    paddingHorizontal: 12,
  },
  banner: {
    minHeight: 28,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    maxWidth: "96%",
  },
  bannerOff: {
    backgroundColor: "#1F2937",
  },
  bannerSlow: {
    backgroundColor: "#92400E",
  },
  text: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },
});
