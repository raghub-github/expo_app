"use client";

/**
 * "Rider earning" on the order details page: expected, paid, each manual credit and the
 * status, from the same settlement answer as the rider pages.
 */
import { useEffect, useState } from "react";
import {
  describeRiderOrderAmount,
  describeRiderOrderCreditColumn,
  riderOrderCreditColumnText,
} from "@/lib/riders/rider-order-credit-column";
import type { RiderOrderSettlement } from "@/lib/riders/rider-order-settlement-status";
import { RiderOrderAmountCell, RiderOrderCreditCell } from "./RiderOrderEarningCells";

export function OrderRiderEarningRow({
  orderCoreId,
  orderStatus,
}: {
  orderCoreId: number;
  /** Reloads the answer when the order moves on (delivered → credited). */
  orderStatus?: string | null;
}) {
  const [settlement, setSettlement] = useState<RiderOrderSettlement | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/orders/${orderCoreId}/rider-earning`, {
          cache: "no-store",
          signal: abort.signal,
        });
        const body = (await res.json()) as {
          success?: boolean;
          data?: { settlement: RiderOrderSettlement | null } | null;
        };
        if (abort.signal.aborted) return;
        setFailed(!res.ok || body.success !== true);
        setSettlement(body.data?.settlement ?? null);
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      }
    })();
    return () => abort.abort();
  }, [orderCoreId, orderStatus]);

  if (failed) return <p className="text-[11px] text-slate-500">Rider earning could not be loaded.</p>;
  if (!settlement || settlement.status === "not_applicable") return null;
  const column = describeRiderOrderCreditColumn(settlement, "—");
  return (
    <section
      aria-label="Rider earning"
      className="flex items-start justify-between gap-3 rounded-md border border-[#e5e5e5] bg-slate-50/60 px-2.5 py-2"
      title={riderOrderCreditColumnText(column)}
    >
      <div className="min-w-0">
        <p className="mb-0.5 text-[10px] font-semibold text-gati-text-secondary">Rider earning</p>
        <RiderOrderAmountCell view={describeRiderOrderAmount(settlement)} />
      </div>
      <RiderOrderCreditCell column={column} align="right" />
    </section>
  );
}
