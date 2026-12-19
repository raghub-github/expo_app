import type { ChildStore } from "@/context/AuthContext";

/** Submitted outlets waiting on GatiMitra verification — stay in the app, do not open the partner site. */
const UNDER_REVIEW_STATUSES = new Set([
  "SUBMITTED",
  "UNDER_VERIFICATION",
  "PENDING_VERIFICATION",
]);

export function storeApprovalStatus(store: { approval_status?: string | null } | null | undefined): string {
  return String(store?.approval_status || "").toUpperCase();
}

export function isStoreUnderReview(store: { approval_status?: string | null } | null | undefined): boolean {
  return UNDER_REVIEW_STATUSES.has(storeApprovalStatus(store));
}

/** Outlets the merchant app can open (live, delisted, or submitted and under review). */
export function canEnterMerchantApp(store: ChildStore): boolean {
  const status = storeApprovalStatus(store);
  return status === "APPROVED" || status === "DELISTED" || UNDER_REVIEW_STATUSES.has(status);
}

export function enterableStoresOf(stores: ChildStore[] | null | undefined): ChildStore[] {
  if (!Array.isArray(stores)) return [];
  return stores.filter(canEnterMerchantApp);
}
