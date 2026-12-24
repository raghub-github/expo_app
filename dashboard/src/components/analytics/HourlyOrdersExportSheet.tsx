"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Loader2, Search, X } from "lucide-react";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { ticketsNumFont } from "@/lib/fonts/tickets-fonts";

type ExportUser = { userId: number; fullName: string; email: string; systemUserId: string };

const INPUT =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#4B49AC] focus:ring-2 focus:ring-[#4B49AC]/15";
const CHECKBOX = "h-4 w-4 shrink-0 rounded border-slate-300 accent-[#4B49AC]";

/** Exact email, EMP ID, or numeric user id. A short id also matches one email's part before @. */
function matchUsers(users: ExportUser[], tokens: string[]) {
  const found = new Map<number, ExportUser>();
  const missing: string[] = [];
  for (const token of tokens) {
    const exact = users.filter(
      (u) =>
        u.email.toLowerCase() === token ||
        u.systemUserId.toLowerCase() === token ||
        String(u.userId) === token
    );
    const hits =
      exact.length > 0
        ? exact
        : users.filter((u) => u.email.toLowerCase().split("@")[0] === token);
    if (hits.length === 0) missing.push(token);
    for (const u of hits) found.set(u.userId, u);
  }
  return { users: [...found.values()], missing };
}

function shiftDay(ymd: string, days: number) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function fetchUsers(): Promise<ExportUser[]> {
  const res = await fetch("/api/analytics/agents?category=agents&period=today", {
    credentials: "include",
  });
  const json = (await res.json()) as {
    success?: boolean;
    error?: string;
    data?: { agents: ExportUser[] };
  };
  if (!res.ok || !json.success || !json.data) throw new Error(json.error || "Failed to load users");
  return json.data.agents;
}

/** Export filters for the hourly report. Closes only from its own buttons. */
export function HourlyOrdersExportSheet({
  initialFrom,
  initialTo,
  today,
  onClose,
}: {
  initialFrom: string;
  initialTo: string;
  today: string;
  onClose: () => void;
}) {
  const [entered, setEntered] = useState(false);
  const [fromDate, setFromDate] = useState(initialFrom);
  const [fromTime, setFromTime] = useState("00:00");
  const [toDate, setToDate] = useState(initialTo);
  const [toTime, setToTime] = useState("23:59");
  /** null = everyone, including people no longer in the active user list. */
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [search, setSearch] = useState("");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const usersQuery = useQuery({
    queryKey: ["analytics", "export-users"],
    queryFn: fetchUsers,
    staleTime: 5 * 60_000,
  });
  const users = usersQuery.data ?? [];
  const tokens = search
    .split(/[,;\n]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  const lookup = tokens.length > 0 ? matchUsers(users, tokens) : null;
  const multi = tokens.length > 1 || /[,;\n]/.test(search);
  /** Comma list, or one exact email / EMP ID, selects those users. */
  const selecting =
    lookup != null && (multi || (lookup.missing.length === 0 && lookup.users.length > 0));
  const visibleUsers = selecting
    ? lookup.users
    : users.filter((u) =>
        `${u.fullName} ${u.email} ${u.systemUserId}`.toLowerCase().includes(tokens[0] ?? "")
      );

  const presets = [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: shiftDay(today, -1), to: shiftDay(today, -1) },
    { label: "Last 7 days", from: shiftDay(today, -6), to: today },
    { label: "This month", from: `${today.slice(0, 8)}01`, to: today },
  ];

  const from = `${fromDate}T${fromTime}`;
  const to = `${toDate}T${toTime}`;
  const periodError =
    !fromDate || !fromTime || !toDate || !toTime
      ? "Choose a start and end date and time."
      : to < from
        ? "The end must be after the start."
        : null;
  const noUsers = picked != null && picked.size === 0;

  function applySearch(value: string) {
    setSearch(value);
    const nextTokens = value
      .split(/[,;\n]+/)
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean);
    if (nextTokens.length === 0) return;
    const next = matchUsers(users, nextTokens);
    const commaList = nextTokens.length > 1 || /[,;\n]/.test(value);
    if (commaList || (next.missing.length === 0 && next.users.length > 0)) {
      setPicked(new Set(next.users.map((u) => u.userId)));
    }
  }

  function toggleUser(id: number) {
    const next = new Set(picked ?? []);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  }

  async function handleExport() {
    setExporting(true);
    setError(null);
    try {
      const params = new URLSearchParams({ from, to });
      if (picked) params.set("agents", [...picked].join(","));
      const res = await fetch(`/api/analytics/hourly-orders/export?${params}`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(json?.error || "Could not create the Excel file. Please try again.");
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `hourly-agent-orders_${from.replace(":", "")}_to_${to.replace(":", "")}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the Excel file. Please try again.");
      setExporting(false);
    }
  }

  return (
    <ModalPortal>
      <div className={`${ticketsNumFont.className} fixed inset-0 z-[160] flex justify-end`}>
        <div
          className={`absolute inset-0 bg-slate-900/40 transition-opacity duration-200 ${entered ? "opacity-100" : "opacity-0"}`}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="hourly-export-title"
          className={`relative flex h-full w-full max-w-md flex-col bg-white shadow-2xl transition-transform duration-200 ${entered ? "translate-x-0" : "translate-x-full"}`}
        >
          <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                <FileSpreadsheet className="h-5 w-5" />
              </span>
              <div>
                <h2 id="hourly-export-title" className="text-base font-semibold text-slate-900">
                  Export hourly report
                </h2>
                <p className="text-xs text-slate-500">Download as an Excel file (.xlsx)</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <X className="h-5 w-5" />
            </button>
          </header>

          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-5">
            <section>
              <h3 className="text-sm font-semibold text-slate-900">Date and time (IST)</h3>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {presets.map((p) => {
                  const active =
                    fromDate === p.from &&
                    toDate === p.to &&
                    fromTime === "00:00" &&
                    toTime === "23:59";
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setFromDate(p.from);
                        setToDate(p.to);
                        setFromTime("00:00");
                        setToTime("23:59");
                      }}
                      className={`rounded-md border px-3 py-1 text-xs font-medium ${
                        active
                          ? "border-[#4B49AC] bg-[#4B49AC] text-white"
                          : "border-slate-200 text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 grid grid-cols-[3rem_1fr_7.5rem] items-center gap-2">
                <span className="text-xs font-medium text-slate-500">From</span>
                <input
                  type="date"
                  aria-label="From date"
                  value={fromDate}
                  max={today}
                  onChange={(e) => setFromDate(e.target.value)}
                  className={INPUT}
                />
                <input
                  type="time"
                  aria-label="From time"
                  value={fromTime}
                  onChange={(e) => setFromTime(e.target.value)}
                  className={INPUT}
                />
                <span className="text-xs font-medium text-slate-500">To</span>
                <input
                  type="date"
                  aria-label="To date"
                  value={toDate}
                  max={today}
                  onChange={(e) => setToDate(e.target.value)}
                  className={INPUT}
                />
                <input
                  type="time"
                  aria-label="To time"
                  value={toTime}
                  onChange={(e) => setToTime(e.target.value)}
                  className={INPUT}
                />
              </div>
              {periodError ? <p className="mt-2 text-xs text-red-600">{periodError}</p> : null}
            </section>

            <section className="flex min-h-[260px] flex-1 flex-col">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Users</h3>
                <span className="text-xs text-slate-500">
                  {picked ? `${picked.size} selected` : "All users"}
                </span>
              </div>
              <div className="relative mt-2.5">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  aria-label="Search users"
                  placeholder="Email or EMP ID, comma separated"
                  value={search}
                  onChange={(e) => applySearch(e.target.value)}
                  className={`${INPUT} pl-9`}
                />
              </div>
              {selecting && lookup?.missing.length ? (
                <p className="mt-2 text-xs text-red-600">
                  Not found: {lookup.missing.join(", ")}
                </p>
              ) : null}
              <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-200">
                <label className="flex cursor-pointer items-center gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-medium text-slate-900">
                  <input
                    type="checkbox"
                    checked={picked == null}
                    onChange={(e) => setPicked(e.target.checked ? null : new Set())}
                    className={CHECKBOX}
                  />
                  All users
                </label>
                {usersQuery.isLoading ? (
                  <p className="px-3 py-6 text-center text-xs text-slate-500">Loading users…</p>
                ) : usersQuery.error ? (
                  <div className="px-3 py-6 text-center text-xs text-red-600">
                    <p>Could not load the user list.</p>
                    <button
                      type="button"
                      onClick={() => void usersQuery.refetch()}
                      className="mt-1 font-semibold underline"
                    >
                      Try again
                    </button>
                  </div>
                ) : visibleUsers.length === 0 ? (
                  <p className="px-3 py-6 text-center text-xs text-slate-500">No users found.</p>
                ) : (
                  visibleUsers.map((u) => (
                    <label
                      key={u.userId}
                      className="flex cursor-pointer items-center gap-3 border-b border-slate-100 px-3 py-2 last:border-b-0 hover:bg-slate-50"
                    >
                      <input
                        type="checkbox"
                        checked={picked?.has(u.userId) ?? false}
                        onChange={() => toggleUser(u.userId)}
                        className={CHECKBOX}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-slate-900">{u.fullName}</span>
                        <span className="block truncate text-xs text-slate-500">{u.email}</span>
                      </span>
                      <span className="shrink-0 text-[11px] text-slate-500">{u.systemUserId}</span>
                    </label>
                  ))
                )}
              </div>
              {noUsers ? (
                <p className="mt-2 text-xs text-red-600">Choose at least one user.</p>
              ) : null}
            </section>
          </div>

          <footer className="border-t border-slate-200 px-5 py-4">
            {error ? (
              <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                {error}
              </p>
            ) : null}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={exporting || periodError != null || noUsers}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-[#4B49AC] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#3f3d96] disabled:opacity-50"
              >
                {exporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {exporting ? "Preparing…" : "Download Excel"}
              </button>
            </div>
          </footer>
        </div>
      </div>
    </ModalPortal>
  );
}
