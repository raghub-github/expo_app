/**
 * Grid-first food home header — reference layout (location, wallet, profile, search, veg).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { View, TouchableOpacity, StyleSheet, Platform } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { GatiCashHeaderPill } from "@/components/home/GatiCashHeaderPill";
import { useCurrentSubscription } from "@/hooks/useCustomerSubscription";
import { useProfile } from "@/hooks/useProfile";
import {
  isAvatarUriPrefetched,
  markAvatarUriPrefetched,
  pickVerifiedEmailAvatarUrl,
  resolveStoredProfileAvatarUri,
} from "@/lib/emailAvatar";
import { getNameInitials } from "@/lib/nameInitials";
import { useAuthStore } from "@/store/authStore";
import { GatiMitraColors } from "@/constants/gatimitra";
import { STATUS_BAR_TO_HEADER_GAP } from "@/constants/layout";
import { AppText } from "@/components/AppText";
import type { VegPopoverAnchor } from "@/components/home/VegModePopover";

/** Location row height in grid-first hero header (search sits below). */
export const GRID_FIRST_LOCATION_ROW_H = 56;
const PAD = 16;
const SEARCH_ICON = GatiMitraColors.primaryMint;
const PLACEHOLDERS = [
  'Search "comfort food"',
  "Search biryani…",
  "Search restaurants…",
  "Search dishes near you…",
];
export const GROCERY_SEARCH_PLACEHOLDERS = [
  'Search "milk & bread"',
  "Search snacks…",
  "Search groceries…",
  "Search items near you…",
];
const ROTATE_MS = 3500;

/** White label + dark halo — readable on light or dark hero media without a box. */
const HERO_OVERLAY_TEXT_SHADOW = {
  textShadowColor: "rgba(0, 0, 0, 0.82)",
  textShadowOffset: { width: 0, height: 1 },
  textShadowRadius: 5,
} as const;

type Props = {
  variant?: "full" | "location" | "search";
  topInset?: number;
  locationPrimary?: string;
  locationSecondary?: string;
  onLocationPress?: () => void;
  /** When set, show a leading back control (grocery overlay → Home in one tap). */
  onBack?: () => void;
  onSearchPress: () => void;
  vegOnly: boolean;
  onVegChange: (value: boolean) => void;
  /** Open veg-mode popover when turning ON (same as discovery / classic header). */
  onOpenVegPopover?: (anchor: VegPopoverAnchor) => void;
  /** Hide veg switch (e.g. grocery home). */
  showVegToggle?: boolean;
  /** Rotating search hints — defaults to food placeholders. */
  searchPlaceholders?: string[];
  /** Sticky overlay — clearer search pill border on white chrome. */
  highlightSearchPill?: boolean;
  /** Fade in-flow search when staged sticky search takes over. */
  stickyScrollY?: SharedValue<number>;
  searchStickAt?: SharedValue<number>;
  /** Fade location row with search when the pinned header includes location + wallet. */
  fadeLocationOnSticky?: boolean;
  /** Compact pre-hero state uses dark text on the page soft background. */
  heroReady?: boolean;
};

export function FoodHomeGridFirstHeader({
  variant = "full",
  topInset = STATUS_BAR_TO_HEADER_GAP,
  locationPrimary = "",
  locationSecondary = "",
  onLocationPress = () => {},
  onBack,
  onSearchPress,
  vegOnly,
  onVegChange,
  onOpenVegPopover,
  showVegToggle = true,
  searchPlaceholders = PLACEHOLDERS,
  highlightSearchPill = false,
  stickyScrollY,
  searchStickAt,
  fadeLocationOnSticky = false,
  heroReady = true,
}: Props) {
  const isScreenFocused = useIsFocused();
  const router = useRouter();
  const session = useAuthStore((s) => s.session);
  const hydrated = useAuthStore((s) => s.hydrated);
  const { data: profile } = useProfile();
  const { data: currentSubscription } = useCurrentSubscription(hydrated && !!session);
  const subscriptionActive = currentSubscription?.active === true;
  const subscriptionName = subscriptionActive
    ? (
        currentSubscription.plan?.planName ||
        currentSubscription.subscription?.planName ||
        "GMitra Plus"
      ).trim()
    : "";
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const micScale = useSharedValue(1);
  const vegToggleRef = useRef<View>(null);

  const displayName = profile?.full_name?.trim() || "Customer";
  const initials = useMemo(() => getNameInitials(displayName), [displayName]);
  const avatarUri = useMemo(() => {
    const stored = resolveStoredProfileAvatarUri(profile?.profile_image_url);
    if (stored) return stored;
    if (profile?.is_email_verified && profile.email?.trim()) {
      return pickVerifiedEmailAvatarUrl(profile.email, profile.profile_image_url);
    }
    return null;
  }, [profile?.profile_image_url, profile?.is_email_verified, profile?.email]);
  // Prefetched / disk-cached avatars paint on first frame — no initials flash.
  const [avatarReady, setAvatarReady] = useState(() => isAvatarUriPrefetched(avatarUri));

  useLayoutEffect(() => {
    if (!avatarUri) {
      setAvatarReady(false);
      return;
    }
    if (isAvatarUriPrefetched(avatarUri)) {
      setAvatarReady(true);
      return;
    }
    let cancelled = false;
    void Image.prefetch(avatarUri, { cachePolicy: "memory-disk" })
      .then(() => {
        markAvatarUriPrefetched(avatarUri);
        if (!cancelled) setAvatarReady(true);
      })
      .catch(() => {
        /* onLoad still paints a disk-cached photo */
      });
    return () => {
      cancelled = true;
    };
  }, [avatarUri]);

  useEffect(() => {
    if (!isScreenFocused) return;
    if (searchPlaceholders.length <= 1) return;
    const id = setInterval(() => {
      setPlaceholderIndex((i) => {
        const next = (i + 1) % searchPlaceholders.length;
        return next === i ? i : next;
      });
    }, ROTATE_MS);
    return () => clearInterval(id);
  }, [searchPlaceholders, isScreenFocused]);

  useEffect(() => {
    if (!isScreenFocused) {
      cancelAnimation(micScale);
      micScale.value = 1;
      return;
    }

    micScale.value = withRepeat(
      withSequence(withTiming(1.08, { duration: 800 }), withTiming(1, { duration: 800 })),
      -1,
      true
    );

    return () => {
      cancelAnimation(micScale);
      micScale.value = 1;
    };
  }, [micScale, isScreenFocused]);

  const micStyle = useAnimatedStyle(() => ({
    transform: [{ scale: micScale.value }],
  }));

  const showLocation = variant === "full" || variant === "location";
  const showSearch = variant === "full" || variant === "search";

  const fallbackScrollY = useSharedValue(0);
  const fallbackStickAt = useSharedValue(Number.MAX_SAFE_INTEGER);
  const scrollYSv = stickyScrollY ?? fallbackScrollY;
  const stickAtSv = searchStickAt ?? fallbackStickAt;
  const stickyEnabled = Boolean(stickyScrollY && searchStickAt);

  const inFlowSearchFadeStyle = useAnimatedStyle(() => {
    if (!stickyEnabled) return { opacity: 1 };
    const stickAt = stickAtSv.value;
    if (stickAt <= 1) return { opacity: 1 };
    // Sticky search snaps ~28px early (FoodHomeGridFirstStickyChrome). Fade the
    // in-flow copy slightly after that so a fast fling never blanks the pill.
    const early = 28;
    const snapAt = Math.max(1, stickAt - early);
    return { opacity: scrollYSv.value >= snapAt + 10 ? 0 : 1 };
  });

  const locationRow = showLocation ? (
      <View style={[styles.topRow, !heroReady && styles.topRowFlat]}>
        {onBack ? (
          <TouchableOpacity
            style={styles.backBtn}
            activeOpacity={0.85}
            onPress={onBack}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons
              name="chevron-back"
              size={22}
              color={heroReady ? "#FFFFFF" : "#0F172A"}
            />
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          style={styles.locationBlock}
          activeOpacity={0.85}
          onPress={onLocationPress}
        >
          <View style={styles.locationLead}>
            <Ionicons name="location" size={18} color={GatiMitraColors.splashMint} style={styles.locationPin} />
            <View style={styles.locationTextCol}>
              <View style={styles.locationTitleRow}>
                <AppText
                  style={[styles.locationPrimary, !heroReady && styles.locationPrimaryCompact]}
                  numberOfLines={1}
                >
                  {locationPrimary}
                </AppText>
                <Ionicons
                  name="chevron-down"
                  size={16}
                  color={heroReady ? "#FFFFFF" : "#334155"}
                />
              </View>
              <AppText
                style={[styles.locationSecondary, !heroReady && styles.locationSecondaryCompact]}
                numberOfLines={1}
              >
                {locationSecondary}
              </AppText>
            </View>
          </View>
        </TouchableOpacity>

        <View style={[styles.topActions, !heroReady && styles.topActionsFlat]}>
          {subscriptionActive ? (
            <TouchableOpacity
              style={styles.subscriptionPill}
              activeOpacity={0.85}
              onPress={() => router.push("/profile/subscription")}
              accessibilityRole="button"
              accessibilityLabel={`${subscriptionName} membership`}
            >
              <Ionicons name="ribbon" size={14} color="#B45309" />
            </TouchableOpacity>
          ) : null}
          <GatiCashHeaderPill fromFoodHome />
          <TouchableOpacity
            style={[
              styles.avatarBtn,
              subscriptionActive ? styles.avatarBtnMember : null,
            ]}
            activeOpacity={0.85}
            onPress={() => router.push("/profile")}
            accessibilityLabel={
              subscriptionActive ? "Profile, GMitra Plus member" : "Profile"
            }
          >
            <AppText
              style={[styles.avatarInitials, avatarReady && avatarUri ? styles.avatarInitialsHidden : null]}
            >
              {initials}
            </AppText>
            {avatarUri ? (
              <Image
                source={{ uri: avatarUri }}
                placeholder={{ uri: avatarUri }}
                placeholderContentFit="cover"
                style={styles.avatarImg}
                contentFit="cover"
                cachePolicy="memory-disk"
                priority="high"
                recyclingKey={avatarUri}
                transition={0}
                onLoad={() => {
                  markAvatarUriPrefetched(avatarUri);
                  setAvatarReady(true);
                }}
                onError={() => setAvatarReady(false)}
              />
            ) : null}
          </TouchableOpacity>
        </View>
      </View>
  ) : null;

  return (
    <View style={[styles.wrap, { paddingTop: topInset }]}>
      {locationRow ? (
        fadeLocationOnSticky ? (
          <Animated.View style={inFlowSearchFadeStyle}>{locationRow}</Animated.View>
        ) : (
          locationRow
        )
      ) : null}

      {showSearch ? (
      <Animated.View style={inFlowSearchFadeStyle}>
      <View style={styles.searchRow}>
        <TouchableOpacity
          style={[
            styles.searchPill,
            (highlightSearchPill || !heroReady) && styles.searchPillSticky,
          ]}
          activeOpacity={0.92}
          onPress={onSearchPress}
        >
          <Ionicons name="search" size={20} color={SEARCH_ICON} />
          <AppText style={styles.searchPlaceholder} numberOfLines={1}>
            {searchPlaceholders[placeholderIndex % searchPlaceholders.length]}
          </AppText>
          <Animated.View style={micStyle}>
            <Ionicons name="mic" size={18} color={SEARCH_ICON} />
          </Animated.View>
        </TouchableOpacity>

        {showVegToggle ? (
        <View ref={vegToggleRef} style={styles.vegSlot} collapsable={false}>
          <TouchableOpacity
            style={styles.vegCol}
            onPress={() => {
              if (vegOnly) {
                onVegChange(false);
                return;
              }
              if (onOpenVegPopover) {
                const openFromMeasure = () => {
                  try {
                    vegToggleRef.current?.measureInWindow((x, y, width, height) => {
                      onOpenVegPopover({
                        x: Number.isFinite(x) ? x : 0,
                        y: Number.isFinite(y) ? y : 0,
                        width: width > 0 ? width : 72,
                        height: height > 0 ? height : 28,
                      });
                    });
                  } catch {
                    onOpenVegPopover({ x: 0, y: 0, width: 72, height: 28 });
                  }
                };
                openFromMeasure();
                // First tap can race layout on sticky chrome — retry next frame.
                requestAnimationFrame(openFromMeasure);
                return;
              }
              // No popover wired — do not auto-enable Veg Mode.
            }}
            activeOpacity={0.85}
            delayPressIn={0}
            hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
            accessibilityRole="switch"
            accessibilityState={{ checked: vegOnly }}
            accessibilityLabel="Veg mode"
          >
            <AppText style={styles.vegLabelInline} numberOfLines={1}>
              VEG
            </AppText>
            <View
              style={[styles.vegToggle, styles.vegToggleCompact, vegOnly && styles.vegToggleOn]}
              pointerEvents="none"
            >
              <View style={[styles.vegThumb, styles.vegThumbCompact, vegOnly && styles.vegThumbOn]} />
            </View>
          </TouchableOpacity>
        </View>
        ) : null}
      </View>
      </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: PAD,
    paddingBottom: 0,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 10,
    zIndex: 3,
    elevation: 4,
  },
  topRowFlat: {
    elevation: 0,
    shadowOpacity: 0,
  },
  locationBlock: {
    flex: 1,
    minWidth: 0,
    paddingTop: 2,
  },
  locationLead: {
    flexDirection: "row",
    alignItems: "flex-start",
    minWidth: 0,
  },
  locationPin: {
    flexShrink: 0,
    marginTop: 2,
    marginRight: 6,
  },
  locationTextCol: {
    flex: 1,
    minWidth: 0,
  },
  locationTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  locationPrimary: {
    fontSize: 17,
    fontWeight: "800",
    color: "#FFFFFF",
    letterSpacing: -0.3,
    flexShrink: 1,
    ...HERO_OVERLAY_TEXT_SHADOW,
  },
  locationSecondary: {
    marginTop: 2,
    fontSize: 12,
    fontWeight: "600",
    color: "rgba(255, 255, 255, 0.94)",
    lineHeight: 16,
    ...HERO_OVERLAY_TEXT_SHADOW,
  },
  locationPrimaryCompact: {
    color: "#0F172A",
    textShadowColor: "transparent",
    textShadowRadius: 0,
  },
  locationSecondaryCompact: {
    color: "#0F172A",
    textShadowColor: "transparent",
    textShadowRadius: 0,
  },
  backBtn: {
    width: 32,
    height: 36,
    marginRight: 2,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
    paddingTop: 2,
    zIndex: 4,
    elevation: 5,
  },
  topActionsFlat: {
    elevation: 0,
    shadowOpacity: 0,
  },
  /** Icon-only membership chip — text hidden; gold ring on profile shows active. */
  subscriptionPill: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  avatarBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.9)",
    ...(Platform.OS === "ios" && {
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.1,
      shadowRadius: 3,
    }),
    elevation: 2,
  },
  avatarBtnMember: {
    borderWidth: 2.5,
    borderColor: "#EAB308",
  },
  avatarImg: {
    ...StyleSheet.absoluteFillObject,
  },
  avatarImgPending: {
    opacity: 0,
  },
  avatarInitials: {
    fontSize: 12,
    fontWeight: "800",
    color: GatiMitraColors.primaryMint,
  },
  avatarInitialsHidden: {
    opacity: 0,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
  },
  searchPill: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  searchPillSticky: {
    borderWidth: 1.5,
    borderColor: "#D1D5DB",
  },
  searchPlaceholder: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    color: "#111827",
    fontWeight: "500",
  },
  vegSlot: {
    alignSelf: "stretch",
  },
  vegCol: {
    flex: 1,
    alignItems: "center",
    justifyContent: "space-between",
    width: 44,
  },
  vegLabelBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: "rgba(255, 255, 255, 0.94)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.98)",
    ...(Platform.OS === "ios" && {
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.14,
      shadowRadius: 2,
    }),
    elevation: 2,
  },
  vegLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: "#374151",
    letterSpacing: 0.4,
  },
  vegLabelInline: {
    fontSize: 10,
    lineHeight: 19,
    fontWeight: "800",
    color: "#374151",
    letterSpacing: 0.35,
    flexShrink: 0,
    includeFontPadding: false,
  },
  vegToggle: {
    width: 34,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#D1D5DB",
    padding: 2,
    justifyContent: "center",
  },
  vegToggleCompact: {
    width: 40,
    height: 22,
    borderRadius: 6,
    padding: 2,
    flexShrink: 0,
  },
  vegToggleOn: {
    backgroundColor: GatiMitraColors.primaryMint,
  },
  vegThumb: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: "#FFFFFF",
  },
  vegThumbCompact: {
    width: 16,
    height: 16,
    borderRadius: 4,
  },
  vegThumbOn: {
    alignSelf: "flex-end",
  },
});
