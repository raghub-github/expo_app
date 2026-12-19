import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyNetworkTier,
  getAdaptiveDiscoveryPolicy,
  getAdaptiveImagePolicy,
  getAdaptiveTimeouts,
} from "./networkQuality";

describe("classifyNetworkTier", () => {
  it("marks disconnected or unreachable as offline", () => {
    assert.equal(classifyNetworkTier({ isConnected: false }), "offline");
    assert.equal(
      classifyNetworkTier({ isConnected: true, isInternetReachable: false, type: "wifi" }),
      "offline"
    );
  });

  it("maps wifi and ethernet to wifi", () => {
    assert.equal(classifyNetworkTier({ isConnected: true, type: "wifi" }), "wifi");
    assert.equal(classifyNetworkTier({ isConnected: true, type: "ethernet" }), "wifi");
  });

  it("maps cellular generations", () => {
    assert.equal(
      classifyNetworkTier({
        isConnected: true,
        type: "cellular",
        details: { cellularGeneration: "2g" },
      }),
      "2g"
    );
    assert.equal(
      classifyNetworkTier({
        isConnected: true,
        type: "cellular",
        details: { cellularGeneration: "3g" },
      }),
      "3g"
    );
    assert.equal(
      classifyNetworkTier({
        isConnected: true,
        type: "cellular",
        details: { cellularGeneration: "5g" },
      }),
      "4g"
    );
  });
});

describe("adaptive policies", () => {
  it("gives 2g longer API timeout and smaller image payloads", () => {
    const slow = getAdaptiveTimeouts("2g");
    const fast = getAdaptiveTimeouts("wifi");
    assert.ok(slow.apiMs > fast.apiMs);
    assert.equal(getAdaptiveImagePolicy("2g").quality, 60);
    assert.ok(getAdaptiveImagePolicy("2g").prefetchInFlight < getAdaptiveImagePolicy("wifi").prefetchInFlight);
  });

  it("shrinks first merchant page on weak links", () => {
    assert.ok(getAdaptiveDiscoveryPolicy("2g").merchantsLimit < getAdaptiveDiscoveryPolicy("4g").merchantsLimit);
    assert.equal(getAdaptiveDiscoveryPolicy("wifi").merchantsLimit, 50);
  });
});
