/**
 * Rider file ownership: the server only deletes or re-signs keys inside the caller's own
 * `riders/<id>/` folder, and onboarding endpoints only act for the rider who is signed in.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isOwnRiderRequest } from "./rider-auth-binding.js";

test("isRiderOwnedStorageKey: own folder only, no traversal, no prefix confusion", async (t) => {
  t.mock.module("../db/client.js", { namedExports: { getDb: () => ({}) } });
  t.mock.module("../services/r2/r2Service.js", { namedExports: { deleteFromR2: async () => {} } });
  const { isRiderOwnedStorageKey } = await import(`./rider-document-r2-keys.js?t=${Math.random()}`);
  assert.equal(isRiderOwnedStorageKey(1002, "riders/1002/documents/dl/front.jpg"), true);
  assert.equal(isRiderOwnedStorageKey("1002", "riders/1002/documents/selfie/1767.jpg"), true);
  assert.equal(isRiderOwnedStorageKey(1002, "riders/1001/documents/dl/front.jpg"), false);
  assert.equal(isRiderOwnedStorageKey(1002, "riders/10021/documents/dl/front.jpg"), false);
  assert.equal(isRiderOwnedStorageKey(1002, "riders/1002/../1001/documents/dl/front.jpg"), false);
  assert.equal(isRiderOwnedStorageKey(1002, "riders%2F1002%2F..%2F1001%2Fx.jpg"), false);
  assert.equal(isRiderOwnedStorageKey(1002, "merchant-menu/stores/GMMC1/items/1/images/a.jpg"), false);
  assert.equal(isRiderOwnedStorageKey(1002, "verification/cashfree/verif_1/x.jpg"), false);
  assert.equal(isRiderOwnedStorageKey(1002, null), false);
  assert.equal(isRiderOwnedStorageKey(0, "riders/0/x.jpg"), false);
});

test("deleteReplacedR2Keys never deletes outside the owning rider's folder", async (t) => {
  const deleted: string[] = [];
  t.mock.module("../db/client.js", { namedExports: { getDb: () => ({}) } });
  t.mock.module("../services/r2/r2Service.js", {
    namedExports: { deleteFromR2: async (k: string) => void deleted.push(k) },
  });
  const { deleteReplacedR2Keys } = await import(`./rider-document-r2-keys.js?t=${Math.random()}`);
  await deleteReplacedR2Keys(
    [
      "riders/1002/documents/dl/old.jpg",
      "riders/1002/documents/dl/front.jpg", // kept (still in use)
      "riders/1001/documents/aadhaar/front.jpg", // planted foreign key
      "merchant-menu/stores/GMMC1/items/1/images/a.jpg", // planted catalogue key
      "riders/1002/../1001/documents/dl/front.jpg",
    ],
    ["riders/1002/documents/dl/front.jpg"],
    1002,
  );
  assert.deepEqual(deleted, ["riders/1002/documents/dl/old.jpg"]);
});

test("onboarding acts only for the signed-in rider (customer/merchant tokens never qualify)", () => {
  assert.equal(isOwnRiderRequest({ role: "rider", sub: "usr_1002" }, 1002), true);
  assert.equal(isOwnRiderRequest({ role: "rider", sub: "usr_1002" }, 1001), false);
  assert.equal(isOwnRiderRequest({ role: "customer", sub: "GM100123" }, 100123), false);
  assert.equal(isOwnRiderRequest({ role: "merchant", sub: "1002" }, 1002), false);
  assert.equal(isOwnRiderRequest({ role: "rider", sub: "usr_abc" }, 1002), false);
  assert.equal(isOwnRiderRequest(undefined, 1002), false);
  assert.equal(isOwnRiderRequest({ role: "rider", sub: "usr_1002" }, Number.NaN), false);
});
