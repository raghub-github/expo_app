/**
 * Category art must be requested as one display-sized WebP, never the upload.
 * Run: node --import tsx --experimental-test-module-mocks --test lib/categoryImageUrl.test.ts
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";

(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;

mock.module("react-native", { namedExports: { PixelRatio: { get: () => 3 }, Platform: { OS: "android" } } });
mock.module("@/config/env", {
  namedExports: { getConfig: () => ({ apiBaseUrl: "https://api.example.invalid" }) },
});

const load = () => import("./categoryImageUrl");

const ORIGINAL =
  "https://api.example.invalid/v1/attachments/proxy?key=user-app-categories%2FFOOD%2F1775651979249_8e234d38e63d.png";

test("a category proxy URL becomes a 200 px q72 WebP (100 pt at the 2x cap)", async () => {
  const { categoryImageDisplayUrl, CATEGORY_IMAGE_WIDTH_PT } = await load();
  assert.equal(CATEGORY_IMAGE_WIDTH_PT, 100);
  const sized = categoryImageDisplayUrl(ORIGINAL);
  assert.ok(sized);
  const u = new URL(sized);
  assert.equal(u.searchParams.get("key"), "user-app-categories/FOOD/1775651979249_8e234d38e63d.png");
  assert.equal(u.searchParams.get("w"), "200");
  assert.equal(u.searchParams.get("q"), "72");
  assert.equal(u.searchParams.get("f"), "webp");
});

test("relative proxy paths and bare keys resolve to the same sized URL", async () => {
  const { categoryImageDisplayUrl } = await load();
  const sized = categoryImageDisplayUrl(ORIGINAL);
  assert.equal(
    categoryImageDisplayUrl("/api/attachments/proxy?key=user-app-categories%2FFOOD%2F1775651979249_8e234d38e63d.png"),
    sized
  );
  assert.equal(categoryImageDisplayUrl("user-app-categories/FOOD/1775651979249_8e234d38e63d.png"), sized);
});

test("sizing is idempotent, so the rail, prefetch and file cache share one cache key", async () => {
  const { categoryImageDisplayUrl } = await load();
  const once = categoryImageDisplayUrl(ORIGINAL);
  assert.equal(categoryImageDisplayUrl(once), once);
});

test("local files, inline images, empty values and foreign URLs are left alone", async () => {
  const { categoryImageDisplayUrl } = await load();
  assert.equal(categoryImageDisplayUrl("file:///data/cache/gm_category_imgs/a.png"), "file:///data/cache/gm_category_imgs/a.png");
  assert.equal(categoryImageDisplayUrl("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
  assert.equal(categoryImageDisplayUrl(""), null);
  assert.equal(categoryImageDisplayUrl(null), null);
  assert.equal(categoryImageDisplayUrl("https://cdn.example.org/a.png"), "https://cdn.example.org/a.png");
});
