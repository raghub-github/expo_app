import { isCollapsedCoordinate } from "@gatimitra/map-tracking-engine";

/**
 * Valid lat/lng for map display. Rejects missing coords and a zero on either axis: a camera that
 * lost its latitude sits at (0, 85.5), which a "both are zero" check lets through.
 */
export function isValidMapCoordinate(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !isCollapsedCoordinate(lat, lng);
}

export function parseMapCoordParam(
  value: string | undefined,
  fallback: number
): number {
  if (value == null || value === "") return fallback;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

export function resolveMapCenter(
  latitude: number,
  longitude: number,
  fallback: { latitude: number; longitude: number }
): { latitude: number; longitude: number } {
  if (isValidMapCoordinate(latitude, longitude)) {
    return { latitude, longitude };
  }
  return { ...fallback };
}
