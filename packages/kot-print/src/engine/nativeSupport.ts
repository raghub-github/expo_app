/**
 * Platform-neutral helpers for native printer adapters (merchant app: Bluetooth Classic, BLE, USB,
 * Wi-Fi / LAN). Pure functions, so the rules are tested here and every adapter applies the same
 * ones:
 *   - ESC/POS real-time status (DLE EOT 1/2/4) decoding, and what counts as evidence after a print;
 *   - printer profiles (paper width, columns, dots, cutter, QR, big text, Unicode-as-image, chunking)
 *     with safe fallbacks for anything missing or out of range;
 *   - network printer address rules (private IPv4 literal + raw-print port only);
 *   - transport error codes → the engine's PrinterErrorCode;
 *   - base64 for the native bridge.
 */
import type { PrinterErrorCode, PrinterStatus } from "./adapter";
import { defaultEscPosCapabilities, type EscPosCapabilities } from "./escpos";

// ─── ESC/POS real-time status ────────────────────────────────────────────────

/** Replies to DLE EOT 1, 2 and 4 in that order; -1 (or missing) = no reply. */
export type EscPosStatusRaw = readonly number[];

export type EscPosStatus = {
  /** At least one valid status byte came back. */
  answered: boolean;
  /** Replies that were not ESC/POS status bytes (wrong fixed bits): the printer speaks something else. */
  invalidReplies: number;
  offline: boolean | null;
  coverOpen: boolean | null;
  paperOut: boolean | null;
  paperNearEnd: boolean | null;
  /** Error state (cutter / mechanical / auto-recoverable error). */
  error: boolean | null;
};

/** ESC/POS status bytes have bit 0 = 0, bit 1 = 1, bit 4 = 1, bit 7 = 0. */
export function isEscPosStatusByte(b: number): boolean {
  return Number.isInteger(b) && b >= 0 && b <= 255 && (b & 0x93) === 0x12;
}

export function parseEscPosStatus(raw: EscPosStatusRaw): EscPosStatus {
  const [r1 = -1, r2 = -1, r4 = -1] = raw;
  let invalid = 0;
  const valid = (b: number) => {
    if (b < 0) return null;
    if (!isEscPosStatusByte(b)) {
      invalid += 1;
      return null;
    }
    return b;
  };
  const s1 = valid(r1);
  const s2 = valid(r2);
  const s4 = valid(r4);
  const paperEnd2 = s2 == null ? null : (s2 & 0x20) !== 0;
  const paperEnd4 = s4 == null ? null : (s4 & 0x60) === 0x60;
  return {
    answered: s1 != null || s2 != null || s4 != null,
    invalidReplies: invalid,
    offline: s1 == null ? null : (s1 & 0x08) !== 0,
    coverOpen: s2 == null ? null : (s2 & 0x04) !== 0,
    paperOut: paperEnd2 == null && paperEnd4 == null ? null : paperEnd2 === true || paperEnd4 === true,
    paperNearEnd: s4 == null ? null : (s4 & 0x0c) === 0x0c,
    error: s2 == null ? null : (s2 & 0x40) !== 0,
  };
}

/** Link state + whatever the printer told us. A printer that does not answer is "connected, status unknown". */
export function escPosStatusToPrinterStatus(s: EscPosStatus | null): PrinterStatus {
  if (!s || !s.answered) return { state: "CONNECTED", detail: "printer does not report paper or cover status" };
  const st: PrinterStatus = { state: "CONNECTED" };
  if (s.paperOut) st.paperOut = true;
  if (s.coverOpen) st.coverOpen = true;
  if (s.error) {
    st.state = "ERROR";
    st.detail = "printer reports an error (paper jam, cutter or head)";
  } else if (s.offline && !s.paperOut && !s.coverOpen) {
    st.state = "ERROR";
    st.detail = "printer reports it is offline";
  } else if (s.paperNearEnd) {
    st.detail = "paper is running low";
  }
  return st;
}

/**
 * After the job's bytes were sent: true only when the printer answered DLE EOT 1 AND 2 with a
 * healthy state (online, cover closed, paper present, no error); false when it reported a problem;
 * null when it cannot be asked or did not answer enough. This is the printer's own report that it
 * was healthy after receiving the data — evidence, not proof that every line came out on paper.
 */
export function confirmFromStatus(s: EscPosStatus | null): boolean | null {
  if (!s || !s.answered) return null;
  if (s.paperOut || s.coverOpen || s.error) return false;
  if (s.offline === true) return false;
  if (s.offline === false && s.coverOpen === false && s.error === false) return true;
  return null;
}

/**
 * USB printer class GET_PORT_STATUS (bRequest 1) reply: bit 3 = no error, bit 4 = selected
 * (online), bit 5 = paper empty. Only meaningful for interface class 7 (printer); vendor-specific
 * interfaces have no such request.
 */
export function parseUsbPrinterPortStatus(b: number | null | undefined): EscPosStatus {
  if (typeof b !== "number" || !Number.isInteger(b) || b < 0 || b > 255) {
    return { answered: false, invalidReplies: 0, offline: null, coverOpen: null, paperOut: null, paperNearEnd: null, error: null };
  }
  const paperOut = (b & 0x20) !== 0;
  return {
    answered: true,
    invalidReplies: 0,
    offline: (b & 0x10) === 0,
    // The port status has no cover bit: "not known" must not read as "closed", so a reply can only
    // confirm through the error bit.
    coverOpen: false,
    paperOut,
    paperNearEnd: null,
    error: (b & 0x08) === 0 && !paperOut,
  };
}

// ─── Printer profiles ────────────────────────────────────────────────────────

export type PrinterProfile = {
  paperWidthMm: 58 | 80;
  /** Font A characters per line. */
  columns: number;
  /** Printable dots per line (multiple of 8). */
  dotsPerLine: number;
  cut: "full" | "partial" | "none";
  qr: "native" | "raster" | "none";
  bigText: boolean;
  /** Print Bengali, Hindi and other non-ASCII lines as images (needs the platform rasterizer). */
  unicodeRaster: boolean;
  /** Bytes per transport write; null = the transport's default. */
  chunkSize: number | null;
  /** Pause between chunks (slow Bluetooth printers); null = the transport's default. */
  chunkDelayMs: number | null;
  /** Keep the link open between jobs (mains-powered printers); default closes it after each job. */
  keepConnected: boolean;
  /** Print darkness, -2…3; 0 = the printer's own setting (no command is sent). */
  density: number;
  densityCommand: "GS_K" | "ESC_7";
  /** Blank lines before the cut or tear-off; null = default. */
  feedLines: number | null;
};

export type PrinterProfilePreset = { id: string; label: string; profile: PrinterProfile };

export function defaultPrinterProfile(paperWidthMm: 58 | 80): PrinterProfile {
  const c = defaultEscPosCapabilities(paperWidthMm);
  return {
    paperWidthMm,
    columns: c.columns,
    dotsPerLine: c.dotsPerLine,
    cut: c.cut,
    qr: c.qr,
    bigText: c.bigText,
    unicodeRaster: true,
    chunkSize: null,
    chunkDelayMs: null,
    keepConnected: false,
    density: 0,
    densityCommand: "GS_K",
    feedLines: null,
  };
}

export const PRINTER_PROFILE_PRESETS: readonly PrinterProfilePreset[] = [
  { id: "58-standard", label: "58 mm (32 columns, no cutter)", profile: defaultPrinterProfile(58) },
  { id: "80-standard", label: "80 mm (48 columns, cutter)", profile: defaultPrinterProfile(80) },
  { id: "80-42col", label: "80 mm (42 columns, 512 dots)", profile: { ...defaultPrinterProfile(80), columns: 42, dotsPerLine: 512 } },
  { id: "80-nocut", label: "80 mm (48 columns, no cutter)", profile: { ...defaultPrinterProfile(80), cut: "none" } },
  {
    id: "58-slow-bt",
    label: "58 mm slow Bluetooth (small chunks)",
    profile: { ...defaultPrinterProfile(58), chunkSize: 128, chunkDelayMs: 20 },
  },
];

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;

const intIn = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

/**
 * Any stored or user-supplied profile → a safe one. Unknown or out-of-range values fall back to the
 * paper width's defaults; a profile saved for the other paper width is ignored entirely (columns and
 * dots belong to the width).
 */
export function normalisePrinterProfile(input: unknown, paperWidthMm: 58 | 80): PrinterProfile {
  const d = defaultPrinterProfile(paperWidthMm);
  if (!input || typeof input !== "object") return d;
  const x = input as Record<string, unknown>;
  if (x.paperWidthMm !== undefined && x.paperWidthMm !== paperWidthMm) return d;
  const maxDots = paperWidthMm === 58 ? 432 : 640;
  const dots = intIn(x.dotsPerLine, 256, maxDots);
  return {
    paperWidthMm,
    columns: intIn(x.columns, paperWidthMm === 58 ? 24 : 32, paperWidthMm === 58 ? 42 : 64) ?? d.columns,
    dotsPerLine: dots != null && dots % 8 === 0 ? dots : d.dotsPerLine,
    cut: oneOf(x.cut, ["full", "partial", "none"] as const, d.cut),
    qr: oneOf(x.qr, ["native", "raster", "none"] as const, d.qr),
    bigText: typeof x.bigText === "boolean" ? x.bigText : d.bigText,
    unicodeRaster: typeof x.unicodeRaster === "boolean" ? x.unicodeRaster : d.unicodeRaster,
    chunkSize: x.chunkSize === null ? null : intIn(x.chunkSize, 20, 16384),
    chunkDelayMs: x.chunkDelayMs === null ? null : intIn(x.chunkDelayMs, 0, 200),
    keepConnected: typeof x.keepConnected === "boolean" ? x.keepConnected : false,
    density: intIn(x.density, -2, 3) ?? 0,
    densityCommand: oneOf(x.densityCommand, ["GS_K", "ESC_7"] as const, d.densityCommand),
    feedLines: intIn(x.feedLines, 0, 12),
  };
}

/**
 * The profile to print with: the one saved on the server (it can be changed from any of the store's
 * devices) over the one saved on this device, for the printer's current paper width.
 */
export function effectivePrinterProfile(serverCapabilities: unknown, local: unknown, paperWidthMm: 58 | 80): PrinterProfile {
  const c = serverCapabilities && typeof serverCapabilities === "object" ? (serverCapabilities as Record<string, unknown>).profile : null;
  const usable = !!c && typeof c === "object" && (c as Record<string, unknown>).paperWidthMm === paperWidthMm;
  return normalisePrinterProfile(usable ? c : local, paperWidthMm);
}

export function profileToEscPosCaps(p: PrinterProfile): EscPosCapabilities {
  return {
    columns: p.columns,
    dotsPerLine: p.dotsPerLine,
    qr: p.qr,
    cut: p.cut,
    bigText: p.bigText,
    density: p.density,
    densityCommand: p.densityCommand,
    feedLines: p.feedLines,
  };
}

/** Dots per character cell, for rasterising text at the same size as text mode. */
export function cellDots(p: Pick<PrinterProfile, "columns" | "dotsPerLine">): number {
  return Math.max(8, Math.floor(p.dotsPerLine / Math.max(1, p.columns)));
}

// ─── Network printer targets ─────────────────────────────────────────────────

/**
 * An IPv4 literal on a private (10/8, 172.16/12, 192.168/16) or link-local (169.254/16) network,
 * no leading zeros, not a network or broadcast address. Host names, public, loopback and multicast
 * addresses are refused, so a typed address cannot point the app at an arbitrary internet host.
 * Must match TransportUtil.isAllowedPrinterHost in the Android module.
 */
export function isAllowedPrinterHost(host: unknown): boolean {
  if (typeof host !== "string") return false;
  const parts = host.trim().split(".");
  if (parts.length !== 4) return false;
  const o: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    if (p.length > 1 && p.startsWith("0")) return false;
    const n = Number(p);
    if (n > 255) return false;
    o.push(n);
  }
  const [a, b, , d] = o as [number, number, number, number];
  if (d === 0 || d === 255) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return a === 169 && b === 254;
}

/** Raw printing: 9100 or an unprivileged port. Must match TransportUtil.isAllowedPrinterPort. */
export function isAllowedPrinterPort(port: unknown): boolean {
  return typeof port === "number" && Number.isInteger(port) && (port === 9100 || (port >= 1024 && port <= 65535));
}

// ─── Transport errors ────────────────────────────────────────────────────────

const ERROR_MAP: Record<string, PrinterErrorCode> = {
  PERMISSION_DENIED: "PERMISSION_DENIED",
  BLUETOOTH_OFF: "BLUETOOTH_OFF",
  NOT_FOUND: "NOT_FOUND",
  OUT_OF_RANGE: "OUT_OF_RANGE",
  NOT_PAIRED: "PAIRING_FAILED",
  PAIRING_FAILED: "PAIRING_FAILED",
  CONNECT_FAILED: "CONNECT_FAILED",
  CONNECT_TIMEOUT: "CONNECT_TIMEOUT",
  INVALID_TARGET: "CONNECT_FAILED",
  DISCONNECTED: "DISCONNECTED",
  WRITE_FAILED: "WRITE_FAILED",
  INVALID_DATA: "WRITE_FAILED",
  WRITE_TIMEOUT: "WRITE_TIMEOUT",
  BUSY: "BUSY",
  UNSUPPORTED: "UNSUPPORTED",
  PAPER_OUT: "PAPER_OUT",
  COVER_OPEN: "COVER_OPEN",
  OFFLINE: "OFFLINE",
};

export function mapTransportErrorCode(code: unknown): PrinterErrorCode {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(ERROR_MAP, code) ? ERROR_MAP[code]! : "UNKNOWN";
}

// ─── base64 (the native bridge carries bytes as base64) ──────────────────────

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX: Record<string, number> = Object.fromEntries(Array.from(B64).map((c, i) => [c, i]));

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + "==";
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + "=";
  }
  return out;
}

/** Strict decoder: returns null for anything that is not canonical base64 (no whitespace). */
export function base64ToBytes(s: string): Uint8Array | null {
  if (typeof s !== "string" || s.length % 4 !== 0) return null;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  const body = s.slice(0, s.length - pad);
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (const ch of body) {
    const v = B64_INDEX[ch];
    if (v === undefined) return null;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (o < out.length) out[o++] = (acc >> bits) & 0xff;
    }
  }
  return o === out.length ? out : null;
}
