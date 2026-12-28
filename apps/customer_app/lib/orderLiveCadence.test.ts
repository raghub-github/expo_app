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
  RIDE_FARE_POLL_WINDOW_MS,
  rideFareAutoCheckRemainingMs,
  rideFarePendingPollMs,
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

const MIN = 60_000;

test("ride fare pending: bounded schedule 3 s → 10 s → 30 s → stop after 30 min", () => {
  assert.equal(rideFarePendingPollMs(0), 3_000);
  assert.equal(rideFarePendingPollMs(3 * MIN - 1), 3_000);
  assert.equal(rideFarePendingPollMs(3 * MIN), 10_000);
  assert.equal(rideFarePendingPollMs(10 * MIN - 1), 10_000);
  assert.equal(rideFarePendingPollMs(10 * MIN), 30_000);
  assert.equal(rideFarePendingPollMs(30 * MIN - 1), 30_000);
  assert.equal(rideFarePendingPollMs(30 * MIN), false);
  assert.equal(rideFarePendingPollMs(6 * 60 * MIN), false);
  assert.equal(RIDE_FARE_POLL_WINDOW_MS, 30 * MIN);
});

test("ride fare pending: missing / negative / NaN elapsed means a fresh window (fastest step)", () => {
  assert.equal(rideFarePendingPollMs(undefined), 3_000);
  assert.equal(rideFarePendingPollMs(null), 3_000);
  assert.equal(rideFarePendingPollMs(-5_000), 3_000);
  assert.equal(rideFarePendingPollMs(Number.NaN), 3_000);
});

test("ride fare pending: the order screen follows the window and still stops when hidden", () => {
  const base = { kind: "ride" as const, terminal: true, rideFarePending: true };
  for (const pushHealthy of [true, false]) {
    assert.equal(orderDetailPollMs({ ...base, pushHealthy, ...visible, rideFareWindowElapsedMs: 0 }), 3_000);
    assert.equal(orderDetailPollMs({ ...base, pushHealthy, ...visible, rideFareWindowElapsedMs: 5 * MIN }), 10_000);
    assert.equal(orderDetailPollMs({ ...base, pushHealthy, ...visible, rideFareWindowElapsedMs: 20 * MIN }), 30_000);
    // The old behaviour polled every 3 s forever; now the poll stops.
    assert.equal(orderDetailPollMs({ ...base, pushHealthy, ...visible, rideFareWindowElapsedMs: 31 * MIN }), false);
    assert.equal(
      orderDetailPollMs({ ...base, pushHealthy, appActive: false, screenFocused: true, rideFareWindowElapsedMs: 0 }),
      false,
    );
  }
  // A paid / non-ride order never uses the fare schedule.
  assert.equal(
    orderDetailPollMs({ kind: "food", pushHealthy: false, ...visible, terminal: true, rideFarePending: true, rideFareWindowElapsedMs: 0 }),
    false,
  );
});

test("ride fare pending: time left before automatic checking stops", () => {
  assert.equal(rideFareAutoCheckRemainingMs(0), 30 * MIN);
  assert.equal(rideFareAutoCheckRemainingMs(29 * MIN), MIN);
  assert.equal(rideFareAutoCheckRemainingMs(30 * MIN), 0);
  assert.equal(rideFareAutoCheckRemainingMs(45 * MIN), 0);
  assert.equal(rideFareAutoCheckRemainingMs(undefined), 30 * MIN);
});
