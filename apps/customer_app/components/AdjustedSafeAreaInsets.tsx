import { useMemo, type ReactNode } from "react";
import { Platform, useWindowDimensions } from "react-native";
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
  androidWindowAlreadyClearsSystemNav,
  resolveTopSafeInset,
} from "@/constants/layout";

/**
 * Corrects safe-area insets for every screen.
 * When the Android window already sits below the status bar or above the
 * system navigation, repeating those insets leaves an empty band. When the
 * window draws underneath them, the real inset stays so headers and footers
 * do not overlap system chrome.
 */
export function AdjustedSafeAreaInsets({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { height, width } = useWindowDimensions();

  const value = useMemo(() => {
    const top = resolveTopSafeInset(insets.top);
    const bottom =
      Platform.OS === "android" && androidWindowAlreadyClearsSystemNav()
        ? 0
        : insets.bottom;
    return { ...insets, top, bottom };
    // Window size changes re-evaluate whether the window clears system chrome.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insets.top, insets.bottom, insets.left, insets.right, height, width]);

  return (
    <SafeAreaInsetsContext.Provider value={value}>{children}</SafeAreaInsetsContext.Provider>
  );
}
