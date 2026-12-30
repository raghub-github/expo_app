/**
 * Merchant app config. Backend URL from .env (same backend as monorepo).
 * Android FCM: google-services.json (package com.gatimitra.partner) must match Firebase console.
 */
const fs = require("fs");
const path = require("path");
const appJson = require("./app.json");

// Only reference google-services.json when it actually exists on disk. In Expo Go / local
// dev the FCM file is absent (and unused), and pointing Expo at a missing path makes it log
// "Could not parse Expo config: android.googleServicesFile" on every bundle. Production /
// EAS Android builds provide the real file, so FCM stays wired there.
const googleServicesFile = path.resolve(__dirname, "google-services.json");
const hasGoogleServices = fs.existsSync(googleServicesFile);
/** Match MerchantBootstrapScreen so the native-to-React handoff has no flash. */
const MERCHANT_SPLASH_BG = "#0D9B8A";

module.exports = ({ config }) => ({
  ...appJson,
  ...config,
  expo: {
    ...appJson.expo,
    ...config?.expo,
    scheme: config?.expo?.scheme || appJson.expo.scheme || "gatimitra-merchant",
    // Partner launcher: assets/mxappicon.png is the single canonical icon.
    icon: "./assets/mxappicon.png",
    // Solid brand-color drawable only — branding lives in MerchantBootstrapScreen (Lora).
    // Never use mxappicon here: Android 12+ shows the splash image as the center icon,
    // and the launcher icon contains "GatiMitra / Partner Control" wordmark text.
    splash: {
      image: "./assets/images/splash-solid.png",
      resizeMode: "contain",
      backgroundColor: MERCHANT_SPLASH_BG,
    },
    // Light app chrome — dark status icons so time/battery stay readable on every screen.
    androidStatusBar: {
      ...(appJson.expo.androidStatusBar || {}),
      hidden: false,
      translucent: false,
      backgroundColor: "#F8FAFC",
      barStyle: "dark-content",
    },
    ios: {
      ...appJson.expo.ios,
      ...config?.expo?.ios,
      icon: "./assets/mxappicon.png",
      infoPlist: {
        ...(appJson.expo.ios?.infoPlist || {}),
        ...(config?.expo?.ios?.infoPlist || {}),
        LSApplicationQueriesSchemes: [
          ...new Set([
            ...(appJson.expo.ios?.infoPlist?.LSApplicationQueriesSchemes || []),
            ...(config?.expo?.ios?.infoPlist?.LSApplicationQueriesSchemes || []),
            "upi",
            "phonepe",
            "tez",
            "paytm",
            "paytmmp",
            "gpay",
          ]),
        ],
      },
    },
    android: {
      ...appJson.expo.android,
      ...config?.expo?.android,
      package: "com.gatimitra.partner",
      icon: "./assets/mxappicon.png",
      adaptiveIcon: {
        foregroundImage: "./assets/mxappicon.png",
        backgroundColor: "#0B241C",
      },
      // Explicit Android splash so the system never falls back to the text-filled adaptive icon.
      splash: {
        image: "./assets/images/splash-solid.png",
        resizeMode: "contain",
        backgroundColor: MERCHANT_SPLASH_BG,
      },
      ...(hasGoogleServices ? { googleServicesFile: "./google-services.json" } : {}),
      softwareKeyboardLayoutMode: "resize",
      intentFilters: [
        ...(appJson.expo.android?.intentFilters || []),
        {
          action: "VIEW",
          autoVerify: true,
          data: [
            { scheme: "https", host: "partner.gatimitra.com", pathPrefix: "/merchant-ref" },
            { scheme: "https", host: "gatimitra.com", pathPrefix: "/merchant-ref" },
            { scheme: "gatimitra-merchant", host: "referral" },
          ],
          category: ["BROWSABLE", "DEFAULT"],
        },
      ],
    },
    plugins: [
      ...(appJson.expo.plugins || []),
      "expo-dev-client",
      [
        "expo-splash-screen",
        {
          backgroundColor: MERCHANT_SPLASH_BG,
          image: "./assets/images/splash-solid.png",
          imageWidth: 200,
          resizeMode: "contain",
        },
      ],
      [
        "expo-build-properties",
        {
          android: {
            // Google Play DEX optimization: R8 minify/obfuscation (target ≥25% obfuscation).
            enableProguardInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
            extraProguardRules: [
              // React Native / Hermes / Expo
              "-keep class com.facebook.react.** { *; }",
              "-keep class com.facebook.hermes.** { *; }",
              "-keep class com.facebook.jni.** { *; }",
              "-keep class expo.modules.** { *; }",
              "-keep class com.swmansion.** { *; }",
              // Gatimitra native order-alert stack (reflection / FCM entry)
              "-keep class com.gatimitra.partner.OrderAlert** { *; }",
              "-keepclassmembers class com.gatimitra.partner.OrderAlert** { *; }",
              // KOT printer transports (React Native bridge looks the module up by name)
              "-keep class com.gatimitra.partner.gmprinter.** { *; }",
              // Razorpay checkout
              "-keep class com.razorpay.** { *; }",
              "-dontwarn com.razorpay.**",
              // Mapbox
              "-keep class com.mapbox.** { *; }",
              "-dontwarn com.mapbox.**",
              // Expo notifications / FCM
              "-keep class com.google.firebase.** { *; }",
              "-dontwarn com.google.firebase.**",
            ].join("\n"),
          },
        },
      ],
      // SDK 54 template reads enableMinifyInReleaseBuilds (shrink requires it).
      "./plugins/withAndroidMinifyRelease",
      "./plugins/withMerchantOrderWake",
      "./plugins/withAndroidUpiQueries",
      // KOT printers: Bluetooth Classic / BLE / USB / network transports (Android only).
      "./plugins/withGmPrinter",
      [
        "./plugins/withOfflineConnectivityMonitor",
        {
          title: "🚫 Oops, no network available!",
          body: "Please check your internet connection and try again",
          channelId: "merchant_connectivity",
          channelName: "Connectivity",
          notificationId: 91002,
        },
      ],
      [
        "./plugins/withBootReconnectNotification",
        {
          title: "Reconnect to receive orders",
          body: "Your device was restarted. Open the app to resume order notifications.",
          channelId: "merchant_store_status_v2",
          channelName: "Store status",
          notificationId: 91001,
        },
      ],
      [
        "expo-notifications",
        {
          // White "GM" monogram — status bar / shade small icon (Zomato-Z style).
          icon: "./assets/notification-icon.png",
          color: "#3EB489",
          // Bundled into android/app/src/main/res/raw/notification — required for
          // killed-app new-order channel sound (JS payload sound alone is not enough).
          sounds: ["./assets/sounds/notification.wav"],
          defaultChannel: "merchant_default",
          enableBackgroundRemoteNotifications: true,
        },
      ],
      [
        "../../packages/expo-push-kit/plugin/withAndroidPushChannels.js",
        {
          channels: [
            // Versioned id: Android channel sound is immutable after first create.
            {
              id: "merchant_new_orders_alert_v2",
              name: "New order alerts",
              importance: 5,
              sound: "notification",
            },
            // Legacy channel — keep registered so older FCM payloads still resolve.
            {
              id: "merchant_new_orders_alert",
              name: "New order alerts (legacy)",
              importance: 5,
              sound: "notification",
            },
            { id: "merchant_new_orders", name: "New orders", importance: 5 },
            { id: "merchant_complaints", name: "Complaints", importance: 5 },
            { id: "merchant_order_lifecycle", name: "Order updates", importance: 5 },
            { id: "merchant_default", name: "Store & Orders", importance: 4 },
            { id: "merchant_online", name: "Store online status", importance: 3 },
            {
              id: "merchant_store_status_v2",
              name: "Store status",
              importance: 4,
            },
            // Legacy quiet channel — keep registered so old FCM payloads still resolve.
            { id: "merchant_store_status", name: "Store status (legacy)", importance: 3 },
            {
              id: "order_alert_fgs_ongoing_v1",
              name: "Ongoing order alert",
              importance: 4,
              silent: true,
            },
            { id: "default", name: "Store & Orders", importance: 4 },
          ],
        },
      ],
      // After expo-notifications so we can subclass/replace ExpoFirebaseMessagingService.
      "./plugins/withCriticalOrderAlertFgs",
      // Resolve via file path — Expo's plugin resolver cannot load
      // `@rnmapbox/maps` by package name (exports map hides app.plugin).
      ...(fs.existsSync(path.resolve(__dirname, "node_modules/@rnmapbox/maps/app.plugin.js"))
        ? [path.resolve(__dirname, "node_modules/@rnmapbox/maps/app.plugin.js")]
        : []),
      // react-native-razorpay autolinks into the native binary.
      // Native checkout requires a Dev Client / EAS build — Expo Go has no Razorpay native module
      // and there is intentionally no WebView/browser fallback.
    ],
    extra: {
      ...(appJson.expo.extra || {}),
      ...(config?.expo?.extra || {}),
      API_BASE_URL: process.env.EXPO_PUBLIC_API_BASE_URL || "http://localhost:3000",
      EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL || null,
      EXPO_PUBLIC_SUPABASE_ANON_KEY: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || null,
      EXPO_PUBLIC_PHONE_OTP_USE_BACKEND: process.env.EXPO_PUBLIC_PHONE_OTP_USE_BACKEND || null,
      GOOGLE_WEB_CLIENT_ID: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || null,
      EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN:
        process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN ||
        process.env.EXPO_PUBLIC_MAPBOX_PUBLIC_TOKEN ||
        process.env.MAPBOX_PUBLIC_TOKEN ||
        null,
      MAPBOX_PUBLIC_TOKEN:
        process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN ||
        process.env.EXPO_PUBLIC_MAPBOX_PUBLIC_TOKEN ||
        process.env.MAPBOX_PUBLIC_TOKEN ||
        null,
      eas: {
        ...(appJson.expo.extra?.eas && typeof appJson.expo.extra.eas === "object" ? appJson.expo.extra.eas : {}),
        ...(config?.expo?.extra?.eas && typeof config.expo.extra.eas === "object" ? config.expo.extra.eas : {}),
        projectId:
          process.env.EAS_PROJECT_ID ||
          process.env.EXPO_PUBLIC_EAS_PROJECT_ID ||
          config?.expo?.extra?.eas?.projectId ||
          appJson.expo.extra?.eas?.projectId ||
          undefined,
      },
    },
    owner: "raghubhunia",
  },
});
