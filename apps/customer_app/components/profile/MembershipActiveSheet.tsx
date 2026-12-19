/**
 * Membership just activated — bottom sheet plus a cracker burst.
 */

import { useEffect, useMemo } from "react";
import { Modal, Pressable, StyleSheet, TouchableOpacity, View, useWindowDimensions } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { androidNavigationBarOverlap } from "@/hooks/useModalSheetBottomInset";
import { AppText } from "@/components/AppText";
import { GatiMitraColors } from "@/constants/gatimitra";

const GOLD = "#F59E0B";
const GOLD_DARK = "#D97706";
const GOLD_SOFT = "#FFFBEB";
const TEXT = "#111827";
const MUTED = "#6B7280";
const MINT = GatiMitraColors.primaryMint;

const CRACKER_COLORS = ["#F59E0B", "#FDE68A", "#14b8a6", "#22C55E", "#F97316", "#FB7185", "#38BDF8", "#A78BFA"];
const CRACKER_COUNT = 36;

function Cracker({
  index,
  originX,
  originY,
}: {
  index: number;
  originX: number;
  originY: number;
}) {
  const color = CRACKER_COLORS[index % CRACKER_COLORS.length];
  const size = 6 + (index % 5);
  const angle = (index / CRACKER_COUNT) * Math.PI * 2 + (index % 3) * 0.15;
  const distance = 90 + (index % 8) * 22;
  const burstX = Math.cos(angle) * distance;
  const burstY = Math.sin(angle) * distance * 0.72 - 40;

  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const opacity = useSharedValue(1);
  const rotate = useSharedValue(0);
  const scale = useSharedValue(0.2);

  useEffect(() => {
    const delay = (index % 6) * 28;
    translateX.value = withDelay(delay, withTiming(burstX, { duration: 520 }));
    translateY.value = withDelay(
      delay,
      withSequence(withTiming(burstY, { duration: 480 }), withTiming(burstY + 220, { duration: 900 }))
    );
    scale.value = withDelay(delay, withTiming(1, { duration: 180 }));
    rotate.value = withDelay(delay, withTiming(index % 2 === 0 ? 220 : -220, { duration: 1100 }));
    opacity.value = withDelay(delay + 700, withTiming(0, { duration: 650 }));
  }, [burstX, burstY, index, opacity, rotate, scale, translateX, translateY]);

  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { rotate: `${rotate.value}deg` },
      { scale: scale.value },
    ],
  }));

  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          left: originX,
          top: originY,
          width: size,
          height: index % 3 === 0 ? size : size * 1.7,
          borderRadius: index % 3 === 0 ? 2 : size,
          backgroundColor: color,
        },
        style,
      ]}
    />
  );
}

function CrackerBurst() {
  const { width, height } = useWindowDimensions();
  const originX = width / 2;
  const originY = height * 0.42;
  const pieces = useMemo(
    () => Array.from({ length: CRACKER_COUNT }, (_, index) => index),
    []
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {pieces.map((index) => (
        <Cracker key={index} index={index} originX={originX} originY={originY} />
      ))}
    </View>
  );
}

export type MembershipActiveSheetProps = {
  visible: boolean;
  planName: string;
  expiryLine?: string | null;
  onClose: () => void;
};

export function MembershipActiveSheet({
  visible,
  planName,
  expiryLine,
  onClose,
}: MembershipActiveSheetProps) {
  // Modal draws under Android system nav — lift CTA above gesture / 3-button bar.
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, androidNavigationBarOverlap(), 0) + 16;
  const displayName = planName.trim() || "GMitra Plus";

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
      presentationStyle="overFullScreen"
    >
      <View style={styles.root}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
        {visible ? <CrackerBurst /> : null}
        <View style={[styles.sheet, { paddingBottom: bottomInset }]}>
          <View style={styles.crownWrap}>
            <MaterialCommunityIcons name="crown" size={36} color={GOLD_DARK} />
          </View>
          <AppText style={styles.eyebrow}>YOU'RE IN</AppText>
          <AppText style={styles.title}>{displayName} is active</AppText>
          <AppText style={styles.body}>
            {expiryLine?.trim()
              ? `${expiryLine}. Member benefits apply automatically on eligible orders.`
              : "Member benefits apply automatically on eligible orders."}
          </AppText>
          <TouchableOpacity style={styles.cta} activeOpacity={0.9} onPress={onClose}>
            <AppText style={styles.ctaText}>Got it</AppText>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  sheet: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 24,
    paddingTop: 28,
    alignItems: "center",
  },
  crownWrap: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: GOLD_SOFT,
    borderWidth: 2,
    borderColor: "#FDE68A",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  eyebrow: {
    fontSize: 12,
    fontWeight: "800",
    color: GOLD,
    letterSpacing: 2.2,
    marginBottom: 8,
  },
  title: {
    fontSize: 24,
    fontWeight: "800",
    color: TEXT,
    textAlign: "center",
    letterSpacing: -0.3,
  },
  body: {
    marginTop: 8,
    marginBottom: 22,
    fontSize: 14,
    fontWeight: "500",
    color: MUTED,
    textAlign: "center",
    lineHeight: 21,
  },
  cta: {
    alignSelf: "stretch",
    backgroundColor: MINT,
    borderRadius: 999,
    minHeight: 54,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaText: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "800",
  },
});
