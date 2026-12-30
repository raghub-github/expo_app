/**
 * Simulated printer for tests, demos and the "Simulated printer" option in development builds.
 * It records every byte it receives and can be told to fail in each way real printers fail.
 * Passing tests against this adapter proves the job logic — NOT that any real printer works.
 */
import { PrinterError, type DiscoveredPrinter, type PrinterAdapter, type PrinterCapabilityReport, type PrinterStatus } from "./adapter";

export type SimulatedFault =
  | "none"
  | "permission_denied"
  | "bluetooth_off"
  | "not_found"
  | "out_of_range"
  | "pairing_failed"
  | "connect_timeout"
  | "offline"
  | "paper_out"
  | "cover_open"
  | "busy"
  /** Throws on the Nth write (1-based) before sending anything. */
  | "write_fails_before_send"
  /** Sends half of the Nth write, then the link drops (bytes known). */
  | "disconnect_mid_write"
  /** Nth write times out after starting: the bytes sent are unknown. */
  | "write_timeout_unknown"
  /** Every write succeeds but the status reply after the job says paper ran out. */
  | "paper_out_after_write"
  /** Status queries are not answered. */
  | "no_status"
  /** The printer reports an error state with no specific flag (jam, cutter error) and rejects writes. */
  | "paper_jam";

export type SimulatedPrinterOptions = {
  localKey?: string;
  displayName?: string;
  paperWidthMm?: 58 | 80;
  fault?: SimulatedFault;
  /** Which write (1-based) the write faults hit. Default 1. */
  faultOnWrite?: number;
  batteryLow?: boolean;
  /** Answers status queries (enables PRINTER_ACKNOWLEDGED). Default true. */
  statusQueries?: boolean;
  qr?: "native" | "raster" | "none";
  cut?: "full" | "partial" | "none";
};

export class SimulatedPrinter implements PrinterAdapter {
  readonly connectionType = "SIMULATED" as const;
  readonly received: Uint8Array[] = [];
  readonly events: string[] = [];
  private connected = false;
  private writes = 0;
  private listeners = new Set<(s: PrinterStatus) => void>();
  readonly opts: Required<Omit<SimulatedPrinterOptions, "batteryLow">> & { batteryLow: boolean };

  constructor(opts: SimulatedPrinterOptions = {}) {
    this.opts = {
      localKey: opts.localKey ?? "sim-printer-0001",
      displayName: opts.displayName ?? "Simulated printer",
      paperWidthMm: opts.paperWidthMm ?? 80,
      fault: opts.fault ?? "none",
      faultOnWrite: opts.faultOnWrite ?? 1,
      batteryLow: !!opts.batteryLow,
      statusQueries: opts.statusQueries ?? opts.fault !== "no_status",
      qr: opts.qr ?? "raster",
      cut: opts.cut ?? "partial",
    };
  }

  setFault(fault: SimulatedFault, onWrite = 1) {
    this.opts.fault = fault;
    this.opts.faultOnWrite = onWrite;
  }

  /** Everything printed so far, concatenated. */
  allBytes(): Uint8Array {
    const n = this.received.reduce((a, b) => a + b.length, 0);
    const out = new Uint8Array(n);
    let o = 0;
    for (const b of this.received) {
      out.set(b, o);
      o += b.length;
    }
    return out;
  }

  async discover(): Promise<DiscoveredPrinter[]> {
    const f = this.opts.fault;
    if (f === "permission_denied") throw new PrinterError("PERMISSION_DENIED", "Nearby devices permission denied");
    if (f === "bluetooth_off") throw new PrinterError("BLUETOOTH_OFF", "Bluetooth is off");
    if (f === "not_found") return [];
    return [{ localKey: this.opts.localKey, displayName: this.opts.displayName, connectionType: "SIMULATED", manufacturer: "Simulated", model: "SIM-ESC/POS", paired: true }];
  }

  async pair(localKey: string): Promise<void> {
    if (this.opts.fault === "pairing_failed") throw new PrinterError("PAIRING_FAILED", "Pairing rejected");
    if (localKey !== this.opts.localKey) throw new PrinterError("NOT_FOUND", "No such printer");
  }

  async connect(localKey: string): Promise<void> {
    const f = this.opts.fault;
    if (localKey !== this.opts.localKey || f === "not_found") throw new PrinterError("NOT_FOUND", "Printer not found");
    if (f === "permission_denied") throw new PrinterError("PERMISSION_DENIED", "Permission denied");
    if (f === "bluetooth_off") throw new PrinterError("BLUETOOTH_OFF", "Bluetooth is off");
    if (f === "out_of_range") throw new PrinterError("OUT_OF_RANGE", "Printer out of range");
    if (f === "connect_timeout") throw new PrinterError("CONNECT_TIMEOUT", "Connect timed out");
    if (f === "offline") throw new PrinterError("OFFLINE", "Printer is off");
    if (f === "busy") throw new PrinterError("BUSY", "Printer is in use by another device");
    this.connected = true;
    this.events.push("connect");
    this.emit();
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.events.push("disconnect");
    this.emit();
  }

  async remove(): Promise<void> {
    await this.disconnect();
  }

  async capabilities(): Promise<PrinterCapabilityReport> {
    const w = this.opts.paperWidthMm;
    return {
      protocol: "ESC_POS",
      paperWidthMm: w,
      columns: w === 58 ? 32 : 48,
      dotsPerLine: w === 58 ? 384 : 576,
      qr: this.opts.qr,
      cut: this.opts.cut,
      statusQueries: this.opts.statusQueries,
      source: "adapter",
    };
  }

  async status(): Promise<PrinterStatus> {
    if (!this.connected) return { state: "DISCONNECTED" };
    const f = this.opts.fault;
    if (f === "no_status") return { state: "UNKNOWN" };
    return {
      state: f === "paper_out" || f === "cover_open" || f === "paper_jam" ? "ERROR" : "CONNECTED",
      paperOut: f === "paper_out",
      coverOpen: f === "cover_open",
      batteryLow: this.opts.batteryLow,
      ...(f === "paper_jam" ? { detail: "paper jam" } : {}),
    };
  }

  async write(bytes: Uint8Array): Promise<{ bytesWritten: number }> {
    if (!this.connected) throw new PrinterError("DISCONNECTED", "Not connected", 0);
    this.writes += 1;
    const n = this.writes;
    const f = this.opts.fault;
    const hit = n === this.opts.faultOnWrite;
    if (f === "paper_out") throw new PrinterError("PAPER_OUT", "Out of paper", 0);
    if (f === "cover_open") throw new PrinterError("COVER_OPEN", "Cover open", 0);
    if (f === "paper_jam") throw new PrinterError("PRINTER_FAULT", "Paper jam", 0);
    if (hit && f === "write_fails_before_send") throw new PrinterError("WRITE_FAILED", "Write rejected", 0);
    if (hit && f === "disconnect_mid_write") {
      const half = Math.floor(bytes.length / 2);
      this.received.push(bytes.slice(0, half));
      this.connected = false;
      this.events.push(`write#${n}:partial:${half}`);
      this.emit();
      throw new PrinterError("DISCONNECTED", "Link lost during write", half);
    }
    if (hit && f === "write_timeout_unknown") {
      this.received.push(bytes.slice(0, Math.floor(bytes.length / 3)));
      this.events.push(`write#${n}:timeout`);
      throw new PrinterError("WRITE_TIMEOUT", "Write timed out", -1);
    }
    this.received.push(bytes.slice());
    this.events.push(`write#${n}:${bytes.length}`);
    return { bytesWritten: bytes.length };
  }

  async confirmAfterWrite(): Promise<boolean | null> {
    if (!this.opts.statusQueries) return null;
    if (this.opts.fault === "paper_out_after_write") return false;
    return this.connected;
  }

  onStateChange(listener: (s: PrinterStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    void this.status().then((s) => {
      for (const l of this.listeners) l(s);
    });
  }
}
