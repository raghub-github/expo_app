/**
 * The saved-address response used to replace a fresh GPS pin.
 * These tests run the real apply function against the real location store.
 */
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
(globalThis as unknown as { expo: { EventEmitter: unknown } }).expo = {
  EventEmitter: class {
    addListener() {
      return { remove() {} };
    }
  },
};

const PANIPAT = { latitude: 29.3909, longitude: 76.9635 };
const DELHI = { latitude: 28.6139, longitude: 77.209 };

const backend = {
  active: {
    latitude: PANIPAT.latitude,
    longitude: PANIPAT.longitude,
    address: "Home, Panipat",
    addressId: 7 as number | null,
    lockedForOrder: false,
  },
  addresses: [
    {
      id: 7,
      label: "Home",
      fullAddress: "Home, Panipat",
      city: "Panipat",
      state: "Haryana",
      pincode: "132103",
      latitude: PANIPAT.latitude,
      longitude: PANIPAT.longitude,
      isDefault: true,
      isSelected: true,
      isLastUsed: true,
    },
  ],
};

mock.module("@/services/address.service", {
  namedExports: {
    addressService: {
      getActiveLocation: async () => backend.active,
      getAddresses: async () => backend.addresses,
    },
  },
});
mock.module("@react-native-async-storage/async-storage", {
  defaultExport: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
    multiGet: async (keys: string[]) => keys.map((k) => [k, null]),
  },
});
mock.module("react-native", { namedExports: { Platform: { OS: "android" } } });
mock.module("expo-constants", {
  defaultExport: { expoConfig: { extra: {} }, manifest: {} },
});
mock.module("@/hooks/useAddresses", {
  namedExports: {
    activeLocationQueryOptions: () => ({ queryKey: ["active-location"] }),
    addressesQueryOptions: () => ({ queryKey: ["addresses"] }),
  },
});
mock.module("expo-location", {
  namedExports: {
    Accuracy: { Low: 2, Balanced: 3, High: 4 },
    getLastKnownPositionAsync: async () => null,
    getCurrentPositionAsync: () => new Promise(() => {}),
    watchPositionAsync: async () => ({ remove: () => {} }),
    getForegroundPermissionsAsync: async () => ({ status: "granted" }),
    hasServicesEnabledAsync: async () => true,
    reverseGeocodeAsync: async () => [],
  },
});

async function load() {
  return import("./applyActiveLocationFromBackend");
}

beforeEach(async () => {
  const { useLocationStore, setGpsSavedMatch } = await import("@/store/locationStore");
  setGpsSavedMatch(null);
  useLocationStore.setState({
    coords: null,
    address: null,
    coordsAccuracy: null,
    coordsUpdatedAt: null,
    locationSource: null,
    sessionSelectionKind: null,
    sessionBoundAddressId: null,
    permissionStatus: "granted",
    loading: false,
  });
  backend.active = {
    latitude: PANIPAT.latitude,
    longitude: PANIPAT.longitude,
    address: "Home, Panipat",
    addressId: 7,
    lockedForOrder: false,
  };
});

test("Test A: Delhi GPS is not replaced when the saved Home is Panipat", async () => {
  const { useLocationStore } = await import("@/store/locationStore");
  useLocationStore.setState({
    coords: { ...DELHI },
    address: { primary: "Connaught Place", secondary: "", fullAddress: "Connaught Place, Delhi" },
    coordsAccuracy: 20,
    coordsUpdatedAt: Date.now(),
    locationSource: "current",
    permissionStatus: "granted",
  });
  const { applyActiveLocationFromBackend } = await load();
  await applyActiveLocationFromBackend();
  const s = useLocationStore.getState();
  assert.equal(s.coords?.latitude, DELHI.latitude);
  assert.equal(s.coords?.longitude, DELHI.longitude);
  assert.equal(s.locationSource, "current");
  assert.equal(s.sessionBoundAddressId, null);
  assert.notEqual(s.address?.primary, "Home");
});

test("Test E: a saved-address response before GPS lands does not select the old address", async () => {
  const { useLocationStore } = await import("@/store/locationStore");
  useLocationStore.setState({ permissionStatus: "granted", locationSource: null, coords: null });
  const { applyActiveLocationFromBackend } = await load();
  await applyActiveLocationFromBackend();
  const s = useLocationStore.getState();
  assert.equal(s.coords, null);
  assert.equal(s.locationSource, null);
  assert.equal(s.sessionBoundAddressId, null);
});

test("a poor GPS fix is not snapped onto the stored active pin", async () => {
  const { useLocationStore } = await import("@/store/locationStore");
  useLocationStore.setState({
    coords: { ...DELHI },
    address: { primary: "Delhi", secondary: "", fullAddress: "Delhi" },
    coordsAccuracy: 800,
    coordsUpdatedAt: Date.now(),
    locationSource: "current",
    permissionStatus: "granted",
  });
  backend.active.addressId = null;
  const { applyActiveLocationFromBackend } = await load();
  await applyActiveLocationFromBackend();
  const s = useLocationStore.getState();
  assert.equal(s.coords?.latitude, DELHI.latitude);
  assert.equal(s.address?.primary, "Delhi");
});

test("Test B: a sharp GPS fix at the saved Home shows the Home label and keeps the GPS point", async () => {
  const { useLocationStore } = await import("@/store/locationStore");
  const gps = { latitude: PANIPAT.latitude + 0.0001, longitude: PANIPAT.longitude };
  useLocationStore.setState({
    coords: gps,
    address: { primary: "Detecting address", secondary: "", fullAddress: "Detecting address" },
    coordsAccuracy: 15,
    coordsUpdatedAt: Date.now(),
    locationSource: "current",
    permissionStatus: "granted",
  });
  const { applyActiveLocationFromBackend } = await load();
  await applyActiveLocationFromBackend();
  const s = useLocationStore.getState();
  assert.equal(s.address?.primary, "Home");
  assert.equal(s.coords?.latitude, gps.latitude);
  assert.equal(s.coords?.longitude, gps.longitude);
  assert.equal(s.locationSource, "current");
  assert.equal(s.sessionBoundAddressId, 7);
});

test("Test C: a manually selected Home is left in place", async () => {
  const { useLocationStore } = await import("@/store/locationStore");
  useLocationStore.setState({
    coords: { ...PANIPAT },
    address: { primary: "Home", secondary: "", fullAddress: "Home, Panipat" },
    coordsAccuracy: 12,
    locationSource: "selected",
    sessionBoundAddressId: 7,
    permissionStatus: "granted",
  });
  const { applyActiveLocationFromBackend } = await load();
  await applyActiveLocationFromBackend();
  const s = useLocationStore.getState();
  assert.equal(s.locationSource, "selected");
  assert.equal(s.coords?.latitude, PANIPAT.latitude);
  assert.equal(s.sessionBoundAddressId, 7);
});
