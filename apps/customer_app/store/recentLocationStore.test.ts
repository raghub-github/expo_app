import { before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const disk = new Map<string, string>();
const GOOD = { latitude: 24.88671, longitude: 85.54286, primary: "Nawada" };
const SEA = { latitude: 0, longitude: 85.54286, primary: "Nawada" };

let useRecentLocationStore: typeof import("./recentLocationStore").useRecentLocationStore;

before(async () => {
  mock.module("@react-native-async-storage/async-storage", {
    defaultExport: {
      getItem: async (k: string) => disk.get(k) ?? null,
      setItem: async (k: string, v: string) => void disk.set(k, v),
      removeItem: async (k: string) => void disk.delete(k),
      multiRemove: async (ks: string[]) => ks.forEach((k) => disk.delete(k)),
    },
  });
  mock.module("@/services/savedPlaces.service", { namedExports: { savedPlacesService: {} } });
  ({ useRecentLocationStore } = await import("./recentLocationStore"));
});

describe("recent locations", () => {
  beforeEach(() => {
    disk.clear();
    useRecentLocationStore.setState({ items: [], lastPickup: null, lastDrop: null, hydrated: false });
  });

  it("drops pins an older version saved out at sea", async () => {
    disk.set(
      "gm.recentLocations.v1",
      JSON.stringify({ items: [SEA, GOOD, { ...SEA, longitude: 77.1 }], lastPickup: SEA, lastDrop: GOOD })
    );
    disk.set(
      "gm.lastCompletedRideJourney.v1",
      JSON.stringify({ pickup: SEA, drop: GOOD, savedAt: 1, fromCompletedRide: true })
    );
    await useRecentLocationStore.getState().hydrate();
    const s = useRecentLocationStore.getState();
    assert.deepEqual(s.items, [GOOD]);
    assert.equal(s.lastPickup, null);
    assert.deepEqual(s.lastDrop, GOOD);
    assert.equal(s.lastCompletedRideJourney, null);
  });

  it("does not store a new one", () => {
    const s = useRecentLocationStore.getState();
    s.addRecentLocation(SEA);
    s.setLastRidePickup(SEA);
    s.setLastRideDrop(SEA);
    s.addRecentLocation(GOOD);
    const after = useRecentLocationStore.getState();
    assert.equal(after.items.length, 1);
    assert.equal(after.items[0]!.latitude, GOOD.latitude);
    assert.deepEqual([after.lastPickup, after.lastDrop], [null, null]);
  });
});
