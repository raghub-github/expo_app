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

/** Copies per ticket, 1…3; anything else prints one. */
export type TicketCopies = Partial<Record<KotTicketKind, number>>;
export function copiesOf(copies: TicketCopies | null | undefined, ticket: KotTicketKind): number {
  const n = copies?.[ticket];
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 3 ? n : 1;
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
  opts: BundleOptions & { caps: EscPosCapabilities; rasterizer?: TextRasterizer; cutBetweenTickets?: boolean; copies?: TicketCopies | null },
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
    // All copies of a ticket are one payload: the ticket counts as printed only when every copy was sent.
    const n = copiesOf(opts.copies, doc.kind);
    const again = n > 1 && i === 0 ? encodeTicketEscPos(doc, { caps: opts.caps, rasterizer: opts.rasterizer }).bytes : r.bytes;
    const between = opts.caps.cut === "none" ? encodeSeparator(opts.caps) : encodeCut(opts.caps);
    const parts: Uint8Array[] = [];
    for (let c = 0; c < n; c++) parts.push(c === 0 ? r.bytes : again, c === n - 1 ? tail : between);
    const bytes = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.length;
    }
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
