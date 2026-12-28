import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PUBLIC_DERIVATIVE_CACHE_CONTROL,
  SIGNED_REDIRECT_CACHE_CONTROL,
  isUsablePublicBucketBase,
  planDerivativeRedirect,
  publicObjectUrl,
} from "./r2-derivative-redirect.js";

const KEY = "_derivatives/v1/w240q72/merchant-stores/12/banner image.jpg.webp";

test("the private S3 API endpoint is never used for unsigned redirects", () => {
  for (const base of [
    "https://0123456789abcdef.r2.cloudflarestorage.com/gm-bucket",
    "https://0123456789abcdef.r2.cloudflarestorage.com",
    "https://ACCOUNT.R2.CLOUDFLARESTORAGE.COM/bucket/",
    "https://0123456789abcdef.eu.r2.cloudflarestorage.com/bucket",
  ]) {
    assert.equal(isUsablePublicBucketBase(base), false, base);
    const plan = planDerivativeRedirect(base, KEY);
    assert.equal(plan.kind, "signed", base);
    assert.equal(plan.cacheControl, SIGNED_REDIRECT_CACHE_CONTROL);
  }
});

test("missing, malformed or plain-http bases fall back to a signed URL", () => {
  for (const base of [undefined, null, "", "   ", "not a url", "http://cdn.example.com"]) {
    assert.equal(isUsablePublicBucketBase(base), false, String(base));
    assert.equal(planDerivativeRedirect(base, KEY).kind, "signed", String(base));
  }
});

test("a real public bucket domain gets a permanent, week-cacheable URL", () => {
  for (const base of ["https://pub-0123456789abcdef.r2.dev", "https://cdn.example.com/", "https://cdn.example.com/media"]) {
    assert.equal(isUsablePublicBucketBase(base), true, base);
    const plan = planDerivativeRedirect(base, KEY);
    assert.equal(plan.kind, "public");
    assert.equal(plan.cacheControl, PUBLIC_DERIVATIVE_CACHE_CONTROL);
    if (plan.kind === "public") {
      assert.ok(!plan.url.includes("//_derivatives"), plan.url);
      assert.ok(plan.url.endsWith("/_derivatives/v1/w240q72/merchant-stores/12/banner%20image.jpg.webp"), plan.url);
    }
  }
});

test("a signed redirect is never cached longer than the 5-minute signature margin", () => {
  const maxAge = Number(SIGNED_REDIRECT_CACHE_CONTROL.match(/max-age=(\d+)/)?.[1]);
  assert.ok(maxAge > 0 && maxAge <= 300, SIGNED_REDIRECT_CACHE_CONTROL);
  assert.ok(!/immutable|public/.test(SIGNED_REDIRECT_CACHE_CONTROL));
});

test("publicObjectUrl joins without double slashes and encodes each segment", () => {
  assert.equal(publicObjectUrl("https://cdn.example.com//", "/a b/c#d.webp"), "https://cdn.example.com/a%20b/c%23d.webp");
});
