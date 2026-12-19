/**
 * Handles Android hardware back button with stack-based navigation.
 * Uses root navigator so canGoBack() reflects the full stack (tabs -> home -> merchant -> checkout).
 * Mount inside any layout that is under the root stack so useNavigation() is available.
 */

import { useEffect } from "react";
import { BackHandler, Platform } from "react-native";
import { useRouter, useSegments } from "expo-router";
import {
  HOME_TAB_FALLBACK,
  foodHomeRouterBack,
  groceryHomeRouterBack,
  resolveAndroidBackFallback,
  safeRouterBack,
  applySafeBackFallback,
  FOOD_HOME_FALLBACK,
  type SafeRouterBackFallback,
} from "@/lib/safeRouterBack";
import { navigatePrimaryTab } from "@/lib/navigatePrimaryTab";
import { foodFixDbg, foodNavDbg } from "@/lib/tabNavDebug";

type AndroidBackHandlerProps = {
  /** When set, used instead of segment-based fallback when the stack cannot go back. */
  fallback?: SafeRouterBackFallback;
  /** When true, always navigate to `fallback` instead of router.back(). */
  preferFallback?: boolean;
};

export function AndroidBackHandler({ fallback, preferFallback = false }: AndroidBackHandlerProps = {}) {
  const router = useRouter();
  const segments = useSegments() as string[];

  useEffect(() => {
    if (Platform.OS !== "android") return;

    const onHardwareBack = () => {
      const root = segments[0];
      // Food tab hides the main dock — back should return to Home, not exit the app.
      if (root === "(tabs)" && segments[1] === "food" && !fallback) {
        foodFixDbg("LEAVE food", {
          source: "AndroidBackHandler",
          method: "navigatePrimaryTab(index)",
          from: "(tabs)/food",
          target: "index",
          reason: "hardware-back-on-food-tab",
        });
        foodNavDbg("LEAVE", {
          source: "AndroidBackHandler",
          method: "navigatePrimaryTab(index)",
          from: "(tabs)/food",
          to: "index",
          reason: "hardware-back-on-food-tab",
        });
        navigatePrimaryTab("index", "AndroidBackHandler.food→home", router);
        return true;
      }
      // Main tabs sit on top of index/auth screens opened via replace — router.back() throws GO_BACK.
      if (root === "(tabs)" && !fallback) {
        return false;
      }

      const resolvedFallback = fallback ?? resolveAndroidBackFallback(segments);
      if (preferFallback && resolvedFallback) {
        if (resolvedFallback === FOOD_HOME_FALLBACK) {
          foodNavDbg("LEAVE", {
            source: "AndroidBackHandler.preferFallback",
            method: "navigatePrimaryTab(food)",
            from: segments.join("/"),
            to: "food",
            reason: "food-listing-fallback",
          });
        }
        applySafeBackFallback(router, resolvedFallback, "AndroidBackHandler.preferFallback");
        return true;
      }

      // Food listing — pop to tabs when possible; replace after reload/stack reset.
      if (
        root === "home" &&
        (segments.length === 1 || segments[1] === "index")
      ) {
        foodHomeRouterBack(router);
        return true;
      }

      // Grocery overlay — one press must leave the whole /home stack (not /home/index).
      if (root === "home" && segments[1] === "grocery") {
        groceryHomeRouterBack(router);
        return true;
      }

      safeRouterBack(router, resolvedFallback ?? HOME_TAB_FALLBACK);
      return true;
    };

    const sub = BackHandler.addEventListener("hardwareBackPress", onHardwareBack);
    return () => sub.remove();
  }, [router, segments, fallback, preferFallback]);

  return null;
}
