/**
 * Formatting shared by BOTH tickets. Nothing in this file may take or format an amount:
 * money formatting lives in money.ts, which only the manager ticket imports.
 */
import type { KotBlock } from "./document";
import type { KotSnapshotItem } from "./snapshot";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** "29-Dec-26 07:45 PM" in India Standard Time (fits a 58 mm line); deterministic, no Intl. */
export function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + IST_OFFSET_MS);
  const h24 = d.getUTCHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const two = (n: number) => String(n).padStart(2, "0");
  const yy = two(d.getUTCFullYear() % 100);
  return `${two(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${yy} ${two(h12)}:${two(d.getUTCMinutes())} ${h24 < 12 ? "AM" : "PM"}`;
}

export function formatOrderTypeLabel(raw: string | null | undefined): string {
  const t = String(raw ?? "").trim();
  if (!t) return "Delivery";
  return t
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function isSelfPickupOrderType(raw: string | null | undefined): boolean {
  const dt = String(raw ?? "").toUpperCase().replace(/-/g, "_").replace(/\s+/g, "_");
  return dt === "SELF_PICKUP" || dt === "SELF_PICK_UP" || dt === "CUSTOMER_PICKUP" || dt.includes("SELF_PICKUP");
}

export function vegLabel(raw: string | null | undefined): string {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!v) return "";
  if (v === "veg") return "VEG";
  if (v === "non_veg" || v === "nonveg" || v === "non-veg") return "NON-VEG";
  if (v === "egg") return "EGG";
  if (v === "mixed") return "VEG + NON-VEG";
  return v.toUpperCase();
}

/** Item lines with their cooking details, shared by both tickets (no amounts). */
export function itemDetailBlocks(item: KotSnapshotItem): KotBlock[] {
  const out: KotBlock[] = [];
  for (const n of item.notes) out.push({ t: "detail", text: `Cooking : - ${n}` });
  for (const v of item.variants) out.push({ t: "detail", text: `Specialty : ${v}` });
  for (const a of item.addons) {
    const label = a.quantity && a.quantity > 1 ? `${a.quantity} x ${a.name}` : a.name;
    out.push({ t: "detail", text: `Extras : ${label}` });
  }
  return out;
}

export function itemTitle(item: KotSnapshotItem): string {
  return `${item.quantity} x ${item.name.toUpperCase()}`;
}

export function totalUnits(items: KotSnapshotItem[]): number {
  return items.reduce((n, i) => n + (i.quantity || 1), 0);
}

export function header(opts: { copyLabel: string; storeName: string | null; reprint: boolean }): KotBlock[] {
  const blocks: KotBlock[] = [];
  if (opts.reprint) blocks.push({ t: "text", text: "*** REPRINT ***", align: "center", bold: true, big: true });
  blocks.push({ t: "text", text: "GatiMitra", align: "center", bold: true, big: true });
  blocks.push({ t: "text", text: "KITCHEN ORDER TICKET", align: "center", bold: true });
  blocks.push({ t: "text", text: opts.copyLabel, align: "center", bold: true });
  const store = (opts.storeName ?? "").trim();
  if (store) blocks.push({ t: "text", text: store, align: "center", bold: true });
  return blocks;
}

export function kotNumberBlocks(kotNumber: string | null): KotBlock[] {
  return [
    { t: "rule" },
    { t: "text", text: "KOT NUMBER", align: "center", bold: true },
    { t: "text", text: (kotNumber ?? "").trim() || "-", align: "center", bold: true, big: true },
    { t: "rule" },
  ];
}

export function notesAndPackaging(orderNotes: string[], packaging: string | null): KotBlock[] {
  const blocks: KotBlock[] = [];
  for (const n of orderNotes) blocks.push({ t: "text", text: `Note for restaurant : - ${n}`, bold: true });
  const pack = (packaging ?? "").trim();
  if (pack) blocks.push({ t: "text", text: `Packaging : ${pack}`, bold: true });
  if (blocks.length) blocks.push({ t: "rule" });
  return blocks;
}

export const FOOTER: KotBlock[] = [{ t: "text", text: "-- Powered by GatiMitra --", align: "center" }];

/** "Items Ordered: n | Total Units: m" — split left/right so it fits a 58 mm line. */
export function countsLine(items: KotSnapshotItem[]): KotBlock {
  return { t: "lr", left: `Items Ordered: ${items.length}`, right: `Total Units: ${totalUnits(items)}`, bold: true };
}
