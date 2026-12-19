import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkoutContentDrawsUnderStatusBar,
  resolveCheckoutHeaderTopPadding,
} from "./checkoutHeaderInset";

describe("checkout header top inset", () => {
  it("does not repeat the status-bar height when the Android window already sits below it", () => {
    assert.equal(
      checkoutContentDrawsUnderStatusBar({
        platform: "android",
        apiLevel: 34,
        screenHeight: 800,
        windowHeight: 800 - 32 - 48,
        insetsTop: 32,
        statusBarHeight: 32,
      }),
      false
    );
    assert.equal(
      resolveCheckoutHeaderTopPadding({
        insetsTop: 32,
        isSheet: false,
        platform: "android",
        apiLevel: 34,
        screenHeight: 800,
        windowHeight: 720,
        statusBarHeight: 32,
      }),
      8
    );
  });

  it("clears the status bar when Android content is edge-to-edge", () => {
    assert.equal(
      resolveCheckoutHeaderTopPadding({
        insetsTop: 36,
        isSheet: false,
        platform: "android",
        apiLevel: 34,
        screenHeight: 800,
        windowHeight: 800,
        statusBarHeight: 36,
      }),
      44
    );
  });

  it("clears the status bar on Android 15 edge-to-edge windows", () => {
    assert.equal(
      resolveCheckoutHeaderTopPadding({
        insetsTop: 40,
        isSheet: false,
        platform: "android",
        apiLevel: 35,
        screenHeight: 800,
        windowHeight: 752,
        statusBarHeight: 40,
      }),
      48
    );
  });

  it("keeps the iOS header below the status bar", () => {
    assert.equal(
      resolveCheckoutHeaderTopPadding({
        insetsTop: 47,
        isSheet: false,
        platform: "ios",
        apiLevel: 0,
        screenHeight: 844,
        windowHeight: 844,
        statusBarHeight: 0,
      }),
      55
    );
  });

  it("does not add status-bar height inside the checkout sheet", () => {
    assert.equal(
      resolveCheckoutHeaderTopPadding({
        insetsTop: 40,
        isSheet: true,
        platform: "android",
        apiLevel: 35,
        screenHeight: 800,
        windowHeight: 800,
        statusBarHeight: 40,
      }),
      10
    );
  });
});
