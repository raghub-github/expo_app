/**
 * Shared clocks for open/close countdowns — avoids N setIntervals (one per card).
 * Pauses while the app is backgrounded so listing screens do not heat the phone.
 *
 * - Default: once per minute (list badges).
 * - `live: true`: once per second (merchant "Opens in MM:SS" banner).
 */
import { useEffect, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";

type Listener = (now: number) => void;

const minuteListeners = new Set<Listener>();
const liveListeners = new Set<Listener>();
let minuteIntervalId: ReturnType<typeof setInterval> | null = null;
let liveIntervalId: ReturnType<typeof setInterval> | null = null;
let lastNow = Date.now();
let appStateSub: { remove: () => void } | null = null;

function notify(listeners: Set<Listener>) {
  if (AppState.currentState !== "active") return;
  lastNow = Date.now();
  listeners.forEach((l) => l(lastNow));
}

function stopMinuteInterval() {
  if (minuteIntervalId == null) return;
  clearInterval(minuteIntervalId);
  minuteIntervalId = null;
}

function stopLiveInterval() {
  if (liveIntervalId == null) return;
  clearInterval(liveIntervalId);
  liveIntervalId = null;
}

function ensureAppStateWatch() {
  if (appStateSub) return;
  appStateSub = AppState.addEventListener("change", (state: AppStateStatus) => {
    if (state !== "active") {
      stopMinuteInterval();
      stopLiveInterval();
      return;
    }
    if (minuteListeners.size > 0) ensureMinuteInterval();
    if (liveListeners.size > 0) ensureLiveInterval();
    if (minuteListeners.size > 0) notify(minuteListeners);
    if (liveListeners.size > 0) notify(liveListeners);
  });
}

function ensureMinuteInterval() {
  if (minuteIntervalId != null) return;
  if (AppState.currentState !== "active") return;
  ensureAppStateWatch();
  minuteIntervalId = setInterval(() => notify(minuteListeners), 60_000);
}

function ensureLiveInterval() {
  if (liveIntervalId != null) return;
  if (AppState.currentState !== "active") return;
  ensureAppStateWatch();
  liveIntervalId = setInterval(() => notify(liveListeners), 1_000);
}

function clearIntervalsIfIdle() {
  if (minuteListeners.size === 0) stopMinuteInterval();
  if (liveListeners.size === 0) stopLiveInterval();
}

type ScheduleTickOptions = {
  /** Second-level countdown (opening/closing soon banners). Default minute tick. */
  live?: boolean;
};

/** When enabled, returns current time (ms) while foregrounded. */
export function useScheduleTick(enabled: boolean, options?: ScheduleTickOptions): number {
  const live = options?.live === true;
  const [now, setNow] = useState(lastNow);

  useEffect(() => {
    if (!enabled) return;
    const listener = (t: number) => setNow(t);
    const bucket = live ? liveListeners : minuteListeners;
    bucket.add(listener);
    setNow(Date.now());
    if (live) ensureLiveInterval();
    else ensureMinuteInterval();
    return () => {
      bucket.delete(listener);
      clearIntervalsIfIdle();
    };
  }, [enabled, live]);

  return now;
}
