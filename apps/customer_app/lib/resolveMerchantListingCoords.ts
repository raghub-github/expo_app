import {
  matchSavedAddressIdNearCoords,
  resolveCheckoutDeliveryAddress,
} from "@/lib/deliveryDropResolution";
import type { Address } from "@/services/address.service";
import type { LocationSource } from "@/store/locationStore";

export type LatLng = { latitude: number; longitude: number };

/** Saved row may supply the pin only when it is the same place as the on-screen location. */
const SAME_PLACE_KM = 0.25;

/**
 * Canonical lat/lng for nearby merchant discovery (home list, search radius, offers).
 *
 * The pin on screen is the source of truth. A saved address is used only when it
 * sits within 250m of that pin. A backend-bound address in another city must not
 * keep the previous city's stores on Home.
 */
export function resolveMerchantListingCoords(options: {
  locationSource: LocationSource | null;
  listingCoords: LatLng | null | undefined;
  addresses?: Address[];
  activeLocation?: {
    latitude: number | null;
    longitude: number | null;
    addressId?: number | null;
  } | null;
}): LatLng | null {
  const { locationSource, listingCoords, addresses = [], activeLocation } = options;
  if (listingCoords?.latitude == null || listingCoords.longitude == null) {
    return null;
  }

  const pin = { latitude: listingCoords.latitude, longitude: listingCoords.longitude };
  const nearId = matchSavedAddressIdNearCoords(
    addresses,
    pin.latitude,
    pin.longitude,
    SAME_PLACE_KM
  );
  if (nearId != null) {
    const addr = addresses.find((a) => a.id === nearId);
    if (addr && Number.isFinite(addr.latitude) && Number.isFinite(addr.longitude)) {
      return { latitude: addr.latitude, longitude: addr.longitude };
    }
  }

  // No session pin source yet — still refuse a bound address that is not this pin.
  if (locationSource == null) {
    const checkoutAddr = resolveCheckoutDeliveryAddress(
      addresses,
      pin,
      locationSource,
      activeLocation
    );
    if (checkoutAddr) {
      const stillHere = matchSavedAddressIdNearCoords(
        [checkoutAddr],
        pin.latitude,
        pin.longitude,
        SAME_PLACE_KM
      );
      if (stillHere != null) {
        return { latitude: checkoutAddr.latitude, longitude: checkoutAddr.longitude };
      }
    }
  }

  return pin;
}
