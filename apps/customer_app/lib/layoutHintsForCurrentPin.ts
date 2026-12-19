import { geoHintsForCurrentPin } from "@/lib/geoHintsForCurrentPin";
import { getAddressAnchor } from "@/store/locationStore";
import type { ReverseGeocodeResult } from "@/services/location.service";

/** Layout/coverage hints for the pin currently on screen. */
export function layoutHintsForCurrentPin(
  address: ReverseGeocodeResult | null | undefined,
  coords?: { latitude: number; longitude: number } | null
) {
  return geoHintsForCurrentPin(address, coords, getAddressAnchor());
}
