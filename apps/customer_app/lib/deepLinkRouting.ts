/**
 * D-7: which incoming links Expo Router already opens by itself.
 *
 * `app/+native-intent.ts` rewrites restaurant share links (https://gatimitra.com/restaurant/<slug>,
 * gatimitra://restaurant/<slug>, …/home/merchant/<slug>) to `/home/merchant/<slug>` for both cold
 * and warm starts (expo-router applies redirectSystemPath to the initial URL and to every `url`
 * event). The root Linking listener used to `router.push` the same store page again, so Back
 * showed the same store twice. The listener now skips links the router already opened.
 */

import { extractRestaurantShareSlug, isRestaurantSharePath } from "@/lib/restaurantShareLink";

/** True when +native-intent turns this URL into the store page (so the listener must not push it). */
export function routerOpensRestaurantLink(url: string | null | undefined): boolean {
  if (!url) return false;
  return isRestaurantSharePath(url) && !!extractRestaurantShareSlug(url);
}
