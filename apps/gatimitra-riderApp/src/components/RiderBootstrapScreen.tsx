/**
 * Branded boot splash — mint background with bold Lora wordmark (no launcher icon).
 * Layout mirrors MerchantBootstrapScreen: title + tagline, no divider rule.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  StatusBar as NativeStatusBar,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import * as Font from "expo-font";
import { Lora_700Bold } from "@expo-google-fonts/lora";
import * as SplashScreen from "expo-splash-screen";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { getTextHost } from "@/lib/textHost";
import { RiderFonts } from "@/src/theme/fonts";

const LORA_BOLD_KEY = "Lora_700Bold";

/** Release Android paints a system sans if the wordmark mounts before this face. */
function useLoraBoldReady(): boolean {
  const [ready, setReady] = useState(() => Font.isLoaded(LORA_BOLD_KEY));

  useEffect(() => {
    if (Font.isLoaded(LORA_BOLD_KEY)) {
      setReady(true);
      return;
    }
    let cancelled = false;
    // Don't sit on the blank native splash forever if the face fails to embed.
    const cap = setTimeout(() => {
      if (!cancelled) setReady(true);
    }, 2500);
    Font.loadAsync({ [LORA_BOLD_KEY]: Lora_700Bold })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
      clearTimeout(cap);
    };
  }, []);

  return ready;
}

export const RIDER_SPLASH_BG = "#C4E8D1";
const TITLE = "#0F172A";
const SUBTITLE = "#115E59";
const SPINNER = "#0F766E";
const SPINNER_BOTTOM_GAP = 28;

type Props = {
  statusMessage?: string | null;
  onSplashReady?: () => void;
};

export function RiderBootstrapScreen({ statusMessage = null, onSplashReady }: Props) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const loraReady = useLoraBoldReady();
  const Word = getTextHost();
  const splashReadyFiredRef = useRef(false);
  const onSplashReadyRef = useRef(onSplashReady);
  onSplashReadyRef.current = onSplashReady;

  const revealSplash = useCallback(() => {
    if (!loraReady || splashReadyFiredRef.current) return;
    splashReadyFiredRef.current = true;
    SplashScreen.hideAsync().catch(() => {});
    onSplashReadyRef.current?.();
  }, [loraReady]);

  useEffect(() => {
    revealSplash();
  }, [revealSplash]);

  const statusFallback =
    Platform.OS === "android" ? NativeStatusBar.currentHeight ?? 24 : 44;
  const topBleed = Math.max(insets.top, statusFallback);
  const bottomBleed = Math.max(insets.bottom, 16);
  const spinnerBottom = bottomBleed + SPINNER_BOTTOM_GAP;

  return (
    <View
      style={[styles.root, { minHeight: height }]}
      accessibilityLabel="GatiMitra Rider loading"
      onLayout={revealSplash}
    >
      <View
        pointerEvents="none"
        style={[styles.statusFill, { height: topBleed, backgroundColor: RIDER_SPLASH_BG }]}
      />
      <View style={styles.copy} pointerEvents="none">
        {loraReady ? (
          <>
            <Word style={styles.title} numberOfLines={1} allowFontScaling={false}>
              GatiMitra Rider
            </Word>
            <Word style={styles.subtitle} numberOfLines={1} allowFontScaling={false}>
              Moving India Forward
            </Word>
          </>
        ) : null}
      </View>
      <ActivityIndicator
        style={[styles.spinner, { bottom: spinnerBottom }]}
        size="small"
        color={SPINNER}
      />
      {statusMessage ? (
        <View pointerEvents="none" style={[styles.statusDock, { bottom: spinnerBottom + 36 }]}>
          <View style={styles.statusRow}>
            <Word style={styles.statusTitle}>{statusMessage}</Word>
            <Word style={styles.statusSubtitle}>Please wait...</Word>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    width: "100%",
    backgroundColor: RIDER_SPLASH_BG,
  },
  statusFill: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 1,
  },
  copy: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 28,
    zIndex: 2,
  },
  title: {
    fontFamily: RiderFonts.loraBold,
    fontSize: 36,
    color: TITLE,
    letterSpacing: 0.15,
    textAlign: "center",
    width: "100%",
    flexShrink: 0,
    includeFontPadding: false,
  },
  subtitle: {
    fontFamily: RiderFonts.loraBold,
    fontSize: 13,
    lineHeight: 18,
    color: SUBTITLE,
    letterSpacing: 0.9,
    textAlign: "center",
    width: "100%",
    marginTop: 10,
    includeFontPadding: false,
  },
  spinner: {
    position: "absolute",
    alignSelf: "center",
    zIndex: 3,
  },
  statusDock: {
    position: "absolute",
    left: 20,
    right: 20,
    zIndex: 5,
  },
  statusRow: {
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: "rgba(15, 23, 42, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(15, 118, 110, 0.18)",
  },
  statusTitle: {
    fontFamily: RiderFonts.loraBold,
    color: "#115E59",
    fontSize: 14,
    textAlign: "center",
    letterSpacing: 0.2,
    includeFontPadding: false,
  },
  statusSubtitle: {
    fontFamily: RiderFonts.loraRegular,
    color: "#0F766E",
    fontSize: 12,
    fontWeight: "400",
    textAlign: "center",
    marginTop: 4,
  },
});
