"use client";

/**
 * Earning review: delivered orders whose rider was not paid automatically, why, and what is
 * still due. Nothing on this page moves money.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, RefreshCw } from "lucide-react";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import {
  RIDER_ORDER_MONEY_CSV_HEADER,
  describeRiderOrderAmount,
  describeRiderOrderCreditColumn,
  formatCreditTime,
  riderOrderCreditColumnText,
  riderOrderMoneyCsvCells,
} from "@/lib/riders/rider-order-credit-column";
import {
  RIDER_EARNING_REVIEW_DAYS,
  RIDER_EARNING_REVIEW_MAX_ORDERS,
  type RiderEarningReviewGroup,
  type RiderEarningReviewRow,
  type RiderEarningReviewSummary,
} from "@/lib/riders/rider-earning-review";
import { RiderOrderAmountCell, RiderOrderCreditCell } from "./RiderOrderEarningCells";

type ReviewData = {
  days: number;
  rows: RiderEarningReviewRow[];
  summary: RiderEarningReviewSummary;
  truncated: boolean;
};

const TABS: Array<{ key: Exclude<RiderEarningReviewGroup, "ok">; label: string }> = [
  { key: "action", label: "Needs action" },
  { key: "manual", label: "Settled by hand" },
  { key: "waiting", label: "Waiting" },
];

const SERVICE_LABEL: Record<string, string> = { food: "Food", parcel: "Parcel", person_ride: "Ride" };

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function downloadCsv(rows: RiderEarningReviewRow[], days: number) {
  const header = ["Order", "Service", "Rider", "Delivered", ...RIDER_ORDER_MONEY_CSV_HEADER];
  const lines = rows.map((r) => [
    r.orderId,
    SERVICE_LABEL[r.service] ?? r.service,
    `GMR${r.riderId}`,
    formatCreditTime(r.deliveredAt) ?? "",
    ...riderOrderMoneyCsvCells(r.settlement, "—", 0),
  ]);
  const csv = [header as readonly string[], ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `rider-earning-review-${days}d.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function RiderEarningReviewClient() {
  const [days, setDays] = useState<number>(30);
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("action");
  const [data, setData] = useState<ReviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (windowDays: number, signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/riders/earning-review?days=${windowDays}`, { cache: "no-store", signal });
      const body = (await res.json()) as { success?: boolean; data?: ReviewData; error?: string };
      if (signal?.aborted) return;
      if (!res.ok || !body.success || !body.data) throw new Error(body.error ?? "Could not load the earning review");
      setData(body.data);
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : "Could not load the earning review");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    void load(days, abort.signal);
    return () => abort.abort();
  }, [days, load]);

  const rows = useMemo(() => (data?.rows ?? []).filter((r) => r.group === tab), [data, tab]);
  const s = data?.summary;

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Earning review</h1>
          <p className="max-w-2xl text-sm text-slate-600">
            Delivered orders whose rider was not paid automatically, and why. This page only shows records; to pay a
            rider, add a wallet credit linked to the order from the rider&apos;s page.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm text-slate-600">
            <span className="sr-only">Period</span>
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900"
            >
              {RIDER_EARNING_REVIEW_DAYS.map((d) => (
                <option key={d} value={d}>
                  Last {d} days
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => void load(days)}
            disabled={loading}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => downloadCsv(rows, days)}
            disabled={rows.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <Download className="h-4 w-4" aria-hidden />
            Export CSV
          </button>
        </div>
      </div>

      {s ? (
        <p className="text-sm text-slate-700">
          <span className="font-semibold tabular-nums text-slate-900">₹{s.outstanding.toFixed(2)}</span> still due on{" "}
          {s.action} {s.action === 1 ? "order" : "orders"} that need action
          {s.unknownExpected > 0 ? `, ${s.unknownExpected} of them with no expected earning recorded` : ""}.
          {s.aboveExpected > 0 ? ` ₹${s.aboveExpected.toFixed(2)} was paid by hand above the expected earning.` : ""}
        </p>
      ) : null}

      <div role="tablist" aria-label="Earning status" className="flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === t.key
                ? "border-emerald-600 text-emerald-700"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            {t.label}
            {s ? <span className="ml-1.5 tabular-nums text-slate-500">{s[t.key]}</span> : null}
          </button>
        ))}
      </div>

      {error ? (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}. Use Refresh to try again.
        </div>
      ) : loading && !data ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner />
        </div>
      ) : rows.length === 0 ? (
        <p className="py-12 text-center text-sm text-slate-600">
          {tab === "action"
            ? `Every order delivered in the last ${days} days has been paid or settled.`
            : tab === "manual"
              ? `No order was settled by hand in the last ${days} days.`
              : "No order is waiting for a payment or an approval."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium text-slate-600">
              <tr>
                <th className="px-3 py-2">Order</th>
                <th className="px-3 py-2">Service</th>
                <th className="px-3 py-2">Rider</th>
                <th className="px-3 py-2">Delivered</th>
                <th className="px-3 py-2">Earning</th>
                <th className="px-3 py-2">Credit status</th>
                <th className="px-3 py-2">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => {
                const column = describeRiderOrderCreditColumn(r.settlement, "—");
                return (
                  <tr key={r.orderCoreId} className="align-top">
                    <td className="whitespace-nowrap px-3 py-2 font-medium">
                      <Link href={`/order/${encodeURIComponent(r.orderId)}`} className="text-emerald-700 hover:underline">
                        {r.orderId}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-700">{SERVICE_LABEL[r.service] ?? r.service}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <Link href={`/dashboard/riders?search=GMR${r.riderId}`} className="text-emerald-700 hover:underline">
                        GMR{r.riderId}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-700">
                      {formatCreditTime(r.deliveredAt) ?? "—"}
                    </td>
                    <td className="px-3 py-2">
                      <RiderOrderAmountCell
                        view={describeRiderOrderAmount(r.settlement)}
                        title={riderOrderCreditColumnText(column)}
                      />
                    </td>
                    <td className="max-w-[240px] px-3 py-2">
                      <RiderOrderCreditCell column={column} />
                    </td>
                    <td className="max-w-[280px] px-3 py-2 text-xs text-slate-600">
                      {r.settlement.failureReason ?? "No reason was recorded for this order"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data?.truncated ? (
        <p className="text-xs text-slate-600">
          Showing the latest {RIDER_EARNING_REVIEW_MAX_ORDERS} orders. Choose a shorter period to see them all.
        </p>
      ) : null}
    </div>
  );
}
