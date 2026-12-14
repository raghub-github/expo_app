/**
 * Google Play In-App Updates — official Play Core UI (flexible bottom sheet).
 *
 * Rules (see lib/playUpdatePolicy.ts):
 *  - Never restart the app on its own. A downloaded flexible update is installed
 *    only after the customer taps "Restart" — the old code called installUpdate()
 *    the moment the download finished, which restarted the app mid-use
 *    ("the app closed by itself"), often during checkout.
 *  - Never ask on checkout / payment / ride-parcel booking screens.
 *  - Never throw the customer out to the Play Store listing.
 *  - Check at launch, and on foreground only after a real break (30 min) — not
 *    after a quick round trip to a UPI app.
 * Requires a Play-distributed build (not Expo Go / sideload).
 */

import { useEffect, useRef, useState } from "react";
import { Alert, AppState, InteractionManager, Platform, type AppStateStatus } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Application from "expo-application";
import { useSegments } from "expo-router";

import {
  PLAY_UPDATE_DOWNLOADED_KEY,
  canOfferRestart,
  downloadedVersionToRemember,
  isRememberedDownloadPending,
  isUpdateSensitiveRoute,
  shouldRecheckOnForeground,
} from "@/lib/playUpdatePolicy";

const isExpoGo = Constants.appOwnership === "expo";

export function PlayInAppUpdateBootstrap() {
  if (Platform.OS !== "android" || isExpoGo) return null;
  return <PlayInAppUpdateBootstrapInner />;
}

function resolveAndroidVersionCode(): string {
  const fromNative = Application.nativeBuildVersion;
  if (fromNative && /^\d+$/.test(String(fromNative))) return String(fromNative);
  const fromConfig = Constants.expoConfig?.android?.versionCode;
  if (typeof fromConfig === "number" && Number.isFinite(fromConfig)) return String(fromConfig);
  if (typeof fromConfig === "string" && /^\d+$/.test(fromConfig)) return fromConfig;
  return "0";
}

function compareAndroidVersionCodes(storeVersion: string, curVersion: string): -1 | 0 | 1 {
  const store = Number.parseInt(storeVersion, 10);
  const cur = Number.parseInt(curVersion, 10);
  if (!Number.isFinite(store) || !Number.isFinite(cur)) return 0;
  if (store === cur) return 0;
  return store > cur ? 1 : -1;
}

function waitForInteractions(): Promise<void> {
  return new Promise((resolve) => {
    InteractionManager.runAfterInteractions(() => resolve());
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Only one update host in the tree (avoids duplicate Play prompts on remount). */
let playUpdateHostToken: symbol | null = null;

type UpdateClient = InstanceType<typeof import("sp-react-native-in-app-updates").default>;

function PlayInAppUpdateBootstrapInner() {
  const segments = useSegments() as string[];
  const sensitiveRoute = isUpdateSensitiveRoute(segments);
  const sensitiveRef = useRef(sensitiveRoute);
  sensitiveRef.current = sensitiveRoute;

  const [isLeader, setIsLeader] = useState(false);
  const [restartReady, setRestartReady] = useState(false);
  const [clientReady, setClientReady] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState === "active");
  const askedRestartRef = useRef(false);
  /** True when the pending restart is a download remembered from an earlier session. */
  const restartFromEarlierSessionRef = useRef(false);
  const dismissedRef = useRef(false);
  const inFlightRef = useRef(false);
  const flowActiveRef = useRef(false);
  const targetVersionRef = useRef(0);
  const backgroundedAtRef = useRef<number | null>(null);
  const clientRef = useRef<UpdateClient | null>(null);
  const downloadedStatusRef = useRef(0);
  const canceledStatusRef = useRef(0);
  const failedStatusRef = useRef(0);
  const availableStatusRef = useRef(0);
  const hostTokenRef = useRef(Symbol("play-update-host"));

  useEffect(() => {
    if (playUpdateHostToken) return;
    playUpdateHostToken = hostTokenRef.current;
    setIsLeader(true);
    return () => {
      if (playUpdateHostToken === hostTokenRef.current) playUpdateHostToken = null;
    };
  }, []);

  useEffect(() => {
    if (!isLeader) return;
    let cancelled = false;
    let statusListener: ((event: { status: number }) => void) | null = null;
    let intentListener: ((result: number) => void) | null = null;
    let flexibleKind = 0;
    let immediateKind = 1;
    const currentVersionCode = Number.parseInt(resolveAndroidVersionCode(), 10);

    const rememberDownloaded = () => {
      const v = downloadedVersionToRemember(targetVersionRef.current, currentVersionCode);
      void AsyncStorage.setItem(PLAY_UPDATE_DOWNLOADED_KEY, String(v)).catch(() => undefined);
    };

    const startOfficialUpdate = async (
      client: UpdateClient,
      extras: { isFlexibleUpdateAllowed?: boolean; isImmediateUpdateAllowed?: boolean } | null
    ) => {
      // Official Play bottom sheet = FLEXIBLE. IMMEDIATE is full-screen blocking.
      const attempts: number[] = [];
      if (extras?.isFlexibleUpdateAllowed !== false) attempts.push(flexibleKind);
      if (extras?.isImmediateUpdateAllowed === true) attempts.push(immediateKind);
      if (attempts.length === 0) return;

      // Activity must be resumed — wait a beat after interactions.
      await waitForInteractions();
      await delay(400);
      if (cancelled || AppState.currentState !== "active" || sensitiveRef.current) return;

      for (const updateType of attempts) {
        if (cancelled || AppState.currentState !== "active" || sensitiveRef.current) return;
        try {
          flowActiveRef.current = true;
          await client.startUpdate({ updateType });
          return;
        } catch (err) {
          flowActiveRef.current = false;
          if (__DEV__) console.warn("[PlayInAppUpdate] startUpdate failed, trying next:", err);
          await delay(1200);
        }
      }
      // Could not start the in-app flow: do nothing. Play's own auto-update
      // still updates the app — never send the customer to the Play Store.
    };

    const promptIfNeeded = async () => {
      if (cancelled || dismissedRef.current || !clientRef.current) return;
      if (inFlightRef.current || flowActiveRef.current) return;
      if (AppState.currentState !== "active" || sensitiveRef.current) return;

      inFlightRef.current = true;
      try {
        const curVersionCode = resolveAndroidVersionCode();
        const result = await clientRef.current.checkNeedsUpdate({
          curVersion: curVersionCode,
          customVersionComparator: compareAndroidVersionCodes,
        });

        const other = result.other && typeof result.other === "object" ? result.other : null;
        const updateAvailability =
          other && "updateAvailability" in other
            ? (other as { updateAvailability?: number }).updateAvailability
            : undefined;
        const versionCode =
          other && "versionCode" in other ? Number((other as { versionCode?: number }).versionCode) : 0;

        // Only a genuinely startable update (not one already downloading).
        if (updateAvailability !== availableStatusRef.current) return;
        if (!result.shouldUpdate && !(versionCode > currentVersionCode)) return;
        if (Number.isFinite(versionCode) && versionCode > 0) targetVersionRef.current = versionCode;

        await startOfficialUpdate(
          clientRef.current,
          other as { isFlexibleUpdateAllowed?: boolean; isImmediateUpdateAllowed?: boolean } | null
        );
      } catch (err) {
        if (__DEV__) console.warn("[PlayInAppUpdate] check unavailable:", err);
      } finally {
        inFlightRef.current = false;
      }
    };

    const boot = async () => {
      try {
        // A flexible update downloaded in an earlier session still needs a restart.
        try {
          const remembered = await AsyncStorage.getItem(PLAY_UPDATE_DOWNLOADED_KEY);
          if (isRememberedDownloadPending(remembered, currentVersionCode)) {
            if (!cancelled) {
              restartFromEarlierSessionRef.current = true;
              setRestartReady(true);
            }
          } else if (remembered) {
            await AsyncStorage.removeItem(PLAY_UPDATE_DOWNLOADED_KEY);
          }
        } catch {
          // storage unavailable — skip
        }

        const mod = await import("sp-react-native-in-app-updates");
        if (cancelled) return;

        const { IAUInstallStatus, IAUAvailabilityStatus, IAUUpdateKind } = mod;
        availableStatusRef.current = IAUAvailabilityStatus.AVAILABLE;
        downloadedStatusRef.current = IAUInstallStatus.DOWNLOADED;
        canceledStatusRef.current = IAUInstallStatus.CANCELED;
        failedStatusRef.current = IAUInstallStatus.FAILED;
        flexibleKind = IAUUpdateKind.FLEXIBLE;
        immediateKind = IAUUpdateKind.IMMEDIATE;

        const client = new mod.default(false);
        clientRef.current = client;
        setClientReady(true);

        statusListener = (event) => {
          if (event.status === downloadedStatusRef.current) {
            // Do NOT install now: that restarts the app wherever the customer is.
            flowActiveRef.current = false;
            rememberDownloaded();
            restartFromEarlierSessionRef.current = false;
            askedRestartRef.current = false;
            setRestartReady(true);
            return;
          }
          if (event.status === canceledStatusRef.current || event.status === failedStatusRef.current) {
            flowActiveRef.current = false;
          }
        };
        client.addStatusUpdateListener(statusListener);

        intentListener = (result) => {
          if (result === canceledStatusRef.current) {
            dismissedRef.current = true;
            flowActiveRef.current = false;
          }
        };
        client.addIntentSelectionListener(intentListener);

        // Let the first frame / splash settle so Play can attach to the Activity.
        await waitForInteractions();
        await delay(800);
        if (!cancelled) await promptIfNeeded();
      } catch (err) {
        if (__DEV__) console.warn("[PlayInAppUpdate] unavailable:", err);
      }
    };

    void boot();

    const onAppState = (next: AppStateStatus) => {
      setAppActive(next === "active");
      if (next === "background") {
        backgroundedAtRef.current = Date.now();
        return;
      }
      if (next !== "active") return;
      const away = backgroundedAtRef.current;
      backgroundedAtRef.current = null;
      if (!shouldRecheckOnForeground(away, Date.now())) return;
      void promptIfNeeded().catch(() => undefined);
    };
    const sub = AppState.addEventListener("change", onAppState);

    return () => {
      cancelled = true;
      sub.remove();
      const client = clientRef.current;
      if (client && statusListener) {
        try {
          client.removeStatusUpdateListener(statusListener);
        } catch {
          /* torn down */
        }
      }
      if (client && intentListener) {
        try {
          client.removeIntentSelectionListener(intentListener);
        } catch {
          /* torn down */
        }
      }
    };
  }, [isLeader]);

  // Ask before restarting — and only on a safe screen.
  useEffect(() => {
    if (
      !clientReady ||
      !canOfferRestart({
        restartReady,
        alreadyAskedThisSession: askedRestartRef.current,
        appActive,
        sensitiveRoute,
      })
    ) {
      return;
    }
    const t = setTimeout(() => {
      if (askedRestartRef.current || sensitiveRef.current || AppState.currentState !== "active") return;
      const client = clientRef.current;
      if (!client) return;
      askedRestartRef.current = true;
      // A download remembered from an earlier session is offered once: if Play
      // has since dropped it, we must not nag on every launch.
      if (restartFromEarlierSessionRef.current) {
        void AsyncStorage.removeItem(PLAY_UPDATE_DOWNLOADED_KEY).catch(() => undefined);
      }
      Alert.alert(
        "Update ready",
        "A new version of GatiMitra has been downloaded. Restart the app to finish updating.",
        [
          { text: "Later", style: "cancel" },
          {
            text: "Restart",
            onPress: () => {
              try {
                client.installUpdate();
              } catch {
                /* Play may already be restarting */
              }
            },
          },
        ],
        { cancelable: true }
      );
    }, 1500);
    return () => clearTimeout(t);
  }, [restartReady, clientReady, appActive, sensitiveRoute]);

  return null;
}
