/**
 * What the rider page's "Credit / Debit" column says for one order.
 *
 * The column used to show only "automatic earning posted or not", so an order the
 * engine skipped because an agent paid it by hand read "Pending" next to a
 * "Manual credit ₹20.00" amount. It now states the order earning and every linked
 * manual credit separately, from the same durable records as the settlement status
 * (rider-order-settlement-status.ts): automatic ledger rows, linked credit requests
 * and the backend's rider-earning events. Nothing here is a new source of truth.
 */
import type { RiderOrderSettlement } from "./rider-order-settlement-status";

export type RiderOrderCreditBadge =
  | "Credit"
  | "Debit"
  | "Manual credit"
  | "Partially credited"
  | "Pending"
  | "Credit failed"
  | "Needs review"
  | "—";

export type RiderOrderCreditTone = "emerald" | "red" | "sky" | "amber" | "gray";

export type RiderOrderCreditColumn = {
  badge: RiderOrderCreditBadge;
  tone: RiderOrderCreditTone;
  /** Short lines under the badge (each at most CREDIT_LINE_MAX characters), most important first. */
  lines: string[];
  /** The full story for the tooltip and CSV: skip reason, each agent's reason as entered. */
  detail: string[];
};

/** The pre-settlement answer (resolveRiderOrderWalletEntryType). */
export type LegacyWalletEntry = "Credit" | "Debit" | "Pending" | "—";

/** Longest line shown in the table cell; longer text goes to `detail` (tooltip / CSV). */
export const CREDIT_LINE_MAX = 40;

const inr = (n: number) => `₹${n.toFixed(2)}`;

const LEGACY_TONE: Record<LegacyWalletEntry, RiderOrderCreditTone> = {
  Credit: "emerald",
  Debit: "red",
  Pending: "amber",
  "—": "gray",
};

function clip(line: string): string {
  return line.length <= CREDIT_LINE_MAX ? line : `${line.slice(0, CREDIT_LINE_MAX - 1).trimEnd()}…`;
}

/** The order's own earning: the recorded payout, else the pay-rule amount, else unknown. */
function earningLine(s: RiderOrderSettlement): string {
  if (s.expectedAmount != null) return `Order earning ${inr(s.expectedAmount)} (recorded)`;
  if (s.ruleAmount != null) return `Order earning ${inr(s.ruleAmount)} (pay rule)`;
  return "Order earning: not recorded";
}

/** How the money paid so far compares with the order's earning, when that is known. */
function balanceLine(s: RiderOrderSettlement): string[] {
  const earning = s.expectedAmount ?? s.ruleAmount;
  if (earning == null) return [];
  const diff = Math.round((earning - s.manualAmount) * 100) / 100;
  if (diff > 0.005) return [`${inr(diff)} still due`];
  if (diff < -0.005) return [`${inr(-diff)} above order earning`];
  return ["Paid in full"];
}

function manualShortLines(s: RiderOrderSettlement, label = "Manual"): string[] {
  return s.manualItems.map((m) =>
    m.status === "approved" ? `${label} ${inr(m.amount)} · ${m.ref}` : `${label} ${inr(m.amount)} · awaiting approval`
  );
}

function manualDetail(s: RiderOrderSettlement, label = "Manual credit"): string[] {
  return s.manualItems.map((m) => {
    const state = m.status === "approved" ? "credited" : "awaiting approval";
    const reason = m.reason?.trim() ? ` · "${m.reason.trim()}"` : "";
    return `${label} ${inr(m.amount)} · ${state} · ${m.ref}${reason}`;
  });
}

function column(
  badge: RiderOrderCreditBadge,
  tone: RiderOrderCreditTone,
  lines: string[],
  detail: string[] = []
): RiderOrderCreditColumn {
  return { badge, tone, lines: lines.map(clip), detail: detail.filter((d) => d.trim().length > 0) };
}

export function describeRiderOrderCreditColumn(
  s: RiderOrderSettlement | null | undefined,
  legacy: LegacyWalletEntry
): RiderOrderCreditColumn {
  if (!s) return column(legacy, LEGACY_TONE[legacy], []);

  switch (s.status) {
    case "debited":
      return column("Debit", "red", [], s.automaticRefs.length ? [`Ref ${s.automaticRefs.join(", ")}`] : []);

    case "credited":
      return column(
        "Credit",
        "emerald",
        [`Order earning ${inr(s.automaticAmount)} · auto`, ...manualShortLines(s, "Manual extra")],
        [
          `Order earning ${inr(s.automaticAmount)} credited automatically`,
          ...(s.automaticRefs.length ? [`Ref ${s.automaticRefs.join(", ")}`] : []),
          ...manualDetail(s, "Manual extra"),
        ]
      );

    case "manual_adjustment":
    case "partially_credited":
      return column(
        s.status === "manual_adjustment" ? "Manual credit" : "Partially credited",
        "sky",
        [earningLine(s), ...manualShortLines(s), ...balanceLine(s)],
        [
          "Order earning not posted automatically: a manual credit is linked to this order",
          ...(s.ruleAmount != null
            ? [`Pay rule amount ${inr(s.ruleAmount)}: what the automatic credit would pay for this order`]
            : []),
          ...manualDetail(s),
          ...(s.failureReason ? [s.failureReason] : []),
        ]
      );

    case "pending": {
      const head =
        s.label === "Pending (awaiting ride payment)"
          ? "Waiting for the ride payment"
          : s.manualPendingAmount > 0
            ? "Not posted automatically"
            : "Order earning pending";
      return column(
        "Pending",
        "amber",
        [head, ...manualShortLines(s), ...(s.expectedAmount != null || s.ruleAmount != null ? [earningLine(s)] : [])],
        [...manualDetail(s), ...(s.failureReason ? [s.failureReason] : [])]
      );
    }

    case "failed":
      return column(
        "Credit failed",
        "red",
        ["Automatic credit failed", ...manualShortLines(s), ...(s.expectedAmount != null ? [earningLine(s)] : [])],
        [s.failureReason ?? "The automatic credit attempt failed", ...manualDetail(s)]
      );

    case "needs_review":
      return column(
        "Needs review",
        "red",
        ["Not credited — needs review", ...manualShortLines(s), ...(s.expectedAmount != null ? [earningLine(s)] : [])],
        [...(s.failureReason ? [s.failureReason] : []), ...manualDetail(s)]
      );

    case "not_applicable":
    default:
      return legacy === "Debit" ? column("Debit", "red", []) : column("—", "gray", []);
  }
}

/** One-line text for CSV export and tooltips: badge, the short lines, then the full detail. */
export function riderOrderCreditColumnText(c: RiderOrderCreditColumn): string {
  return [c.badge, ...c.lines, ...c.detail].join(" · ");
}
