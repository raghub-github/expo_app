/**
 * One order's earning, drawn the same way in the rider page's recent orders and the
 * rider's full order history: the expected earning struck through when the engine did
 * not pay it, what was paid, what is still due, and each linked credit on its own line.
 * All wording and rules live in lib/riders/rider-order-credit-column.ts.
 */
import {
  riderOrderCreditColumnText,
  type RiderOrderAmountView,
  type RiderOrderCreditColumn,
  type RiderOrderCreditTone,
} from "@/lib/riders/rider-order-credit-column";

const TEXT_TONE: Record<RiderOrderCreditTone, string> = {
  emerald: "text-emerald-700",
  red: "text-red-700",
  sky: "text-sky-700",
  amber: "text-amber-700",
  gray: "text-slate-500",
};

const BADGE_TONE: Record<RiderOrderCreditTone, string> = {
  emerald: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  red: "bg-red-50 text-red-700 ring-red-600/15",
  sky: "bg-sky-50 text-sky-700 ring-sky-600/15",
  amber: "bg-amber-50 text-amber-700 ring-amber-600/20",
  gray: "bg-gray-50 text-gray-500 ring-gray-400/15",
};

export function RiderOrderAmountCell({
  view,
  title,
  align = "left",
}: {
  view: RiderOrderAmountView;
  title?: string;
  align?: "left" | "right";
}) {
  const empty = !view.expected && !view.paid && view.notes.length === 0;
  if (empty) return <span className="text-xs text-gray-400">—</span>;
  return (
    <div
      className={`flex flex-col gap-0.5 leading-tight ${align === "right" ? "items-end" : "items-start"}`}
      title={title}
    >
      {view.expected ? (
        <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
          <span
            className={`text-[11px] font-semibold tabular-nums ${
              view.expected.strike
                ? "text-slate-400 line-through decoration-slate-400"
                : "text-slate-700"
            }`}
          >
            {view.expected.text}
          </span>
          <span className="text-[9px] text-slate-500">{view.expected.note}</span>
        </span>
      ) : null}
      {view.paid ? (
        <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
          <span className={`text-xs font-bold tabular-nums ${TEXT_TONE[view.paid.tone]}`}>{view.paid.text}</span>
          {view.paid.note ? <span className="text-[9px] text-slate-500">{view.paid.note}</span> : null}
        </span>
      ) : null}
      {view.notes.map((n, i) => (
        <span key={i} className={`text-[10px] font-medium tabular-nums ${TEXT_TONE[n.tone]}`}>
          {n.text}
        </span>
      ))}
    </div>
  );
}

export function RiderOrderCreditCell({
  column,
  align = "left",
}: {
  column: RiderOrderCreditColumn;
  align?: "left" | "right";
}) {
  if (column.badge === "—") return <span className="text-xs text-gray-400">—</span>;
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${align === "right" ? "items-end" : "items-start"}`} title={riderOrderCreditColumnText(column)}>
      <span
        className={`inline-flex w-fit items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${BADGE_TONE[column.tone]}`}
      >
        {column.badge}
      </span>
      {column.lines.length > 0 ? (
        <ul className="space-y-0.5">
          {column.lines.map((l, i) => (
            <li key={i} className="leading-snug" title={l.title ?? undefined}>
              <span className="block truncate text-[10px] font-medium text-slate-700 tabular-nums">{l.text}</span>
              {l.sub ? <span className="block truncate text-[9px] text-slate-500">{l.sub}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
