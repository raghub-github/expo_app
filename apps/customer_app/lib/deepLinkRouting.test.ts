import { test } from "node:test";
import assert from "node:assert/strict";
import { routerOpensRestaurantLink } from "./deepLinkRouting";
import { extractRestaurantShareSlug } from "./restaurantShareLink";
import { redirectSystemPath } from "../app/+native-intent";

const restaurantLinks = [
  "https://gatimitra.com/restaurant/biryani-house",
  "https://gatimitra.com/restaurant/biryani%20house?utm=x",
  "gatimitra://restaurant/spice-route",
  "gatimitra://home/merchant/spice-route",
  "https://gatimitra.com/home/merchant/abc123",
];

test("D-7: every restaurant link the root listener would push is already opened by +native-intent", () => {
  for (const url of restaurantLinks) {
    const slug = extractRestaurantShareSlug(url);
    assert.ok(slug, url);
    for (const initial of [true, false]) {
      assert.equal(
        redirectSystemPath({ path: url, initial }),
        `/home/merchant/${encodeURIComponent(slug!)}`,
        `${url} initial=${initial}`,
      );
    }
    assert.equal(routerOpensRestaurantLink(url), true, url);
  }
});

test("D-7: other links still reach the listener", () => {
  for (const url of [
    null,
    undefined,
    "",
    "https://gatimitra.com/address/share/tok123",
    "https://gatimitra.com/ref/ABC123",
    "https://gatimitra.com/restaurant/",
    "https://example.com/menu",
  ]) {
    assert.equal(routerOpensRestaurantLink(url), false, String(url));
  }
});
