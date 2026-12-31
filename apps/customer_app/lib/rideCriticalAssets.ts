import { Image } from "expo-image";
import type { AppAssetItem } from "@/services/appAssets.service";
import { CX } from "@/lib/appAssetKeys";
import { RIDE_HOME_BANNER_KEYS } from "@/lib/rideHomeBannerSlots";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";

/** CMS images for ride home — promo, services grid, safety strip. */
export const RIDE_CRITICAL_ASSET_KEYS = [
  ...RIDE_HOME_BANNER_KEYS,
  CX.ride.bottomBanner,
  CX.ride.auto,
  CX.ride.cab,
  CX.ride.cabPremium,
  CX.ride.bike,
  CX.ride.evAuto,
] as const;

const prefetchedUris = new Set<string>();

function prefetchUrisForAsset(item: AppAssetItem | undefined): void {
  if (!item) return;
  // One URL per asset — the stable proxy URL; the signed one only when there is none.
  const raw = item.proxyUrl?.trim() || item.url?.trim();
  if (!raw) return;
  const uri = toAbsoluteImageUrl(raw) ?? raw;
  if (!uri || prefetchedUris.has(uri)) return;
  prefetchedUris.add(uri);
  void Image.prefetch(uri, { cachePolicy: "memory-disk" }).catch(() => {});
}

export async function prefetchCriticalRideAssetImages(
  assets: Record<string, AppAssetItem>
): Promise<void> {
  for (const key of RIDE_CRITICAL_ASSET_KEYS) {
    prefetchUrisForAsset(assets[key]);
  }
}

/** Sync warm when assets are already in the store (ride screen mount). */
export function prefetchCriticalRideAssetImagesSync(
  assets: Record<string, AppAssetItem>
): void {
  for (const key of RIDE_CRITICAL_ASSET_KEYS) {
    prefetchUrisForAsset(assets[key]);
  }
}
