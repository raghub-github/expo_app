import { test } from "node:test";
import assert from "node:assert/strict";
import { DISPLAY_CAP, defaultDisplayResize } from "./attachment-display-cap.js";

test("CMS catalogue PNG/JPEG without a width get the display cap", () => {
  for (const key of [
    "user-app-categories/FOOD/1775651979249_8e234d38e63d.png",
    "user-app-categories/GROCERY/1788421425523_32d5fab82a2f.PNG",
    "app-static-assets/customer/customer_auth_logo/1786970538700_ab.png",
    "cxapp-home/grid-first-under-250/hero.jpg",
    "home-ads/merchant/banner.jpeg",
    "docs/app-static-assets/customer/x/y.png",
    "/user-app-categories/FOOD/a.png",
  ]) {
    assert.deepEqual(defaultDisplayResize(key), DISPLAY_CAP, key);
  }
  assert.equal(DISPLAY_CAP.width, 1080);
  assert.equal(DISPLAY_CAP.fmt, "webp");
});

test("original=1 always returns the uploaded bytes", () => {
  const key = "user-app-categories/FOOD/a.png";
  assert.equal(defaultDisplayResize(key, { original: "1" }), null);
  assert.equal(defaultDisplayResize(key, { original: "true" }), null);
  assert.deepEqual(defaultDisplayResize(key, { original: "0" }), DISPLAY_CAP);
});

test("merchant uploads, menu photos, documents and derivatives are never capped", () => {
  for (const key of [
    "merchant-menu/stores/12/item.png",
    "docs/merchants/1/stores/GMMC0001/onboarding/assets/banner/banner.png",
    "merchants/1/documents/pan.jpg",
    "customers/profile-images/9/avatar.jpg",
    "tickets/attachments/77/photo.png",
    "_derivatives/v1/w1080q82/user-app-categories/FOOD/a.png.webp",
    "",
  ]) {
    assert.equal(defaultDisplayResize(key), null, key);
  }
});

test("animated-capable or non-raster formats keep the original", () => {
  for (const key of [
    "user-app-categories/FOOD/a.webp",
    "app-static-assets/customer/splash/anim.gif",
    "app-static-assets/customer/lottie/anim.json",
    "app-static-assets/customer/video/intro.mp4",
    "app-static-assets/customer/icon.svg",
    "app-static-assets/customer/no-extension",
  ]) {
    assert.equal(defaultDisplayResize(key), null, key);
  }
});
