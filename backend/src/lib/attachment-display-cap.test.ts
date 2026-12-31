import { test } from "node:test";
import assert from "node:assert/strict";
import { CATEGORY_DISPLAY_CAP, DISPLAY_CAP, defaultDisplayResize } from "./attachment-display-cap.js";

test("category images without a width get the 480 px category cap", () => {
  for (const key of [
    "user-app-categories/FOOD/1775651979249_8e234d38e63d.png",
    "user-app-categories/GROCERY/1788421425523_32d5fab82a2f.PNG",
    "docs/user-app-categories/FOOD/a.jpg",
    "/user-app-categories/FOOD/a.png",
  ]) {
    assert.deepEqual(defaultDisplayResize(key), CATEGORY_DISPLAY_CAP, key);
  }
  assert.equal(CATEGORY_DISPLAY_CAP.width, 480);
  assert.equal(CATEGORY_DISPLAY_CAP.quality, 82);
  assert.equal(CATEGORY_DISPLAY_CAP.fmt, "webp");
});

test("caps are rungs of the proxy width ladder (derivative keys stay shared)", () => {
  const ladder = [64, 96, 128, 160, 200, 240, 320, 400, 480, 640, 800, 1080];
  for (const cap of [DISPLAY_CAP, CATEGORY_DISPLAY_CAP]) {
    assert.ok(ladder.includes(cap.width), String(cap.width));
    assert.ok([60, 72, 82].includes(cap.quality), String(cap.quality));
  }
});

test("other CMS catalogue PNG/JPEG without a width get the 1080 px display cap", () => {
  for (const key of [
    "app-static-assets/customer/customer_auth_logo/1786970538700_ab.png",
    "cxapp-home/grid-first-under-250/hero.jpg",
    "home-ads/merchant/banner.jpeg",
    "docs/app-static-assets/customer/x/y.png",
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
  assert.deepEqual(defaultDisplayResize(key, { original: "0" }), CATEGORY_DISPLAY_CAP);
  assert.equal(defaultDisplayResize("app-static-assets/customer/a.png", { original: "1" }), null);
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
