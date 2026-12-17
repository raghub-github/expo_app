import { haversineMeters, type LatLng } from "./geo";

/**
 * Opening a native map on the right place, and keeping a centre-pin honest.
 *
 * On Android, `@rnmapbox/maps` applies `defaultSettings` as a zero-duration flyTo, and the
 * Mapbox SDK commits each part of that flight on its own: centre first, then zoom. A new map
 * sits at zoom 0, where the world is 512dp tall. If the view is already laid out taller than
 * that, the engine keeps the world edge to edge by forcing the centre latitude to 0. The zoom
 * then lands on the equator: longitude right, latitude 0, open sea on screen. Whether the view
 * has its size by then is a race, so it only happens sometimes.
 */

/** Anything this close to the equator or the Greenwich meridian is a collapsed axis, not a place we serve. */
const COLLAPSED_AXIS_DEG = 0.01;

export function isCollapsedCoordinate(latitude: number, longitude: number): boolean {
  return Math.abs(latitude) < COLLAPSED_AXIS_DEG || Math.abs(longitude) < COLLAPSED_AXIS_DEG;
}

function isRealCenter(p: LatLng): boolean {
  return (
    Number.isFinite(p.latitude) &&
    Number.isFinite(p.longitude) &&
    Math.abs(p.latitude) <= 90 &&
    Math.abs(p.longitude) <= 180 &&
    !isCollapsedCoordinate(p.latitude, p.longitude)
  );
}

export type OpeningCameraPadding = {
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
};

/**
 * `Mapbox.Camera` props that open on `target` without the zoom-0 step: `defaultSettings` goes
 * first and carries only the zoom, then the centre is applied at that zoom.
 *
 * `centerCoordinate` is a live prop, so a new array moves the camera. Build this once per map
 * mount (`useState(() => openingCameraProps(...))`) and never from changing GPS during render.
 */
export function openingCameraProps(target: LatLng & { zoomLevel: number; padding?: OpeningCameraPadding }) {
  return {
    defaultSettings: {
      zoomLevel: target.zoomLevel,
      ...(target.padding ? { padding: target.padding } : {}),
    },
    centerCoordinate: [target.longitude, target.latitude] as [number, number],
    animationMode: "none" as const,
    animationDuration: 0,
  };
}

export type PinCameraPhase = "change" | "complete";

export type PinCameraDecision =
  | { type: "ignore" }
  /** The camera is somewhere nobody asked for. Put it back on `target`. */
  | { type: "reaim"; target: LatLng }
  /** The pin really moved. Tell the screen. */
  | { type: "report"; phase: PinCameraPhase; center: LatLng };

export type PinCameraTracker = {
  /** The app moves the camera itself. The screen already knows, so nothing is reported for it. */
  moveTo(target: LatLng, nowMs: number, flightMs?: number): void;
  observe(
    sample: LatLng & { gestureActive?: boolean },
    phase: PinCameraPhase,
    nowMs: number
  ): PinCameraDecision;
  /** Where the pin is, as far as the user and the app are concerned. */
  center(): LatLng;
  isSettled(): boolean;
};

/** Close enough to the target to call the map open. */
const ON_TARGET_M = 60;
/** No finger covers this between two camera events, even at the lowest zoom. */
const TELEPORT_M = 150_000;
/** Settling again within this distance is the same pin. */
const SAME_PIN_M = 1;
/** About 4 m: skips redundant "change" events while a drag is running. */
const CHANGE_MIN_DEG = 4e-5;
const REAIM_GAP_MS = 120;
const MAX_REAIMS = 6;

const IGNORE: PinCameraDecision = { type: "ignore" };

/**
 * Decides what each camera event of a "drag the map under the pin" map means.
 *
 * Two guarantees for the screen using it:
 * - a centre the camera jumped to by itself is never reported as the user's choice;
 * - the map going idle again on the same spot (resize, tiles, markers) is not a move. Without
 *   that, a panel that changes height after each lookup resizes the map, which goes idle, which
 *   starts the next lookup, forever.
 */
export function createPinCameraTracker(opening: LatLng): PinCameraTracker {
  let anchor: LatLng = { latitude: opening.latitude, longitude: opening.longitude };
  let settled = false;
  let lastReported = anchor;
  let lastComplete = anchor;
  /** A "change" went out since the last "complete", so the screen is owed a final position. */
  let changePending = false;
  let reaims = 0;
  let lastReaimAt = Number.NEGATIVE_INFINITY;
  let flightEndsAt = Number.NEGATIVE_INFINITY;

  const distanceToAnchor = (p: LatLng) =>
    haversineMeters(anchor.latitude, anchor.longitude, p.latitude, p.longitude);

  const reaim = (nowMs: number): PinCameraDecision => {
    if (reaims >= MAX_REAIMS || nowMs - lastReaimAt < REAIM_GAP_MS) return IGNORE;
    reaims += 1;
    lastReaimAt = nowMs;
    return { type: "reaim", target: anchor };
  };

  return {
    moveTo(target, nowMs, flightMs = 420) {
      anchor = { latitude: target.latitude, longitude: target.longitude };
      lastReported = anchor;
      lastComplete = anchor;
      changePending = false;
      settled = false;
      reaims = 0;
      lastReaimAt = Number.NEGATIVE_INFINITY;
      flightEndsAt = nowMs + flightMs;
    },

    observe(sample, phase, nowMs) {
      const center = { latitude: sample.latitude, longitude: sample.longitude };
      const real = isRealCenter(center);

      if (real && sample.gestureActive) {
        // A finger on the map outranks everything the app was doing.
        settled = true;
        flightEndsAt = Number.NEGATIVE_INFINITY;
      } else if (!settled) {
        if (real && distanceToAnchor(center) <= ON_TARGET_M) {
          settled = true;
          reaims = 0;
        } else {
          return nowMs < flightEndsAt ? IGNORE : reaim(nowMs);
        }
      } else if (!real || distanceToAnchor(center) > TELEPORT_M) {
        return reaim(nowMs);
      }

      if (nowMs < flightEndsAt) return IGNORE;
      reaims = 0;
      anchor = center;

      if (phase === "complete") {
        const moved = haversineMeters(
          lastComplete.latitude,
          lastComplete.longitude,
          center.latitude,
          center.longitude
        );
        if (moved < SAME_PIN_M && !changePending) return IGNORE;
        changePending = false;
        lastComplete = center;
        lastReported = center;
        return { type: "report", phase, center };
      }

      if (
        Math.abs(center.latitude - lastReported.latitude) < CHANGE_MIN_DEG &&
        Math.abs(center.longitude - lastReported.longitude) < CHANGE_MIN_DEG
      ) {
        return IGNORE;
      }
      lastReported = center;
      changePending = true;
      return { type: "report", phase, center };
    },

    center: () => anchor,
    isSettled: () => settled,
  };
}
