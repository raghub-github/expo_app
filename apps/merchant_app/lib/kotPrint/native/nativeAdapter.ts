/**
 * The KOT engine's PrinterAdapter over the GmPrinter native module, one instance per job (or per
 * settings-screen action). Truthfulness, as the engine contract requires:
 *   - write() resolves only when the native transport accepted every byte (socket / RFCOMM / GATT
 *     writes / USB bulk transfer); failures carry bytesWritten 0 (nothing sent), n, or -1 (unknown);
 *   - status() asks the printer (ESC/POS DLE EOT) only over two-way links; a printer that does not
 *     answer is "connected, status unknown", never "healthy";
 *   - confirmAfterWrite() returns true only when the printer itself answered healthy after the data
 *     (that is the printer's report, not proof every line came out), false when it reported a
 *     problem, null when it cannot be asked.
 * All access to one printer goes through withPrinterLock, so a test from the settings screen never
 * interleaves with a KOT being printed.
 */
import {
  PrinterError,
  base64ToBytes,
  bytesToBase64,
  cellDots,
  confirmFromStatus,
  escPosStatusToPrinterStatus,
  mapTransportErrorCode,
  parseEscPosStatus,
  type DiscoveredPrinter,
  type MonoBitmap,
  type PrinterAdapter,
  type PrinterCapabilityReport,
  type PrinterProfile,
  type PrinterStatus,
  type TextRasterizer,
} from "@gatimitra/kot-print";
import { gmPrinter, type GmPrinter, type NativeTarget, type NativeTransportType } from "./gmPrinter";
import { localPrinters, nativeTargetOf, type LocalPrinter } from "./localPrinters";

const locks = new Map<string, Promise<unknown>>();

/** Serialises everything done to one printer on this phone (jobs, probes, tests). */
export function withPrinterLock<T>(localKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(localKey) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  locks.set(localKey, tail);
  void tail.then(() => {
    if (locks.get(localKey) === tail) locks.delete(localKey);
  });
  return run;
}

const USER_TEXT: Record<string, string> = {
  PERMISSION_DENIED: "Permission needed: allow Nearby devices (Bluetooth) or USB access for GatiMitra Partner.",
  BLUETOOTH_OFF: "Bluetooth is off. Turn it on.",
  NOT_FOUND: "Printer not found. Is it switched on and nearby / plugged in?",
  OUT_OF_RANGE: "Printer is out of range.",
  PAIRING_FAILED: "The printer is not paired with this phone. Pair it first.",
  CONNECT_FAILED: "Could not connect to the printer.",
  CONNECT_TIMEOUT: "The printer did not answer in time.",
  DISCONNECTED: "The printer disconnected.",
  WRITE_FAILED: "Sending to the printer failed.",
  WRITE_TIMEOUT: "Sending to the printer took too long.",
  PAPER_OUT: "The printer is out of paper.",
  COVER_OPEN: "The printer cover is open.",
  OFFLINE: "The printer is offline.",
  BUSY: "The printer is in use by another app.",
  UNSUPPORTED: "This phone or printer does not support this connection.",
  PRINTER_FAULT: "The printer reports an error.",
  UNKNOWN: "Printer problem.",
};

export function describePrinterError(code: string | null | undefined, nativeMessage?: string | null): string {
  const base = USER_TEXT[mapTransportErrorCode(code)] ?? USER_TEXT.UNKNOWN!;
  return nativeMessage && nativeMessage !== code ? `${base} (${nativeMessage.slice(0, 120)})` : base;
}

const fail = (code: string, message: string | undefined, bytesWritten: number) =>
  new PrinterError(mapTransportErrorCode(code), describePrinterError(code, message), bytesWritten);

function requireNative(): GmPrinter {
  if (!gmPrinter) throw new PrinterError("UNSUPPORTED", "This app build cannot use Bluetooth, USB or network printers.", 0);
  return gmPrinter;
}

/** USB device names change on every re-plug: find the printer by vendor/product id and ask for access if needed. */
async function resolveUsb(g: GmPrinter, p: LocalPrinter, permissionTimeoutMs: number): Promise<string> {
  if (p.target.kind !== "USB") throw new PrinterError("UNSUPPORTED", "Not a USB printer", 0);
  const { vendorId, productId } = p.target;
  const list = await g.listUsb();
  if (!list.ok) throw fail(list.code, list.message, 0);
  const d = list.devices.find((x) => x.vendorId === vendorId && x.productId === productId);
  if (!d) throw new PrinterError("NOT_FOUND", "The USB printer is not plugged in.", 0);
  if (!d.hasPermission) {
    const r = await g.requestUsbPermission(d.deviceName, permissionTimeoutMs);
    if (!r.ok) throw fail(r.code, r.message, 0);
  }
  return d.deviceName;
}

export async function nativeTargetFor(p: LocalPrinter, permissionTimeoutMs = 30_000): Promise<NativeTarget> {
  const g = requireNative();
  return p.target.kind === "USB" ? nativeTargetOf(p, await resolveUsb(g, p, permissionTimeoutMs)) : nativeTargetOf(p);
}

export class NativePrinterAdapter implements PrinterAdapter {
  readonly connectionType: NativeTransportType;
  private connId: string | null = null;
  private twoWay = false;
  private sentBytes = 0;
  private record: LocalPrinter | null = null;

  constructor(type: NativeTransportType) {
    this.connectionType = type;
  }

  async discover(): Promise<DiscoveredPrinter[]> {
    return (await localPrinters.all())
      .filter((p) => p.connectionType === this.connectionType)
      .map((p) => ({ localKey: p.localKey, displayName: p.name, connectionType: p.connectionType, paired: true }));
  }

  async connect(localKey: string, opts?: { timeoutMs?: number }): Promise<void> {
    const g = requireNative();
    const p = await localPrinters.get(localKey);
    if (!p) throw new PrinterError("NOT_FOUND", "This printer's connection details are not on this phone. Add it again in Printer settings.", 0);
    if (p.connectionType !== this.connectionType) throw new PrinterError("UNSUPPORTED", "Printer type changed. Add it again.", 0);
    const target = await nativeTargetFor(p);
    const r = await g.connect(localKey, this.connectionType, target, opts?.timeoutMs ?? 10_000);
    if (!r.ok) {
      await localPrinters.update(localKey, { lastError: { code: r.code, message: describePrinterError(r.code, r.message), at: new Date().toISOString() } });
      throw fail(r.code, r.message, 0);
    }
    this.connId = localKey;
    this.twoWay = r.twoWay;
    this.sentBytes = 0;
    this.record = p;
  }

  async disconnect(): Promise<void> {
    const id = this.connId;
    this.connId = null;
    if (id && gmPrinter) await gmPrinter.disconnect(id);
  }

  async remove(localKey: string): Promise<void> {
    if (gmPrinter) await gmPrinter.disconnect(localKey);
    await localPrinters.remove(localKey);
  }

  async capabilities(localKey: string): Promise<PrinterCapabilityReport> {
    const p = (await localPrinters.get(localKey)) ?? this.record;
    const prof = p?.profile;
    return {
      protocol: "ESC_POS",
      paperWidthMm: prof?.paperWidthMm ?? null,
      columns: prof?.columns ?? null,
      dotsPerLine: prof?.dotsPerLine ?? null,
      qr: prof?.qr ?? null,
      cut: prof?.cut ?? null,
      statusQueries: p?.twoWay === true,
      source: prof ? "user" : "default",
    };
  }

  async status(): Promise<PrinterStatus> {
    const id = this.connId;
    if (!id || !gmPrinter) return { state: "DISCONNECTED" };
    const st = await gmPrinter.connectionState(id);
    if (!st.open) return { state: "DISCONNECTED", detail: st.lastMessage ?? undefined };
    if (!this.twoWay) return { state: "CONNECTED", detail: "printer does not report paper or cover status" };
    const q = await gmPrinter.queryStatus(id, 800);
    if (!q.ok) return q.code === "DISCONNECTED" ? { state: "DISCONNECTED", detail: q.message } : { state: "CONNECTED", detail: "status query failed" };
    if (!q.supported || !q.raw) return { state: "CONNECTED", detail: "printer does not report paper or cover status" };
    const parsed = parseEscPosStatus(q.raw);
    // Evidence only: "answers status queries" is recorded from real replies, never assumed from the link type.
    if (this.record && this.record.twoWay !== parsed.answered) {
      this.record = (await localPrinters.update(id, { twoWay: parsed.answered })) ?? this.record;
    }
    return escPosStatusToPrinterStatus(parsed);
  }

  async write(bytes: Uint8Array, opts?: { timeoutMs?: number }): Promise<{ bytesWritten: number }> {
    const id = this.connId;
    if (!id || !gmPrinter) throw new PrinterError("DISCONNECTED", "Printer not connected", 0);
    const r = await gmPrinter.write(id, bytesToBase64(bytes), opts?.timeoutMs ?? 20_000);
    if (!r.ok) {
      const n = typeof r.bytesWritten === "number" ? r.bytesWritten : -1;
      await localPrinters.update(id, { lastError: { code: r.code, message: describePrinterError(r.code, r.message), at: new Date().toISOString() } });
      throw fail(r.code, r.message, n);
    }
    if (r.bytesWritten !== bytes.length) {
      // Never report a partial transfer as complete.
      throw new PrinterError("WRITE_FAILED", `Only ${r.bytesWritten} of ${bytes.length} bytes were accepted`, r.bytesWritten > 0 ? r.bytesWritten : -1);
    }
    this.sentBytes += bytes.length;
    await localPrinters.update(id, { lastOkAt: new Date().toISOString(), lastError: null });
    return { bytesWritten: r.bytesWritten };
  }

  async confirmAfterWrite(): Promise<boolean | null> {
    const id = this.connId;
    if (!id || !gmPrinter || !this.twoWay) return null;
    // Give the printer time to work through its buffer before asking (status replies are real-time).
    await new Promise((res) => setTimeout(res, Math.min(8_000, 1_500 + Math.ceil(this.sentBytes / 20))));
    const q = await gmPrinter.queryStatus(id, 1_000);
    if (!q.ok || !q.supported || !q.raw) return null;
    return confirmFromStatus(parseEscPosStatus(q.raw));
  }
}

/** Non-ASCII lines (Bengali, Hindi…) drawn by Android's text engine, sized to the printer's font cell. */
export function nativeRasterizer(profile: PrinterProfile): TextRasterizer | undefined {
  const g = gmPrinter;
  if (!g || !profile.unicodeRaster) return undefined;
  const cell = cellDots(profile);
  return (text, o): MonoBitmap | null => {
    const r = g.rasterizeText(text, o.bold, o.big, o.maxWidth, cell);
    if (!r) return null;
    const data = base64ToBytes(r.data);
    if (!data || r.width <= 0 || r.height <= 0 || data.length !== Math.ceil(r.width / 8) * r.height) return null;
    return { width: r.width, height: r.height, data };
  };
}

export type ProbeResult = { state: "CONNECTED" | "DISCONNECTED" | "ERROR"; detail: string | null; code: string | null; twoWay: boolean | null; status: PrinterStatus | null };

/**
 * Connect, read status, and (unless the profile keeps the link open) disconnect. Used by the agent's
 * periodic check and the settings screen's "Test connection". Sends no paper commands.
 */
export async function probePrinter(localKey: string, timeoutMs = 8_000): Promise<ProbeResult> {
  return withPrinterLock(localKey, async () => {
    const p = await localPrinters.get(localKey);
    if (!p) return { state: "ERROR", detail: "Printer details are not on this phone. Add it again.", code: "NOT_FOUND", twoWay: null, status: null };
    const a = new NativePrinterAdapter(p.connectionType);
    try {
      await a.connect(localKey, { timeoutMs });
      const st = await a.status();
      const fresh = await localPrinters.get(localKey);
      if (st.state === "CONNECTED") await localPrinters.update(localKey, { lastError: null });
      const bad = st.state === "ERROR" || st.paperOut || st.coverOpen;
      return {
        state: st.state === "DISCONNECTED" ? "DISCONNECTED" : bad ? "ERROR" : "CONNECTED",
        detail: st.paperOut ? "Out of paper" : st.coverOpen ? "Cover open" : st.detail ?? null,
        code: st.paperOut ? "PAPER_OUT" : st.coverOpen ? "COVER_OPEN" : st.state === "ERROR" ? "PRINTER_FAULT" : null,
        twoWay: fresh?.twoWay ?? null,
        status: st,
      };
    } catch (e) {
      const code = e instanceof PrinterError ? e.code : "UNKNOWN";
      return { state: code === "PERMISSION_DENIED" || code === "UNSUPPORTED" ? "ERROR" : "DISCONNECTED", detail: (e as Error).message, code, twoWay: null, status: null };
    } finally {
      if (!p.profile.keepConnected) await a.disconnect();
    }
  });
}

/**
 * Before a printer is saved: open a link to the raw target with a throw-away id, read status, close.
 * Returns whether it answers status queries (two-way), for the capability report.
 */
export async function testTarget(
  type: NativeTransportType,
  target: NativeTarget,
  timeoutMs = 10_000,
): Promise<{ ok: true; twoWay: boolean; status: PrinterStatus; detail: string } | { ok: false; code: string; message: string }> {
  const g = gmPrinter;
  if (!g) return { ok: false, code: "UNSUPPORTED", message: describePrinterError("UNSUPPORTED") };
  const id = `probe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const r = await g.connect(id, type, target, timeoutMs);
    if (!r.ok) return { ok: false, code: r.code, message: describePrinterError(r.code, r.message) };
    let status: PrinterStatus = { state: "CONNECTED", detail: "printer does not report paper or cover status" };
    let answered = false;
    if (r.twoWay) {
      const q = await g.queryStatus(id, 800);
      if (q.ok && q.supported && q.raw) {
        const parsed = parseEscPosStatus(q.raw);
        answered = parsed.answered;
        status = escPosStatusToPrinterStatus(parsed);
      }
    }
    return { ok: true, twoWay: answered, status, detail: r.detail };
  } finally {
    await g.disconnect(id);
  }
}

/** Sends already-encoded bytes to a raw target (sample print from the settings screen). */
export async function writeToTarget(
  type: NativeTransportType,
  target: NativeTarget,
  bytes: Uint8Array,
  timeoutMs = 20_000,
): Promise<{ ok: true; bytesWritten: number } | { ok: false; code: string; message: string; bytesWritten: number }> {
  const g = gmPrinter;
  if (!g) return { ok: false, code: "UNSUPPORTED", message: describePrinterError("UNSUPPORTED"), bytesWritten: 0 };
  const id = `sample-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const c = await g.connect(id, type, target, 10_000);
    if (!c.ok) return { ok: false, code: c.code, message: describePrinterError(c.code, c.message), bytesWritten: 0 };
    const w = await g.write(id, bytesToBase64(bytes), timeoutMs);
    if (!w.ok) return { ok: false, code: w.code, message: describePrinterError(w.code, w.message), bytesWritten: w.bytesWritten ?? -1 };
    if (w.bytesWritten !== bytes.length) return { ok: false, code: "WRITE_FAILED", message: describePrinterError("WRITE_FAILED"), bytesWritten: w.bytesWritten };
    return { ok: true, bytesWritten: w.bytesWritten };
  } finally {
    await g.disconnect(id);
  }
}
