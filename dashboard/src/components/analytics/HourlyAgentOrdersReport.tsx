"use client";

import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarDays, Download, Search } from "lucide-react";
import { ticketsNumFont } from "@/lib/fonts/tickets-fonts";
import type { HourlyAgentOrdersReport as Report } from "@/lib/analytics/hourly-agent-orders";
import { HourlyOrdersExportSheet } from "./HourlyOrdersExportSheet";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const LINE = "border-b border-r border-slate-200";
const HEAD = `${LINE} bg-slate-50 text-slate-700`;
const SIDE = `${LINE} bg-white text-slate-900`;
const TOTAL_COL = "sticky right-0 z-[1] min-w-[84px] border-l";
const NAME_COL = "sticky left-0 z-[1] w-[200px] min-w-[200px] max-w-[200px]";
const ID_COL = "w-[130px] min-w-[130px] sm:sticky sm:left-[200px] sm:z-[1]";

type AgentLine = {
  key: string;
  name: string;
  email: string | null;
  systemUserId: string | null;
  byHour: number[];
  activeDaysByHour: number[];
  total: number;
};

/** Pivot the hourly buckets into one line per agent, busiest first. */
function toAgentLines(report: Report | undefined): AgentLine[] {
  const lines = new Map<string, AgentLine>();
  for (const bucket of report?.hourly ?? []) {
    for (const a of bucket.agents) {
      let line = lines.get(a.key);
      if (!line) {
        line = {
          key: a.key,
          name: a.name,
          email: a.email,
          systemUserId: a.systemUserId,
          byHour: HOURS.map(() => 0),
          activeDaysByHour: HOURS.map(() => 0),
          total: 0,
        };
        lines.set(a.key, line);
      }
      line.byHour[bucket.hour] = a.orders;
      line.activeDaysByHour[bucket.hour] = a.activeDays;
      line.total += a.orders;
    }
  }
  return [...lines.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

function formatAverage(value: number) {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 1 });
}
function istNow() {
  const now = new Date();
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now)
  );
  return { day, hour };
}

function formatDay(ymd: string) {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

async function fetchReport(from: string, to: string): Promise<Report> {
  const res = await fetch(`/api/analytics/hourly-orders?${new URLSearchParams({ from, to })}`, {
    credentials: "include",
    cache: "no-store",
  });
  const json = (await res.json()) as { success?: boolean; error?: string; data?: Report };
  if (!res.ok || !json.success || !json.data) {
    throw new Error(json.error || "Failed to load hourly report");
  }
  return json.data;
}

function DateButton({
  label,
  value,
  max,
  onPick,
}: {
  label: string;
  value: string;
  max: string;
  onPick: (day: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  function openCalendar() {
    const el = inputRef.current;
    if (!el) return;
    if (typeof el.showPicker === "function") el.showPicker();
    else el.focus();
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={openCalendar}
        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
      >
        <CalendarDays className="h-3.5 w-3.5 text-slate-400" />
        <span className="font-normal text-slate-500">{label}</span>
        {formatDay(value)}
      </button>
      <input
        ref={inputRef}
        type="date"
        value={value}
        max={max}
        tabIndex={-1}
        onChange={(e) => {
          if (e.target.value && e.target.value <= max) onPick(e.target.value);
        }}
        className="pointer-events-none absolute inset-0 opacity-0"
        aria-label={`${label} date`}
      />
    </div>
  );
}

export function HourlyAgentOrdersReport() {
  const [now, setNow] = useState(istNow);
  /** null follows today, including past midnight. */
  const [picked, setPicked] = useState<{ from: string; to: string } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [search, setSearch] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const currentHourRef = useRef<HTMLTableCellElement>(null);

  useEffect(() => {
    const t = window.setInterval(() => setNow(istNow()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const from = picked?.from ?? now.day;
  const to = picked?.to ?? now.day;
  const isToday = from === now.day && to === now.day;

  function pickRange(nextFrom: string, nextTo: string) {
    setPicked(nextFrom === now.day && nextTo === now.day ? null : { from: nextFrom, to: nextTo });
  }

  const { data, error, isPlaceholderData, refetch } = useQuery({
    queryKey: ["analytics", "hourly-orders", from, to],
    queryFn: () => fetchReport(from, to),
    refetchInterval: to === now.day ? 30_000 : false,
    placeholderData: keepPreviousData,
  });

  // Late hours sit off-screen on most laptops, so bring the current one into view.
  const hasData = data != null;
  useEffect(() => {
    const box = scrollRef.current;
    const cell = currentHourRef.current;
    if (!hasData || !box) return;
    box.scrollLeft = isToday && cell ? cell.offsetLeft + cell.offsetWidth + 84 - box.clientWidth : 0;
  }, [hasData, isToday, now.hour]);

  const q = search.trim().toLowerCase();
  // Totals and averages below follow the rows on screen.
  const agents = toAgentLines(data).filter((a) =>
    [a.name, a.email, a.systemUserId].some((v) => v?.toLowerCase().includes(q))
  );
  const hourTotals = HOURS.map((h) => agents.reduce((sum, a) => sum + a.byHour[h], 0));
  /** Agent-days active in each hour, so a longer period still averages per agent per hour. */
  const hourActive = HOURS.map((h) => agents.reduce((sum, a) => sum + a.activeDaysByHour[h], 0));
  const grandTotal = hourTotals.reduce((sum, n) => sum + n, 0);
  const daysInRange = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  const hoursElapsed = daysInRange * 24 - (to === now.day ? 23 - now.hour : 0);
  const isFuture = (h: number) => isToday && h > now.hour;

  return (
    <section
      className={`${ticketsNumFont.className} mt-4 rounded-2xl border border-[#E4E7F7] bg-white p-4 shadow-[0_8px_28px_rgba(75,73,172,0.05)] sm:p-5`}
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-[#1E1C4A]">
            GATIMITRA | HOURLY AGENT ORDER REPORT
          </h3>
          <p className="mt-0.5 text-xs text-[#8B89B3]">
            Orders each agent worked on per hour (IST)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              aria-label="Search agents"
              placeholder="Search name, email or EMP ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 outline-none placeholder:text-slate-400 focus:border-[#4B49AC] focus:ring-2 focus:ring-[#4B49AC]/15"
            />
          </div>
          <DateButton
            label="From"
            value={from}
            max={now.day}
            onPick={(d) => pickRange(d, d > to ? d : to)}
          />
          <DateButton
            label="To"
            value={to}
            max={now.day}
            onPick={(d) => pickRange(d < from ? d : from, d)}
          />
          {isToday ? null : (
            <button
              type="button"
              onClick={() => setPicked(null)}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              Today
            </button>
          )}
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#4B49AC] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#3f3d96]"
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </button>
        </div>
      </div>

      {error ? (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
          <span>{error instanceof Error ? error.message : "Failed to load hourly report"}</span>
          <button type="button" onClick={() => void refetch()} className="font-semibold underline">
            Try again
          </button>
        </div>
      ) : null}

      <div
        ref={scrollRef}
        className={`max-h-[560px] overflow-auto rounded-xl border border-slate-200 transition-opacity ${
          !data || isPlaceholderData ? "opacity-50" : ""
        }`}
      >
        <table className="w-full border-separate border-spacing-0 text-center text-xs tabular-nums">
          <thead className="sticky top-0 z-[3]">
            <tr className="font-semibold">
              <th className={`${HEAD} ${NAME_COL} px-3 py-2 text-left`}>
                {from === to ? formatDay(from) : `${formatDay(from)} – ${formatDay(to)}`}
              </th>
              <th className={`${HEAD} ${ID_COL} px-3 py-2`}>Total</th>
              {HOURS.map((h) => (
                <th
                  key={h}
                  className={`${LINE} bg-slate-50 px-1 py-2 ${
                    hourTotals[h] === 0 ? "font-normal text-slate-400" : "text-slate-900"
                  }`}
                >
                  {isFuture(h) ? "" : hourTotals[h]}
                </th>
              ))}
              <th rowSpan={2} className={`${HEAD} ${TOTAL_COL} px-2 py-2`}>
                EMP TOTAL
              </th>
            </tr>
            <tr className="text-[11px] font-semibold">
              <th className={`${HEAD} ${NAME_COL} px-3 py-2 text-left`}>Agent Name</th>
              <th className={`${HEAD} ${ID_COL} px-3 py-2`}>EMP ID</th>
              {HOURS.map((h) => (
                <th
                  key={h}
                  ref={isToday && h === now.hour ? currentHourRef : undefined}
                  title={isToday && h === now.hour ? "Current hour" : undefined}
                  className={`${LINE} min-w-[44px] px-1 py-2 ${
                    isToday && h === now.hour
                      ? "bg-slate-200 text-slate-900"
                      : "bg-slate-50 text-slate-600"
                  }`}
                >
                  H_{String(h).padStart(2, "0")}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => (
              <tr key={a.key}>
                <th scope="row" className={`${SIDE} ${NAME_COL} px-3 py-1.5 text-left font-semibold`}>
                  <span className="block truncate" title={a.name}>
                    {a.name}
                  </span>
                  <span
                    className="block truncate text-[10px] font-normal text-slate-500"
                    title={a.email ?? undefined}
                  >
                    {a.email ?? "—"}
                  </span>
                </th>
                <td className={`${SIDE} ${ID_COL} px-2 py-1.5 text-[11px]`}>
                  {a.systemUserId ?? "—"}
                </td>
                {a.byHour.map((orders, h) => (
                  <td
                    key={h}
                    className={`${LINE} bg-white px-1 py-1.5 font-semibold text-slate-900`}
                  >
                    {orders || ""}
                  </td>
                ))}
                <td className={`${SIDE} ${TOTAL_COL} px-2 py-1.5 text-sm font-semibold`}>
                  {a.total}
                </td>
              </tr>
            ))}
            {data && agents.length === 0 ? (
              <tr>
                <td colSpan={27} className="bg-white px-3 py-8 text-center text-[#8B89B3]">
                  {q
                    ? "No agent matching your search has worked on an order in this period."
                    : "No agent has worked on an order in this period."}
                </td>
              </tr>
            ) : null}
          </tbody>
          <tfoot className="sticky bottom-0 z-[3]">
            <tr className="font-semibold">
              <th scope="row" className={`${HEAD} ${NAME_COL} px-3 py-2 text-left`}>
                AVERAGE
                <span className="block text-[10px] font-normal text-slate-500">
                  Orders per active agent
                </span>
              </th>
              <td className={`${HEAD} ${ID_COL} px-2 py-2 text-[11px]`}>
                {agents.length} {agents.length === 1 ? "agent" : "agents"}
              </td>
              {HOURS.map((h) => (
                <td
                  key={h}
                  className={`${LINE} bg-slate-50 px-1 py-2 ${
                    hourTotals[h] === 0 ? "font-normal text-slate-400" : "text-slate-900"
                  }`}
                >
                  {isFuture(h)
                    ? ""
                    : formatAverage(hourActive[h] > 0 ? hourTotals[h] / hourActive[h] : 0)}
                </td>
              ))}
              <td className={`${HEAD} ${TOTAL_COL} px-2 py-2`}>
                <span className="block text-sm">{grandTotal}</span>
                <span
                  className="block whitespace-nowrap text-[10px] font-normal text-slate-500"
                  title={`${grandTotal} orders over ${hoursElapsed} hours`}
                >
                  {formatAverage(grandTotal / hoursElapsed)} / hour
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {exportOpen ? (
        <HourlyOrdersExportSheet
          initialFrom={from}
          initialTo={to}
          today={now.day}
          onClose={() => setExportOpen(false)}
        />
      ) : null}
    </section>
  );
}
