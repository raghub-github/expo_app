/**
 * KITCHEN KOT. Built from KitchenTicketInput only — the type has no money, no customer phone and
 * no handover codes, and this module does not import money.ts. Independent tests render it and
 * assert that no amount, currency or payment wording appears.
 */
import type { KotBlock, KotTicketDocument, TicketRenderOptions } from "./document";
import type { KitchenTicketInput } from "./snapshot";
import {
  FOOTER,
  countsLine,
  formatIstDateTime,
  formatOrderTypeLabel,
  header,
  itemDetailBlocks,
  itemTitle,
  kotNumberBlocks,
  notesAndPackaging,
  vegLabel,
} from "./common";

export function buildKitchenTicket(input: KitchenTicketInput, opts: TicketRenderOptions): KotTicketDocument {
  const o = input.order;
  const blocks: KotBlock[] = [
    ...header({ copyLabel: "KITCHEN COPY", storeName: input.store.name, reprint: !!opts.reprint }),
    ...kotNumberBlocks(o.kotNumber),
    { t: "kv", label: "Order ID", value: o.publicOrderId || "-" },
    { t: "kv", label: "CRN", value: o.crn || "-", bold: true },
  ];
  const placed = formatIstDateTime(o.placedAt);
  if (placed) blocks.push({ t: "kv", label: "Order Time", value: placed });
  const accepted = formatIstDateTime(o.acceptedAt);
  if (accepted) blocks.push({ t: "kv", label: "Accepted", value: accepted });
  blocks.push({ t: "kv", label: "Printed", value: formatIstDateTime(opts.printedAt) || "-" });
  blocks.push({ t: "kv", label: "Order Type", value: formatOrderTypeLabel(o.orderType), bold: true });
  const scheduled = (o.scheduledSummary ?? "").trim();
  if (scheduled) blocks.push({ t: "kv", label: "Scheduled", value: scheduled, bold: true });
  const veg = vegLabel(o.vegNonVeg);
  if (veg) blocks.push({ t: "kv", label: "Food", value: veg, bold: true });
  blocks.push({ t: "rule" });

  const customer = (o.customerName ?? "").trim();
  if (customer) {
    blocks.push({ t: "text", text: "CUSTOMER", bold: true });
    blocks.push({ t: "text", text: customer, bold: true });
    blocks.push({ t: "rule" });
  }

  blocks.push({ t: "text", text: `ITEMS (${input.items.length})`, bold: true });
  if (input.items.length === 0) blocks.push({ t: "text", text: "NO ITEMS", bold: true });
  input.items.forEach((item, i) => {
    blocks.push({ t: "text", text: itemTitle(item), bold: true, big: false });
    blocks.push(...itemDetailBlocks(item));
    if (i < input.items.length - 1) blocks.push({ t: "rule", style: "dots" });
  });
  blocks.push({ t: "rule" });
  blocks.push(...notesAndPackaging(input.orderNotes, input.packaging));
  blocks.push(countsLine(input.items));
  blocks.push({ t: "rule" });
  blocks.push(...FOOTER);
  return { kind: "KITCHEN", blocks };
}
