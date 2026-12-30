/**
 * One print job = one bundle: MANAGER, then a feed and tear line, then KITCHEN, then a cut —
 * both rendered from the same immutable snapshot. Each ticket is a separate payload so the
 * device can report exactly which tickets reached the printer.
 */
import type { KotTicketDocument } from "./document";
import { renderTicketText } from "./document";
import { encodeCut, encodeSeparator, encodeTicketEscPos, type EscPosCapabilities, type TextRasterizer } from "./escpos";
import { buildKitchenTicket } from "./kitchenTicket";
import { buildManagerTicket } from "./managerTicket";
import { KOT_TICKET_ORDER, toKitchenTicketInput, type KotSnapshotV1, type KotTicketKind } from "./snapshot";

export type BundleOptions = {
  printedAt: string;
  reprint?: boolean;
};

/** Ticket documents for the requested tickets, always in MANAGER → KITCHEN order. */
export function buildTicketDocuments(
  snapshot: KotSnapshotV1,
  tickets: readonly KotTicketKind[],
  opts: BundleOptions,
): KotTicketDocument[] {
  const want = new Set(tickets);
  const out: KotTicketDocument[] = [];
  for (const kind of KOT_TICKET_ORDER) {
    if (!want.has(kind)) continue;
    out.push(kind === "MANAGER" ? buildManagerTicket(snapshot, opts) : buildKitchenTicket(toKitchenTicketInput(snapshot), opts));
  }
  return out;
}

export type TicketPayload = {
  ticket: KotTicketKind;
  bytes: Uint8Array;
  unencodable: string[];
  warnings: string[];
};

export function renderEscPosBundle(
  snapshot: KotSnapshotV1,
  tickets: readonly KotTicketKind[],
  opts: BundleOptions & { caps: EscPosCapabilities; rasterizer?: TextRasterizer; cutBetweenTickets?: boolean },
): TicketPayload[] {
  const docs = buildTicketDocuments(snapshot, tickets, opts);
  return docs.map((doc, i) => {
    const r = encodeTicketEscPos(doc, { caps: opts.caps, rasterizer: opts.rasterizer, initialize: i === 0 });
    const last = i === docs.length - 1;
    const tail = last
      ? encodeCut(opts.caps)
      : opts.cutBetweenTickets && opts.caps.cut !== "none"
        ? encodeCut(opts.caps)
        : encodeSeparator(opts.caps);
    const bytes = new Uint8Array(r.bytes.length + tail.length);
    bytes.set(r.bytes, 0);
    bytes.set(tail, r.bytes.length);
    return { ticket: doc.kind, bytes, unencodable: r.unencodable, warnings: r.warnings };
  });
}

/** Text preview of the whole bundle as it would print in text mode. */
export function renderTextBundle(
  snapshot: KotSnapshotV1,
  tickets: readonly KotTicketKind[],
  opts: BundleOptions & { columns: number },
): string {
  const docs = buildTicketDocuments(snapshot, tickets, opts);
  const sep = "\n\n" + "- ".repeat(Math.floor(opts.columns / 2)).trimEnd() + "\n\n";
  return docs.map((d) => renderTicketText(d, opts.columns)).join(sep);
}
