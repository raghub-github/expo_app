import { View, TouchableOpacity, StyleSheet, Dimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { HOME_HEADER_BELOW_STATUS_GAP, resolveTopSafeInset } from "@/constants/layout";
import { GatiMitraColors } from "@/constants/gatimitra";
import { HOME_COLD_START_BG, HOME_LIGHT } from "@/constants/homeDarkTheme";
import type { CustomerWeatherContext } from "@/services/weather.service";
import { GatiCashHeaderPill } from "@/components/home/GatiCashHeaderPill";
import { AppText } from "@/components/AppText";
import { GMSkeleton } from "@/components/ShimmerSkeleton";
import { useIoniconsReady } from "@/lib/ioniconsReady";
const { width: SCREEN_W } = Dimensions.get("window");
const PAD = 16;
/** Same content width as header row (pin → action icons). */
const CONTENT_W = SCREEN_W - PAD * 2;

const TITLE = HOME_LIGHT.text;
const WEATHER_BORDER = HOME_LIGHT.border;
const GREEN = GatiMitraColors.splashMint;
/** State line — a step darker than the pin so "Haryana" reads clearly. */
const GREEN_TEXT = "#0F766E";
const PAGE_BG = HOME_LIGHT.page;
const LIGHT_TEXT = HOME_LIGHT.text;

type Props = {
  locationPrimary: string;
  locationSecondary: string;
  weather: CustomerWeatherContext | null | undefined;
  notificationBadgeCount?: number;
  onLocationPress: () => void;
  onNotificationPress: () => void;
  onWeatherPress: () => void;
};

function weatherEmoji(severity: CustomerWeatherContext["severity"]): string {
  switch (severity) {
    case "EXTREME_WEATHER":
    case "HEAVY_RAIN":
      return "🌧";
    case "MODERATE_RAIN":
    case "LIGHT_RAIN":
      return "🌦";
    default:
      return "🌤";
  }
}

function shortWeatherLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "Cloudy";

  const condition = trimmed.replace(/\s+weather$/i, "").trim() || trimmed;
  const key = condition.toLowerCase();

  const SHORT: Record<string, string> = {
    clouds: "Cloudy",
    cloud: "Cloudy",
    clear: "Clear",
    rain: "Rainy",
    drizzle: "Drizzle",
    thunderstorm: "Stormy",
    snow: "Snowy",
    mist: "Misty",
    fog: "Foggy",
    haze: "Hazy",
    smoke: "Smoky",
    dust: "Dusty",
    wind: "Windy",
    squall: "Windy",
    tornado: "Stormy",
  };

  if (SHORT[key]) return SHORT[key];
  if (key.endsWith("s") && SHORT[key.slice(0, -1)]) return SHORT[key.slice(0, -1)]!;

  const first = condition.split(/\s+/)[0] ?? condition;
  if (first.length <= 8) return first;
  return `${first.slice(0, 7)}…`;
}

function weatherHeadline(weather: CustomerWeatherContext): { temp: string; label: string } {
  const temp = `${Math.round(weather.temperatureC!)}°`;
  if (weather.severity === "CLEAR") {
    const cond = weather.weatherCondition?.trim() || "Clear";
    const longLabel = cond.toLowerCase() === "clear" ? "Clear Weather" : `${cond} Weather`;
    return { temp, label: shortWeatherLabel(longLabel) };
  }
  const fromChip = weather.chipLabel?.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  const longLabel = fromChip || weather.weatherCondition || "Weather update";
  return { temp, label: shortWeatherLabel(longLabel) };
}

function weatherPromo(weather: CustomerWeatherContext): string {
  if (weather.bannerSubtitle?.trim()) return weather.bannerSubtitle.trim();
  if (weather.severity === "CLEAR") return "Great day for delivery!";
  if (weather.etaDelayMinutes > 0) {
    return `Delivery may take ~${weather.etaDelayMinutes} min longer`;
  }
  return "Check weather details";
}

function hasLiveTemperature(weather: CustomerWeatherContext | null | undefined): weather is CustomerWeatherContext {
  return weather != null && weather.temperatureC != null && Number.isFinite(weather.temperatureC);
}

export function HomeLocationHeader({
  locationPrimary,
  locationSecondary,
  notificationBadgeCount,
  onLocationPress,
  onNotificationPress,
  skeleton = false,
  light = true,
}: Pick<
  Props,
  | "locationPrimary"
  | "locationSecondary"
  | "notificationBadgeCount"
  | "onLocationPress"
  | "onNotificationPress"
> & { skeleton?: boolean; light?: boolean }) {
  void notificationBadgeCount;
  void onNotificationPress;
  const insets = useSafeAreaInsets();
  const iconFontsLoaded = useIoniconsReady();
  // Exactly the status-bar inset — no extra chrome band. Row aligns to the top
  // so location text sits flush under the clock (icon buttons no longer center-pad it down).
  const topPad = resolveTopSafeInset(insets.top) + HOME_HEADER_BELOW_STATUS_GAP;

  // Never replace wallet / notification with skeleton — icons stay preloaded and visible.
  // Location text may still show a soft placeholder while address resolves.
  const primaryLabel = locationPrimary?.trim() || "Detecting location…";
  const secondaryLabel = locationSecondary?.trim() || (skeleton ? " " : "");

  const titleColor = light ? LIGHT_TEXT : TITLE;

  return (
    <View style={[styles.headerBlock, light && styles.headerBlockLight]}>
      <View style={[styles.topRow, { paddingTop: topPad }]}>
        <TouchableOpacity style={styles.locationBlock} activeOpacity={0.82} onPress={onLocationPress}>
          {iconFontsLoaded ? (
            <Ionicons name="location" size={20} color={GREEN} style={styles.locationPin} />
          ) : (
            <View style={[styles.locationPinFallback, { backgroundColor: GREEN }]} />
          )}

          <View style={styles.locationTextBlock}>
            <View style={styles.locationTitleRow}>
              <AppText
                style={[styles.locationPrimary, light && styles.locationPrimaryLight]}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {primaryLabel}
              </AppText>
              {iconFontsLoaded ? (
                <Ionicons name="chevron-down" size={15} color={titleColor} style={styles.locationChevron} />
              ) : (
                <View style={[styles.chevronFallback, light && { borderColor: LIGHT_TEXT }]} />
              )}
            </View>
            {secondaryLabel ? (
              <View style={styles.locationSecondaryRow}>
                <View style={styles.stateDot} />
                <AppText style={styles.locationSecondary} numberOfLines={1} ellipsizeMode="tail">
                  {secondaryLabel}
                </AppText>
              </View>
            ) : null}
          </View>
        </TouchableOpacity>

        <View style={styles.headerIcons}>
          <GatiCashHeaderPill dark={!light} />
        </View>
      </View>
    </View>
  );
}

export function HomeWeatherBanner({
  weather,
  onWeatherPress,
  loading = false,
}: Pick<Props, "weather" | "onWeatherPress"> & { loading?: boolean }) {
  const showWeather = hasLiveTemperature(weather);
  const headline = showWeather ? weatherHeadline(weather) : null;
  const promo = showWeather ? weatherPromo(weather) : null;
  const severity = weather?.severity ?? "CLEAR";

  if (showWeather && headline && promo) {
    return (
      <View style={styles.weatherShell}>
        <View style={styles.weatherWrap}>
        <TouchableOpacity
          style={styles.weatherBanner}
          activeOpacity={0.88}
          onPress={onWeatherPress}
          accessibilityRole="button"
        >
          <View style={styles.weatherLeft}>
            <AppText style={styles.weatherIcon}>{weatherEmoji(severity)}</AppText>
            <AppText style={styles.weatherTemp}>{headline.temp}</AppText>
            <AppText style={styles.weatherLabel} numberOfLines={1}>
              {headline.label}
            </AppText>
          </View>

          <View style={styles.weatherDivider} />

          <View style={styles.weatherRight}>
            <AppText style={styles.weatherPromo}>{promo}</AppText>
            <Ionicons name="chevron-forward" size={14} color={HOME_LIGHT.textDim} />
          </View>
        </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (!loading) {
    // Reserve space so the layout below never shifts when weather arrives.
    return <View style={styles.weatherShell} />;
  }

  return (
    <View style={styles.weatherShell}>
      <View style={styles.weatherWrap}>
        <View style={[styles.weatherBanner, styles.weatherSkeleton]} accessibilityLabel="Loading weather">
          <View style={styles.weatherLeft}>
            <GMSkeleton style={styles.skeletonIcon} />
            <GMSkeleton style={styles.skeletonTemp} />
            <GMSkeleton style={styles.skeletonLabel} />
          </View>
          <View style={styles.weatherDivider} />
          <View style={styles.weatherRight}>
            <GMSkeleton style={styles.skeletonPromo} />
          </View>
        </View>
      </View>
    </View>
  );
}

export function HomeScreenHeader({
  locationPrimary,
  locationSecondary,
  weather,
  notificationBadgeCount,
  onLocationPress,
  onNotificationPress,
  onWeatherPress,
}: Props) {
  return (
    <View style={styles.wrap}>
      <HomeLocationHeader
        locationPrimary={locationPrimary}
        locationSecondary={locationSecondary}
        notificationBadgeCount={notificationBadgeCount}
        onLocationPress={onLocationPress}
        onNotificationPress={onNotificationPress}
      />
      <HomeWeatherBanner weather={weather} onWeatherPress={onWeatherPress} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: "100%",
    backgroundColor: PAGE_BG,
  },
  headerBlock: {
    width: "100%",
    backgroundColor: PAGE_BG,
    paddingHorizontal: PAD,
    paddingBottom: 8,
    zIndex: 10,
    overflow: "hidden",
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  headerBlockLight: {
    backgroundColor: PAGE_BG,
  },
  locationPrimaryLight: {
    color: LIGHT_TEXT,
  },
  iconBtnLight: {
    backgroundColor: "#FFFFFF",
    borderColor: "rgba(20, 80, 70, 0.12)",
  },
  badgeLight: {
    borderColor: HOME_COLD_START_BG,
  },
  weatherShell: {
    width: "100%",
    minHeight: 34,
    backgroundColor: "transparent",
  },
  weatherWrap: {
    width: "100%",
    paddingHorizontal: PAD,
    paddingTop: 12,
    paddingBottom: 10,
    alignItems: "flex-start",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  locationBlock: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    marginRight: 10,
    minWidth: 0,
    minHeight: 40,
  },
  locationPin: {
    flexShrink: 0,
  },
  locationPinFallback: {
    width: 18,
    height: 18,
    borderRadius: 9,
    flexShrink: 0,
  },
  chevronFallback: {
    width: 10,
    height: 10,
    marginLeft: 3,
    borderRightWidth: 2,
    borderBottomWidth: 2,
    borderColor: TITLE,
    transform: [{ rotate: "45deg" }],
    marginTop: -2,
  },
  bellFallback: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: TITLE,
  },
  locationTextBlock: {
    marginLeft: 8,
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
  },
  locationTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    minWidth: 0,
  },
  locationPrimary: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: "700",
    color: TITLE,
    letterSpacing: -0.35,
  },
  locationChevron: {
    marginLeft: 3,
    flexShrink: 0,
  },
  locationSecondaryRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 2,
    minWidth: 0,
  },
  stateDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: GREEN_TEXT,
    marginRight: 5,
  },
  locationSecondary: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "700",
    color: GREEN_TEXT,
  },
  headerIcons: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: HOME_LIGHT.iconChip,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: HOME_LIGHT.border,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
    marginTop: 0,
  },
  badge: {
    position: "absolute",
    top: -3,
    right: -3,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: GREEN,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderWidth: 2,
    borderColor: PAGE_BG,
  },
  badgeText: {
    fontSize: 9,
    fontWeight: "800",
    color: "#fff",
  },
  weatherBanner: {
    alignSelf: "flex-start",
    maxWidth: CONTENT_W,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#D5D1C8",
    borderWidth: 1,
    borderColor: "rgba(72, 64, 52, 0.16)",
    borderRadius: 999,
    paddingVertical: 8,
    paddingLeft: 8,
    paddingRight: 12,
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  weatherLeft: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  weatherIcon: {
    fontSize: 16,
    lineHeight: 20,
    marginRight: 6,
    overflow: "hidden",
    borderRadius: 12,
    paddingHorizontal: 2,
    paddingVertical: 1,
  },
  weatherTemp: {
    fontSize: 15,
    fontWeight: "800",
    color: "#111111",
    marginRight: 6,
    letterSpacing: -0.4,
    flexShrink: 0,
  },
  weatherLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#1C2430",
    flexShrink: 0,
  },
  weatherDivider: {
    width: 1,
    height: 16,
    backgroundColor: HOME_LIGHT.border,
    marginHorizontal: 8,
    flexShrink: 0,
  },
  weatherRight: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  weatherPromo: {
    fontSize: 12,
    fontWeight: "600",
    color: "#3F4A45",
    marginRight: 4,
    flexShrink: 0,
  },
  weatherSkeleton: {
    backgroundColor: "#D5D1C8",
  },
  skeletonIcon: {
    width: 20,
    height: 20,
    borderRadius: 10,
    marginRight: 5,
  },
  skeletonTemp: {
    width: 28,
    height: 14,
    borderRadius: 4,
    marginRight: 6,
  },
  skeletonLabel: {
    width: 44,
    height: 11,
    borderRadius: 4,
  },
  skeletonPromo: {
    width: 120,
    height: 11,
    borderRadius: 4,
    marginRight: 4,
  },
});
