/**
 * Shown on the merchant home when the selected store is submitted and awaiting verification.
 * Also reopened when the partner tries to turn the store online before verification.
 */
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Circle, Path } from "react-native-svg";
import { AppText as Text } from "@/components/AppText";
import { MerchantBottomSheetShell } from "@/components/order/MerchantBottomSheetShell";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import { isStoreUnderReview, storeApprovalStatus } from "@/lib/merchantStoreEntry";
import { subscribeOpenStoreReviewSheet } from "@/lib/storeReviewSheetBus";

const dismissedStoreIds = new Set<string>();

type GlyphName = "document" | "search" | "close" | "check" | "clock" | "bell";

/** Drawn as vectors so they paint with the sheet. Icon fonts inside a modal show up late. */
function SheetGlyph({ name, size, color }: { name: GlyphName; size: number; color: string }) {
  const sw = 1.8;
  if (name === "close") {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Path d="M6 6l12 12M18 6L6 18" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
      </Svg>
    );
  }
  if (name === "check") {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Path d="M5 12.5l4.2 4.2L19 7" stroke={color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    );
  }
  if (name === "clock") {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={8} stroke={color} strokeWidth={sw} fill="none" />
        <Path d="M12 8v4.5l3 2" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    );
  }
  if (name === "bell") {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Path
          d="M6.5 16.5h11l-1.2-1.6V11a4.3 4.3 0 0 0-8.6 0v3.9L6.5 16.5z"
          stroke={color}
          strokeWidth={sw}
          strokeLinejoin="round"
          fill="none"
        />
        <Path d="M10 16.5a2 2 0 0 0 4 0" stroke={color} strokeWidth={sw} strokeLinecap="round" fill="none" />
      </Svg>
    );
  }
  if (name === "search") {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Circle cx={11} cy={11} r={6.2} stroke={color} strokeWidth={sw} fill="none" />
        <Path d="M15.6 15.6L20 20" stroke={color} strokeWidth={sw} strokeLinecap="round" />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M7 3.5h7.2L19 8.2V20a1.2 1.2 0 0 1-1.2 1.2H7A1.2 1.2 0 0 1 5.8 20V4.7A1.2 1.2 0 0 1 7 3.5z"
        stroke={color}
        strokeWidth={sw}
        strokeLinejoin="round"
        fill="none"
      />
      <Path d="M14 3.6V8.4h4.8" stroke={color} strokeWidth={sw} strokeLinejoin="round" />
      <Path d="M8.5 12.5h7M8.5 16h7" stroke={color} strokeWidth={sw} strokeLinecap="round" />
    </Svg>
  );
}

function reviewCopy(status: string): { title: string; body: string; icon: GlyphName } {
  if (status === "UNDER_VERIFICATION") {
    return {
      icon: "search",
      title: "Verification in Progress",
      body: "Our team is currently verifying your store details. This usually takes 24-48 hours.",
    };
  }
  return {
    icon: "document",
    title: "Submission Received",
    body: "Your store is submitted and under review. We'll notify you once verified.",
  };
}

export function StoreReviewStatusSheet() {
  const { selectedStore } = useSelectedStore();
  const storeKey = selectedStore?.store_id ?? "";
  const status = storeApprovalStatus(selectedStore);
  const underReview = isStoreUnderReview(selectedStore);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!underReview || !storeKey || dismissedStoreIds.has(storeKey)) {
      setVisible(false);
      return;
    }
    setVisible(true);
  }, [underReview, storeKey]);

  useEffect(() => {
    return subscribeOpenStoreReviewSheet(() => {
      if (!isStoreUnderReview(selectedStore)) return;
      setVisible(true);
    });
  }, [selectedStore]);

  const dismiss = () => {
    if (storeKey) dismissedStoreIds.add(storeKey);
    setVisible(false);
  };

  const copy = reviewCopy(status);

  return (
    <MerchantBottomSheetShell visible={visible} onClose={dismiss} hideCloseFab>
      <LinearGradient
        colors={["#1E3A5F", "#243E68"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.hero}
      >
        <Pressable
          onPress={dismiss}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={styles.closeBtn}
        >
          <SheetGlyph name="close" size={18} color="#FFFFFF" />
        </Pressable>
        <View style={styles.iconRing}>
          <SheetGlyph name={copy.icon} size={26} color="#1E3A5F" />
        </View>
        <Text style={styles.kicker}>Store Status</Text>
        <Text style={styles.heroTitle}>{copy.title}</Text>
      </LinearGradient>

      <View style={styles.body}>
        <Text style={styles.message}>{copy.body}</Text>

        <View style={styles.steps}>
          <View style={styles.step}>
            <View style={[styles.stepIcon, styles.stepIconDone]}>
              <SheetGlyph name="check" size={16} color="#FFFFFF" />
            </View>
            <Text style={styles.stepLabel}>Submitted</Text>
          </View>
          <View style={styles.stepLine} />
          <View style={styles.step}>
            <View style={[styles.stepIcon, styles.stepIconNow]}>
              <SheetGlyph name="clock" size={16} color="#1E3A5F" />
            </View>
            <Text style={styles.stepLabel}>In review</Text>
          </View>
          <View style={styles.stepLineMuted} />
          <View style={styles.step}>
            <View style={[styles.stepIcon, styles.stepIconLater]}>
              <SheetGlyph name="bell" size={16} color="#64748B" />
            </View>
            <Text style={styles.stepLabel}>Notify you</Text>
          </View>
        </View>

        <Text style={styles.note}>
          The store stays offline until GatiMitra verifies it. You can keep using the app in the meantime.
        </Text>

        <Pressable
          onPress={dismiss}
          accessibilityRole="button"
          accessibilityLabel="Got It"
          style={({ pressed }) => [pressed && styles.gotItPressed]}
        >
          <LinearGradient
            colors={["#1E3A5F", "#2D4A6F"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={styles.gotIt}
          >
            <Text style={styles.gotItText}>Got It</Text>
          </LinearGradient>
        </Pressable>
      </View>
    </MerchantBottomSheetShell>
  );
}

const styles = StyleSheet.create({
  hero: {
    paddingTop: 20,
    paddingBottom: 20,
    paddingHorizontal: 22,
    overflow: "hidden",
  },
  closeBtn: {
    position: "absolute",
    right: 14,
    top: 14,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.2)",
  },
  iconRing: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  kicker: {
    marginTop: 14,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.1,
    textTransform: "uppercase",
    color: "rgba(255,255,255,0.88)",
  },
  heroTitle: {
    marginTop: 4,
    fontSize: 22,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  body: {
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 8,
  },
  message: {
    fontSize: 15,
    lineHeight: 22,
    color: "#334155",
  },
  steps: {
    marginTop: 18,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  step: {
    width: 78,
    alignItems: "center",
    gap: 6,
  },
  stepIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  stepIconDone: { backgroundColor: "#1E3A5F" },
  stepIconNow: { backgroundColor: "#E8EEF6", borderWidth: 1, borderColor: "#C5D0E0" },
  stepIconLater: { backgroundColor: "#F1F5F9" },
  stepLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: "#475569",
    textAlign: "center",
  },
  stepLine: {
    flex: 1,
    height: 2,
    marginTop: 15,
    backgroundColor: "#1E3A5F",
    borderRadius: 1,
  },
  stepLineMuted: {
    flex: 1,
    height: 2,
    marginTop: 15,
    backgroundColor: "#E2E8F0",
    borderRadius: 1,
  },
  note: {
    marginTop: 16,
    fontSize: 13,
    lineHeight: 19,
    color: "#64748B",
    backgroundColor: "#F4F7FB",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  gotIt: {
    marginTop: 18,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
  },
  gotItPressed: { opacity: 0.92 },
  gotItText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
  },
});
