import * as XLSX from "xlsx";

export type AgentOrderEvent = {
  /** Epoch milliseconds. */
  at: number;
  agentKey: string;
  agentName: string;
  email: string | null;
  systemUserId: string | null;
  coreOrderId: number;
  orderId: string;
  action: string;
};

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** Excel day serial for the IST wall clock, so Excel sorts and filters it as a date. */
function istSerial(ms: number): number {
  return (ms + IST_OFFSET_MS) / DAY_MS + 25569;
}

function average(total: number, count: number): number {
  return count > 0 ? Math.round((total / count) * 10) / 10 : 0;
}

type Line = {
  dayIndex: number;
  first: AgentOrderEvent;
  byHour: Array<Set<number>>;
};

type AgentTotals = {
  first: AgentOrderEvent;
  orders: Set<number>;
  hourlyTotal: number;
  activeHours: number;
  actions: number;
};

function setColumnFormat(ws: XLSX.WorkSheet, col: number, fromRow: number, toRow: number, z: string) {
  for (let r = fromRow; r <= toRow; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: col })] as XLSX.CellObject | undefined;
    if (cell?.t === "n") cell.z = z;
  }
}

/** Three sheets: hourly grid (one row per agent per day), agent summary, every action. */
export function buildHourlyOrdersWorkbook(
  events: AgentOrderEvent[],
  info: { period: string; users: string }
): XLSX.WorkBook {
  const lines = new Map<string, Line>();
  for (const e of events) {
    const ist = e.at + IST_OFFSET_MS;
    const dayIndex = Math.floor(ist / DAY_MS);
    const key = `${dayIndex}|${e.agentKey}`;
    let line = lines.get(key);
    if (!line) {
      line = { dayIndex, first: e, byHour: HOURS.map(() => new Set<number>()) };
      lines.set(key, line);
    }
    line.byHour[Math.floor((ist % DAY_MS) / 3_600_000)].add(e.coreOrderId);
  }

  const lineTotal = (l: Line) => l.byHour.reduce((sum, s) => sum + s.size, 0);
  const sorted = [...lines.values()].sort(
    (a, b) =>
      a.dayIndex - b.dayIndex ||
      lineTotal(b) - lineTotal(a) ||
      a.first.agentName.localeCompare(b.first.agentName)
  );

  const hourTotals = HOURS.map((h) => sorted.reduce((sum, l) => sum + l.byHour[h].size, 0));
  const hourActive = HOURS.map((h) => sorted.filter((l) => l.byHour[h].size > 0).length);
  const grandTotal = hourTotals.reduce((a, b) => a + b, 0);
  const activeTotal = hourActive.reduce((a, b) => a + b, 0);

  const headerRow = 4;
  const hourly = XLSX.utils.aoa_to_sheet([
    ["GATIMITRA | HOURLY AGENT ORDER REPORT"],
    [`Period (IST): ${info.period}`],
    [`Users: ${info.users}`],
    [],
    [
      "Date",
      "Agent Name",
      "Email ID",
      "EMP ID",
      ...HOURS.map((h) => `H_${String(h).padStart(2, "0")}`),
      "EMP TOTAL",
    ],
    ...sorted.map((l) => [
      l.dayIndex + 25569,
      l.first.agentName,
      l.first.email ?? "",
      l.first.systemUserId ?? "",
      ...l.byHour.map((s) => s.size),
      lineTotal(l),
    ]),
    ["TOTAL", "", "", "", ...hourTotals, grandTotal],
    [
      "AVERAGE per active agent",
      "",
      "",
      "",
      ...HOURS.map((h) => average(hourTotals[h], hourActive[h])),
      average(grandTotal, activeTotal),
    ],
  ]);
  setColumnFormat(hourly, 0, headerRow + 1, headerRow + sorted.length, "dd-mmm-yyyy");
  hourly["!cols"] = [
    { wch: 25 },
    { wch: 24 },
    { wch: 32 },
    { wch: 18 },
    ...HOURS.map(() => ({ wch: 6 })),
    { wch: 11 },
  ];
  hourly["!autofilter"] = {
    ref: XLSX.utils.encode_range({ r: headerRow, c: 0 }, { r: headerRow + sorted.length, c: 28 }),
  };

  const agents = new Map<string, AgentTotals>();
  for (const l of sorted) {
    let a = agents.get(l.first.agentKey);
    if (!a) {
      a = { first: l.first, orders: new Set(), hourlyTotal: 0, activeHours: 0, actions: 0 };
      agents.set(l.first.agentKey, a);
    }
    a.hourlyTotal += lineTotal(l);
    a.activeHours += l.byHour.filter((s) => s.size > 0).length;
  }
  for (const e of events) {
    const a = agents.get(e.agentKey);
    if (!a) continue;
    a.orders.add(e.coreOrderId);
    a.actions += 1;
  }
  const summaryRows = [...agents.values()].sort((a, b) => b.hourlyTotal - a.hourlyTotal);
  const summary = XLSX.utils.aoa_to_sheet([
    [
      "Agent Name",
      "Email ID",
      "EMP ID",
      "Unique orders",
      "EMP TOTAL (hourly)",
      "Actions",
      "Active hours",
      "Average per active hour",
    ],
    ...summaryRows.map((a) => [
      a.first.agentName,
      a.first.email ?? "",
      a.first.systemUserId ?? "",
      a.orders.size,
      a.hourlyTotal,
      a.actions,
      a.activeHours,
      average(a.hourlyTotal, a.activeHours),
    ]),
  ]);
  summary["!cols"] = [24, 32, 18, 14, 19, 10, 13, 24].map((wch) => ({ wch }));
  summary["!autofilter"] = { ref: `A1:H${summaryRows.length + 1}` };

  const details = XLSX.utils.aoa_to_sheet([
    ["Date & time (IST)", "Agent Name", "Email ID", "EMP ID", "Order ID", "Action"],
    ...[...events]
      .sort((a, b) => a.at - b.at)
      .map((e) => [
        istSerial(e.at),
        e.agentName,
        e.email ?? "",
        e.systemUserId ?? "",
        e.orderId,
        e.action,
      ]),
  ]);
  setColumnFormat(details, 0, 1, events.length, "dd-mmm-yyyy hh:mm:ss");
  details["!cols"] = [22, 24, 32, 18, 18, 30].map((wch) => ({ wch }));
  details["!autofilter"] = { ref: `A1:F${events.length + 1}` };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, hourly, "Hourly Report");
  XLSX.utils.book_append_sheet(wb, summary, "Agent Summary");
  XLSX.utils.book_append_sheet(wb, details, "Order Details");
  return wb;
}
