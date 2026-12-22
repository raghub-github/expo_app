/**
 * Location-scoped query keys: what may be left out of a key without changing the answer.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { geoLayoutKeyCoords } from "./customer-geo-hints";
import { geoQueryBucket } from "./geoQueryBucket";

describe("geoLayoutKeyCoords", () => {
  const place = { pincode: "800001", state: "Bihar", lat: 25.61234, lng: 85.14321 };

  it("drops coordinates when pincode and state are both usable by the backend", () => {
    assert.deepEqual(geoLayoutKeyCoords(place), { lat: null, lng: null });
    assert.deepEqual(
      geoLayoutKeyCoords({ ...place, lat: 25.7, lng: 85.2 }),
      geoLayoutKeyCoords(place)
    );
  });

  it("keeps coordinates when the backend would reverse-geocode them", () => {
    const keep = { lat: place.lat, lng: place.lng };
    assert.deepEqual(geoLayoutKeyCoords({ ...place, pincode: null }), keep);
    assert.deepEqual(geoLayoutKeyCoords({ ...place, state: null }), keep);
    assert.deepEqual(geoLayoutKeyCoords({ ...place, pincode: "8000" }), keep);
    // The backend's sanitize treats these as missing even though the app sends them.
    for (const state of ["null", "None", "undefined", "--", "---", "N/A", "unknown"]) {
      assert.deepEqual(geoLayoutKeyCoords({ ...place, state }), keep, state);
    }
    // Longer than the route accepts: keep the old key (the request fails the same way).
    assert.deepEqual(geoLayoutKeyCoords({ ...place, state: "x".repeat(81) }), keep);
  });
});

describe("geoQueryBucket", () => {
  it("is the 3 dp cell and null without a full pin", () => {
    assert.equal(geoQueryBucket(25.61234, 85.14321), "25.612:85.143");
    assert.equal(geoQueryBucket(25.6121, 85.1431), geoQueryBucket(25.6123, 85.1434));
    assert.equal(geoQueryBucket(undefined, 85.1), null);
    assert.equal(geoQueryBucket(25.6, null), null);
    assert.equal(geoQueryBucket(Number.NaN, 85.1), null);
  });
});
