/**
 * A local sample ticket for checking a printer from the settings screen: text sizes, bold, a rule,
 * English + Bengali + Hindi lines (printed as images when "Indian languages" is on), the rupee sign,
 * a QR code and the cutter. It contains no order or customer data and creates no print job.
 */
import { encodeCut, encodeTicketEscPos, profileToEscPosCaps, type KotTicketDocument, type PrinterProfile } from "@gatimitra/kot-print";
import { nativeRasterizer } from "./nativeAdapter";

export function sampleTicketDocument(printerName: string, profile: PrinterProfile, now = new Date()): KotTicketDocument {
  return {
    kind: "KITCHEN",
    blocks: [
      { t: "text", text: "TEST PRINT", align: "center", bold: true, big: true },
      { t: "text", text: "GatiMitra Partner", align: "center" },
      { t: "rule", style: "double" },
      { t: "kv", label: "Printer", value: printerName.slice(0, 40) },
      { t: "kv", label: "Paper", value: `${profile.paperWidthMm} mm, ${profile.columns} columns` },
      { t: "kv", label: "Time", value: now.toLocaleString() },
      { t: "rule" },
      { t: "text", text: "Bold line", bold: true },
      { t: "lr", left: "2 x Paneer Butter Masala", right: "Rs 480.00" },
      { t: "detail", text: "+ extra butter, less spicy" },
      { t: "text", text: "বাংলা: চিকেন বিরিয়ানি ×২" },
      { t: "text", text: "हिन्दी: पनीर टिक्का ×1" },
      { t: "text", text: "Rupee: ₹1,234.50" },
      { t: "rule", style: "dots" },
      { t: "qr", data: "GM-TEST-0000" },
      { t: "text", text: "Test only - not an order", align: "center" },
      { t: "feed", lines: 1 },
    ],
  };
}

export function encodeSampleTicket(printerName: string, profile: PrinterProfile) {
  const caps = profileToEscPosCaps(profile);
  const r = encodeTicketEscPos(sampleTicketDocument(printerName, profile), { caps, rasterizer: nativeRasterizer(profile), initialize: true });
  const cut = encodeCut(caps);
  const bytes = new Uint8Array(r.bytes.length + cut.length);
  bytes.set(r.bytes, 0);
  bytes.set(cut, r.bytes.length);
  return { bytes, warnings: r.warnings, unencodable: r.unencodable };
}
