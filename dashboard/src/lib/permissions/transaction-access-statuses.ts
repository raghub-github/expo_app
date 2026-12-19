/**
 * Client-safe Transactions status grants.
 * Keep this file free of server-only imports so the Transactions UI can read it.
 */

import type { AccessPointGroup } from "@/lib/db/schema";

export const TRANSACTION_STATUS_ACCESS: ReadonlyArray<{
  group: AccessPointGroup;
  status: string;
  label: string;
}> = [
  { group: "TRANSACTION_VIEW_PAID", status: "paid", label: "Successful" },
  { group: "TRANSACTION_VIEW_FAILED", status: "failed", label: "Failed" },
  { group: "TRANSACTION_VIEW_REFUNDED", status: "refunded", label: "Refunded" },
  { group: "TRANSACTION_VIEW_REFUND_PENDING", status: "refund_pending", label: "Refund pending" },
  { group: "TRANSACTION_VIEW_REFUND_FAILED", status: "refund_failed", label: "Refund failed" },
  { group: "TRANSACTION_VIEW_PENDING", status: "pending", label: "Pending" },
  { group: "TRANSACTION_VIEW_CREATED", status: "created", label: "Created" },
  { group: "TRANSACTION_VIEW_CANCELLED", status: "cancelled", label: "Cancelled" },
  {
    group: "TRANSACTION_VIEW_CAPTURED_UNFINALIZED",
    status: "captured_unfinalized",
    label: "Captured unfinalized",
  },
  {
    group: "TRANSACTION_VIEW_RECONCILIATION",
    status: "reconciliation_required",
    label: "Reconciliation required",
  },
  { group: "TRANSACTION_VIEW_UNKNOWN", status: "unknown", label: "Unknown" },
];

export const ALL_TRANSACTION_STATUSES = TRANSACTION_STATUS_ACCESS.map((row) => row.status);

export const ALL_TRANSACTION_ACCESS_GROUPS = TRANSACTION_STATUS_ACCESS.map((row) => row.group);

const STATUS_BY_GROUP = new Map(
  TRANSACTION_STATUS_ACCESS.map((row) => [row.group, row.status])
);

const LABEL_BY_STATUS = new Map(
  TRANSACTION_STATUS_ACCESS.map((row) => [row.status, row.label])
);

export function transactionStatusLabel(status: string): string {
  return LABEL_BY_STATUS.get(status) ?? status.replace(/_/g, " ");
}

export function statusesFromAccessGroups(groups: Iterable<string>): string[] {
  const allowed = new Set<string>();
  for (const group of groups) {
    const status = STATUS_BY_GROUP.get(String(group).trim().toUpperCase() as AccessPointGroup);
    if (status) allowed.add(status);
  }
  return ALL_TRANSACTION_STATUSES.filter((status) => allowed.has(status));
}

/** Keep only statuses the viewer may see. Empty allowed list means no rows. */
export function restrictTransactionStatuses(
  requested: string[] | null | undefined,
  allowed: string[]
): string[] {
  const allow = new Set(allowed);
  if (!requested || requested.length === 0) return [...allowed];
  return requested.map((s) => s.toLowerCase()).filter((s) => allow.has(s));
}

export function viewerSeesEveryTransactionStatus(allowed: string[]): boolean {
  return (
    allowed.length === ALL_TRANSACTION_STATUSES.length &&
    ALL_TRANSACTION_STATUSES.every((status) => allowed.includes(status))
  );
}

export type TransactionStatusFilter = {
  empty: boolean;
  normStatus: string | null;
  paymentStatuses: string[] | null;
};

/**
 * Build the list/export status filter for a viewer.
 * A viewer who may see every status and did not ask for one is left unfiltered,
 * so rows with an unexpected raw status still appear.
 */
export function transactionStatusFilter(
  requested: string[] | null | undefined,
  allowed: string[]
): TransactionStatusFilter {
  const asked = (requested ?? []).map((s) => s.toLowerCase()).filter(Boolean);
  const visible = restrictTransactionStatuses(asked.length ? asked : null, allowed);
  if (visible.length === 0) {
    return { empty: true, normStatus: null, paymentStatuses: null };
  }
  if (asked.length === 0 && viewerSeesEveryTransactionStatus(allowed)) {
    return { empty: false, normStatus: null, paymentStatuses: null };
  }
  if (visible.length === 1) {
    return { empty: false, normStatus: visible[0], paymentStatuses: null };
  }
  return { empty: false, normStatus: null, paymentStatuses: visible };
}
