import { mock, test } from "node:test";
import assert from "node:assert/strict";

// The module also talks to the device. Only its pure helpers are tested here, so the
// native packages (which Node cannot load) are replaced.
(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
mock.module("react-native", {
  namedExports: {
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    Platform: { OS: "android", select: (o: Record<string, unknown>) => o.android ?? o.default },
    NativeModules: {},
    Vibration: { vibrate() {}, cancel() {} },
  },
});
const noop = () => undefined;
mock.module("@gatimitra/expo-push-kit", {
  namedExports: Object.fromEntries(
    [
      "claimNativeOrderAlert",
      "extractAlertSessionId",
      "getActiveNativeOrderAlert",
      "isNativeOrderAlertAudiblyActive",
      "isNativeOrderAlertAvailable",
      "merchantAlertSessionId",
      "muteAllNativeOrderAlerts",
      "muteNativeOrderAlert",
      "startNativeOrderAlert",
      "stopNativeOrderAlert",
    ].map((name) => [name, noop])
  ),
});
mock.module("@/lib/secureStore", {
  namedExports: { getItemAsync: async () => null, setItemAsync: async () => undefined, deleteItemAsync: async () => undefined },
});
mock.module("@/lib/playOrderAlertSound", {
  namedExports: {
    isOrderAlertSoundPlaying: () => false,
    playIncomingOrderAlert: async () => false,
    resolveIncomingOrderChimeUrl: () => null,
    stopOrderAlertSound: async () => undefined,
  },
});
mock.module("@/lib/orderAlertTerminalRetirement", {
  namedExports: { isOrderAlertGloballyRetired: () => false, isTerminalAlertStopReason: () => false, retireTerminalOrderAlert: noop },
});
mock.module("@/lib/merchantNavigation", { namedExports: { extractMerchantFoodOrderIdFromPush: () => null } });
mock.module("@/lib/newOrderAlertSoundDedupe", { namedExports: { claimNewOrderAlertSound: () => true } });
mock.module("@/lib/deviceOrderAlerts", { namedExports: { volumeStepTo01: (n: number) => n } });
mock.module("@/lib/resolveAlertSoundUrl", { namedExports: { normalizeAlertSoundSlots: (v: unknown) => v } });
mock.module("@/lib/merchantNewOrderChannel", { namedExports: { isMerchantNewOrderPushData: () => false } });

const load = () => import("./newOrderAlertManager");

test("estimateCompletedRepeats credits wall-clock passes", async () => {
  const { estimateCompletedRepeats } = await load();
  const startedAt = 1_000_000;
  assert.equal(
    estimateCompletedRepeats({
      startedAt,
      now: startedAt + 100,
      configuredRepeats: 3,
      clipMs: 2500,
    }),
    0
  );
  assert.equal(
    estimateCompletedRepeats({
      startedAt,
      now: startedAt + 2600,
      configuredRepeats: 3,
      clipMs: 2500,
    }),
    1
  );
});

test("assumeOsPlayedOnce never forces completion beyond configured repeats", async () => {
  const { estimateCompletedRepeats } = await load();
  const startedAt = 1_000_000;
  assert.equal(
    estimateCompletedRepeats({
      startedAt,
      now: startedAt,
      configuredRepeats: 1,
      clipMs: 2500,
      assumeOsPlayedOnce: true,
    }),
    1
  );
  assert.equal(
    estimateCompletedRepeats({
      startedAt,
      now: startedAt + 10_000,
      configuredRepeats: 2,
      clipMs: 2500,
      assumeOsPlayedOnce: true,
    }),
    2
  );
});
