/**
 * Typed access to the GmPrinter native module (Android; plugins/withGmPrinter.js +
 * plugins/android-src/gmprinter). iOS, Expo Go and app binaries built before the module existed
 * have no module: `gmPrinter` is then null and the app offers no Bluetooth / USB / network printers.
 *
 * Every native method resolves `{ ok: false, code, message }` for printer problems instead of
 * rejecting; the wrappers below also turn an unexpected rejection into that shape, so callers never
 * see an unhandled native error.
 */
import { NativeModules, Platform } from "react-native";

export type NativeTransportType = "BLUETOOTH_CLASSIC" | "BLE" | "USB" | "NETWORK";

export type NativeFailure = { ok: false; code: string; message: string; bytesWritten?: number };
export type NativeResult<T> = ({ ok: true } & T) | NativeFailure;

export type NativeEnvironment = {
  sdkInt: number;
  bluetooth: boolean;
  bluetoothEnabled: boolean;
  ble: boolean;
  usbHost: boolean;
  network: boolean;
  canConnectBluetooth: boolean;
  canScanBluetooth: boolean;
};

export type ClassicDevice = {
  address: string;
  name: string | null;
  type: "classic" | "le" | "dual" | "unknown";
  majorClass: number;
  bonded: boolean;
  likelyPrinter: boolean;
  rssi?: number;
};

export type BleDevice = {
  address: string;
  name: string | null;
  rssi: number;
  connectable: boolean;
  serviceUuids: string[];
  likelyPrinter: boolean;
};

export type BleCharacteristic = { service: string; characteristic: string; properties: string; kind: "known" | "custom" | "standard" | string };

export type BleInspection = {
  mtu: number;
  characteristics: BleCharacteristic[];
  suggested?: { service: string; characteristic: string; notify: string | null; writeType: string };
};

export type UsbDeviceInfo = {
  deviceName: string;
  vendorId: number;
  productId: number;
  printerClass: boolean;
  usable: boolean;
  twoWay: boolean;
  hasPermission: boolean;
  productName: string | null;
  manufacturerName: string | null;
};

/** What the native side needs to open a link. Only ever stored on this phone. */
export type NativeTarget = {
  address?: string;
  service?: string | null;
  characteristic?: string | null;
  deviceName?: string;
  host?: string;
  port?: number;
  chunkSize?: number | null;
  chunkDelayMs?: number | null;
};

export type ConnectInfo = { twoWay: boolean; maxChunk: number; detail: string };
export type StatusReply = { supported: boolean; raw?: number[] };
export type ConnectionState = {
  exists: boolean;
  open: boolean;
  type?: string;
  lastCode?: string | null;
  lastMessage?: string | null;
  lastOkAt?: number;
  detail?: string;
};

type Raw = {
  getEnvironment(): Promise<NativeEnvironment>;
  listBondedDevices(): Promise<NativeResult<{ devices: ClassicDevice[] }>>;
  discoverClassic(timeoutMs: number): Promise<NativeResult<{ devices: ClassicDevice[] }>>;
  pairClassic(address: string, timeoutMs: number): Promise<NativeResult<{ bonded: boolean }>>;
  scanBle(timeoutMs: number): Promise<NativeResult<{ devices: BleDevice[] }>>;
  inspectBle(address: string, timeoutMs: number): Promise<NativeResult<BleInspection>>;
  listUsbDevices(): Promise<NativeResult<{ devices: UsbDeviceInfo[] }>>;
  requestUsbPermission(deviceName: string, timeoutMs: number): Promise<NativeResult<{ granted: boolean }>>;
  connect(id: string, type: NativeTransportType, target: Record<string, unknown>, timeoutMs: number): Promise<NativeResult<ConnectInfo>>;
  write(id: string, base64: string, timeoutMs: number): Promise<NativeResult<{ bytesWritten: number }>>;
  queryStatus(id: string, timeoutMs: number): Promise<NativeResult<StatusReply>>;
  connectionState(id: string): Promise<ConnectionState>;
  disconnect(id: string): Promise<boolean>;
  disconnectAll(): Promise<boolean>;
  rasterizeText(text: string, bold: boolean, big: boolean, maxWidth: number, cellDots: number): { width: number; height: number; data: string } | null;
};

const raw: Raw | null = Platform.OS === "android" ? ((NativeModules.GmPrinter as Raw | undefined) ?? null) : null;

const failed = (e: unknown): NativeFailure => ({ ok: false, code: "UNKNOWN", message: String((e as Error)?.message ?? e).slice(0, 200) });

async function safe<T>(fn: () => Promise<NativeResult<T>>): Promise<NativeResult<T>> {
  try {
    const r = await fn();
    return r && typeof r === "object" ? r : { ok: false, code: "UNKNOWN", message: "No answer from the printer module" };
  } catch (e) {
    return failed(e);
  }
}

/** Drops undefined/null so the native ReadableMap only carries real values. */
function targetMap(t: NativeTarget): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(t)) if (v !== undefined && v !== null) out[k] = v;
  return out;
}

export const gmPrinter = raw
  ? {
      environment: async (): Promise<NativeEnvironment | null> => {
        try {
          return await raw.getEnvironment();
        } catch {
          return null;
        }
      },
      listBonded: () => safe(() => raw.listBondedDevices()),
      discoverClassic: (timeoutMs = 12_000) => safe(() => raw.discoverClassic(timeoutMs)),
      pairClassic: (address: string, timeoutMs = 60_000) => safe(() => raw.pairClassic(address, timeoutMs)),
      scanBle: (timeoutMs = 8_000) => safe(() => raw.scanBle(timeoutMs)),
      inspectBle: (address: string, timeoutMs = 12_000) => safe(() => raw.inspectBle(address, timeoutMs)),
      listUsb: () => safe(() => raw.listUsbDevices()),
      requestUsbPermission: (deviceName: string, timeoutMs = 60_000) => safe(() => raw.requestUsbPermission(deviceName, timeoutMs)),
      connect: (id: string, type: NativeTransportType, target: NativeTarget, timeoutMs: number) =>
        safe(() => raw.connect(id, type, targetMap(target), timeoutMs)),
      write: (id: string, base64: string, timeoutMs: number) => safe(() => raw.write(id, base64, timeoutMs)),
      queryStatus: (id: string, timeoutMs = 800) => safe(() => raw.queryStatus(id, timeoutMs)),
      connectionState: async (id: string): Promise<ConnectionState> => {
        try {
          return await raw.connectionState(id);
        } catch {
          return { exists: false, open: false };
        }
      },
      disconnect: async (id: string) => {
        try {
          await raw.disconnect(id);
        } catch {
          /* already closed */
        }
      },
      disconnectAll: async () => {
        try {
          await raw.disconnectAll();
        } catch {
          /* nothing open */
        }
      },
      /** Synchronous (the ESC/POS encoder calls it while building bytes). Null = could not draw. */
      rasterizeText: (text: string, bold: boolean, big: boolean, maxWidth: number, cellDots: number) => {
        try {
          const r = raw.rasterizeText(text, bold, big, maxWidth, cellDots);
          return r && typeof r.width === "number" && typeof r.data === "string" ? r : null;
        } catch {
          return null;
        }
      },
    }
  : null;

export type GmPrinter = NonNullable<typeof gmPrinter>;

/** Native printer transports this build can drive (empty on iOS / Expo Go / old binaries). */
export const NATIVE_TRANSPORTS: readonly NativeTransportType[] = gmPrinter ? ["BLUETOOTH_CLASSIC", "BLE", "USB", "NETWORK"] : [];

export const isNativeTransport = (t: string): t is NativeTransportType => (NATIVE_TRANSPORTS as readonly string[]).includes(t);
