/**
 * What the rider pages say about one order's earning.
 *
 *   - describeRiderOrderAmount: the "Amount" cell. The order's expected earning is struck
 *     through when the engine did not pay it, next to what was actually paid, and what is
 *     still due or above it.
 *   - describeRiderOrderCreditColumn: the "Credit / Debit" cell. The status, and every
 *     linked manual credit on its own line (amount, reference, time, short reason).
 *
 * Both are built from the same durable records as the settlement status
 * (rider-order-settlement-status.ts): automatic ledger rows, linked credit requests
 * and the backend's rider-earning events. Nothing here is a new source of truth.
 */
import type {
  RiderOrderManualCreditItem,
  RiderOrderSettlement,
} from "./rider-order-settlement-status";

export type RiderOrderCreditBadge =
  | "Credited automatically"
  | "Debit"
  | "Reversed"
  | "Manual credit"
  | "Fully settled manually"
  | "Partially credited"
  | "Pending"
  | "Credit failed"
  | "Not credited — needs review"
  /** Pre-settlement fallback only. */
  | "Credit"
  | "—";

export type RiderOrderCreditTone = "emerald" | "red" | "sky" | "amber" | "gray";

/** One linked credit: the amount and reference, then when and why in short. */
export type RiderOrderCreditLine = { text: string; sub: string | null; title: string | null };

export type RiderOrderCreditColumn = {
  badge: RiderOrderCreditBadge;
  tone: RiderOrderCreditTone;
  /** Short lines under the badge (text and sub at most CREDIT_LINE_MAX characters). */
  lines: RiderOrderCreditLine[];
  /** The full story for the tooltip and CSV: skip reason, each agent's reason as entered. */
  detail: string[];
};

export type RiderOrderAmountView = {
  /** The order's own earning; struck through when the engine did not pay it. */
  expected: { text: string; strike: boolean; note: string } | null;
  /** What the wallet received (or lost) for this order. */
  paid: { text: string; tone: RiderOrderCreditTone; note: string | null } | null;
  /** Remaining / excess / status lines. */
  notes: Array<{ text: string; tone: RiderOrderCreditTone }>;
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

const IST = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

/** "30 Dec, 7:35 pm" in Indian time, whatever the server or browser zone. */
export function formatCreditTime(at: string | null): string | null {
  if (!at) return null;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? IST.format(new Date(ms)) : null;
}

const SOURCE_NOTE = { recorded: "recorded payout", pay_rule: "from the pay rules" } as const;

const CASH_SETTLE_REF = /^(ride|parcel)_cash_settle:/;

/** A cash order: the rider keeps the cash and the wallet only loses the platform share. */
function isCashSettlement(s: RiderOrderSettlement): boolean {
  return s.automaticRefs.some((r) => CASH_SETTLE_REF.test(r));
}

export function describeRiderOrderAmount(s: RiderOrderSettlement): RiderOrderAmountView {
  const expectedStruck =
    s.expectedAmount != null
      ? { text: inr(s.expectedAmount), strike: true, note: "expected" }
      : null;

  switch (s.status) {
    case "credited":
      return {
        expected: null,
        paid: { text: inr(s.automaticAmount), tone: "emerald", note: null },
        notes: [
          ...(s.manualAmount > 0 ? [{ text: `+${inr(s.manualAmount)} manual extra`, tone: "sky" as const }] : []),
          ...(s.belowRecordedAmount > 0
            ? [{ text: `${inr(s.belowRecordedAmount)} below recorded payout`, tone: "amber" as const }]
            : []),
        ],
      };

    case "debited":
      return {
        // Cash orders: the rider was paid in cash, so the earning is not struck through.
        expected:
          s.expectedAmount != null && isCashSettlement(s)
            ? { text: inr(s.expectedAmount), strike: false, note: "earned in cash" }
            : null,
        paid: { text: `−${inr(s.debitedAmount)}`, tone: "red", note: null },
        notes: [],
      };

    case "reversed":
      return {
        expected: expectedStruck,
        paid: { text: inr(0), tone: "red", note: "reversed" },
        notes: [],
      };

    case "manual_settled":
    case "partially_credited":
    case "manual_adjustment": {
      const notes: RiderOrderAmountView["notes"] = [];
      if (s.remainingAmount != null && s.remainingAmount > 0) {
        notes.push({ text: `${inr(s.remainingAmount)} remaining`, tone: "amber" });
      } else if (s.excessAmount > 0) {
        notes.push({ text: `${inr(s.excessAmount)} above expected`, tone: "sky" });
      } else if (s.remainingAmount != null) {
        notes.push({ text: `${inr(0)} remaining`, tone: "gray" });
      } else {
        notes.push({ text: "expected earning not recorded", tone: "gray" });
      }
      return {
        expected: expectedStruck,
        paid: { text: `+${inr(s.manualAmount)}`, tone: "emerald", note: "manual credit" },
        notes,
      };
    }

    case "pending":
      return {
        expected: expectedStruck,
        paid: s.manualAmount > 0 ? { text: `+${inr(s.manualAmount)}`, tone: "emerald", note: "manual credit" } : null,
        notes: [{ text: s.manualPendingAmount > 0 ? `${inr(s.manualPendingAmount)} awaiting approval` : "pending", tone: "amber" }],
      };

    case "failed":
      return { expected: expectedStruck, paid: null, notes: [{ text: "credit failed", tone: "red" }] };

    case "needs_review":
      return { expected: expectedStruck, paid: null, notes: [{ text: "not credited", tone: "red" }] };

    case "not_applicable":
    default:
      return { expected: null, paid: null, notes: [] };
  }
}

function manualLine(m: RiderOrderManualCreditItem, prefix: string): RiderOrderCreditLine {
  const reversed = (m.reversedAmount ?? 0) > 0;
  const state = m.status === "approved" ? (reversed ? "reversed" : m.ref) : "awaiting approval";
  const reason = m.reason?.trim() || null;
  const sub = [formatCreditTime(m.at), reason].filter(Boolean).join(" · ");
  return {
    text: clip(`${prefix}+${inr(m.amount)} · ${state}`),
    sub: sub ? clip(sub) : null,
    title: reason,
  };
}

function manualLines(s: RiderOrderSettlement, prefix = "Manual "): RiderOrderCreditLine[] {
  return s.manualItems.map((m) => manualLine(m, prefix));
}

function manualDetail(s: RiderOrderSettlement, label = "Manual credit"): string[] {
  return s.manualItems.map((m) => {
    const state = m.status === "approved" ? "credited" : "awaiting approval";
    const at = formatCreditTime(m.at);
    const reason = m.reason?.trim() ? ` · "${m.reason.trim()}"` : "";
    const reversed =
      (m.reversedAmount ?? 0) > 0 ? ` · ${inr(m.reversedAmount ?? 0)} taken back (reverse_${m.ref})` : "";
    return `${label} ${inr(m.amount)} · ${state}${at ? ` ${at}` : ""} · ${m.ref}${reason}${reversed}`;
  });
}

const line = (text: string, title: string | null = null): RiderOrderCreditLine => ({
  text: clip(text),
  sub: null,
  title,
});

function expectedDetail(s: RiderOrderSettlement): string[] {
  if (s.expectedAmount == null) return ["Expected earning not recorded for this order"];
  return [`Expected earning ${inr(s.expectedAmount)} (${SOURCE_NOTE[s.expectedSource ?? "recorded"]})`];
}

function balanceDetail(s: RiderOrderSettlement): string[] {
  if (s.expectedAmount == null) return [];
  if (s.excessAmount > 0) return [`${inr(s.excessAmount)} above the expected earning`];
  return [`Remaining ${inr(s.remainingAmount ?? 0)}`];
}

function column(
  badge: RiderOrderCreditBadge,
  tone: RiderOrderCreditTone,
  lines: RiderOrderCreditLine[],
  detail: string[] = []
): RiderOrderCreditColumn {
  return { badge, tone, lines, detail: detail.filter((d) => d.trim().length > 0) };
}

export function describeRiderOrderCreditColumn(
  s: RiderOrderSettlement | null | undefined,
  legacy: LegacyWalletEntry
): RiderOrderCreditColumn {
  if (!s) return column(legacy === "Pending" ? "Pending" : legacy, LEGACY_TONE[legacy], []);

  switch (s.status) {
    case "debited":
      return column("Debit", "red", s.automaticRefs.slice(0, 1).map((r) => line(r)), [
        ...(isCashSettlement(s) ? ["Cash order: the rider kept the cash and the platform share was debited"] : []),
        ...(s.automaticRefs.length ? [`Ref ${s.automaticRefs.join(", ")}`] : []),
      ]);

    case "reversed":
      return column("Reversed", "red", s.automaticRefs.slice(0, 1).map((r) => line(r)), [
        "The automatic earning was posted and then taken back",
        ...(s.automaticRefs.length ? [`Ref ${s.automaticRefs.join(", ")}`] : []),
      ]);

    case "credited":
      return column(
        "Credited automatically",
        "emerald",
        [...s.automaticRefs.slice(0, 1).map((r) => line(r, s.automaticRefs.join(", "))), ...manualLines(s, "Extra ")],
        [
          `Earning ${inr(s.automaticAmount)} credited automatically`,
          ...(s.belowRecordedAmount > 0
            ? [`Recorded payout was ${inr(s.expectedAmount ?? 0)}: ${inr(s.belowRecordedAmount)} more than was credited`]
            : []),
          ...(s.automaticRefs.length ? [`Ref ${s.automaticRefs.join(", ")}`] : []),
          ...manualDetail(s, "Manual extra"),
        ]
      );

    case "manual_settled":
    case "partially_credited":
    case "manual_adjustment":
      return column(
        s.status === "manual_settled"
          ? "Fully settled manually"
          : s.status === "partially_credited"
            ? "Partially credited"
            : "Manual credit",
        s.status === "manual_settled" ? "emerald" : s.status === "partially_credited" ? "amber" : "sky",
        manualLines(s),
        [
          ...expectedDetail(s),
          ...manualDetail(s),
          ...balanceDetail(s),
          ...(s.failureReason ? [s.failureReason] : []),
        ]
      );

    case "pending": {
      const head =
        s.label === "Pending (awaiting ride payment)"
          ? "Waiting for the ride payment"
          : s.manualPendingAmount > 0
            ? "Manual credit awaiting approval"
            : "Order earning pending";
      return column(
        "Pending",
        "amber",
        s.manualItems.length > 0 ? manualLines(s) : [line(head)],
        [head, ...(s.expectedAmount != null ? expectedDetail(s) : []), ...manualDetail(s), ...(s.failureReason ? [s.failureReason] : [])]
      );
    }

    case "failed":
      return column("Credit failed", "red", manualLines(s), [
        s.failureReason ?? "The automatic credit attempt failed",
        ...(s.expectedAmount != null ? expectedDetail(s) : []),
        ...manualDetail(s),
      ]);

    case "needs_review":
      return column("Not credited — needs review", "red", manualLines(s), [
        ...(s.failureReason ? [s.failureReason] : []),
        ...(s.expectedAmount != null ? expectedDetail(s) : []),
        ...manualDetail(s),
      ]);

    case "not_applicable":
    default:
      return legacy === "Debit" ? column("Debit", "red", []) : column("—", "gray", []);
  }
}

/** One-line text for CSV export and tooltips: badge, then the full detail. */
export function riderOrderCreditColumnText(c: RiderOrderCreditColumn): string {
  return [c.badge, ...(c.detail.length > 0 ? c.detail : c.lines.map((l) => l.text))].join(" · ");
}

/** CSV columns for one order's money, in the order of RIDER_ORDER_MONEY_CSV_HEADER. */
export const RIDER_ORDER_MONEY_CSV_HEADER = [
  "Expected earning",
  "Automatic credit",
  "Manual credit",
  "Debit",
  "Remaining",
  "Above expected",
  "Credit status",
  "Credit detail",
] as const;

export function riderOrderMoneyCsvCells(
  s: RiderOrderSettlement | null | undefined,
  legacy: LegacyWalletEntry,
  legacyAmount: number
): string[] {
  const text = riderOrderCreditColumnText(describeRiderOrderCreditColumn(s, legacy));
  if (!s) return ["", legacy === "Credit" ? legacyAmount.toFixed(2) : "", "", "", "", "", legacy, text];
  const money = (n: number | null | undefined) => (n == null ? "" : n.toFixed(2));
  return [
    money(s.expectedAmount),
    money(s.automaticAmount),
    money(s.manualAmount),
    money(s.debitedAmount),
    money(s.remainingAmount),
    money(s.excessAmount),
    s.label,
    text,
  ];
}
