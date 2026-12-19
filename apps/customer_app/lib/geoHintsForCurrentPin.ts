import { extractCustomerGeoHints } from "@/lib/customer-geo-hints";
import type { ReverseGeocodeResult } from "@/services/location.service";

type Pin = { latitude: number; longitude: number };

/** Address still describes this pin inside this radius. A real move is larger. */
export const ADDRESS_PIN_MATCH_M = 80;

function metersApart(a: Pin, b: Pin): number {
  const dLat = (a.latitude - b.latitude) * 111_320;
  const cosLat = Math.cos((b.latitude * Math.PI) / 180);
  const dLng = (a.longitude - b.longitude) * 111_320 * Math.max(0.2, cosLat);
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

/**
 * Geo hints for the pin that is on screen right now.
 * While reverse geocode still shows the previous place, pincode/state belong to
 * that old place and would keep the previous layout. Drop them so layout follows
 * the new coordinates immediately.
 */
export function geoHintsForCurrentPin(
  address: ReverseGeocodeResult | null | undefined,
  coords: Pin | null | undefined,
  addressAnchor: Pin | null | undefined
) {
  const hints = extractCustomerGeoHints(address, coords);
  if (
    !coords ||
    !addressAnchor ||
    !Number.isFinite(coords.latitude) ||
    !Number.isFinite(coords.longitude) ||
    !Number.isFinite(addressAnchor.latitude) ||
    !Number.isFinite(addressAnchor.longitude)
  ) {
    return hints;
  }
  if (metersApart(coords, addressAnchor) <= ADDRESS_PIN_MATCH_M) return hints;
  return { pincode: null, state: null, lat: hints.lat, lng: hints.lng };
}
