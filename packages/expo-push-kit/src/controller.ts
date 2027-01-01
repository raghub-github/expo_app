import { AppState, Platform, InteractionManager, type AppStateStatus, type NativeEventSubscription } from "react-native";
import {
  isExpoGoRuntime,
  loadNotificationsModule,
  openNotificationSettings,
  readNotificationPermission,
  requestNotificationPermission,
} from "./permission";
import {
  ensureAndroidChannels,
  getFreshExpoPushToken,
  getFreshNativePushToken,
  setNotificationHandlerDefaults,
} from "./token";
import { registerExpoPushTokenOnBackend, unregisterPushTokenOnBackend } from "./register";
import { previousTokenToRetire } from "./tokenRotation";
import { markClickedRemote } from "./inbox";
import type {
  PushControllerOptions,
  PushControllerSnapshot,
  PushNotificationOpenPayload,
  UnregisterPushOptions,
} from "./types";

const DEFAULT_SNAPSHOT: PushControllerSnapshot = {
  osStatus: "undetermined",
  canAskAgain: true,
  expoGoUnsupported: false,
  loading: false,
  syncStatus: "idle",
  error: null,
  expoPushToken: null,
  nativePushToken: null,
  nativeTokenType: null,
  lastBackendSyncAt: null,
  lastBackendSyncOk: null,
};

function deviceType(): "ios" | "android" | "web" | "unknown" {
  if (Platform.OS === "ios") return "ios";
  if (Platform.OS === "android") return "android";
  if (Platform.OS === "web") return "web";
  return "unknown";
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

let lastOpenSig = "";
let lastOpenAt = 0;

function campaignOpenSig(payload: PushNotificationOpenPayload): string {
  const d = payload.data ?? {};
  const campaignId = typeof d.campaign_id === "string" ? d.campaign_id : "";
  const messageId =
    (typeof d.message_id === "string" && d.message_id) ||
    (typeof d.notification_id === "string" && d.notification_id) ||
    "";
  if (campaignId || messageId) return `${campaignId}:${messageId}`;
  return `${payload.title ?? ""}|${JSON.stringify(d)}`;
}

function emitNotificationOpen(
  options: PushControllerOptions,
  payload: PushNotificationOpenPayload,
): void {
  const sig = campaignOpenSig(payload);
  const now = Date.now();
  if (sig === lastOpenSig && now - lastOpenAt < 2500) return;
  lastOpenSig = sig;
  lastOpenAt = now;
  const run = () => options.onNotificationOpen?.(payload);
  InteractionManager.runAfterInteractions(() => {
    setTimeout(run, 350);
  });
}

function notificationIdFromData(data: Record<string, unknown>): string | null {
  const raw = data.notification_id ?? data.notificationId;
  return typeof raw === "string" && /^[0-9a-f-]{36}$/i.test(raw) ? raw : null;
}

async function reportClickIfPresent(
  apiBaseUrl: string,
  getAuth: PushControllerOptions["getAuth"],
  data: Record<string, unknown>,
  source: "open" | "cta" = "open",
): Promise<void> {
  const nid = notificationIdFromData(data);
  if (!nid) return;
  const auth = getAuth();
  if (!auth?.accessToken) return;
  try {
    await markClickedRemote(
      {
        baseUrl: apiBaseUrl,
        getAuthHeader: async () => `Bearer ${auth.accessToken}`,
      },
      nid,
      { source },
    );
  } catch {
    // Analytics best-effort — never block navigation.
  }
}

function syncKey(parts: {
  expo: string | null;
  native: string | null;
  role: string;
  storeId?: number | null;
  userPrefix: string;
}): string {
  return [
    parts.userPrefix,
    parts.role,
    parts.storeId ?? "",
    parts.expo ?? "",
    parts.native ?? "",
  ].join("|");
}

export type PushPermissionController = {
  getSnapshot: () => PushControllerSnapshot;
  subscribe: (fn: (s: PushControllerSnapshot) => void) => () => void;
  /** Refresh OS permission + optionally sync tokens if granted. */
  refresh: (opts?: { syncIfGranted?: boolean }) => Promise<PushControllerSnapshot>;
  /**
   * Shared Allow behavior:
   * 1) read OS permission
   * 2) request if askable
   * 3) open settings if denied/blocked
   * 4) on grant → channels + dual-token register
   */
  requestOrOpenSettings: () => Promise<{
    granted: boolean;
    openedSettings: boolean;
    snapshot: PushControllerSnapshot;
  }>;
  openSettings: () => Promise<void>;
  /** Force token obtain + backend register when permission already granted. */
  syncTokens: (opts?: { force?: boolean }) => Promise<PushControllerSnapshot>;
  /** Start AppState / token-refresh / cold-start listeners. */
  startLifecycle: () => void;
  stopLifecycle: () => void;
  /** Logout: unregister current tokens from backend. */
  unregisterCurrent: (opts?: UnregisterPushOptions) => Promise<void>;
};

export function createPushPermissionController(
  options: PushControllerOptions
): PushPermissionController {
  let snapshot: PushControllerSnapshot = {
    ...DEFAULT_SNAPSHOT,
    expoGoUnsupported: isExpoGoRuntime(),
  };
  const listeners = new Set<(s: PushControllerSnapshot) => void>();
  let lastSyncedKey: string | null = null;
  let syncInFlight: Promise<PushControllerSnapshot> | null = null;
  let appStateSub: NativeEventSubscription | null = null;
  let tokenSub: { remove: () => void } | null = null;
  let responseSub: { remove: () => void } | null = null;
  let receivedSub: { remove: () => void } | null = null;
  let lifecycleStarted = false;
  let drainedColdStart = false;
  let memoryExpo: string | null = null;
  let memoryNative: string | null = null;

  const loadRememberedTokens = async () => {
    if (memoryExpo || memoryNative) return;
    try {
      const stored = await options.readDeviceTokens?.();
      if (stored?.expo) memoryExpo = stored.expo;
      if (stored?.native) memoryNative = stored.native;
    } catch {
      /* storage is optional */
    }
  };

  const rememberTokens = async (expo: string | null, native: string | null) => {
    if (expo) memoryExpo = expo;
    if (native) memoryNative = native;
    try {
      await options.writeDeviceTokens?.({ expo: memoryExpo, native: memoryNative });
    } catch {
      /* storage is optional */
    }
  };

  const clearRememberedTokens = async () => {
    memoryExpo = null;
    memoryNative = null;
    try {
      await options.writeDeviceTokens?.({ expo: null, native: null });
    } catch {
      /* storage is optional */
    }
  };

  const log = (message: string, extra?: Record<string, unknown>) => {
    if (options.log) options.log(message, extra);
    else if (extra) console.log(`[push] ${message}`, extra);
    else console.log(`[push] ${message}`);
  };

  const emit = (patch: Partial<PushControllerSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const fn of listeners) fn(snapshot);
  };

  const refreshPermissionOnly = async (): Promise<PushControllerSnapshot> => {
    emit({ loading: true, error: null });
    const perm = await readNotificationPermission();
    if (
      snapshot.osStatus === perm.osStatus &&
      snapshot.canAskAgain === perm.canAskAgain
    ) {
      emit({ loading: false });
      return snapshot;
    }
    log(`Notification permission: ${perm.osStatus}`, {
      canAskAgain: perm.canAskAgain,
      expoGo: isExpoGoRuntime(),
    });
    emit({
      loading: false,
      osStatus: perm.osStatus,
      canAskAgain: perm.canAskAgain,
      expoGoUnsupported: isExpoGoRuntime(),
    });
    return snapshot;
  };

  const syncTokens = async (opts?: { force?: boolean }): Promise<PushControllerSnapshot> => {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      const auth = options.getAuth();
      if (!auth?.accessToken) {
        emit({ syncStatus: "idle", error: null });
        return snapshot;
      }
      if (snapshot.osStatus !== "granted") {
        // Use the returned snapshot, not the closure `snapshot`: refreshPermissionOnly
        // reassigns it internally, but TS keeps the `!== "granted"` narrowing above
        // across the await and would flag the re-check as impossible (TS2367).
        const refreshed = await refreshPermissionOnly();
        if (refreshed.osStatus !== "granted") {
          emit({ syncStatus: "idle" });
          return snapshot;
        }
      }

      if (isExpoGoRuntime()) {
        emit({
          expoGoUnsupported: true,
          syncStatus: "idle",
          error: null,
          lastBackendSyncOk: true,
        });
        return snapshot;
      }

      emit({ syncStatus: "syncing", error: null });

      if (options.androidChannels?.length) {
        await ensureAndroidChannels(options.androidChannels);
      }

      await loadRememberedTokens();
      const expoToken = await getFreshExpoPushToken({ requestIfNeeded: false });
      // FCM token can lag right after permission grant — retry a few times before giving up.
      let native = await getFreshNativePushToken();
      if (!native?.token && !isExpoGoRuntime()) {
        for (const waitMs of [800, 1600, 3200]) {
          await sleep(waitMs);
          native = await getFreshNativePushToken();
          if (native?.token) break;
        }
      }

      if (!expoToken && !native?.token) {
        emit({
          syncStatus: "error",
          error: "expo_token_unavailable",
          expoPushToken: null,
          nativePushToken: null,
          lastBackendSyncOk: false,
        });
        return snapshot;
      }

      emit({
        expoPushToken: expoToken,
        nativePushToken: native?.token ?? null,
        nativeTokenType: native?.type ?? null,
      });

      if (!native?.token && !isExpoGoRuntime()) {
        log("native FCM token missing — OS tray pushes may fail if Expo FCM credentials are unset", {
          role: auth.role,
          hasExpo: !!expoToken,
        });
      }

      const userPrefix = auth.accessToken.slice(0, 12);
      const key = syncKey({
        expo: expoToken,
        native: native?.token ?? null,
        role: auth.role,
        storeId: auth.storeId,
        userPrefix,
      });
      // Re-register when native was previously missing so backend can prefer FCM.
      const previouslyMissingNative =
        snapshot.lastBackendSyncOk &&
        !snapshot.nativePushToken &&
        !!native?.token;
      if (
        !opts?.force &&
        key === lastSyncedKey &&
        snapshot.lastBackendSyncOk &&
        !previouslyMissingNative
      ) {
        emit({ syncStatus: "ok" });
        return snapshot;
      }

      let metadata = {};
      try {
        metadata = (await options.collectDeviceMetadata?.()) ?? {};
      } catch {
        // non-fatal
      }

      const attempts = [0, 1500, 5000];
      let lastError: string | undefined;
      let lastStatus = 0;
      for (let i = 0; i < attempts.length; i++) {
        if (attempts[i]) await sleep(attempts[i]);
        const res = await registerExpoPushTokenOnBackend(options.apiBaseUrl, auth.accessToken, {
          expo_push_token: expoToken,
          device_type: deviceType(),
          native_push_token: native?.token ?? null,
          native_token_type: native?.type ?? null,
          store_id: auth.storeId == null ? null : Number(auth.storeId),
          ...metadata,
          previous_expo_push_token: previousTokenToRetire(memoryExpo, expoToken),
          previous_native_push_token: previousTokenToRetire(memoryNative, native?.token ?? null),
        });
          if (res.ok) {
          lastSyncedKey = key;
          await rememberTokens(expoToken, native?.token ?? null);
          if (auth.role === "merchant" && expoToken && options.registerStoreExpoToken) {
            try {
              await options.registerStoreExpoToken({
                storeId: auth.storeId ?? 0,
                expoPushToken: expoToken,
                accessToken: auth.accessToken,
                platform: Platform.OS,
              });
            } catch (e) {
              log("store expo token register failed (non-fatal)", {
                error: (e as Error)?.message,
              });
            }
          }
          emit({
            syncStatus: "ok",
            lastBackendSyncAt: Date.now(),
            lastBackendSyncOk: true,
            error: null,
          });
          log("tokens registered", {
            role: auth.role,
            hasExpo: !!expoToken,
            hasNative: !!native?.token,
            storeId: auth.storeId ?? null,
          });
          return snapshot;
        }
        lastError = res.error;
        lastStatus = res.status;
        if (res.status === 401 || res.status === 403) break;
      }

      emit({
        syncStatus: "error",
        error: lastError ?? `register_failed_${lastStatus}`,
        lastBackendSyncAt: Date.now(),
        lastBackendSyncOk: false,
      });
      return snapshot;
    })().finally(() => {
      syncInFlight = null;
    });
    return syncInFlight;
  };

  let lastGrantedRefreshAt = 0;
  let refreshInFlight: Promise<PushControllerSnapshot> | null = null;
  const refresh = async (opts?: { syncIfGranted?: boolean }): Promise<PushControllerSnapshot> => {
    if (refreshInFlight) return refreshInFlight;
    if (
      snapshot.osStatus === "granted" &&
      Date.now() - lastGrantedRefreshAt < 8000
    ) {
      return snapshot;
    }
    refreshInFlight = (async () => {
      await refreshPermissionOnly();
      if (snapshot.osStatus === "denied" || snapshot.osStatus === "blocked") {
        await loadRememberedTokens();
        const expoToken = snapshot.expoPushToken || memoryExpo;
        const nativeToken = snapshot.nativePushToken || memoryNative;
        const accessToken = options.getAuth()?.accessToken;
        if ((expoToken || nativeToken) && accessToken) {
          await unregisterPushTokenOnBackend(options.apiBaseUrl, accessToken, {
            expo_push_token: expoToken,
            native_push_token: nativeToken,
          });
          await clearRememberedTokens();
          emit({
            expoPushToken: null,
            nativePushToken: null,
            nativeTokenType: null,
            lastBackendSyncOk: null,
          });
          log("device tokens removed after permission revoke");
        }
        return snapshot;
      }
      if (opts?.syncIfGranted !== false && snapshot.osStatus === "granted") {
        lastGrantedRefreshAt = Date.now();
        return syncTokens();
      }
      return snapshot;
    })().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  };

  const requestOrOpenSettings = async () => {
    emit({ loading: true, error: null });
    if (!options.skipDefaultNotificationHandler) {
      await setNotificationHandlerDefaults();
    }

    let perm = await readNotificationPermission();
    emit({
      osStatus: perm.osStatus,
      canAskAgain: perm.canAskAgain,
      loading: false,
    });

    if (perm.osStatus === "granted") {
      await syncTokens();
      return { granted: true, openedSettings: false, snapshot };
    }

    if (perm.canAskAgain && perm.osStatus !== "blocked") {
      perm = await requestNotificationPermission();
      emit({
        osStatus: perm.osStatus,
        canAskAgain: perm.canAskAgain,
      });
      if (perm.osStatus === "granted") {
        await syncTokens();
        return { granted: true, openedSettings: false, snapshot };
      }
    }

    await openNotificationSettings(options.androidPackageName);
    // Every "granted" path above already returned, so perm.osStatus is never
    // "granted" here — the old `=== "granted"` branch was dead (TS2367).
    emit({
      osStatus: perm.canAskAgain ? "denied" : "blocked",
      canAskAgain: perm.canAskAgain,
    });
    return { granted: false, openedSettings: true, snapshot };
  };

  const openSettings = async () => {
    await openNotificationSettings(options.androidPackageName);
  };

  const attachNotificationListeners = async () => {
    // Local notification received/tap listeners work in Expo Go; remote token sync does not.
    const Notifications = await loadNotificationsModule({ allowExpoGo: true });
    if (!Notifications) return;

    if (!responseSub) {
      responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
        const c = response.notification.request.content;
        const actionIdentifier = String(response.actionIdentifier ?? "");
        const isCta =
          actionIdentifier.length > 0 &&
          actionIdentifier !== "expo.modules.notifications.actions.DEFAULT";
        const payload: PushNotificationOpenPayload = {
          title: c.title ?? null,
          body: c.body ?? null,
          data: (c.data ?? {}) as Record<string, unknown>,
          actionIdentifier,
          date: response.notification.date,
        };
        void reportClickIfPresent(
          options.apiBaseUrl,
          options.getAuth,
          payload.data,
          isCta ? "cta" : "open",
        );
        emitNotificationOpen(options, payload);
      });
    }

    if (!receivedSub) {
      receivedSub = Notifications.addNotificationReceivedListener((notification) => {
        const c = notification.request.content;
        const payload: PushNotificationOpenPayload = {
          title: c.title ?? null,
          body: c.body ?? null,
          data: (c.data ?? {}) as Record<string, unknown>,
          date: notification.date,
        };
        options.onForeground?.(payload);
      });
    }

    if (!tokenSub && !isExpoGoRuntime()) {
      tokenSub = Notifications.addPushTokenListener(() => {
        lastSyncedKey = null;
        void syncTokens();
      });
    }

    if (!drainedColdStart) {
      drainedColdStart = true;
      try {
        const last = await Notifications.getLastNotificationResponseAsync();
        if (last) {
          const c = last.notification.request.content;
          const payload: PushNotificationOpenPayload = {
            title: c.title ?? null,
            body: c.body ?? null,
            data: (c.data ?? {}) as Record<string, unknown>,
            date: last.notification.date,
          };
          void reportClickIfPresent(options.apiBaseUrl, options.getAuth, payload.data);
          emitNotificationOpen(options, payload);
        }
      } catch {
        // ignore
      }
    }
  };

  const startLifecycle = () => {
    if (lifecycleStarted) return;
    lifecycleStarted = true;
    if (!options.skipDefaultNotificationHandler) {
      void setNotificationHandlerDefaults();
    }
    if (options.androidChannels?.length) {
      void ensureAndroidChannels(options.androidChannels);
    }
    void attachNotificationListeners();
    void refresh({ syncIfGranted: true });

    appStateSub = AppState.addEventListener("change", (s: AppStateStatus) => {
      if (s === "active") {
        void refresh({ syncIfGranted: true });
      }
    });
  };

  const stopLifecycle = () => {
    lifecycleStarted = false;
    appStateSub?.remove();
    appStateSub = null;
    tokenSub?.remove();
    tokenSub = null;
    responseSub?.remove();
    responseSub = null;
    receivedSub?.remove();
    receivedSub = null;
  };

  const unregisterCurrent = async (opts?: UnregisterPushOptions) => {
    const auth = options.getAuth();
    const accessToken = opts?.accessToken?.trim() || auth?.accessToken;
    if (!accessToken) return;

    await loadRememberedTokens();
    // Prefer this installation's tokens. Never send an empty body — that used to
    // delete every device for the account.
    let expoToken = snapshot.expoPushToken || memoryExpo;
    let nativeToken = snapshot.nativePushToken || memoryNative;
    if (!expoToken && !nativeToken) {
      try {
        expoToken = (await getFreshExpoPushToken({ requestIfNeeded: false })) ?? null;
        const native = await getFreshNativePushToken();
        nativeToken = native?.token ?? null;
      } catch {
        /* this device stays registered until the next login reassigns the token */
      }
    }
    const role = auth?.role ?? opts?.role;

    if (expoToken || nativeToken) {
      await unregisterPushTokenOnBackend(options.apiBaseUrl, accessToken, {
        expo_push_token: expoToken,
        native_push_token: nativeToken,
      });
    } else {
      log("logout skipped token purge — this device has no stored push token");
    }

    if (role === "merchant" && options.unregisterStoreExpoToken) {
      try {
        if (expoToken) {
          await options.unregisterStoreExpoToken({
            expoPushToken: expoToken,
            accessToken,
          });
        }
      } catch (e) {
        log("store expo token unregister failed (non-fatal)", {
          error: (e as Error)?.message,
        });
      }
    }

    stopLifecycle();
    lastSyncedKey = null;
    await clearRememberedTokens();
    emit({
      expoPushToken: null,
      nativePushToken: null,
      nativeTokenType: null,
      syncStatus: "idle",
      lastBackendSyncOk: null,
    });
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (fn) => {
      listeners.add(fn);
      fn(snapshot);
      return () => listeners.delete(fn);
    },
    refresh,
    requestOrOpenSettings,
    openSettings,
    syncTokens,
    startLifecycle,
    stopLifecycle,
    unregisterCurrent,
  };
}
