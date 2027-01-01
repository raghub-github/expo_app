/**
 * An order an admin paid by hand, as the rider sees it: what was expected, what was paid,
 * and what is still due. Amounts come from the server (manualSettlement on the order);
 * nothing is worked out here beyond wording, so the app and the dashboard agree.
 */
import type { RiderOrderSummary } from "@/src/services/api/riderApi";

export type RiderManualSettlement = NonNullable<RiderOrderSummary["manualSettlement"]>;

/** ₹33.57, ₹22 (paise only when there are any). */
export function formatRupeesExact(amount: number): string {
  const n = Math.round(amount * 100) / 100;
  return `₹${n.toLocaleString("en-IN", {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

type Translate = (key: string, fallback: string) => string;

export type ManualSettlementView = {
  /** Struck through: this order's own earning was not paid automatically. */
  expected: string | null;
  paid: string;
  statusLabel: string;
  balance: { text: string; tone: "due" | "extra" | "settled" } | null;
  credits: Array<{ key: string; amount: string; detail: string }>;
};

export function describeManualSettlement(
  m: RiderManualSettlement | null | undefined,
  t: Translate = (_k, fallback) => fallback,
  formatTime: (iso: string) => string = () => ""
): ManualSettlementView | null {
  if (!m) return null;
  const statusLabel =
    m.status === "partially_credited"
      ? t("orders.manualSettlement.partial", "Partially credited")
      : m.status === "manual_settled"
        ? t("orders.manualSettlement.settled", "Fully settled manually")
        : t("orders.manualSettlement.manual", "Manual credit");
  const balance =
    m.remainingAmount == null
      ? null
      : m.remainingAmount > 0
        ? {
            text: `${formatRupeesExact(m.remainingAmount)} ${t("orders.manualSettlement.remaining", "remaining")}`,
            tone: "due" as const,
          }
        : m.excessAmount > 0
          ? {
              text: `${formatRupeesExact(m.excessAmount)} ${t("orders.manualSettlement.above", "above expected")}`,
              tone: "extra" as const,
            }
          : { text: `${formatRupeesExact(0)} ${t("orders.manualSettlement.remaining", "remaining")}`, tone: "settled" as const };
  return {
    expected: m.expectedAmount != null ? formatRupeesExact(m.expectedAmount) : null,
    paid: formatRupeesExact(m.manualAmount),
    statusLabel,
    balance,
    credits: m.manualCredits.map((c) => {
      const at = c.creditedAt ? formatTime(c.creditedAt) : "";
      return {
        key: c.ref,
        amount: `+${formatRupeesExact(c.amount)}`,
        detail: at ? `${c.ref} · ${at}` : c.ref,
      };
    }),
  };
}
