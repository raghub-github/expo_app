import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIVE_CADENCE,
  foodScreenRefreshTickMs,
  isDetailFresh,
  liveOrderKind,
  myOrdersListPollMs,
  orderDetailPollMs,
  orderEtaPollMs,
  orderTrackingPollMs,
  rootStatusPollMs,
} from "./orderLiveCadence";

const visible = { appActive: true, screenFocused: true };
const live = { terminal: false, rideFarePending: false, ...visible };

test("socket/push down: the pre-W10-01 cadence is kept exactly", () => {
  assert.equal(orderDetailPollMs({ kind: "food", pushHealthy: false, ...live }), 4_000);
  assert.equal(orderDetailPollMs({ kind: "ride", pushHealthy: false, ...live }), 5_000);
  assert.equal(orderDetailPollMs({ kind: "parcel", pushHealthy: false, ...live }), 5_000);
  assert.equal(orderEtaPollMs({ inProgress: true, pushHealthy: false, ...visible }), 30_000);
  assert.equal(orderTrackingPollMs({ inProgress: true, locationSocketConnected: false, ...visible }), 5_000);
  assert.equal(rootStatusPollMs({ appActive: true, pushHealthy: false }), 4_000);
  assert.equal(foodScreenRefreshTickMs({ pushHealthy: false, ...visible }), 8_000);
});

test("push healthy: slow safety-net poll only", () => {
  for (const kind of ["food", "ride", "parcel"] as const) {
    assert.equal(orderDetailPollMs({ kind, pushHealthy: true, ...live }), LIVE_CADENCE.pushFallbackMs);
  }
  assert.ok(LIVE_CADENCE.pushFallbackMs >= 30_000 && LIVE_CADENCE.pushFallbackMs <= 60_000);
  assert.equal(rootStatusPollMs({ appActive: true, pushHealthy: true }), 30_000);
  assert.equal(orderEtaPollMs({ inProgress: true, pushHealthy: true, ...visible }), 60_000);
  assert.equal(foodScreenRefreshTickMs({ pushHealthy: true, ...visible }), false);
  // Location keeps its own rule: HTTP only while the location socket is down.
  assert.equal(orderTrackingPollMs({ inProgress: true, locationSocketConnected: true, ...visible }), false);
});

test("money path keeps its cadence with or without push (owner decision U-30)", () => {
  for (const pushHealthy of [true, false]) {
    assert.equal(
      orderDetailPollMs({ kind: "ride", pushHealthy, ...visible, terminal: true, rideFarePending: true }),
      3_000,
    );
  }
});

test("background or hidden screen: nothing polls", () => {
  for (const vis of [
    { appActive: false, screenFocused: true },
    { appActive: true, screenFocused: false },
  ]) {
    for (const pushHealthy of [true, false]) {
      assert.equal(orderDetailPollMs({ kind: "food", pushHealthy, terminal: false, rideFarePending: false, ...vis }), false);
      assert.equal(orderDetailPollMs({ kind: "ride", pushHealthy, terminal: true, rideFarePending: true, ...vis }), false);
      assert.equal(orderEtaPollMs({ inProgress: true, pushHealthy, ...vis }), false);
      assert.equal(orderTrackingPollMs({ inProgress: true, locationSocketConnected: false, ...vis }), false);
      assert.equal(foodScreenRefreshTickMs({ pushHealthy, ...vis }), false);
    }
  }
  assert.equal(rootStatusPollMs({ appActive: false, pushHealthy: false }), false);
  assert.equal(rootStatusPollMs({ appActive: false, pushHealthy: true }), false);
});

test("finished orders stop polling", () => {
  assert.equal(orderDetailPollMs({ kind: "food", pushHealthy: false, ...visible, terminal: true, rideFarePending: false }), false);
  assert.equal(orderEtaPollMs({ inProgress: false, pushHealthy: false, ...visible }), false);
  assert.equal(orderTrackingPollMs({ inProgress: false, locationSocketConnected: false, ...visible }), false);
});

test("freshness skip and kind mapping", () => {
  assert.equal(isDetailFresh(10_000, 11_000), true);
  assert.equal(isDetailFresh(10_000, 13_000), false);
  assert.equal(isDetailFresh(0, 1), false);
  assert.equal(isDetailFresh(undefined, 1), false);
  assert.equal(liveOrderKind("person_ride"), "ride");
  assert.equal(liveOrderKind("PARCEL"), "parcel");
  assert.equal(liveOrderKind("food"), "food");
  assert.equal(liveOrderKind(null), "food");
});

test("my-orders list: 8 s while push is down, 30 s while healthy, off without live orders or in background", () => {
  assert.equal(myOrdersListPollMs({ appActive: true, hasLiveOrders: true, pushHealthy: false }), 8_000);
  assert.equal(myOrdersListPollMs({ appActive: true, hasLiveOrders: true, pushHealthy: true }), LIVE_CADENCE.pushFallbackMs);
  assert.equal(myOrdersListPollMs({ appActive: true, hasLiveOrders: false, pushHealthy: false }), false);
  assert.equal(myOrdersListPollMs({ appActive: false, hasLiveOrders: true, pushHealthy: false }), false);
});
