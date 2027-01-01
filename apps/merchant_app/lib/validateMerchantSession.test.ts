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
mock.module("@/config/env", { namedExports: { getConfig: () => ({ apiBaseUrl: "https://api.example.invalid" }) } });
mock.module("@/lib/merchantSessionStorage", {
  namedExports: { readMerchantAccessToken: async () => null, readMerchantTokenExpiresAt: async () => null },
});
mock.module("@/services/merchantSessionRefresh", {
  namedExports: { refreshMerchantSessionIfNeeded: async () => null },
});

const load = () => import("./validateMerchantSession");

test("parsePartnerData requires parent id + parent_merchant_id", async () => {
  const { hasValidMerchantIdentity, parsePartnerData } = await load();
  assert.equal(parsePartnerData(null), null);
  assert.equal(parsePartnerData({}), null);
  assert.equal(parsePartnerData({ parent: { id: 1 } }), null);
  assert.equal(parsePartnerData({ parent: { id: 1, parent_merchant_id: "  " } }), null);

  const ok = parsePartnerData({
    parent: {
      id: 1,
      parent_merchant_id: "MP_1",
      parent_name: "A",
      owner_name: "B",
      registered_phone: "+911234567890",
    },
    childStores: [],
  });
  assert.ok(ok);
  assert.equal(ok!.parent.parent_merchant_id, "MP_1");
  assert.equal(hasValidMerchantIdentity(ok), true);
  assert.equal(hasValidMerchantIdentity(null), false);
});
