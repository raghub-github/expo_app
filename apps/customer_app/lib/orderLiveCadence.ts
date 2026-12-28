/**
 * Live-order poll cadence (W10-01 / D-01). Pure: one place decides every live-order poll interval.
 *
 * While order-state push is healthy (see orderStatePush.isPushHealthy) the app learns about state
 * changes from the socket and refetches on each hint, so polling drops to a slow safety net
 * (PUSH_FALLBACK_MS) that covers a lost event. While push is NOT healthy every interval is the
 * pre-W10-01 value (unchanged behaviour). Nothing polls while the app is in the background or the
 * screen is not the visible one; resuming triggers a reconciliation fetch instead.
 *
 * Money paths keep their cadence regardless of push: the finished ride whose fare is still open
 * polls on a bounded schedule (rideFarePendingPollMs: 3 s → 10 s → 30 s → stop after 30 min) that
 * restarts whenever the customer returns to the screen or taps "Check payment status".
 */

export const LIVE_CADENCE = {
  /** Pre-W10-01 values (also used whenever push is not healthy). */
  foodDetailMs: 4_000,
  rideParcelDetailMs: 5_000,
  /** First step of RIDE_FARE_POLL_STEPS (kept for callers that read the fastest cadence). */
  rideFarePendingMs: 3_000,
  trackingSocketDownMs: 5_000,
  screenEtaMs: 30_000,
  rootStatusMs: 4_000,
  foodScreenRefreshTickMs: 8_000,
  /** My-orders list (live-order dock hydration) while any live order exists. */
  myOrdersListMs: 8_000,
  /** Slow safety-net poll while push is healthy. */
  pushFallbackMs: 30_000,
  /** The ETA also arrives as `eta.updated.v1` while the socket is up. */
  screenEtaPushHealthyMs: 60_000,
} as const;

export type LiveOrderKind = "food" | "ride" | "parcel";

export type LiveVisibility = {
  /** App in the foreground (confirmed AppState). */
  appActive: boolean;
  /** The order screen is the focused screen (false when another screen is on top). */
  screenFocused: boolean;
};

export type DetailCadenceInput = LiveVisibility & {
  kind: LiveOrderKind;
  /** Terminal order (delivered / cancelled / failed). */
  terminal: boolean;
  /** Finished ride whose fare is still open (QR or cash): money path, bounded schedule. */
  rideFarePending: boolean;
  /**
   * Time since the current fare-check window started (fare became pending, screen focused,
   * app resumed, or a manual check). Missing = 0, i.e. the fastest step.
   */
  rideFareWindowElapsedMs?: number;
  pushHealthy: boolean;
};

/**
 * Finished ride with the fare still open. The server checks the rider's QR with Razorpay on
 * each poll and the rider's cash confirmation must flip the screen, so the first minutes poll
 * fast; after that the cadence backs off and stops, leaving a manual "Check payment status".
 * It used to poll every 3 s for as long as the screen stayed open.
 */
export const RIDE_FARE_POLL_STEPS: ReadonlyArray<{ untilMs: number; everyMs: number }> = [
  { untilMs: 3 * 60_000, everyMs: 3_000 },
  { untilMs: 10 * 60_000, everyMs: 10_000 },
  { untilMs: 30 * 60_000, everyMs: 30_000 },
];

/** After this long without a restart the fare poll stops (manual check only). */
export const RIDE_FARE_POLL_WINDOW_MS = RIDE_FARE_POLL_STEPS[RIDE_FARE_POLL_STEPS.length - 1].untilMs;

function clampElapsed(ms: number | null | undefined): number {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** Fare-pending poll interval for a window that started `windowElapsedMs` ago; `false` = stopped. */
export function rideFarePendingPollMs(windowElapsedMs: number | null | undefined): number | false {
  const elapsed = clampElapsed(windowElapsedMs);
  for (const step of RIDE_FARE_POLL_STEPS) {
    if (elapsed < step.untilMs) return step.everyMs;
  }
  return false;
}

/** Milliseconds until automatic fare checking stops (0 = already stopped). */
export function rideFareAutoCheckRemainingMs(windowElapsedMs: number | null | undefined): number {
  return Math.max(0, RIDE_FARE_POLL_WINDOW_MS - clampElapsed(windowElapsedMs));
}

/** Order detail on the order screen. `false` = no polling. */
export function orderDetailPollMs(input: DetailCadenceInput): number | false {
  if (!input.appActive || !input.screenFocused) return false;
  if (input.kind === "ride" && input.rideFarePending) return rideFarePendingPollMs(input.rideFareWindowElapsedMs);
  if (input.terminal) return false;
  if (input.pushHealthy) return LIVE_CADENCE.pushFallbackMs;
  return input.kind === "food" ? LIVE_CADENCE.foodDetailMs : LIVE_CADENCE.rideParcelDetailMs;
}

/** ETA on the order screen. */
export function orderEtaPollMs(input: LiveVisibility & { inProgress: boolean; pushHealthy: boolean }): number | false {
  if (!input.appActive || !input.screenFocused || !input.inProgress) return false;
  return input.pushHealthy ? LIVE_CADENCE.screenEtaPushHealthyMs : LIVE_CADENCE.screenEtaMs;
}

/** Rider location over HTTP: only while the location socket is down (unchanged rule). */
export function orderTrackingPollMs(
  input: LiveVisibility & { inProgress: boolean; locationSocketConnected: boolean },
): number | false {
  if (!input.appActive || !input.screenFocused || !input.inProgress) return false;
  return input.locationSocketConnected ? false : LIVE_CADENCE.trackingSocketDownMs;
}

/** App-wide status poll for every active order (root layout). Background → no polling. */
export function rootStatusPollMs(input: { appActive: boolean; pushHealthy: boolean }): number | false {
  if (!input.appActive) return false;
  return input.pushHealthy ? LIVE_CADENCE.pushFallbackMs : LIVE_CADENCE.rootStatusMs;
}

/** The food tracking screen's extra refresh tick; redundant (off) while push is healthy. */
export function foodScreenRefreshTickMs(input: LiveVisibility & { pushHealthy: boolean }): number | false {
  if (!input.appActive || !input.screenFocused) return false;
  return input.pushHealthy ? false : LIVE_CADENCE.foodScreenRefreshTickMs;
}

/**
 * My-orders list poll that hydrates the live-order dock (root layout), only while a live order
 * exists. A hint for an order the app does not know yet invalidates the list immediately, so the
 * list only needs the slow safety net while push is healthy. Background → no polling.
 */
export function myOrdersListPollMs(input: {
  appActive: boolean;
  hasLiveOrders: boolean;
  pushHealthy: boolean;
}): number | false {
  if (!input.appActive || !input.hasLiveOrders) return false;
  return input.pushHealthy ? LIVE_CADENCE.pushFallbackMs : LIVE_CADENCE.myOrdersListMs;
}

/**
 * The app-wide status poll skips an order whose detail was fetched within this window (the
 * order screen's own query just did it): the two loops used to request the same detail twice.
 */
export const ROOT_SKIP_IF_FRESHER_THAN_MS = 2_500;

export function isDetailFresh(dataUpdatedAt: number | null | undefined, nowMs: number, maxAgeMs = ROOT_SKIP_IF_FRESHER_THAN_MS): boolean {
  return typeof dataUpdatedAt === "number" && dataUpdatedAt > 0 && nowMs - dataUpdatedAt < maxAgeMs;
}

export function liveOrderKind(orderType: string | null | undefined): LiveOrderKind {
  const t = String(orderType ?? "").trim().toLowerCase();
  if (t === "person_ride" || t === "ride") return "ride";
  if (t === "parcel") return "parcel";
  return "food";
}
