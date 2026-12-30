/**
 * MANAGER KOT: the existing GatiMitra KOT layout (header, KOT number, order meta, customer, items,
 * notes, totals line, pickup OTP + QR) plus the money the merchant bill shows: per-line amounts,
 * item total, packaging, discount, taxes (when non-zero), total and payment.
 */
import type { KotBlock, KotTicketDocument, TicketRenderOptions } from "./document";
import type { KotSnapshotV1 } from "./snapshot";
import {
  FOOTER,
  countsLine,
  formatIstDateTime,
  formatOrderTypeLabel,
  header,
  isSelfPickupOrderType,
  itemDetailBlocks,
  itemTitle,
  kotNumberBlocks,
  notesAndPackaging,
  vegLabel,
} from "./common";
import { formatPaise, paymentLine } from "./money";

/** Customer mobile as the existing KOT prints it. */
function formatCustomerPhone(raw: string | null): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return trimmed;
}

export function buildManagerTicket(s: KotSnapshotV1, opts: TicketRenderOptions): KotTicketDocument {
  const o = s.order;
  const m = s.money;
  const blocks: KotBlock[] = [
    ...header({ copyLabel: "MANAGER COPY", storeName: s.store.name, reprint: !!opts.reprint }),
  ];
  const address = (s.store.address ?? "").trim();
  if (address) blocks.push({ t: "text", text: address, align: "center" });
  blocks.push(...kotNumberBlocks(o.kotNumber));
  blocks.push({ t: "kv", label: "Order ID", value: o.publicOrderId || "-" });
  blocks.push({ t: "kv", label: "CRN", value: o.crn || "-", bold: true });
  blocks.push({ t: "kv", label: "Internal Ref", value: String(o.ordersCoreId) });
  const placed = formatIstDateTime(o.placedAt);
  if (placed) blocks.push({ t: "kv", label: "Order Time", value: placed });
  const accepted = formatIstDateTime(o.acceptedAt);
  if (accepted) blocks.push({ t: "kv", label: "Accepted", value: accepted });
  blocks.push({ t: "kv", label: "Printed", value: formatIstDateTime(opts.printedAt) || "-" });
  blocks.push({ t: "kv", label: "Order Type", value: formatOrderTypeLabel(o.orderType), bold: true });
  const scheduled = (o.scheduledSummary ?? "").trim();
  if (scheduled) blocks.push({ t: "kv", label: "Scheduled", value: scheduled, bold: true });
  const veg = vegLabel(o.vegNonVeg);
  if (veg) blocks.push({ t: "kv", label: "Food", value: veg });
  const pay = paymentLine(m.paymentMethod, m.paymentStatus);
  if (pay) blocks.push({ t: "kv", label: "Payment", value: pay });
  blocks.push({ t: "rule" });

  const name = (o.customerName ?? "").trim();
  const phone = formatCustomerPhone(s.contact.customerPhone);
  const customer = name && phone ? `${name} / ${phone}` : name || phone;
  if (customer) {
    blocks.push({ t: "text", text: "CUSTOMER", bold: true });
    blocks.push({ t: "text", text: customer, bold: true });
    blocks.push({ t: "rule" });
  }

  const amountByItem = new Map<number, (typeof m.lines)[number]>();
  for (const l of m.lines) amountByItem.set(l.itemIndex, l);
  blocks.push({ t: "text", text: `ITEMS (${s.items.length})`, bold: true });
  if (s.items.length === 0) blocks.push({ t: "text", text: "NO ITEMS", bold: true });
  s.items.forEach((item, i) => {
    const line = amountByItem.get(i);
    if (line) blocks.push({ t: "lr", left: itemTitle(item), right: formatPaise(line.amountPaise), bold: true });
    else blocks.push({ t: "text", text: itemTitle(item), bold: true });
    blocks.push(...itemDetailBlocks(item));
    if (line && line.catalogPaise != null && line.catalogPaise > line.amountPaise) {
      const label = (line.offerLabel ?? "").trim() || "Offer";
      blocks.push({ t: "detail", text: `${label} (was ${formatPaise(line.catalogPaise)})` });
    }
    if (i < s.items.length - 1) blocks.push({ t: "rule", style: "dots" });
  });
  blocks.push({ t: "rule" });
  blocks.push(...notesAndPackaging(s.orderNotes, s.packaging));
  blocks.push(countsLine(s.items));
  blocks.push({ t: "rule" });

  blocks.push({ t: "lr", left: "Item total", right: formatPaise(m.subtotalPaise) });
  if (m.packagingPaise > 0) blocks.push({ t: "lr", left: "Packaging", right: formatPaise(m.packagingPaise) });
  if (m.discountPaise > 0) blocks.push({ t: "lr", left: "Discount", right: formatPaise(-m.discountPaise) });
  if (m.taxesPaise > 0) blocks.push({ t: "lr", left: "Taxes", right: formatPaise(m.taxesPaise) });
  blocks.push({ t: "lr", left: "TOTAL", right: formatPaise(m.totalPaise), bold: true });

  const selfPickup = s.handover.selfPickup || isSelfPickupOrderType(o.orderType);
  if (!selfPickup) {
    const otp = (s.handover.pickupOtp ?? "").trim();
    const token = (s.handover.pickupToken ?? "").trim();
    blocks.push({ t: "rule", style: "double" });
    if (otp) {
      blocks.push({ t: "text", text: "PICKUP OTP", align: "center", bold: true });
      blocks.push({ t: "text", text: otp, align: "center", bold: true, big: true });
    }
    if (token) {
      blocks.push({ t: "text", text: "SCAN QR FOR PICKUP", align: "center", bold: true });
      blocks.push({ t: "qr", data: token });
      blocks.push({ t: "text", text: "Scan QR to verify pickup", align: "center" });
    } else {
      blocks.push({ t: "text", text: "Pickup QR unavailable - reprint this KOT", align: "center", bold: true });
    }
  }
  blocks.push({ t: "rule" });
  blocks.push(...FOOTER);
  return { kind: "MANAGER", blocks };
}
