import { isCollapsedCoordinate } from "@gatimitra/map-tracking-engine";

export function isUsableMapCoordinate(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !isCollapsedCoordinate(lat, lng);
}
