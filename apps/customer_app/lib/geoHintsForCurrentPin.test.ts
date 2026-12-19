import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { geoHintsForCurrentPin } from "./geoHintsForCurrentPin";

const address = {
  primary: "New Road 1",
  secondary: "Israna",
  fullAddress: "New Road 1, Israna, 132145, India",
  city: "Israna",
  state: "Haryana",
  pincode: "132145",
};

describe("geoHintsForCurrentPin", () => {
  it("keeps pincode and state while the address still describes the pin", () => {
    const pin = { latitude: 29.28, longitude: 76.98 };
    const hints = geoHintsForCurrentPin(address, pin, pin);
    assert.equal(hints.pincode, "132145");
    assert.equal(hints.state, "Haryana");
    assert.equal(hints.lat, 29.28);
  });

  it("drops the previous place as soon as the pin has moved away", () => {
    const hints = geoHintsForCurrentPin(
      address,
      { latitude: 28.61, longitude: 77.21 },
      { latitude: 29.28, longitude: 76.98 }
    );
    assert.equal(hints.pincode, null);
    assert.equal(hints.state, null);
    assert.equal(hints.lat, 28.61);
    assert.equal(hints.lng, 77.21);
  });

  it("keeps a selected address when no geocode anchor exists", () => {
    const hints = geoHintsForCurrentPin(
      address,
      { latitude: 28.61, longitude: 77.21 },
      null
    );
    assert.equal(hints.pincode, "132145");
    assert.equal(hints.state, "Haryana");
  });
});
