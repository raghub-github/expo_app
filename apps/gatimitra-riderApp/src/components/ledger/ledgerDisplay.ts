import type { TFunction } from "i18next";
import type { RiderLedgerEntry } from "@/src/services/api/riderApi";

export function formatLedgerAmount(amount: number): string {
  return amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatLedgerDateTime(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const time = d.toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `${date} • ${time}`;
}

export function ledgerCategoryLabel(entry: RiderLedgerEntry, t: TFunction): string {
  switch (entry.category) {
    case "food":
      return t("ledger.food", "Food");
    case "parcel":
      return t("ledger.parcel", "Parcel");
    case "ride":
      return t("ledger.ride", "Ride");
    case "incentives":
      return t("ledger.incentives", "Incentives");
    case "subscriptions":
      return t("ledger.subscriptions", "Subscription");
    case "penalties":
      return t("ledger.penalties", "Penalties");
    case "adjustments":
      return t("ledger.adjustments", "Adjustments");
    case "withdrawals":
      return t("ledger.withdrawals", "Withdrawals");
    default:
      return entry.entryType.replace(/_/g, " ");
  }
}

export function extractWithdrawalRejectionReason(entry: RiderLedgerEntry): string {
  const fromApi = entry.rejectionReason?.trim();
  if (fromApi) return fromApi;
  const desc = entry.description?.trim() ?? "";
  const match = desc.match(/Reason:\s*(.+)$/i);
  return match?.[1]?.trim() ?? "";
}

export function isRejectedWithdrawalLedgerEntry(entry: RiderLedgerEntry): boolean {
  const entryType = entry.entryType.toLowerCase();
  if (entryType === "failed_withdrawal_revert") return true;
  const desc = entry.description?.toLowerCase() ?? "";
  return (
    (entryType === "withdrawal" || entry.refType?.toLowerCase() === "withdrawal") &&
    (desc.includes("withdrawal rejected") || desc.includes("withdrawal failed"))
  );
}

/**
 * Rider paid via UPI/Razorpay (penalty recovery, subscription dues, etc.).
 * Only these rows open the payment-detail bottom sheet — not earnings / auto fees.
 */
export function isRiderUpiPaymentLedgerEntry(entry: RiderLedgerEntry): boolean {
  const entryType = entry.entryType.toLowerCase();
  const refType = entry.refType?.toLowerCase() ?? "";
  const desc = entry.description ?? "";

  if (refType === "negative_wallet_recovery") return true;
  if (refType === "subscription_dues_payment") return true;
  if (entryType === "manual_add" && /via\s+razorpay/i.test(desc)) return true;
  if (entryType === "manual_add" && /^pay_[A-Za-z0-9]+$/i.test(String(entry.ref ?? "").trim())) {
    return true;
  }
  return false;
}

/** Wallet row written by a Ride/Parcel settlement — opens the full breakdown. */
export function isSettlementLedgerEntry(entry: RiderLedgerEntry): boolean {
  return entry.settlementKind != null || entry.job != null;
}

/** A Ride/Parcel job that moved the wallet by ₹0 (cash collected = earning). */
export function isZeroWalletJobEntry(entry: RiderLedgerEntry): boolean {
  return entry.job != null && Math.abs(entry.job.walletChange) < 0.005 && entry.amount < 0.005;
}

function inr(n: number): string {
  return `₹${formatLedgerAmount(Math.abs(n))}`;
}

/**
 * One line that explains a Ride/Parcel job on the wallet row: how the customer
 * paid, what the rider earned and how the wallet moved (W = R − C for cash).
 */
export function ledgerJobBreakdownLine(entry: RiderLedgerEntry, t: TFunction): string | null {
  const job = entry.job;
  if (!job) return null;
  const earned = t("ledger.jobEarned", "Earned {{amount}}", { amount: inr(job.riderEarning) });
  const wallet =
    Math.abs(job.walletChange) < 0.005
      ? t("ledger.jobNoWalletChange", "No wallet change")
      : job.walletChange > 0
        ? t("ledger.jobWalletPlus", "Wallet +{{amount}}", { amount: inr(job.walletChange) })
        : t("ledger.jobWalletMinus", "Wallet −{{amount}}", { amount: inr(job.walletChange) });
  if (job.paymentMethod === "cash") {
    return [
      t("ledger.jobCashCollected", "Cash collected {{amount}}", { amount: inr(job.cashAmount) }),
      earned,
      wallet,
    ].join(" · ");
  }
  if (job.paymentMethod === "offer") {
    return [t("ledger.jobFreeRide", "Offer — customer paid ₹0"), earned, wallet].join(" · ");
  }
  return [t("ledger.jobPaidOnline", "Paid online {{amount}}", { amount: inr(job.paidOnline || job.customerPayable) }), earned, wallet].join(" · ");
}

export function ledgerTransactionTitle(entry: RiderLedgerEntry, t: TFunction): string {
  const entryType = entry.entryType.toLowerCase();
  const category = ledgerCategoryLabel(entry, t);

  // Cash jobs: the cash itself never touches the wallet — only the difference
  // between it and the rider's earning does. Say which way and why.
  if (entry.job?.kind === "cash_no_change") {
    return entry.category === "parcel"
      ? t("ledger.titleParcelCashCollected", "Cash Parcel · Cash Collected")
      : t("ledger.titleRideCashCollected", "Cash Ride · Cash Collected");
  }
  if (entry.job?.kind === "free_ride") {
    return entry.category === "parcel"
      ? t("ledger.titleParcelFree", "Free Parcel · Earning Credited")
      : t("ledger.titleRideFree", "Free Ride · Earning Credited");
  }
  if (entry.settlementKind === "cash_platform_share") {
    return entry.category === "parcel"
      ? t("ledger.titleParcelCashShare", "Cash Parcel · Platform Share")
      : t("ledger.titleRideCashShare", "Cash Ride · Platform Share");
  }
  if (entry.settlementKind === "cash_top_up") {
    return entry.category === "parcel"
      ? t("ledger.titleParcelCashTopUp", "Cash Parcel · Company Top-up")
      : t("ledger.titleRideCashTopUp", "Cash Ride · Company Top-up");
  }

  if (entryType === "penalty_reversal") {
    return t("ledger.titlePenaltyReversal", "Penalty Credited Back");
  }
  if (entryType === "subscription_fee" || entry.refType?.toLowerCase() === "subscription") {
    return t("ledger.titleSubscription", "GMitra Max Subscription");
  }
  if (entryType === "failed_withdrawal_revert" || isRejectedWithdrawalLedgerEntry(entry)) {
    return t("ledger.titleWithdrawalRejected", "Withdrawal Rejected");
  }
  if (entryType === "withdrawal" || entry.refType?.toLowerCase() === "withdrawal") {
    return t("ledger.titleWithdrawal", "Withdrawal to Bank");
  }
  // A credit an agent approved in the dashboard (wallet_credit_requests). It is
  // money paid to the rider, not a negative-wallet settlement; say whether it was
  // for an order. The dashboard shows the same credit as "Manual credit".
  if (
    entryType === "manual_add" &&
    (entry.refType?.toLowerCase() === "wallet_credit_request" || /^credit_req_\d+$/i.test(entry.ref ?? ""))
  ) {
    return entry.orderPublicId
      ? t("ledger.titleManualOrderCredit", "Manual Credit · Order Earning")
      : t("ledger.titleManualCredit", "Manual Credit");
  }
  if (entryType === "manual_add" || entry.refType?.toLowerCase() === "negative_wallet_recovery") {
    if (/^wallet recharge/i.test(entry.description ?? "")) {
      return t("ledger.titleWalletRecharge", "Wallet Recharge");
    }
    return t("ledger.titleWalletSettlement", "Negative wallet settlement");
  }
  if (entry.flow === "debit") {
    if (entry.category === "penalties") return t("ledger.titlePenalty", "Penalty Deduction");
    if (entryType === "cod_order") {
      return entry.category === "parcel"
        ? t("ledger.titleParcelCashShare", "Cash Parcel · Platform Share")
        : entry.category === "ride"
          ? t("ledger.titleRideCashShare", "Cash Ride · Platform Share")
          : t("ledger.titleCodCollected", "COD Collected");
    }
    if (entry.category === "adjustments") return t("ledger.titleAdjustment", "Wallet Adjustment");
    return `${category} ${t("ledger.deduction", "Deduction")}`;
  }
  if (entry.category === "incentives") return t("ledger.titleIncentive", "Incentive Credit");
  if (entry.category === "adjustments") return t("ledger.titleAdjustmentCredit", "Adjustment Credit");
  if (entry.category === "food") return t("ledger.titleFoodEarnings", "Food Delivery Earnings");
  if (entry.category === "parcel") return t("ledger.titleParcelEarnings", "Parcel Delivery Earnings");
  if (entry.category === "ride") return t("ledger.titleRideEarnings", "Ride Earnings");
  return t("ledger.titleEarnings", "{{category}} Delivery Earnings", { category });
}

export function ledgerStatusLabel(entry: RiderLedgerEntry, t: TFunction): string {
  if (isZeroWalletJobEntry(entry)) return t("ledger.statusNoChange", "No change");
  if (isRejectedWithdrawalLedgerEntry(entry)) {
    return t("ledger.statusRejected", "Rejected");
  }
  const entryType = entry.entryType.toLowerCase();
  if (entryType === "withdrawal") return t("ledger.statusDebited", "Debited");
  if (entry.flow === "debit") return t("ledger.statusDebited", "Debited");
  return t("ledger.statusCredited", "Credited");
}

export type LedgerVisualKind = "food" | "ride" | "incentive" | "parcel" | "withdrawal" | "adjustment";

export type LedgerVisualConfig = {
  kind: LedgerVisualKind;
  iconSet: "ionicons" | "material";
  icon: string;
  iconColor: string;
  iconBg: string;
  statusBg: string;
  statusColor: string;
};

const LEDGER_STATUS_CREDIT = { statusBg: "#DCFCE7", statusColor: "#15803D" };
const LEDGER_STATUS_DEBIT = { statusBg: "#FEE2E2", statusColor: "#B91C1C" };
const LEDGER_STATUS_REJECTED = { statusBg: "#FEE2E2", statusColor: "#B91C1C" };

function withFlowStatus(
  config: LedgerVisualConfig,
  entry: RiderLedgerEntry,
): LedgerVisualConfig {
  if (isRejectedWithdrawalLedgerEntry(entry)) {
    return { ...config, ...LEDGER_STATUS_REJECTED };
  }
  if (entry.flow === "debit") {
    return { ...config, ...LEDGER_STATUS_DEBIT };
  }
  return { ...config, ...LEDGER_STATUS_CREDIT };
}

export function ledgerVisualConfig(entry: RiderLedgerEntry): LedgerVisualConfig {
  const entryType = entry.entryType.toLowerCase();

  if (
    entryType === "failed_withdrawal_revert" ||
    entryType === "withdrawal" ||
    entry.refType?.toLowerCase() === "withdrawal"
  ) {
    return withFlowStatus(
      {
        kind: "withdrawal",
        iconSet: "ionicons",
        icon: "business-outline",
        iconColor: "#DC2626",
        iconBg: "#FEE2E2",
        statusBg: "#FEE2E2",
        statusColor: "#B91C1C",
      },
      entry,
    );
  }
  if (entryType === "subscription_fee" || entry.refType?.toLowerCase() === "subscription") {
    return withFlowStatus(
      {
        kind: "adjustment",
        iconSet: "ionicons",
        icon: "star-outline",
        iconColor: "#7C3AED",
        iconBg: "#EDE9FE",
        statusBg: "#FEE2E2",
        statusColor: "#B91C1C",
      },
      entry,
    );
  }
  if (entry.category === "incentives" || entryType === "bonus" || entryType === "referral_bonus") {
    return withFlowStatus(
      {
        kind: "incentive",
        iconSet: "ionicons",
        icon: "gift-outline",
        iconColor: "#EA580C",
        iconBg: "#FFEDD5",
        statusBg: "#DCFCE7",
        statusColor: "#15803D",
      },
      entry,
    );
  }
  if (entry.category === "parcel") {
    return withFlowStatus(
      {
        kind: "parcel",
        iconSet: "ionicons",
        icon: "cube-outline",
        iconColor: "#7C3AED",
        iconBg: "#EDE9FE",
        statusBg: "#DCFCE7",
        statusColor: "#15803D",
      },
      entry,
    );
  }
  if (entry.category === "ride") {
    return withFlowStatus(
      {
        kind: "ride",
        iconSet: "material",
        icon: "motorbike",
        iconColor: "#2563EB",
        iconBg: "#DBEAFE",
        statusBg: "#DCFCE7",
        statusColor: "#15803D",
      },
      entry,
    );
  }
  if (entry.category === "adjustments" || entry.category === "penalties") {
    const isPenaltyReversal = entry.entryType.toLowerCase() === "penalty_reversal";
    return withFlowStatus(
      {
        kind: "adjustment",
        iconSet: "ionicons",
        icon: isPenaltyReversal ? "checkmark-circle-outline" : "wallet-outline",
        iconColor: isPenaltyReversal ? "#15803D" : "#475569",
        iconBg: isPenaltyReversal ? "#DCFCE7" : "#F1F5F9",
        statusBg: entry.flow === "debit" ? "#FEE2E2" : "#DCFCE7",
        statusColor: entry.flow === "debit" ? "#B91C1C" : "#15803D",
      },
      entry,
    );
  }
  return withFlowStatus(
    {
      kind: "food",
      iconSet: "material",
      icon: "food",
      iconColor: "#16A34A",
      iconBg: "#DCFCE7",
      statusBg: "#DCFCE7",
      statusColor: "#15803D",
    },
    entry,
  );
}

export function ledgerEarningBanner(entry: RiderLedgerEntry, t: TFunction): string {
  const entryType = entry.entryType.toLowerCase();
  const desc = entry.description?.trim() ?? "";

  if (entryType === "penalty_reversal") {
    return "";
  }

  if (isRejectedWithdrawalLedgerEntry(entry)) {
    return (
      extractWithdrawalRejectionReason(entry) ||
      t("ledger.withdrawalRejected", "Withdrawal rejected")
    );
  }

  const dashSplit = desc.split(/\s*[—–-]\s*/);
  const lead = dashSplit[0]?.trim();
  if (lead && !/^order\b/i.test(lead)) {
    return lead;
  }

  const ref = entry.ref?.toLowerCase() ?? "";
  if (entryType.includes("tip") || ref.includes("tip")) {
    return t("ledger.customerTip", "Customer Tip");
  }
  if (entryType === "bonus" || entryType === "referral_bonus") {
    return t("ledger.incentiveBonus", "Incentive Bonus");
  }
  if (entryType === "subscription_fee" || entry.refType?.toLowerCase() === "subscription") {
    return t("ledger.subscriptionFee", "Subscription fee");
  }
  if (entryType === "withdrawal" || entry.refType?.toLowerCase() === "withdrawal") {
    return t("ledger.bankTransfer", "Bank Transfer");
  }
  if (entry.flow === "credit") {
    return t("ledger.deliveryEarning", "Delivery Earning");
  }
  return t("ledger.walletDebit", "Wallet Debit");
}

function isRealOrderRef(ref: string, refType: string): boolean {
  if (refType === "order") return true;
  if (/^GMF\d+/i.test(ref)) return true;
  if (/^GM[A-Z]+\d+/i.test(ref)) return true;
  return false;
}

export function ledgerOrderId(entry: RiderLedgerEntry): string | null {
  const fromApi = entry.orderPublicId?.trim();
  if (fromApi) return fromApi.replace(/[.,]$/, "");

  const fromDesc = entry.description?.match(/Order\s#?\s*(\S+)/i)?.[1]?.trim();
  if (fromDesc) return fromDesc.replace(/[.,]$/, "");

  const ref = entry.ref?.trim();
  if (!ref) return null;

  const refType = entry.refType?.toLowerCase() ?? "";
  const entryType = entry.entryType.toLowerCase();

  if (entryType === "subscription_fee" || refType === "subscription") return null;
  if (ref.startsWith("rider_sub_") || ref.startsWith("subscription_")) return null;
  if (ref.startsWith("rider_cancel_pen:")) return null;

  if (isRealOrderRef(ref, refType)) return ref;

  return null;
}

export function ledgerOrderIdLine(entry: RiderLedgerEntry, t: TFunction): string | null {
  const orderId = ledgerOrderId(entry);
  if (!orderId) return null;
  return t("ledger.orderIdLine", "Order Id - {{id}}", { id: orderId });
}

export function groupLedgerEntriesByDay(
  entries: RiderLedgerEntry[],
  t: TFunction,
): { key: string; label: string; entries: RiderLedgerEntry[] }[] {
  const groups = new Map<string, RiderLedgerEntry[]>();
  const labels = new Map<string, string>();

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  for (const entry of entries) {
    const d = new Date(entry.createdAt);
    const day = new Date(d);
    day.setHours(0, 0, 0, 0);
    const key = day.toISOString();

    let label: string;
    if (day.getTime() === today.getTime()) {
      label = t("ledger.today", "Today");
    } else if (day.getTime() === yesterday.getTime()) {
      label = t("ledger.yesterday", "Yesterday");
    } else {
      label = d.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    }

    labels.set(key, label);
    const bucket = groups.get(key);
    if (bucket) bucket.push(entry);
    else groups.set(key, [entry]);
  }

  return Array.from(groups.entries()).map(([key, bucket]) => ({
    key,
    label: labels.get(key) ?? key,
    entries: bucket,
  }));
}

export function matchesLedgerSearch(entry: RiderLedgerEntry, query: string, t: TFunction): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    ledgerTransactionTitle(entry, t),
    entry.description,
    entry.rejectionReason,
    entry.ref,
    entry.orderPublicId,
    entry.entryType,
    entry.category,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

export function sumLedgerNet(entries: RiderLedgerEntry[]): number {
  return entries.reduce(
    (sum, entry) => sum + (entry.flow === "credit" ? entry.amount : -entry.amount),
    0,
  );
}

export function computeTrendPercent(current: number, previous: number): number | null {
  if (previous === 0) {
    return current > 0 ? 100 : null;
  }
  return Math.round(((current - previous) / Math.abs(previous)) * 100);
}
