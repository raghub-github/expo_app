/**
 * Extends app.json with expo-notifications and EAS project id for push tokens.
 * Set EAS_PROJECT_ID or EXPO_PUBLIC_EAS_PROJECT_ID for dev builds / production.
 *
 * Android FCM: place google-services.json next to this file (package
 * com.gatimitra.customer). Only referenced when the file exists so Expo Go /
 * local Metro does not warn about a missing path.
 */
const fs = require("fs");
const path = require("path");
const appJson = require("./app.json");

// Launcher icons: logo-only mark on pure black, ~40% safe zone — see scripts/generate-app-icons.mjs
const APP_ICON = "./assets/icon.png";
const APP_ADAPTIVE_FOREGROUND = "./assets/adaptive-icon.png";
const APP_ICON_BG = "#000000";
/** Match JS GatiMitraBootstrapScreen mint for a seamless native → brand handoff. */
const LAUNCHER_SPLASH_BG = "#14b8a6";
/**
 * Android 12+ SplashScreen icon MUST stay solid mint (no wordmark) — the system
 * crops it to a small circle. Do NOT put splash-brand.png here.
 *
 * Full-bleed approved Lora brand (logo + tagline) is installed as AppTheme
 * windowBackground by `./plugins/withBrandedNativeSplash.js`, which also calls
 * SplashScreenManager.hide() in MainActivity so the mint A12 overlay never sits
 * for the JS boot (~10s blank mint bug). JS must NOT remount splash-brand.png —
 * native brand stays until Home commits (duplicate JS splash was a prod UX bug).
 *
 * Regenerate with: npm run generate:splash
 */
const LAUNCHER_SPLASH_IMAGE = "./assets/images/splash-android12.png";

const googleServicesFile = path.resolve(__dirname, "google-services.json");
const hasGoogleServices = fs.existsSync(googleServicesFile);

const CUSTOMER_EAS_PROJECT_ID = "53fb1df5-d522-4e6a-bc73-04b7ad260992";

/** Enable web only for `export:web` / explicit EXPO_WEB=1 — otherwise Metro
 *  web-SSR (`/_expo/loading` + expo-router/node/render.js) races the Android
 *  bundle and hangs around 25% on Windows. */
const enableWeb =
  process.env.EXPO_WEB === "1" ||
  process.env.npm_lifecycle_event === "export:web" ||
  process.env.npm_lifecycle_event === "start:web" ||
  process.env.npm_lifecycle_event === "serve:web";

module.exports = {
  ...appJson,
  expo: {
    ...appJson.expo,
    // Native-first for `expo start`. Web stays available via EXPO_WEB=1 / export:web.
    ...(enableWeb ? {} : { platforms: ["ios", "android"] }),
    jsEngine: "hermes",
    newArchEnabled: true,
    icon: APP_ICON,
    splash: {
      image: LAUNCHER_SPLASH_IMAGE,
      resizeMode: "contain",
      backgroundColor: LAUNCHER_SPLASH_BG,
    },
    ios: {
      ...appJson.expo.ios,
      icon: APP_ICON,
      bundleIdentifier: appJson.expo.ios?.bundleIdentifier || "com.gatimitra.customer",
      associatedDomains: [
        ...new Set([
          ...((appJson.expo.ios?.associatedDomains || []) as string[]),
          "applinks:gatimitra.com",
        ]),
      ],
      infoPlist: {
        ...(appJson.expo.ios?.infoPlist || {}),
        // Standard HTTPS-only apps: declare no non-exempt encryption for TestFlight/ASC.
        ITSAppUsesNonExemptEncryption: false,
        UIFileSharingEnabled: true,
        LSSupportsOpeningDocumentsInPlace: true,
        LSApplicationQueriesSchemes: [
          ...new Set([
            ...((appJson.expo.ios?.infoPlist?.LSApplicationQueriesSchemes ||
              []) as string[]),
            "itms-apps",
          ]),
        ],
      },
    },
    android: {
      ...appJson.expo.android,
      softwareKeyboardLayoutMode: "resize",
      edgeToEdgeEnabled: false,
      package: "com.gatimitra.customer",
      useNextNotificationsApi: true,
      icon: APP_ICON,
      adaptiveIcon: {
        foregroundImage: APP_ADAPTIVE_FOREGROUND,
        backgroundColor: APP_ICON_BG,
      },
      ...(hasGoogleServices ? { googleServicesFile: "./google-services.json" } : {}),
      permissions: [
        ...new Set([
          ...((appJson.expo.android?.permissions || []) as string[]),
          "POST_NOTIFICATIONS",
          "VIBRATE",
          "RECEIVE_BOOT_COMPLETED",
        ]),
      ],
      intentFilters: [
        {
          action: "VIEW",
          autoVerify: true,
          data: [
            { scheme: "https", host: "gatimitra.com", pathPrefix: "/address/share" },
            { scheme: "https", host: "gatimitra.com", pathPrefix: "/addr/" },
            { scheme: "https", host: "gatimitra.com", pathPrefix: "/restaurant" },
            { scheme: "https", host: "gatimitra.com", pathPrefix: "/ref" },
            { scheme: "https", host: "gatimitra.com", pathPrefix: "/invite" },
          ],
          category: ["BROWSABLE", "DEFAULT"],
        },
        // Appear in Android "Open with" for places / coordinates (Mapbox handles in-app).
        // Keep SEPARATE from autoVerify App Links — mixing geo + https breaks domain verify.
        {
          action: "VIEW",
          category: ["BROWSABLE", "DEFAULT"],
          data: [
            { scheme: "geo" },
            { scheme: "google.navigation" },
            { scheme: "https", host: "maps.google.com" },
            { scheme: "http", host: "maps.google.com" },
            { scheme: "https", host: "www.google.com", pathPrefix: "/maps" },
            { scheme: "http", host: "www.google.com", pathPrefix: "/maps" },
            { scheme: "https", host: "maps.app.goo.gl" },
            { scheme: "https", host: "goo.gl", pathPrefix: "/maps" },
          ],
        },
      ],
    },
    plugins: [
      ...(appJson.expo.plugins || []),
      [
        "expo-splash-screen",
        {
          image: LAUNCHER_SPLASH_IMAGE,
          imageWidth: 280,
          resizeMode: "contain",
          backgroundColor: LAUNCHER_SPLASH_BG,
        },
      ],
      "@config-plugins/react-native-blob-util",
      // Resolve via file path — Expo's plugin resolver cannot load
      // `@rnmapbox/maps` by package name (exports map hides app.plugin).
      ...(fs.existsSync(path.resolve(__dirname, "node_modules/@rnmapbox/maps/app.plugin.js"))
        ? [path.resolve(__dirname, "node_modules/@rnmapbox/maps/app.plugin.js")]
        : []),
      [
        "expo-notifications",
        {
          // White stacked "GatiMitra" wordmark — status-bar small icon (fills slot like Zomato).
          icon: "./assets/notification-icon.png",
          color: "#14b8a6",
          defaultChannel: "customer_default",
          sounds: ["./assets/sounds/cx_notification.mp3"],
          enableBackgroundRemoteNotifications: true,
        },
      ],
      [
        "../../packages/expo-push-kit/plugin/withAndroidPushChannels.js",
        {
          channels: [
            { id: "customer_default", name: "Orders & updates", importance: 4 },
            { id: "customer_ride_cx", name: "Ride updates", importance: 4 },
            { id: "customer_live_order", name: "Live trip progress", importance: 3 },
            { id: "customer_cx", name: "Orders & updates", importance: 4 },
            {
              id: "customer_marketing",
              name: "Offers & campaigns",
              importance: 4,
            },
            { id: "default", name: "Orders & updates", importance: 4 },
          ],
        },
      ],
      "../../packages/expo-push-kit/plugin/withCustomerMarketingNotifications.js",
      [
        "expo-navigation-bar",
        {
          // Follow light system theme — not brand mint splash color.
          backgroundColor: "#FFFFFF",
          barStyle: "dark",
          visibility: "visible",
          position: "relative",
        },
      ],
      "expo-video",
      // LAST: full-bleed brand windowBackground + immediate A12 splash release.
      // Must run after other style plugins so AppTheme.windowBackground is not overwritten.
      "./plugins/withBrandedNativeSplash.js",
      // Crash-safe Razorpay native bridge (GmRazorpayCheckout), crash/exit-reason
      // recorder and splash-bitmap release. See plugins/withGmNativeCore.js.
      "./plugins/withGmNativeCore.js",
      // Razorpay Native SDK (Standard Checkout — UPI, cards, wallets, netbanking).
      // react-native-razorpay stays autolinked (CheckoutActivity + manifest); JS
      // talks to GmRazorpayCheckout first and only falls back to its
      // RNRazorpayCheckout module on older binaries. Expo SDK 54 already ships with
      // Kotlin 1.9+ and Android minSdk 24 by default, both of which satisfy the
      // Razorpay SDK's build requirements. No expo-build-properties override
      // needed. Earlier attempt with `kotlinVersion: "1.9.25"` here caused the
      // Android Gradle build to fail at android/build.gradle:11 with
      //   "Could not get unknown property 'kotlinVersion' for
      //    DefaultDependencyHandler"
      // because that property name isn't plumbed through in SDK 54's plugin.
    ],
    extra: {
      ...(appJson.expo.extra || {}),
      EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL || null,
      EXPO_PUBLIC_SUPABASE_ANON_KEY: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || null,
      EXPO_PUBLIC_PHONE_OTP_USE_BACKEND: process.env.EXPO_PUBLIC_PHONE_OTP_USE_BACKEND || null,
      mapboxAccessToken:
        process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN ||
        process.env.EXPO_PUBLIC_MAPBOX_PUBLIC_TOKEN ||
        process.env.MAPBOX_PUBLIC_TOKEN ||
        process.env.NEXT_PUBLIC_MAPBOX_TOKEN ||
        "",
      EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN:
        process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN ||
        process.env.EXPO_PUBLIC_MAPBOX_PUBLIC_TOKEN ||
        "",
      // Opt-in only: hold Home content skeletons after splash (ms). Unset/"0" = never force.
      EXPO_PUBLIC_FORCE_HOME_SKELETON_MS:
        process.env.EXPO_PUBLIC_FORCE_HOME_SKELETON_MS ?? null,
      eas: {
        ...(appJson.expo.extra?.eas && typeof appJson.expo.extra.eas === "object"
          ? appJson.expo.extra.eas
          : {}),
        // EAS project: https://expo.dev/accounts/raghubhunia/projects/gatimitra-customer
        // Hardcoded fallback so getExpoPushTokenAsync always has a projectId.
        projectId:
          process.env.EAS_PROJECT_ID ||
          process.env.EXPO_PUBLIC_EAS_PROJECT_ID ||
          appJson.expo.extra?.eas?.projectId ||
          CUSTOMER_EAS_PROJECT_ID,
      },
    },
    // Required for development builds — links the runtime to your EAS project.
    owner: "raghubhunia",
  },
};
