import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  androidContentDrawsUnderStatusBar,
  androidWindowAlreadyClearsSystemNav,
} from "./systemChromeInsets";

describe("system chrome insets", () => {
  it("treats a window already below the status bar as not drawing under it", () => {
    assert.equal(
      androidContentDrawsUnderStatusBar({
        platform: "android",
        apiLevel: 34,
        screenHeight: 800,
        windowHeight: 800 - 32 - 48,
        insetsTop: 32,
        statusBarHeight: 32,
      }),
      false
    );
  });

  it("keeps the status-bar inset when the window is edge-to-edge", () => {
    assert.equal(
      androidContentDrawsUnderStatusBar({
        platform: "android",
        apiLevel: 34,
        screenHeight: 800,
        windowHeight: 800,
        insetsTop: 36,
        statusBarHeight: 36,
      }),
      true
    );
  });

  it("keeps the status-bar inset when only the nav bar is outside the window", () => {
    assert.equal(
      androidContentDrawsUnderStatusBar({
        platform: "android",
        apiLevel: 34,
        screenHeight: 800,
        windowHeight: 800 - 48,
        insetsTop: 36,
        statusBarHeight: 36,
      }),
      true
    );
  });

  it("clears the system nav when the window already sits above 3-button navigation", () => {
    assert.equal(
      androidWindowAlreadyClearsSystemNav({
        platform: "android",
        screenHeight: 800,
        windowHeight: 800 - 32 - 48,
        statusBarHeight: 32,
      }),
      true
    );
  });

  it("clears gesture navigation even when it is shorter than the status bar", () => {
    assert.equal(
      androidWindowAlreadyClearsSystemNav({
        platform: "android",
        screenHeight: 800,
        windowHeight: 800 - 24,
        statusBarHeight: 36,
      }),
      true
    );
  });

  it("does not treat an edge-to-edge window as already clearing the system nav", () => {
    assert.equal(
      androidWindowAlreadyClearsSystemNav({
        platform: "android",
        screenHeight: 800,
        windowHeight: 800,
        statusBarHeight: 32,
      }),
      false
    );
  });
});
