import type { MerchantSummary } from "@/services/merchant.service";
import { foodListCardPrefetchWidth, foodRailCardPrefetchWidth, prefetchMerchantPrimaryBanners } from "@/lib/imageEngine";
import { resolveMerchantBannerUri } from "@/lib/merchantBanner";
import { warmMerchantHeroImage, prefetchMerchantHeroImageUri } from "@/lib/merchantHeroWarmCache";
import { readSyncMerchantsList } from "@/lib/merchantsListCache";
import { useLocationStore } from "@/store/locationStore";
import { useDietaryPreferenceStore } from "@/store/dietaryPreferenceStore";

/**
 * Warm the primary banners for list screens. Gallery photos are not warmed: list cards
 * only ever show the banner, so those downloads were never displayed.
 */
export function prefetchMerchantBanners(merchants: MerchantSummary[]) {
  for (const m of merchants.slice(0, 16)) {
    const banner = resolveMerchantBannerUri(m);
    if (banner) warmMerchantHeroImage(m.id, banner);
  }
  prefetchMerchantPrimaryBanners(merchants, { limit: 24 });
}

/** Jump visible store banners to the front — Food tap / food-home mount. */
export function prioritizeVisibleMerchantBanners(limit = 12): void {
  const coords = useLocationStore.getState().coords;
  if (coords?.latitude == null || coords?.longitude == null) return;
  const vegOnly = useDietaryPreferenceStore.getState().vegOnly;
  const list =
    readSyncMerchantsList(coords.latitude, coords.longitude, vegOnly) ??
    readSyncMerchantsList(coords.latitude, coords.longitude, false);
  if (!list?.length) return;
  // Immediate Image.prefetch (not queue) so first paint hits memory-disk.
  for (const m of list.slice(0, limit)) {
    const banner = resolveMerchantBannerUri(m);
    if (!banner) continue;
    warmMerchantHeroImage(m.id, banner);
    prefetchMerchantHeroImageUri(banner, foodRailCardPrefetchWidth());
    prefetchMerchantHeroImageUri(banner, foodListCardPrefetchWidth());
  }
}
