import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  UPDATE_RECHECK_AFTER_BACKGROUND_MS,
  canOfferRestart,
  downloadedVersionToRemember,
  isRememberedDownloadPending,
  isUpdateSensitiveRoute,
  shouldRecheckOnForeground,
} from "./playUpdatePolicy";

describe("isUpdateSensitiveRoute", () => {
  it("checkout, payment result screens and ride/parcel booking are protected", () => {
    for (const segs of [
      ["checkout"],
      ["checkout", "ride-fare"],
      ["checkout", "parcel-fare"],
      ["orders", "payment-confirming"],
      ["orders", "payment-failure"],
      ["orders", "payment-success"],
      ["home", "service", "ride-searching"],
      ["home", "service", "parcel-searching"],
      ["home", "service", "ride-confirm-pickup"],
      ["home", "service", "ride"],
      ["home", "service", "parcels"],
    ]) {
      assert.equal(isUpdateSensitiveRoute(segs), true, segs.join("/"));
    }
  });

  it("route groups like (tabs) are ignored", () => {
    assert.equal(isUpdateSensitiveRoute(["(tabs)", "checkout"]), true);
    assert.equal(isUpdateSensitiveRoute(["(tabs)", "index"]), false);
  });

  it("browsing screens are not protected", () => {
    for (const segs of [[], ["(tabs)"], ["orders"], ["orders", "[id]"], ["home", "service", "near-me"], ["store", "[id]"]]) {
      assert.equal(isUpdateSensitiveRoute(segs), false, segs.join("/"));
    }
  });
});

describe("shouldRecheckOnForeground", () => {
  it("never after a quick app switch (UPI payment round trip)", () => {
    assert.equal(shouldRecheckOnForeground(1_000, 1_000 + 3 * 60 * 1000), false);
    assert.equal(shouldRecheckOnForeground(null, Date.now()), false);
  });
  it("after a real break", () => {
    assert.equal(shouldRecheckOnForeground(0, UPDATE_RECHECK_AFTER_BACKGROUND_MS), true);
  });
});

describe("remembered downloaded update", () => {
  it("remembers the target version, or at least current+1", () => {
    assert.equal(downloadedVersionToRemember(150, 142), 150);
    assert.equal(downloadedVersionToRemember(0, 142), 143);
    assert.equal(downloadedVersionToRemember(Number.NaN, 142), 143);
  });
  it("is pending only while this build is older", () => {
    assert.equal(isRememberedDownloadPending("150", 142), true);
    assert.equal(isRememberedDownloadPending("150", 150), false);
    assert.equal(isRememberedDownloadPending("150", 151), false);
    assert.equal(isRememberedDownloadPending(null, 142), false);
    assert.equal(isRememberedDownloadPending("junk", 142), false);
  });
});

describe("canOfferRestart", () => {
  const ok = { restartReady: true, alreadyAskedThisSession: false, appActive: true, sensitiveRoute: false };
  it("asks only when ready, active, not yet asked, and not on a money/booking screen", () => {
    assert.equal(canOfferRestart(ok), true);
    assert.equal(canOfferRestart({ ...ok, restartReady: false }), false);
    assert.equal(canOfferRestart({ ...ok, alreadyAskedThisSession: true }), false);
    assert.equal(canOfferRestart({ ...ok, appActive: false }), false);
    assert.equal(canOfferRestart({ ...ok, sensitiveRoute: true }), false);
  });
});
