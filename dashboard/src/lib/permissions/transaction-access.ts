/**
 * Transactions page visibility.
 * Super Admin sees every status. Other users need TRANSACTION dashboard access
 * plus the status sub-access points granted on User Details.
 */

import {
  getUserAccessPoints,
  getUserPermissions,
  hasDashboardAccess,
} from "@/lib/permissions/engine";
import {
  ALL_TRANSACTION_STATUSES,
  statusesFromAccessGroups,
} from "@/lib/permissions/transaction-access-statuses";

export {
  ALL_TRANSACTION_ACCESS_GROUPS,
  ALL_TRANSACTION_STATUSES,
  TRANSACTION_STATUS_ACCESS,
  restrictTransactionStatuses,
  statusesFromAccessGroups,
  transactionStatusFilter,
  transactionStatusLabel,
  viewerSeesEveryTransactionStatus,
} from "@/lib/permissions/transaction-access-statuses";

export type TransactionViewerAccess = {
  allowed: boolean;
  statuses: string[];
};

export async function resolveTransactionViewerAccess(
  authUserId: string,
  email: string
): Promise<TransactionViewerAccess> {
  const perms = await getUserPermissions(authUserId, email);
  if (!perms) return { allowed: false, statuses: [] };
  if (perms.isSuperAdmin) {
    return { allowed: true, statuses: [...ALL_TRANSACTION_STATUSES] };
  }
  if (!(await hasDashboardAccess(perms.systemUserId, "TRANSACTION"))) {
    return { allowed: false, statuses: [] };
  }
  const points = await getUserAccessPoints(perms.systemUserId, "TRANSACTION");
  return {
    allowed: true,
    statuses: statusesFromAccessGroups(points.map((point) => point.accessPointGroup)),
  };
}
