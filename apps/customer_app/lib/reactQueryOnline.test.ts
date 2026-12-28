import { test } from "node:test";
import assert from "node:assert/strict";
import { isNetInfoOnline, wireOnlineManager, type NetInfoLikeState } from "./reactQueryOnline";

test("D-6: offline only when NetInfo positively says so", () => {
  assert.equal(isNetInfoOnline({ isConnected: true, isInternetReachable: true }), true);
  assert.equal(isNetInfoOnline({ isConnected: true, isInternetReachable: null }), true, "reachability unknown yet");
  assert.equal(isNetInfoOnline({ isConnected: null }), true);
  assert.equal(isNetInfoOnline(null), true);
  assert.equal(isNetInfoOnline({ isConnected: false, isInternetReachable: null }), false);
  assert.equal(isNetInfoOnline({ isConnected: true, isInternetReachable: false }), false, "Wi-Fi without internet");
});

test("D-6: onlineManager receives every NetInfo change and unsubscribes with it", () => {
  let netInfoListener: ((s: NetInfoLikeState) => void) | null = null;
  let unsubscribed = 0;
  const seen: boolean[] = [];
  let cleanup: (() => void) | undefined;
  const manager = {
    setEventListener(setup: (setOnline: (online: boolean) => void) => (() => void) | undefined) {
      cleanup = setup((online) => seen.push(online));
    },
  };
  const wired = wireOnlineManager(manager, (listener) => {
    netInfoListener = listener;
    return () => {
      unsubscribed += 1;
    };
  });
  assert.equal(wired, true);
  netInfoListener!({ isConnected: false });
  netInfoListener!({ isConnected: true, isInternetReachable: true });
  assert.deepEqual(seen, [false, true]);
  cleanup?.();
  assert.equal(unsubscribed, 1);
});

test("D-6: without NetInfo nothing is wired (React Query keeps its default)", () => {
  let called = false;
  const manager = {
    setEventListener() {
      called = true;
    },
  };
  assert.equal(wireOnlineManager(manager, null), false);
  assert.equal(called, false);
});
