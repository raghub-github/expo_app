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
  /** Plain lines under the badge, most important first. */
  lines: string[];
};

/** The pre-settlement answer (resolveRiderOrderWalletEntryType). */
export type LegacyWalletEntry = "Credit" | "Debit" | "Pending" | "—";

const inr = (n: number) => `₹${n.toFixed(2)}`;

const LEGACY_TONE: Record<LegacyWalletEntry, RiderOrderCreditTone> = {
  Credit: "emerald",
  Debit: "red",
  Pending: "amber",
  "—": "gray",
};

function manualLines(s: RiderOrderSettlement, label = "Manual credit"): string[] {
  return s.manualItems.map((m) => {
    const state = m.status === "approved" ? "credited" : "awaiting approval";
    const reason = m.reason?.trim() ? ` · "${m.reason.trim().slice(0, 60)}"` : "";
    return `${label} ${inr(m.amount)} · ${state} · ${m.ref}${reason}`;
  });
}

function expectedLine(s: RiderOrderSettlement): string {
  if (s.expectedAmount == null) return "Expected earning: not recorded for this order";
  const remaining = s.remainingAmount ?? 0;
  return remaining > 0
    ? `Expected ${inr(s.expectedAmount)} · outstanding ${inr(remaining)}`
    : `Expected ${inr(s.expectedAmount)} · nothing outstanding`;
}

function automaticRefLine(s: RiderOrderSettlement): string[] {
  return s.automaticRefs.length > 0 ? [`Ref ${s.automaticRefs.join(", ")}`] : [];
}

export function describeRiderOrderCreditColumn(
  s: RiderOrderSettlement | null | undefined,
  legacy: LegacyWalletEntry
): RiderOrderCreditColumn {
  if (!s) return { badge: legacy, tone: LEGACY_TONE[legacy], lines: [] };

  switch (s.status) {
    case "debited":
      return { badge: "Debit", tone: "red", lines: automaticRefLine(s) };

    case "credited":
      return {
        badge: "Credit",
        tone: "emerald",
        lines: [
          `Order earning ${inr(s.automaticAmount)} · credited automatically`,
          ...automaticRefLine(s),
          ...manualLines(s, "Manual extra"),
        ],
      };

    case "manual_adjustment":
    case "partially_credited":
      return {
        badge: s.status === "manual_adjustment" ? "Manual credit" : "Partially credited",
        tone: "sky",
        lines: [
          "Order earning: not posted automatically",
          ...(s.failureReason ? [s.failureReason] : []),
          ...manualLines(s),
          expectedLine(s),
        ],
      };

    case "pending": {
      const head =
        s.label === "Pending (awaiting ride payment)"
          ? "Order earning: waiting for the ride payment"
          : s.manualPendingAmount > 0
            ? "Order earning: not posted automatically"
            : "Order earning: pending";
      return {
        badge: "Pending",
        tone: "amber",
        lines: [head, ...manualLines(s), ...(s.expectedAmount != null ? [expectedLine(s)] : [])],
      };
    }

    case "failed":
      return {
        badge: "Credit failed",
        tone: "red",
        lines: [
          s.failureReason ?? "The automatic credit attempt failed",
          ...manualLines(s),
          ...(s.expectedAmount != null ? [expectedLine(s)] : []),
        ],
      };

    case "needs_review":
      return {
        badge: "Needs review",
        tone: "red",
        lines: [
          "Not credited — needs review",
          ...(s.failureReason ? [s.failureReason] : []),
          ...manualLines(s),
          ...(s.expectedAmount != null ? [expectedLine(s)] : []),
        ],
      };

    case "not_applicable":
    default:
      return legacy === "Debit"
        ? { badge: "Debit", tone: "red", lines: [] }
        : { badge: "—", tone: "gray", lines: [] };
  }
}

/** One-line text for CSV export and tooltips. */
export function riderOrderCreditColumnText(c: RiderOrderCreditColumn): string {
  return [c.badge, ...c.lines].join(" · ");
}
