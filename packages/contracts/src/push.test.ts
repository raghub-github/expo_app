import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isExpoPushTokenString,
  merchantStorePushTopic,
  rolePushTopic,
  PushRegisterBodySchema,
  PushUnregisterBodySchema,
  PUSH_OS_NAME_MAX,
  normalizePushOsName,
} from "./push.js";

describe("push contracts", () => {
  it("accepts dual-token register body", () => {
    const parsed = PushRegisterBodySchema.safeParse({
      expo_push_token: "ExponentPushToken[abc]",
      device_type: "android",
      native_push_token: "native-fcm-token-value",
      native_token_type: "fcm",
      store_id: 12,
    });
    assert.equal(parsed.success, true);
  });

  it("keeps the registration when an OEM build reports a long os_name", () => {
    // Shape of a real OEM Build.VERSION.BASE_OS fingerprint (synthetic values), 70+ characters.
    const fingerprint = "BRAND/model_xx/device:13/TP1A.220905.001/1700000000000:user/release-keys";
    assert.ok(fingerprint.length > 30);
    const parsed = PushRegisterBodySchema.safeParse({
      expo_push_token: "ExponentPushToken[abc]",
      device_type: "android",
      os_name: fingerprint,
    });
    assert.equal(parsed.success, true);
    assert.equal(normalizePushOsName(fingerprint)?.length, PUSH_OS_NAME_MAX);
  });

  it("normalises os_name for storage", () => {
    assert.equal(normalizePushOsName("  Android  "), "Android");
    assert.equal(normalizePushOsName("   "), null);
    assert.equal(normalizePushOsName(null), null);
    assert.equal(normalizePushOsName(undefined), null);
  });

  it("still rejects an absurd os_name (oversized payload guard)", () => {
    const parsed = PushRegisterBodySchema.safeParse({
      expo_push_token: "ExponentPushToken[abc]",
      device_type: "android",
      os_name: "x".repeat(257),
    });
    assert.equal(parsed.success, false);
  });

  it("accepts unregister body", () => {
    const parsed = PushUnregisterBodySchema.safeParse({
      expo_push_token: "ExponentPushToken[abc]",
      native_push_token: "native-fcm-token-value",
    });
    assert.equal(parsed.success, true);
  });

  it("builds role and store topics", () => {
    assert.equal(rolePushTopic("customer"), "app_customer");
    assert.equal(rolePushTopic("rider"), "app_rider");
    assert.equal(rolePushTopic("merchant"), "app_merchant");
    assert.equal(merchantStorePushTopic(7), "merchant_store_7");
  });

  it("guards Expo tokens from FCM topic APIs", () => {
    assert.equal(isExpoPushTokenString("ExponentPushToken[x]"), true);
  });
});
