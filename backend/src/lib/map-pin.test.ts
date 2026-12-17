import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BrokenPinError, isCollapsedPin, isDeliverablePin } from "./map-pin.js";

describe("map pins", () => {
  it("refuses the pin from the recorded bug and its neighbours", () => {
    for (const [lat, lng] of [
      [0, 85.54286],
      [0.0007, 85.54286],
      [24.88, 0],
      [0, 0],
      [2.1, 85.5],
      [Number.NaN, 85.5],
    ] as const) {
      assert.equal(isDeliverablePin(lat, lng), false, `${lat},${lng}`);
    }
    assert.equal(isCollapsedPin(0, 85.54286), true);
    assert.equal(isCollapsedPin(0.0007, 85.54286), true);
  });

  it("accepts the edges of India", () => {
    for (const [lat, lng] of [
      [24.88671, 85.54286],
      [8.0883, 77.5385], // Kanyakumari
      [6.9, 93.9], // Great Nicobar
      [34.1526, 77.5771], // Leh
      [23.6, 68.4], // Kutch
      [27.9, 96.8], // Arunachal
    ] as const) {
      assert.equal(isDeliverablePin(lat, lng), true, `${lat},${lng}`);
      assert.equal(isCollapsedPin(lat, lng), false);
    }
  });
});

describe("address writes", () => {
  it("refuse a broken pin before touching the database", async () => {
    const svc = await import("../modules/addresses/address.service.js");
    const bad = { latitude: 0, longitude: 85.54286 };
    const address = { fullAddress: "12, Nawada, Bihar, 805111", city: "Nawada", state: "Bihar", pincode: "805111" };
    await assert.rejects(svc.updateAddress(1, 1, { ...bad, isDefault: true }), BrokenPinError);
    await assert.rejects(svc.setActiveLocation(1, bad), BrokenPinError);
    await assert.rejects(svc.addAddress(1, { ...address, ...bad }), (err: unknown) => {
      assert.ok(err instanceof BrokenPinError, String(err));
      assert.match(err.message, /open the map again/);
      return true;
    });
  });
});
