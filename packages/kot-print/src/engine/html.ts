/**
 * HTML rendering of ticket documents, for the paths that print through an operating-system or
 * browser print dialog (expo-print, window.print). Rendered from the same blocks as the ESC/POS
 * bytes, so the kitchen ticket cannot gain money here either. Full Unicode works on this path
 * (the OS draws the text).
 */
import type { KotBlock, KotTicketDocument } from "./document";
import { pickupTokenToQrTableHtml } from "../qr";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function blockHtml(b: KotBlock, paper: 58 | 80): string {
  switch (b.t) {
    case "text": {
      const cls = ["t", b.bold ? "b" : "", b.big ? "big" : "", b.align ? `a-${b.align}` : ""].filter(Boolean).join(" ");
      return `<div class="${cls}">${esc(b.text)}</div>`;
    }
    case "kv":
      return `<div class="kv${b.bold ? " b" : ""}"><span class="k">${esc(b.label)}</span><span class="c">:</span><span class="v">${esc(b.value)}</span></div>`;
    case "lr":
      return `<div class="lr${b.bold ? " b" : ""}"><span class="l">${esc(b.left)}</span><span class="r">${esc(b.right)}</span></div>`;
    case "detail":
      return `<div class="d">${esc(b.text)}</div>`;
    case "rule":
      return `<hr class="rule ${b.style ?? "dash"}" />`;
    case "qr": {
      const table = pickupTokenToQrTableHtml(b.data, paper === 58 ? 3 : 4);
      return table ? `<div class="qr">${table}</div>` : `<div class="t b a-center">Pickup QR unavailable - use OTP</div>`;
    }
    case "feed":
      return `<div style="height:${Math.max(0, b.lines) * 1.2}em"></div>`;
  }
}

function css(paper: 58 | 80): string {
  const w = paper === 58 ? "48mm" : "72mm";
  const fs = paper === 58 ? "11px" : "12px";
  return `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${w}; max-width: ${w}; margin: 0 auto; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; font-size: ${fs}; line-height: 1.35; font-weight: 600; overflow-wrap: anywhere; }
  .ticket { padding: 3mm 2mm 5mm; }
  .ticket + .ticket { break-before: page; page-break-before: always; }
  .t.b, .kv.b, .lr.b { font-weight: 900; }
  .big { font-size: 1.9em; line-height: 1.1; }
  .a-center { text-align: center; } .a-right { text-align: right; }
  .kv { display: flex; gap: 4px; } .kv .k { min-width: 6.5em; font-weight: 800; } .kv .v { flex: 1; }
  .lr { display: flex; justify-content: space-between; gap: 6px; } .lr .r { white-space: nowrap; }
  .d { margin-left: 8px; font-weight: 600; }
  hr.rule { border: none; border-top: 1px dashed #000; margin: 6px 0; }
  hr.rule.double { border-top: 3px double #000; } hr.rule.dots { border-top: 1px dotted #666; }
  .qr { display: flex; justify-content: center; margin: 6px 0; }
  @page { size: ${paper}mm auto; margin: 0; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }`;
}

export function renderTicketsHtml(docs: KotTicketDocument[], paperWidthMm: 58 | 80, title = "KOT"): string {
  const body = docs
    .map((d) => `<section class="ticket" data-ticket="${d.kind}">${d.blocks.map((b) => blockHtml(b, paperWidthMm)).join("\n")}</section>`)
    .join("\n");
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${esc(title)}</title><style>${css(paperWidthMm)}</style></head><body>${body}</body></html>`;
}
