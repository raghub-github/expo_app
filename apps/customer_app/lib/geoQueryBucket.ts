/**
 * ~110 m cell (3 dp) for location-scoped React Query keys, the same cell as
 * `merchantsQueryKey`. GPS refinement and jitter inside one cell reuse the cached answer
 * instead of refetching it; the request itself still sends the exact coordinates.
 */
export function geoQueryBucket(
  lat: number | null | undefined,
  lng: number | null | undefined
): string | null {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `${lat.toFixed(3)}:${lng.toFixed(3)}`;
}
