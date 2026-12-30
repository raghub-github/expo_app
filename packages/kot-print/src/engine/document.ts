/**
 * Renderer-neutral ticket document. Ticket builders produce these blocks; the text preview,
 * the ESC/POS encoder and the HTML renderer all consume the same blocks, so what a preview shows
 * is what the printer receives.
 */
import type { KotTicketKind } from "./snapshot";

export type KotAlign = "left" | "center" | "right";

export type KotBlock =
  /** Paragraph, wrapped to the paper width. `big` = double width and height. */
  | { t: "text"; text: string; align?: KotAlign; bold?: boolean; big?: boolean }
  /** "Label : value", value wrapped under itself. */
  | { t: "kv"; label: string; value: string; bold?: boolean }
  /** Left text with a right-aligned value on its first line (item + amount). */
  | { t: "lr"; left: string; right: string; bold?: boolean }
  /** Indented detail line under an item. */
  | { t: "detail"; text: string }
  | { t: "rule"; style?: "dash" | "double" | "dots" }
  /** Pickup QR (manager ticket only). */
  | { t: "qr"; data: string }
  | { t: "feed"; lines: number };

export type TicketRenderOptions = {
  /** When the device prints (ISO 8601). */
  printedAt: string;
  /** Marks every ticket of a manual reprint. */
  reprint?: boolean;
};

export type KotTicketDocument = {
  kind: KotTicketKind;
  blocks: KotBlock[];
};

export type KotLayoutLine = {
  text: string;
  bold: boolean;
  big: boolean;
};

export type KotLayoutItem =
  | { t: "line"; line: KotLayoutLine }
  | { t: "qr"; data: string }
  | { t: "feed"; lines: number };

/** Characters per line for Font A (12 dots wide) on common thermal heads. */
export function defaultColumnsForPaper(paperWidthMm: 58 | 80): number {
  return paperWidthMm === 58 ? 32 : 48;
}

/** Code-point aware length (a surrogate pair counts once). */
export function cpLength(s: string): number {
  return Array.from(s).length;
}

function cpSlice(s: string, start: number, end?: number): string {
  return Array.from(s).slice(start, end).join("");
}

/** Word wrap to `width` code points; words longer than a line are hard-broken. */
export function wrapText(text: string, width: number): string[] {
  const w = Math.max(1, Math.floor(width));
  const out: string[] = [];
  for (const para of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const words = para.split(/[ \t]+/).filter((x) => x.length > 0);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    for (let word of words) {
      while (cpLength(word) > w) {
        if (line) {
          out.push(line);
          line = "";
        }
        out.push(cpSlice(word, 0, w));
        word = cpSlice(word, w);
      }
      if (!word) continue;
      if (!line) line = word;
      else if (cpLength(line) + 1 + cpLength(word) <= w) line += ` ${word}`;
      else {
        out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function pad(text: string, width: number, align: KotAlign): string {
  const len = cpLength(text);
  if (len >= width) return text;
  const space = width - len;
  if (align === "right") return " ".repeat(space) + text;
  if (align === "center") {
    const left = Math.floor(space / 2);
    return " ".repeat(left) + text;
  }
  return text;
}

const DETAIL_INDENT = 3;
const KV_LABEL = 12;

/** Lays a document out into printer lines for `columns` characters. */
export function layoutTicket(doc: KotTicketDocument, columns: number): KotLayoutItem[] {
  const cols = Math.max(16, Math.floor(columns));
  const items: KotLayoutItem[] = [];
  const push = (text: string, bold = false, big = false) => items.push({ t: "line", line: { text, bold, big } });

  for (const b of doc.blocks) {
    switch (b.t) {
      case "text": {
        const width = b.big ? Math.floor(cols / 2) : cols;
        for (const l of wrapText(b.text, width)) push(pad(l, width, b.align ?? "left"), !!b.bold, !!b.big);
        break;
      }
      case "kv": {
        const label = b.label.length > KV_LABEL ? b.label : b.label.padEnd(KV_LABEL, " ");
        const prefix = `${label}: `;
        const valueWidth = Math.max(8, cols - cpLength(prefix));
        const lines = wrapText(b.value, valueWidth);
        lines.forEach((l, i) => push(i === 0 ? prefix + l : " ".repeat(cpLength(prefix)) + l, !!b.bold));
        break;
      }
      case "lr": {
        const right = b.right;
        const total = cpLength(b.left) + 1 + cpLength(right);
        if (total > cols && cpLength(b.left) <= cols && cpLength(right) <= cols) {
          // Short left text that cannot share a line with the value: value right-aligned below.
          push(b.left, !!b.bold);
          push(pad(right, cols, "right"), !!b.bold);
          break;
        }
        const leftWidth = Math.max(8, cols - cpLength(right) - 1);
        const lines = wrapText(b.left, leftWidth);
        lines.forEach((l, i) => {
          if (i === 0) push(l + " ".repeat(Math.max(1, cols - cpLength(l) - cpLength(right))) + right, !!b.bold);
          else push(l, !!b.bold);
        });
        break;
      }
      case "detail": {
        for (const l of wrapText(b.text, cols - DETAIL_INDENT)) push(" ".repeat(DETAIL_INDENT) + l);
        break;
      }
      case "rule": {
        const ch = b.style === "double" ? "=" : b.style === "dots" ? "." : "-";
        push(ch.repeat(cols));
        break;
      }
      case "qr":
        items.push({ t: "qr", data: b.data });
        break;
      case "feed":
        items.push({ t: "feed", lines: Math.max(0, Math.min(10, Math.floor(b.lines))) });
        break;
    }
  }
  return items;
}

/**
 * Plain-text preview of a ticket (what an ESC/POS text-mode printer prints, line for line).
 * QR codes appear as a placeholder; big text is shown at its normal characters.
 */
export function renderTicketText(doc: KotTicketDocument, columns: number): string {
  const out: string[] = [];
  for (const it of layoutTicket(doc, columns)) {
    if (it.t === "line") {
      const text = it.line.text.replace(/\s+$/, "");
      // Double-size characters are twice as wide on paper: double the indent so the preview matches.
      out.push(it.line.big ? " ".repeat(2 * (text.length - text.trimStart().length)) + text.trimStart() : text);
    }
    else if (it.t === "qr") out.push(pad("[ PICKUP QR CODE ]", Math.max(16, Math.floor(columns)), "center"));
    else for (let i = 0; i < it.lines; i++) out.push("");
  }
  return out.join("\n");
}
