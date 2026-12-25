import type { QueryClient } from "@tanstack/react-query";
import type { MerchantDetail } from "@/services/merchant.service";
import type { LiveStatus } from "@/store/storeStatusStore";
import {
  MERCHANT_DETAIL_QUERY_KEY,
  readSyncMerchantMenu,
  updateCachedMerchantMenu,
} from "@/lib/merchantMenuCache";

export type StoreLiveStatusSnapshot = {
  liveStatus: LiveStatus;
  nextOpenAt?: string | null;
  nextCloseAt?: string | null;
  rushActive?: boolean;
  rushEndsAt?: string | null;
  rushRemainingMinutes?: number | null;
};

export function patchDetail(
  detail: MerchantDetail | undefined,
  snapshot: StoreLiveStatusSnapshot
): MerchantDetail | undefined {
  if (!detail) return detail;
  return {
    ...detail,
    liveStatus: snapshot.liveStatus,
    isOpen: snapshot.liveStatus === "OPEN",
    nextOpenAt: snapshot.nextOpenAt ?? detail.nextOpenAt ?? null,
    nextCloseAt: snapshot.nextCloseAt ?? detail.nextCloseAt ?? null,
    rushActive: snapshot.rushActive ?? detail.rushActive ?? false,
    rushEndsAt: snapshot.rushEndsAt ?? detail.rushEndsAt ?? null,
    rushRemainingMinutes:
      snapshot.rushRemainingMinutes ?? detail.rushRemainingMinutes ?? null,
  };
}

/** True when `patchDetail` would not change any field it writes. */
export function liveStatusFieldsEqual(a: MerchantDetail, b: MerchantDetail): boolean {
  return (
    a.liveStatus === b.liveStatus &&
    a.isOpen === b.isOpen &&
    (a.nextOpenAt ?? null) === (b.nextOpenAt ?? null) &&
    (a.nextCloseAt ?? null) === (b.nextCloseAt ?? null) &&
    (a.rushActive ?? false) === (b.rushActive ?? false) &&
    (a.rushEndsAt ?? null) === (b.rushEndsAt ?? null) &&
    (a.rushRemainingMinutes ?? null) === (b.rushRemainingMinutes ?? null)
  );
}

/**
 * Keep React Query + persisted menu cache aligned with GET /live-status and the realtime
 * store-status listener. A snapshot that changes nothing is dropped: the listener calls this
 * for every row rewrite of a store the customer has opened (schedule heartbeats), and each
 * write re-serialised the whole persisted menu blob (up to 15 menus) on the JS thread and
 * pushed a new menu object to the open store page.
 */
export function patchMerchantDetailLiveStatus(
  queryClient: QueryClient,
  merchantId: string,
  snapshot: StoreLiveStatusSnapshot
): void {
  const queryKey = MERCHANT_DETAIL_QUERY_KEY(merchantId);
  const current = queryClient.getQueryData<MerchantDetail>(queryKey);
  const next = patchDetail(current, snapshot);
  if (current && next && !liveStatusFieldsEqual(current, next)) {
    queryClient.setQueryData(queryKey, next);
  }

  const cached = readSyncMerchantMenu(merchantId);
  if (cached?.menu?.length) {
    const patched = patchDetail(cached, snapshot);
    if (patched && !liveStatusFieldsEqual(cached, patched)) {
      void updateCachedMerchantMenu(merchantId, patched);
    }
  }
}
