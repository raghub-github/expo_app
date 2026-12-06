import { useEffect } from "react";
import { Modal, View, TouchableOpacity, Pressable, StyleSheet, Platform } from "react-native";
import type { ComponentProps } from "react";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "@/components/AppText";
import { AppAssetImage, useAppAssetUrl } from "@/components/AppAssetImage";
import { useInstantPressScale } from "@/components/InstantPressable";
import Animated from "react-native-reanimated";
import { CX } from "@/lib/appAssetKeys";
import { GatiMitraColors } from "@/constants/gatimitra";
import { MerchantDarkPalette, useMerchantUiDark } from "@/features/merchant-detail/merchantUiTheme";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import { getAppAssetUrl, getAppAssetProxyUrl } from "@/store/appAssetsStore";
import { enqueueImagePrefetchFront } from "@/lib/prefetchQueue";

const CTA_REST = ["#149A72", "#157A38"] as const;
const CTA_PRESSED = ["#0C6E52", "#0E5C2C"] as const;

const POINTS: Array<{
  icon: ComponentProps<typeof Ionicons>["name"];
  text: string;
}> = [
  { icon: "time-outline", text: "Delivery may take longer than usual." },
  { icon: "thermometer-outline", text: "Food temperature may vary during the longer journey." },
  { icon: "bicycle-outline", text: "We’ll do our best to get your order to you quickly." },
];

type Props = {
  visible: boolean;
  onClose: () => void;
};

/** Warm hero into expo-image memory-disk as early as the asset URL is known. */
export function prefetchLongDistanceSheetImage(): void {
  const raw =
    getAppAssetProxyUrl(CX.store.longDistanceSheet) ??
    getAppAssetUrl(CX.store.longDistanceSheet);
  if (!raw?.trim()) return;
  const uri = toAbsoluteImageUrl(raw) ?? raw.trim();
  if (!uri) return;
  enqueueImagePrefetchFront([uri], 1);
  void Image.prefetch(uri, { cachePolicy: "memory-disk" }).catch(() => undefined);
}

export function LongDistanceBottomSheet({ visible, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const dark = useMerchantUiDark();
  const heroUrl = useAppAssetUrl(CX.store.longDistanceSheet);
  const ctaPress = useInstantPressScale(0.97, { pressedOpacity: 1, haptic: true });

  // Prefetch only — never reload CMS assets on open (that delayed the sheet).
  useEffect(() => {
    prefetchLongDistanceSheetImage();
  }, [heroUrl]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <View style={styles.sheetWrap}>
          <TouchableOpacity
            style={styles.floatingClose}
            onPress={onClose}
            hitSlop={10}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <Ionicons name="close" size={20} color="#FFFFFF" />
          </TouchableOpacity>
          <View style={[styles.sheet, dark && styles.sheetDark, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
            {heroUrl ? (
              <View style={styles.heroWrap}>
                <AppAssetImage
                  assetKey={CX.store.longDistanceSheet}
                  style={styles.hero}
                  contentFit="contain"
                  accessibilityLabel="Long distance delivery"
                  transition={0}
                />
              </View>
            ) : null}

            <AppText style={[styles.title, dark && styles.titleDark]}>Your food will come from far away</AppText>

            <View style={styles.points}>
              {POINTS.map((row) => (
                <View key={row.text} style={styles.pointRow}>
                  <View style={[styles.pointIcon, dark && styles.pointIconDark]}>
                    <Ionicons name={row.icon} size={16} color={dark ? MerchantDarkPalette.accent : GatiMitraColors.deepMintStart} />
                  </View>
                  <AppText style={[styles.pointText, dark && styles.pointTextDark]}>{row.text}</AppText>
                </View>
              ))}
            </View>

            <Animated.View style={ctaPress.style}>
              <Pressable
                onPress={onClose}
                onPressIn={ctaPress.pressIn}
                onPressOut={ctaPress.pressOut}
                android_ripple={{ color: "rgba(0, 0, 0, 0.16)", foreground: true }}
                accessibilityRole="button"
                accessibilityLabel="Okay, got it!"
                style={styles.ctaPress}
              >
                {({ pressed }) => (
                  <LinearGradient
                    colors={pressed ? CTA_PRESSED : CTA_REST}
                    start={{ x: 0, y: 0.5 }}
                    end={{ x: 1, y: 0.5 }}
                    style={styles.cta}
                  >
                    <AppText bold style={styles.ctaText}>Okay, got it!</AppText>
                  </LinearGradient>
                )}
              </Pressable>
            </Animated.View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(15, 23, 42, 0.45)",
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheetWrap: {
    width: "100%",
    alignItems: "center",
  },
  floatingClose: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#111827",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 6,
      },
      android: { elevation: 6 },
    }),
  },
  sheet: {
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 22,
    paddingTop: 18,
  },
  sheetDark: {
    backgroundColor: MerchantDarkPalette.surface,
  },
  heroWrap: {
    width: "100%",
    height: 132,
    marginBottom: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  hero: {
    width: "100%",
    height: "100%",
  },
  title: {
    fontSize: 22,
    fontWeight: "800",
    color: GatiMitraColors.textPrimaryNew,
    letterSpacing: -0.3,
    lineHeight: 28,
    marginBottom: 18,
  },
  titleDark: {
    color: MerchantDarkPalette.text,
  },
  points: {
    gap: 14,
    marginBottom: 22,
  },
  pointRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  pointIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: GatiMitraColors.mintSoft,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  pointIconDark: {
    backgroundColor: MerchantDarkPalette.accentSoft,
  },
  pointText: {
    flex: 1,
    fontSize: 15,
    fontWeight: "500",
    color: "#374151",
    lineHeight: 22,
  },
  pointTextDark: {
    color: MerchantDarkPalette.textMuted,
  },
  ctaPress: {
    borderRadius: 12,
    overflow: "hidden",
    ...Platform.select({
      ios: {
        shadowColor: GatiMitraColors.deepMintStart,
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.3,
        shadowRadius: 8,
      },
      android: { elevation: 5 },
    }),
  },
  cta: {
    minHeight: 52,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "800",
  },
});
