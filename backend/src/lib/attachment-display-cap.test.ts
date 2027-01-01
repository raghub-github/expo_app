import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CATEGORY_DISPLAY_CAP,
  DISPLAY_CAP,
  STOREFRONT_DISPLAY_CAP,
  defaultDisplayResize,
  displayCapSourceDecision,
} from "./attachment-display-cap.js";

test("category images without a width get the 480 px category cap", () => {
  for (const key of [
    "user-app-categories/FOOD/1775651979249_8e234d38e63d.png",
    "user-app-categories/GROCERY/1788421425523_32d5fab82a2f.PNG",
    "docs/user-app-categories/FOOD/a.jpg",
    "/user-app-categories/FOOD/a.png",
    // Real case: a .webp key that holds a PNG; animation is checked on the decoded image.
    "user-app-categories/FOOD/1783144505440_a7028f1b857f.webp",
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
    "app-static-assets/customer/banner.WEBP",
  ]) {
    assert.deepEqual(defaultDisplayResize(key), DISPLAY_CAP, key);
  }
  assert.equal(DISPLAY_CAP.width, 1080);
  assert.equal(DISPLAY_CAP.fmt, "webp");
});

test("app icons and small tiles get the tile size, banners and heroes keep the large one", () => {
  for (const name of ["home_service_food", "search_veg_meal", "shop_product_7", "ride_auto", "ride_cab_premium", "ride_map_cab"]) {
    const key = `app-static-assets/customer/customer_${name}/1_a.png`;
    assert.deepEqual(defaultDisplayResize(key), CATEGORY_DISPLAY_CAP, key);
  }
  for (const name of ["home_promo_offer", "home_brand_banner", "ride_banner", "ride_bottom_banner", "ride_waiting_hero", "store_long_distance_sheet"]) {
    const key = `app-static-assets/customer/customer_${name}/1_a.png`;
    assert.deepEqual(defaultDisplayResize(key), DISPLAY_CAP, key);
  }
});

test("original=1 always returns the uploaded bytes", () => {
  const key = "user-app-categories/FOOD/a.png";
  assert.equal(defaultDisplayResize(key, { original: "1" }), null);
  assert.equal(defaultDisplayResize(key, { original: "true" }), null);
  assert.deepEqual(defaultDisplayResize(key, { original: "0" }), CATEGORY_DISPLAY_CAP);
  assert.equal(defaultDisplayResize("app-static-assets/customer/a.png", { original: "1" }), null);
});

test("store-front photos get the same 800 px file the app's list cards ask for", () => {
  for (const key of [
    "merchant-menu/stores/GMMC0001/items/ABC/images/0b1c.jpg",
    "merchant-menu/stores/GMMC0001/items/ABC/images/0b1c.PNG",
    "docs/merchants/1/stores/GMMC0001/onboarding/assets/banner/banner_1.png",
    "docs/merchants/1/stores/GMMC0001/onboarding/assets/banner/banner_1",
    "docs/merchants/1/stores/GMMC0001/assets/banners/b.jpeg",
    "merchants/1/stores/GMMC0001/assets/gallery/g.webp",
    "docs/docs/merchants/1/stores/GMMC0001/assets/gallery/g.jpeg",
    "merchants/1/draft/onboarding/assets/logo/l.png",
  ]) {
    assert.deepEqual(defaultDisplayResize(key), STOREFRONT_DISPLAY_CAP, key);
    assert.equal(defaultDisplayResize(key, { original: "1" }), null, `${key} original`);
  }
  assert.deepEqual(STOREFRONT_DISPLAY_CAP, { width: 800, quality: 72, fmt: "webp" });
});

test("menu-card scans, documents, store video and derivatives are never capped", () => {
  for (const key of [
    "merchant-menu/stores/12/item.png",
    "merchant-menu/stores/12/items/5/images/clip.mp4",
    "docs/merchants/1/stores/GMMC0001/onboarding/menu/menu_page.jpg",
    "docs/merchants/1/stores/GMMC0001/menu/page.png",
    "docs/merchants/1/stores/GMMC0001/onboarding/documents/pan.jpg",
    "docs/merchants/1/stores/GMMC0001/assets/gallery/tour.mp4",
    "docs/merchants/1/stores/GMMC0001/assets/gallery/anim.gif",
    "merchants/1/documents/pan.jpg",
    "customers/profile-images/9/avatar.jpg",
    "tickets/attachments/77/photo.png",
    "_derivatives/v1/w1080q82/user-app-categories/FOOD/a.png.webp",
    "",
  ]) {
    assert.equal(defaultDisplayResize(key), null, key);
  }
});

test("GIF, Lottie, video, SVG and extension-less keys keep the original", () => {
  for (const key of [
    "app-static-assets/customer/splash/anim.gif",
    "app-static-assets/customer/lottie/anim.json",
    "app-static-assets/customer/video/intro.mp4",
    "app-static-assets/customer/icon.svg",
    "app-static-assets/customer/no-extension",
  ]) {
    assert.equal(defaultDisplayResize(key), null, key);
  }
});

test("display-cap source decision: stills resize, animated WebP is kept as uploaded", () => {
  assert.equal(displayCapSourceDecision({ format: "png" }), "resize");
  assert.equal(displayCapSourceDecision({ format: "png", pages: 1 }), "resize");
  assert.equal(displayCapSourceDecision({ format: "webp", pages: 1 }), "resize");
  assert.equal(displayCapSourceDecision({ format: "jpeg", pages: undefined }), "resize");
  assert.equal(displayCapSourceDecision(null), "resize");
  assert.equal(displayCapSourceDecision(undefined), "resize");
  assert.equal(displayCapSourceDecision({ format: "webp", pages: 2 }), "copy-original");
  assert.equal(displayCapSourceDecision({ format: "WEBP", pages: 12 }), "copy-original");
  assert.equal(displayCapSourceDecision({ format: "gif", pages: 3 }), "serve-original");
  assert.equal(displayCapSourceDecision({ format: "png", pages: 2 }), "serve-original");
});

test("real sharp metadata: animated WebP is detected, a PNG named .webp is a still", async () => {
  const sharp = (await import("sharp")).default;
  const frame = (bg: string) =>
    sharp({ create: { width: 8, height: 8, channels: 4, background: bg } }).png().toBuffer();
  const [red, green] = await Promise.all([frame("#ff0000"), frame("#00ff00")]);

  const animated = await sharp([red, green], { join: { animated: true } }).webp().toBuffer();
  const animatedInfo = await sharp(animated, { failOn: "none" }).metadata();
  assert.equal(animatedInfo.pages, 2);
  assert.equal(displayCapSourceDecision(animatedInfo), "copy-original");

  // PNG bytes (what the production .webp category key holds) and a still WebP.
  assert.equal(displayCapSourceDecision(await sharp(red, { failOn: "none" }).metadata()), "resize");
  const stillWebp = await sharp(red).webp().toBuffer();
  assert.equal(displayCapSourceDecision(await sharp(stillWebp, { failOn: "none" }).metadata()), "resize");
});
