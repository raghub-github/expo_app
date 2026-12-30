/**
 * Printer transport contract. One implementation per connection type and platform. The job
 * runner only ever talks to this interface, so the same job logic runs on Android, iOS, a
 * browser or a local print agent, and against the simulated printer in tests.
 *
 * Truthfulness rules every adapter must follow:
 *   - `write()` resolves only when the transport accepted EVERY byte. That proves delivery to the
 *     transport (socket / Bluetooth stack / USB endpoint), not that paper came out.
 *   - On failure, `write()` throws PrinterError with `bytesWritten`: 0 when provably nothing was
 *     sent, the count when known, or -1 when unknown (e.g. a timeout after the write started).
 *   - `confirmAfterWrite()` may return true only when the printer itself reported a healthy state
 *     after receiving the data (e.g. an ESC/POS real-time status reply). Return null when the
 *     printer cannot be asked. Never return true from a timer.
 */

export type PrinterConnectionType =
  | "BLUETOOTH_CLASSIC"
  | "BLE"
  | "USB"
  | "NETWORK"
  | "SYSTEM_DIALOG"
  | "BROWSER"
  | "LOCAL_AGENT"
  | "SIMULATED";

export type DiscoveredPrinter = {
  /** Stable device-local identity (hash of address); the raw address never leaves the device. */
  localKey: string;
  displayName: string;
  connectionType: PrinterConnectionType;
  manufacturer?: string | null;
  model?: string | null;
  paired?: boolean;
};

export type PrinterCapabilityReport = {
  protocol: "ESC_POS" | "SYSTEM_PRINT" | "UNKNOWN";
  paperWidthMm: 58 | 80 | null;
  columns: number | null;
  dotsPerLine: number | null;
  qr: "native" | "raster" | "none" | null;
  cut: "full" | "partial" | "none" | null;
  /** True only when the printer answers status queries (enables PRINTER_ACKNOWLEDGED). */
  statusQueries: boolean;
  /** Where each value came from: "user" (set in settings), "adapter" (reported), "default". */
  source: "user" | "adapter" | "default";
};

export type PrinterStatus = {
  state: "CONNECTED" | "DISCONNECTED" | "ERROR" | "UNKNOWN";
  paperOut?: boolean;
  coverOpen?: boolean;
  batteryLow?: boolean;
  detail?: string;
};

export type PrinterErrorCode =
  | "PERMISSION_DENIED"
  | "BLUETOOTH_OFF"
  | "NOT_FOUND"
  | "OUT_OF_RANGE"
  | "PAIRING_FAILED"
  | "CONNECT_FAILED"
  | "CONNECT_TIMEOUT"
  | "DISCONNECTED"
  | "WRITE_FAILED"
  | "WRITE_TIMEOUT"
  | "PAPER_OUT"
  | "COVER_OPEN"
  | "OFFLINE"
  | "BUSY"
  | "UNSUPPORTED"
  /** The printer reports an error state without a specific cause (e.g. paper jam, cutter error). */
  | "PRINTER_FAULT"
  | "UNKNOWN";

export class PrinterError extends Error {
  readonly code: PrinterErrorCode;
  /** 0 = nothing sent; n = n bytes sent; -1 = unknown. */
  readonly bytesWritten: number;
  constructor(code: PrinterErrorCode, message: string, bytesWritten = 0) {
    super(message);
    this.name = "PrinterError";
    this.code = code;
    this.bytesWritten = bytesWritten;
  }
}

export interface PrinterAdapter {
  readonly connectionType: PrinterConnectionType;
  discover(opts?: { timeoutMs?: number }): Promise<DiscoveredPrinter[]>;
  /** Platforms that pair in system settings (Android Bluetooth Classic) may not implement this. */
  pair?(localKey: string): Promise<void>;
  connect(localKey: string, opts?: { timeoutMs?: number }): Promise<void>;
  disconnect(): Promise<void>;
  /** Forget a printer on this device. */
  remove?(localKey: string): Promise<void>;
  capabilities(localKey: string): Promise<PrinterCapabilityReport>;
  status(): Promise<PrinterStatus>;
  write(bytes: Uint8Array, opts?: { timeoutMs?: number }): Promise<{ bytesWritten: number }>;
  confirmAfterWrite?(): Promise<boolean | null>;
  onStateChange?(listener: (s: PrinterStatus) => void): () => void;
}
