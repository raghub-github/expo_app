/**
 * One photo, one file: what decides how many bytes a phone downloads for an image.
 * Run: node --import tsx --experimental-test-module-mocks --test lib/imageSizing.test.ts
 */
import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;

const prefetched: string[] = [];
mock.module("react-native", {
  namedExports: {
    PixelRatio: { get: () => 3 },
    Platform: { OS: "android" },
    Dimensions: { get: () => ({ width: 392, height: 850 }) },
  },
});
mock.module("@/config/env", {
  namedExports: { getConfig: () => ({ apiBaseUrl: "https://api.example.invalid" }) },
});
mock.module("expo-image", {
  namedExports: {
    Image: {
      prefetch: async (uris: string | string[]) => {
        prefetched.push(...(Array.isArray(uris) ? uris : [uris]));
        return true;
      },
    },
  },
});

const proxy = (key: string) => `https://api.example.invalid/v1/attachments/proxy?key=${encodeURIComponent(key)}`;
const dish = (n: number) => proxy(`merchant-menu/stores/S1/items/I${n}/images/a.jpg`);
const width = (u: string | null | undefined) => new URL(u ?? "").searchParams.get("w");

const sizing = () => import("./imageSizing");
const network = () => import("./networkQuality");

beforeEach(async () => {
  prefetched.length = 0;
  (await network()).useNetworkQualityStore.getState().setTierForTests("4g");
});

test("Wi-Fi and 4G ask for the same file, so leaving Wi-Fi downloads nothing again", async () => {
  const { sizedImageUrl } = await sizing();
  const store = (await network()).useNetworkQualityStore.getState();
  store.setTierForTests("wifi");
  const onWifi = sizedImageUrl(dish(1), 128);
  store.setTierForTests("4g");
  assert.equal(sizedImageUrl(dish(1), 128), onWifi);
  assert.equal(width(onWifi), "320");
});

test("a photo already requested at 4G quality keeps its URL when the link drops to 3G", async () => {
  const { sizedImageUrl } = await sizing();
  const store = (await network()).useNetworkQualityStore.getState();
  const first = sizedImageUrl(dish(2), 128);
  store.setTierForTests("3g");
  assert.equal(sizedImageUrl(dish(2), 128), first, "same file, no second download");
  const fresh = sizedImageUrl(dish(3), 128);
  assert.equal(width(fresh), "200", "a photo first seen on 3G still gets the smaller file");
  store.setTierForTests("wifi");
  assert.equal(width(sizedImageUrl(dish(3), 128)), "320", "and sharpens once the link is good");
});

test("signed private photos keep their signature when sized", async () => {
  const { displayImageUri, IMAGE_SLOT_PT } = await sizing();
  const u = new URL(displayImageUri(`${proxy("riders/1/selfie.jpg")}&exp=1999999999&sig=abc_DEF-1`, IMAGE_SLOT_PT.thumb) ?? "");
  assert.equal(u.searchParams.get("exp"), "1999999999");
  assert.equal(u.searchParams.get("sig"), "abc_DEF-1");
  assert.equal(u.searchParams.get("w"), "128");
});

test("local files, other hosts and empty values are left alone", async () => {
  const { displayImageUri } = await sizing();
  assert.equal(displayImageUri("file:///door.jpg", 64), "file:///door.jpg");
  assert.equal(displayImageUri("https://lh3.example.invalid/a=s96", 64), "https://lh3.example.invalid/a=s96");
  assert.equal(displayImageUri(null, 64), undefined);
  assert.equal(displayImageUri("  ", 64), undefined);
});

test("list warm-up downloads display-sized banners only: no originals and no hidden gallery photos", async () => {
  const { prefetchMerchantCardImages } = await import("./imageEngine");
  const merchants = [1, 2, 3].map((n) => ({
    id: `S${n}`,
    banner_url: proxy(`merchants/${n}/stores/S${n}/assets/banner/b.png`),
    galleryImages: [1, 2, 3, 4].map((g) => proxy(`merchants/${n}/stores/S${n}/assets/gallery/${g}.png`)),
  }));
  prefetchMerchantCardImages(merchants);
  await new Promise((r) => setTimeout(r, 600)); // longer than the old delayed gallery pass
  assert.equal(prefetched.length, 3, prefetched.join("\n"));
  for (const u of prefetched) {
    assert.equal(width(u), "800");
    assert.ok(!u.includes("gallery"), u);
  }
});
