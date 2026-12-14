/**
 * Customer-app process-death reporting + launch-background release.
 *
 * Release builds swallow JS fatals (lib/crashReporting.ts), so when the app
 * "closes by itself" it is a native crash, an ANR or an OS low-memory kill.
 * None of those reach JS. The GmAppHealth native module (plugins/withGmNativeCore)
 * keeps the evidence (Android 11+ exit reasons + the last Java crash stack) and
 * this file uploads it once, on a later launch, to POST /v1/me/app-health/reports.
 *
 * Everything here is best-effort: it never throws and never blocks the UI.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import { NativeModules, Platform } from "react-native";

import { buildAppHealthPayload, type NativePendingReports } from "@/lib/appHealthPayload";
import { jsErrorQueue } from "@/lib/jsErrorQueueStore";
import { api } from "@/services/api";

type GmAppHealthNative = {
  getPendingReports?: (sinceMs: number) => Promise<NativePendingReports | null>;
  clearJavaCrash?: () => void;
  releaseLaunchBackground?: (colorHex: string) => void;
};

const LAST_SENT_KEY = "gm.appHealth.lastExitTs.v1";

let reportInFlight = false;

function nativeModule(): GmAppHealthNative | null {
  if (Platform.OS !== "android") return null;
  const mod = (NativeModules as Record<string, unknown>).GmAppHealth as GmAppHealthNative | undefined;
  return mod ?? null;
}

/**
 * Drop the full-screen splash bitmap that stays behind every screen for the
 * whole session (~14 MB decoded). Call only after Home has painted.
 */
export function releaseNativeLaunchBackground(colorHex: string): void {
  try {
    nativeModule()?.releaseLaunchBackground?.(colorHex);
  } catch {
    // best-effort
  }
}

async function readLastSentTs(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(LAST_SENT_KEY);
    const n = raw == null ? 0 : Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/**
 * Upload why previous app processes died. Signed-in users only (the route is
 * authenticated); unsent reports stay on the device for the next launch.
 */
export async function reportPendingAppHealth(): Promise<void> {
  if (reportInFlight) return;
  reportInFlight = true;
  try {
    const mod = nativeModule();
    const since = await readLastSentTs();
    let pending: NativePendingReports | null = null;
    if (mod?.getPendingReports) {
      try {
        pending = await mod.getPendingReports(since);
      } catch {
        pending = null;
      }
    }
    const queuedJsErrors = await jsErrorQueue.snapshot();
    const built = buildAppHealthPayload(
      pending,
      {
        appVersion: Application.nativeApplicationVersion ?? undefined,
        buildVersion: Application.nativeBuildVersion ?? undefined,
        osVersion: String(Platform.Version ?? ""),
      },
      queuedJsErrors
    );
    if (!built) return;

    await api.post("/v1/me/app-health/reports", built.body, {
      headers: { "X-Silent-Error": "1" },
      timeout: 15_000,
    });

    if (built.maxExitTs > since) {
      try {
        await AsyncStorage.setItem(LAST_SENT_KEY, String(built.maxExitTs));
      } catch {
        // next launch re-sends; the backend dedupes on (user, timestamp, reason)
      }
    }
    if (built.body.javaCrash) {
      try {
        mod?.clearJavaCrash?.();
      } catch {
        // ignore
      }
    }
    // Drop exactly what was uploaded (the queue holds at most 10, all sent);
    // errors queued during the upload stay for next launch.
    await jsErrorQueue.ack(queuedJsErrors);
  } catch {
    // not signed in / offline / server error: keep the evidence for next launch
  } finally {
    reportInFlight = false;
  }
}
