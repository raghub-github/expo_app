/**
 * ESC/POS encoder for the ticket document.
 *
 * Only commands from the common ESC/POS core are used, and each optional feature is gated by a
 * capability, because printers that call themselves "ESC/POS compatible" differ:
 *   ESC @          initialise                    (all)
 *   ESC E n        bold on/off                   (all common models)
 *   GS ! n         character size                (most; capability `bigText`)
 *   ESC a n        justification (for images)    (most)
 *   ESC d n        print and feed n lines        (most)
 *   GS V m [n]     cut                           (capability `cut`: none / partial / full)
 *   GS ( k         native QR                     (capability `qr: "native"`; many cheap printers lack it)
 *   GS v 0         raster bit image              (capability `qr: "raster"` / raster text)
 *   GS ( K 49 / ESC 7  print darkness            (only when the merchant changed `density`)
 *
 * Text: ESC/POS text mode prints single-byte code pages. This encoder sends printable ASCII only
 * (identical in every code page), maps common punctuation to ASCII, and reports anything else
 * (Bengali, Hindi, emoji…) as `unencodable` — replacing it with "?" — unless the platform supplies
 * a rasterizer, in which case such lines are printed as images. No rasterizer ships in this
 * package: full-Unicode output on paper is a platform feature (see PRINTER_COMPATIBILITY.md).
 */
import type { KotLayoutItem, KotTicketDocument } from "./document";
import { layoutTicket } from "./document";
import { pickupTokenToQrMatrix } from "../qr";

export type EscPosCapabilities = {
  /** Characters per line in Font A (58 mm: 32, 80 mm: 48 on most heads; some 80 mm heads: 42). */
  columns: number;
  /** Printable dots per line (58 mm: 384, 80 mm: 576 on most heads; some 80 mm heads: 512). */
  dotsPerLine: number;
  qr: "native" | "raster" | "none";
  cut: "full" | "partial" | "none";
  /** GS ! double width/height. */
  bigText: boolean;
  /** Print darkness, -2 (lightest) … 3 (darkest). 0 or missing = the printer's own setting, no command sent. */
  density?: number;
  /** Command the printer understands for darkness: Epson-style GS ( K, or the ESC 7 heating command. */
  densityCommand?: "GS_K" | "ESC_7";
  /** Blank lines after the last ticket, before the cut; null or missing = the default for the cutter. */
  feedLines?: number | null;
};

export function defaultEscPosCapabilities(paperWidthMm: 58 | 80): EscPosCapabilities {
  return paperWidthMm === 58
    ? { columns: 32, dotsPerLine: 384, qr: "raster", cut: "none", bigText: true }
    : { columns: 48, dotsPerLine: 576, qr: "raster", cut: "partial", bigText: true };
}

/** 1-bit image, rows top to bottom, `width` dots wide, packed MSB-first, ceil(width/8) bytes per row. */
export type MonoBitmap = { width: number; height: number; data: Uint8Array };

/** Optional platform hook: draw one line of text (any script) as a bitmap `maxWidth` dots wide. */
export type TextRasterizer = (text: string, opts: { bold: boolean; big: boolean; maxWidth: number }) => MonoBitmap | null;

export type EscPosEncodeOptions = {
  caps: EscPosCapabilities;
  rasterizer?: TextRasterizer;
  /** Send ESC @ first (the first ticket of a print bundle). */
  initialize?: boolean;
};

export type EscPosResult = {
  bytes: Uint8Array;
  /** Characters that could not be printed in text mode and were replaced with "?". */
  unencodable: string[];
  warnings: string[];
};

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const ASCII_MAP: Record<string, string> = {
  "\u20b9": "Rs",
  "\u2014": "-",
  "\u2013": "-",
  "\u2012": "-",
  "\u2212": "-",
  "\u2022": "*",
  "\u00b7": ".",
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u00d7": "x",
  "\u00a0": " ",
  "\u2026": "...",
  "\u00e9": "e",
  "\u00e8": "e",
  "\u00e1": "a",
  "\u00e0": "a",
  "\u00f1": "n",
};

class ByteSink {
  private parts: number[] = [];
  push(...b: number[]) {
    for (const x of b) this.parts.push(x & 0xff);
  }
  pushArray(a: Uint8Array | number[]) {
    for (const x of a) this.parts.push(x & 0xff);
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

/** Printable ASCII for text mode; collects what could not be mapped. */
export function toPrinterAscii(text: string, unencodable: Set<string>): string {
  let out = "";
  for (const ch of Array.from(text)) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code <= 0x7e) out += ch;
    else if (ASCII_MAP[ch] !== undefined) out += ASCII_MAP[ch];
    else if (ch === "\t") out += " ";
    else {
      unencodable.add(ch);
      out += "?";
    }
  }
  return out;
}

function hasNonAscii(text: string): boolean {
  for (const ch of Array.from(text)) {
    const code = ch.codePointAt(0)!;
    if (!(code >= 0x20 && code <= 0x7e) && ASCII_MAP[ch] === undefined) return true;
  }
  return false;
}

/** GS v 0 raster, in bands of at most 255 rows (some printers reject taller images). */
export function encodeRaster(sink: { push: (...b: number[]) => void; pushArray: (a: Uint8Array) => void }, img: MonoBitmap) {
  const bytesPerRow = Math.ceil(img.width / 8);
  for (let y0 = 0; y0 < img.height; y0 += 255) {
    const rows = Math.min(255, img.height - y0);
    sink.push(GS, 0x76, 0x30, 0x00, bytesPerRow & 0xff, (bytesPerRow >> 8) & 0xff, rows & 0xff, (rows >> 8) & 0xff);
    sink.pushArray(img.data.subarray(y0 * bytesPerRow, (y0 + rows) * bytesPerRow));
  }
}

/** QR matrix → centred-ready bitmap with a 4-module quiet zone. */
export function qrBitmap(data: string, moduleDots: number): MonoBitmap | null {
  const m = pickupTokenToQrMatrix(data);
  if (!m) return null;
  const quiet = 4;
  const dim = (m.size + quiet * 2) * moduleDots;
  const bytesPerRow = Math.ceil(dim / 8);
  const out = new Uint8Array(bytesPerRow * dim);
  for (let y = 0; y < dim; y++) {
    const row = Math.floor(y / moduleDots) - quiet;
    for (let x = 0; x < dim; x++) {
      const col = Math.floor(x / moduleDots) - quiet;
      const dark = row >= 0 && row < m.size && col >= 0 && col < m.size && m.get(row, col);
      if (dark) out[y * bytesPerRow + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return { width: dim, height: dim, data: out };
}

function encodeNativeQr(sink: ByteSink, data: string, moduleSize: number) {
  const bytes: number[] = [];
  for (const ch of Array.from(data)) {
    const c = ch.codePointAt(0)!;
    // Pickup tokens are ASCII; anything else would need UTF-8 and printer support we cannot assume.
    bytes.push(c >= 0x20 && c <= 0x7e ? c : 0x3f);
  }
  const store = bytes.length + 3;
  sink.push(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00); // model 2
  sink.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, Math.max(1, Math.min(16, moduleSize))); // module size
  sink.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31); // error correction M
  sink.push(GS, 0x28, 0x6b, store & 0xff, (store >> 8) & 0xff, 0x31, 0x50, 0x30);
  sink.pushArray(bytes);
  sink.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30); // print
}

/** Encodes one ticket. Ends with a line feed; feeding/cutting between tickets is the bundle's job. */
export function encodeTicketEscPos(doc: KotTicketDocument, opts: EscPosEncodeOptions): EscPosResult {
  const { caps } = opts;
  const sink = new ByteSink();
  const unencodable = new Set<string>();
  const warnings: string[] = [];
  if (opts.initialize) {
    sink.push(ESC, 0x40);
    sink.pushArray(encodeDensity(caps));
  }

  const items: KotLayoutItem[] = layoutTicket(doc, caps.columns);
  let bold = false;
  let big = false;
  const setBold = (on: boolean) => {
    if (on !== bold) {
      sink.push(ESC, 0x45, on ? 1 : 0);
      bold = on;
    }
  };
  const setBig = (on: boolean) => {
    const want = on && caps.bigText;
    if (want !== big) {
      sink.push(GS, 0x21, want ? 0x11 : 0x00);
      big = want;
    }
  };

  for (const it of items) {
    if (it.t === "feed") {
      if (it.lines > 0) sink.push(ESC, 0x64, it.lines);
      continue;
    }
    if (it.t === "qr") {
      setBold(false);
      setBig(false);
      const moduleDots = caps.dotsPerLine >= 512 ? 6 : 5;
      if (caps.qr === "native") {
        sink.push(ESC, 0x61, 1);
        encodeNativeQr(sink, it.data, moduleDots);
        sink.push(LF, ESC, 0x61, 0);
      } else if (caps.qr === "raster") {
        const img = qrBitmap(it.data, moduleDots);
        if (img && img.width <= caps.dotsPerLine) {
          sink.push(ESC, 0x61, 1);
          encodeRaster(sink, img);
          sink.push(LF, ESC, 0x61, 0);
        } else {
          warnings.push("QR_NOT_RENDERED");
          sink.pushArray(Array.from("[QR unavailable - use OTP]").map((c) => c.charCodeAt(0)));
          sink.push(LF);
        }
      } else {
        warnings.push("QR_NOT_SUPPORTED_BY_PRINTER");
        sink.pushArray(Array.from("[QR not supported - use OTP]").map((c) => c.charCodeAt(0)));
        sink.push(LF);
      }
      continue;
    }
    const line = it.line;
    if (opts.rasterizer && hasNonAscii(line.text)) {
      const img = opts.rasterizer(line.text.trimEnd(), { bold: line.bold, big: line.big, maxWidth: caps.dotsPerLine });
      if (img && img.width <= caps.dotsPerLine && img.height > 0) {
        setBold(false);
        setBig(false);
        encodeRaster(sink, img);
        continue;
      }
      warnings.push("RASTERIZER_FAILED");
    }
    setBold(line.bold);
    setBig(line.big);
    const ascii = toPrinterAscii(line.text.replace(/\s+$/, ""), unencodable);
    sink.pushArray(Array.from(ascii).map((c) => c.charCodeAt(0)));
    sink.push(LF);
  }
  setBold(false);
  setBig(false);
  if (unencodable.size) warnings.push("UNENCODABLE_TEXT");
  return { bytes: sink.bytes(), unencodable: [...unencodable], warnings };
}

/** Darkness command, or nothing when the printer's own setting is kept. */
export function encodeDensity(caps: Pick<EscPosCapabilities, "density" | "densityCommand">): Uint8Array {
  const d = Math.max(-2, Math.min(3, Math.trunc(caps.density ?? 0)));
  if (!d) return new Uint8Array(0);
  // ESC 7 n1 n2 n3: heating dots (×8), heating time (×10 µs), heating interval (×10 µs).
  if (caps.densityCommand === "ESC_7") return Uint8Array.from([ESC, 0x37, 7, 80 + d * 25, 2]);
  // GS ( K, function 49: n = 1…6 darker, 250…255 = -6…-1 lighter.
  return Uint8Array.from([GS, 0x28, 0x4b, 0x02, 0x00, 0x31, (d * 2) & 0xff]);
}

/** Feed and cut according to capability. */
export function encodeCut(caps: EscPosCapabilities): Uint8Array {
  const feed = Math.max(0, Math.min(12, caps.feedLines ?? (caps.cut === "none" ? 5 : 3)));
  if (caps.cut === "partial") return Uint8Array.from([ESC, 0x64, feed, GS, 0x56, 0x42, 0x00]);
  if (caps.cut === "full") return Uint8Array.from([ESC, 0x64, feed, GS, 0x56, 0x41, 0x00]);
  return Uint8Array.from([ESC, 0x64, feed]);
}

/** Feed and a tear line between the manager and kitchen tickets. */
export function encodeSeparator(caps: EscPosCapabilities): Uint8Array {
  const label = " TEAR HERE ";
  const side = Math.max(2, Math.floor((caps.columns - label.length) / 2));
  const line = "-".repeat(side) + label + "-".repeat(Math.max(2, caps.columns - side - label.length));
  return Uint8Array.from([ESC, 0x64, 2, ...Array.from(line).map((c) => c.charCodeAt(0)), LF, ESC, 0x64, 2]);
}
