/**
 * Home end-card — full-bleed light band (no center bubble).
 *
 * Copy stack:
 *   One App. Endless
 *   Solutions.
 *   GatiMitra
 *   India's Everyday Super App.
 *
 * Fonts via AppText (Lora bold).
 */
import { useCallback, useMemo } from "react";
import { View, StyleSheet, useWindowDimensions } from "react-native";
import Svg, { Path } from "react-native-svg";
import { AppText } from "@/components/AppText";
import { AppAssetImage } from "@/components/AppAssetImage";
import { CX } from "@/lib/appAssetKeys";
import { useAppAssetsStore } from "@/store/appAssetsStore";
import { homeSkeletonLog } from "@/lib/homeSkeletonTelemetry";
import { HOME_LIGHT } from "@/constants/homeDarkTheme";
import { StoreFonts } from "@/constants/storeTypography";

const CARD_BG = HOME_LIGHT.serviceCard;
const HEADLINE = "#1C2430";
const TAGLINE = "#5C6B66";
const LORA_BOLD = StoreFonts.loraBold;
/** Headline + tagline block. The watermark sits just under this, not in a tall empty band. */
const COPY_BLOCK_H = 122;
/** Small gap between "India's Everyday Super App." and the GatiMitra watermark. */
const TAGLINE_TO_BRAND = 8;
const WATERMARK_H = 52;
// Hot reload can still evaluate the old wordmark. The names must exist or Hermes crashes.
const WORD_GREEN = "#1FAF4A";
const WORD_ORANGE = "#F15A22";
void WORD_GREEN;
void WORD_ORANGE;

export const HOME_BRAND_BANNER_BOTTOM_GAP = 0;

type Props = {
  bannerHeight?: number;
  tabBarClearance?: number;
  skeleton?: boolean;
};

const TEXT_LEFT = 20;
const ZIG_H = 10;
const ZIG_W = 18;

function FooterZigzag({
  width,
  color,
  edge,
}: {
  width: number;
  color: string;
  edge: "top" | "bottom";
}) {
  const d = useMemo(() => {
    const teeth = Math.max(1, Math.ceil(width / ZIG_W));
    if (edge === "bottom") {
      let path = "M0 0";
      for (let i = 0; i < teeth; i += 1) {
        const x = i * ZIG_W;
        path += ` L${x + ZIG_W / 2} ${ZIG_H} L${Math.min(x + ZIG_W, width)} 0`;
      }
      path += ` L${width} 0 Z`;
      return path;
    }
    let path = `M0 ${ZIG_H}`;
    for (let i = 0; i < teeth; i += 1) {
      const x = i * ZIG_W;
      path += ` L${x + ZIG_W / 2} 0 L${Math.min(x + ZIG_W, width)} ${ZIG_H}`;
    }
    path += ` L${width} ${ZIG_H} Z`;
    return path;
  }, [width, edge]);

  return (
    <Svg width={width} height={ZIG_H} style={edge === "top" ? styles.zigzagTop : styles.zigzagBottom}>
      <Path d={d} fill={color} />
    </Svg>
  );
}

export function HomeBrandBanner(_props: Props) {
  const { width: screenW } = useWindowDimensions();
  const brandUri = useAppAssetsStore(
    (s) => s.assets[CX.home.brandBanner]?.proxyUrl ?? s.assets[CX.home.brandBanner]?.url ?? null
  );
  const hasBrandUri = Boolean(brandUri?.trim());

  const cardH = COPY_BLOCK_H + TAGLINE_TO_BRAND + WATERMARK_H;
  const artW = Math.min(Math.round(screenW * 0.42), 170);
  const artH = COPY_BLOCK_H - 8;

  const onArtLoad = useCallback(() => {
    homeSkeletonLog("CONTENT_RENDERED", "brand", "onLoad");
  }, []);

  return (
    <View style={styles.wrap}>
      <FooterZigzag width={screenW} color={CARD_BG} edge="top" />
      <View style={[styles.card, { width: screenW, height: cardH, backgroundColor: CARD_BG }]}>
        <AppText bold style={styles.watermark} numberOfLines={1} allowFontScaling={false}>
          GatiMitra
        </AppText>
        <View style={[styles.row, { height: COPY_BLOCK_H }]}>
          <View style={styles.textCol}>
            <AppText bold style={styles.headlineTop} numberOfLines={1} allowFontScaling={false}>
              One App. Endless
            </AppText>
            <AppText bold style={styles.headlineSolutions} numberOfLines={1} allowFontScaling={false}>
              Solutions.
            </AppText>

            <AppText bold style={styles.tagline} numberOfLines={1} allowFontScaling={false}>
              {"India's Everyday Super App."}
            </AppText>
          </View>

          <View style={[styles.artCol, { width: artW }]}>
            {hasBrandUri ? (
              <AppAssetImage
                assetKey={CX.home.brandBanner}
                style={{ width: artW, height: artH }}
                contentFit="contain"
                transition={0}
                onLoad={onArtLoad}
              />
            ) : null}
          </View>
        </View>
      </View>
      <FooterZigzag width={screenW} color={CARD_BG} edge="bottom" />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: "100%",
    paddingHorizontal: 0,
    marginTop: 16,
    marginBottom: HOME_BRAND_BANNER_BOTTOM_GAP,
  },
  zigzagTop: {
    marginBottom: -1,
  },
  zigzagBottom: {
    marginTop: -1,
  },
  card: {
    borderRadius: 0,
    overflow: "hidden",
    alignSelf: "stretch",
  },
  watermark: {
    position: "absolute",
    left: 12,
    right: 4,
    bottom: 2,
    height: WATERMARK_H,
    fontFamily: LORA_BOLD,
    fontSize: 46,
    lineHeight: 52,
    color: "rgba(28, 36, 48, 0.34)",
    letterSpacing: 0.6,
    zIndex: 0,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    zIndex: 2,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: "flex-start",
    paddingLeft: TEXT_LEFT,
    paddingRight: 8,
    paddingTop: 18,
  },
  headlineTop: {
    fontFamily: LORA_BOLD,
    fontSize: 20,
    lineHeight: 24,
    color: HEADLINE,
    letterSpacing: 0.45,
    includeFontPadding: false,
  },
  headlineSolutions: {
    fontFamily: LORA_BOLD,
    marginTop: 2,
    fontSize: 28,
    lineHeight: 32,
    color: HEADLINE,
    letterSpacing: -0.4,
    includeFontPadding: false,
  },
  tagline: {
    fontFamily: LORA_BOLD,
    marginTop: 20,
    fontSize: 15,
    lineHeight: 19,
    color: TAGLINE,
    letterSpacing: 0.2,
    includeFontPadding: false,
  },
  artCol: {
    flexShrink: 0,
    alignItems: "flex-end",
    justifyContent: "flex-end",
    alignSelf: "stretch",
    marginRight: -2,
    marginBottom: -2,
    zIndex: 2,
  },
});
