/**
 * Read the server's active pin into the query cache.
 *
 * The server row is the last session's pin. It must not become the delivery
 * location while this device has a GPS fix, or while a GPS fix is still on the way.
 * A saved address is shown only when that fresh fix is actually at the saved pin.
 */

import type { QueryClient } from "@tanstack/react-query";
import { addressService } from "@/services/address.service";
import {
  activeLocationQueryOptions,
  addressesQueryOptions,
} from "@/hooks/useAddresses";
import {
  GPS_SAVED_MATCH_MAX_ACCURACY_M,
  GPS_SAVED_MATCH_MAX_DISTANCE_M,
  noteAddressResolvedAt,
  setGpsSavedMatch,
  useLocationStore,
} from "@/store/locationStore";
import { haversineKm } from "@/lib/billSummary";

export async function applyActiveLocationFromBackend(
  queryClient?: QueryClient
): Promise<boolean> {
  try {
    const [active, addresses] = await Promise.all([
      queryClient
        ? queryClient.fetchQuery(activeLocationQueryOptions())
        : addressService.getActiveLocation(),
      (queryClient
        ? queryClient.fetchQuery(addressesQueryOptions())
        : addressService.getAddresses()
      ).catch(() => [] as Awaited<ReturnType<typeof addressService.getAddresses>>),
    ]);

    if (queryClient) {
      queryClient.setQueryData(["active-location"], active);
      if (addresses.length > 0) {
        queryClient.setQueryData(["addresses"], addresses);
      }
    }

    const storeNow = useLocationStore.getState();
    // A place the user picked is not replaced by a late saved-address response.
    if (storeNow.locationSource === "selected") return true;

    const gps = storeNow.coords;
    // GPS is in flight or permission is still open. The old server pin must not
    // become the delivery location before the device answers.
    if (!gps && storeNow.permissionStatus !== "denied") {
      return false;
    }
    // A device fix is already on screen. Never move it onto a stored address.
    if (gps && storeNow.locationSource === "current") {
      const boundId = active.addressId ?? null;
      const saved = boundId != null ? addresses.find((a) => a.id === boundId) : undefined;
      const accuracyOk =
        storeNow.coordsAccuracy != null &&
        storeNow.coordsAccuracy <= GPS_SAVED_MATCH_MAX_ACCURACY_M;
      if (saved && accuracyOk) {
        const distanceM =
          haversineKm(gps.latitude, gps.longitude, saved.latitude, saved.longitude) * 1000;
        if (distanceM <= GPS_SAVED_MATCH_MAX_DISTANCE_M) {
          const label = (saved.label ?? "Address").trim() || "Address";
          setGpsSavedMatch({
            id: saved.id,
            label,
            latitude: saved.latitude,
            longitude: saved.longitude,
          });
          noteAddressResolvedAt(gps);
          useLocationStore.getState().setAddressAndCoords(
            {
              primary: label,
              secondary: saved.fullAddress ?? label,
              fullAddress: saved.fullAddress || label,
              city: saved.city,
              state: saved.state,
              pincode: saved.pincode,
            },
            gps,
            { source: "current", selectionKind: "nearby", boundAddressId: boundId }
          );
          return true;
        }
      }
      return false;
    }

    // Permission is off and there is no device fix. Do not present the stored
    // address as the current location; the permission sheet asks the user to choose.
    return false;
  } catch (err) {
    if (__DEV__) {
      console.warn("[active-location] apply_backend_failed", {
        err: err instanceof Error ? err.message : String(err),
      });
    }
    return false;
  }
}
