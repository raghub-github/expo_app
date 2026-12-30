/**
 * Printers this phone can reach, with the details only this phone needs (Bluetooth address, BLE
 * characteristic, USB vendor/product id, IP address and port) and the printer profile.
 *
 * Privacy: the server only ever receives `localKey` — a salted SHA-256 of the connection identity
 * (salt kept in SecureStore on this phone) — so addresses never leave the device. A phone whose
 * app data was cleared no longer knows its printers' details: they must be added again (the agent
 * then reports them as needing attention instead of claiming jobs it cannot print).
 */
import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import { normalisePrinterProfile, type PrinterProfile } from "@gatimitra/kot-print";
import type { NativeTarget, NativeTransportType } from "./gmPrinter";

export type LocalTarget =
  | { kind: "BLUETOOTH_CLASSIC"; address: string }
  | { kind: "BLE"; address: string; service: string | null; characteristic: string | null }
  | { kind: "USB"; vendorId: number; productId: number; productName: string | null }
  | { kind: "NETWORK"; host: string; port: number };

export type LocalPrinter = {
  localKey: string;
  connectionType: NativeTransportType;
  name: string;
  target: LocalTarget;
  profile: PrinterProfile;
  /** Last seen: does the printer answer status queries over this link? null = not known yet. */
  twoWay: boolean | null;
  /** Server printer id per store this phone registered it for. */
  servers: Record<string, number>;
  addedAt: string;
  lastOkAt: string | null;
  lastError: { code: string; message: string; at: string } | null;
};

const FILE = "gm_kot_local_printers_v1.json";
const SALT_KEY = "gm_kot_printer_salt_v1";

let cache: Record<string, LocalPrinter> | null = null;
let writing: Promise<void> = Promise.resolve();
let saltPromise: Promise<string> | null = null;

const uri = () => (FileSystem.documentDirectory ? `${FileSystem.documentDirectory}${FILE}` : null);

async function load(): Promise<Record<string, LocalPrinter>> {
  if (cache) return cache;
  const u = uri();
  let data: Record<string, LocalPrinter> = {};
  if (u) {
    try {
      const info = await FileSystem.getInfoAsync(u);
      if (info.exists) data = JSON.parse(await FileSystem.readAsStringAsync(u)) as Record<string, LocalPrinter>;
    } catch {
      data = {};
    }
  }
  const clean: Record<string, LocalPrinter> = {};
  for (const [k, v] of Object.entries(data && typeof data === "object" ? data : {})) {
    if (!v || typeof v !== "object" || v.localKey !== k || !v.target) continue;
    clean[k] = { ...v, profile: normalisePrinterProfile(v.profile, v.profile?.paperWidthMm === 58 ? 58 : 80), servers: v.servers ?? {} };
  }
  cache = clean;
  return cache;
}

async function persist(): Promise<void> {
  const u = uri();
  if (!u || !cache) return;
  const body = JSON.stringify(cache);
  writing = writing.then(() => FileSystem.writeAsStringAsync(u, body)).catch(() => undefined);
  await writing;
}

async function salt(): Promise<string> {
  if (!saltPromise) {
    saltPromise = (async () => {
      try {
        const existing = await SecureStore.getItemAsync(SALT_KEY);
        if (existing && /^[0-9a-f]{32}$/.test(existing)) return existing;
      } catch {
        /* SecureStore unavailable: a fresh salt below */
      }
      const bytes = Crypto.getRandomBytes(16);
      const fresh = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      try {
        await SecureStore.setItemAsync(SALT_KEY, fresh);
      } catch {
        /* keys then change after a reinstall; printers are simply added again */
      }
      return fresh;
    })();
  }
  return saltPromise;
}

/** Connection identity: the same printer added twice on this phone gets the same key. */
export function targetIdentity(t: LocalTarget): string {
  switch (t.kind) {
    case "BLUETOOTH_CLASSIC":
    case "BLE":
      return `${t.kind}|${t.address.toUpperCase()}`;
    case "USB":
      return `USB|${t.vendorId}:${t.productId}`;
    case "NETWORK":
      return `NETWORK|${t.host.trim()}:${t.port}`;
  }
}

export async function localKeyFor(t: LocalTarget): Promise<string> {
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${await salt()}|${targetIdentity(t)}`);
  return `gm1-${digest.slice(0, 40)}`;
}

/** Native connect target (USB is resolved to the current device name at connect time). */
export function nativeTargetOf(p: Pick<LocalPrinter, "target" | "profile">, usbDeviceName?: string): NativeTarget {
  const chunk = { chunkSize: p.profile.chunkSize, chunkDelayMs: p.profile.chunkDelayMs };
  const t = p.target;
  switch (t.kind) {
    case "BLUETOOTH_CLASSIC":
      return { address: t.address, ...chunk };
    case "BLE":
      return { address: t.address, service: t.service, characteristic: t.characteristic, ...chunk };
    case "USB":
      return { deviceName: usbDeviceName, ...chunk };
    case "NETWORK":
      return { host: t.host, port: t.port, ...chunk };
  }
}

/** What may be shown to other devices of the store (no addresses). */
export function publicCapabilities(p: LocalPrinter): Record<string, unknown> {
  return {
    profile: p.profile,
    statusQueries: p.twoWay === true,
    transport: p.connectionType,
    unicodeRaster: p.profile.unicodeRaster,
    ...(p.target.kind === "USB" && p.target.productName ? { model: p.target.productName.slice(0, 60) } : {}),
  };
}

export const localPrinters = {
  async all(): Promise<LocalPrinter[]> {
    return Object.values(await load());
  },
  async get(localKey: string): Promise<LocalPrinter | null> {
    return (await load())[localKey] ?? null;
  },
  async has(localKey: string): Promise<boolean> {
    return localKey in (await load());
  },
  async save(p: LocalPrinter): Promise<void> {
    (await load())[p.localKey] = JSON.parse(JSON.stringify(p)) as LocalPrinter;
    await persist();
  },
  async update(localKey: string, patch: Partial<Omit<LocalPrinter, "localKey">>): Promise<LocalPrinter | null> {
    const d = await load();
    const cur = d[localKey];
    if (!cur) return null;
    d[localKey] = { ...cur, ...patch };
    await persist();
    return d[localKey]!;
  },
  async linkServer(localKey: string, storeId: number, printerId: number): Promise<void> {
    const d = await load();
    const cur = d[localKey];
    if (!cur) return;
    d[localKey] = { ...cur, servers: { ...cur.servers, [String(storeId)]: printerId } };
    await persist();
  },
  /** Forget the server link for one store; the local record goes when no store uses it any more. */
  async unlinkServer(storeId: number, printerId: number): Promise<void> {
    const d = await load();
    let changed = false;
    for (const [k, v] of Object.entries(d)) {
      if (v.servers[String(storeId)] !== printerId) continue;
      const servers = { ...v.servers };
      delete servers[String(storeId)];
      changed = true;
      if (Object.keys(servers).length === 0) delete d[k];
      else d[k] = { ...v, servers };
    }
    if (changed) await persist();
  },
  async byServerPrinter(storeId: number, printerId: number): Promise<LocalPrinter | null> {
    for (const v of Object.values(await load())) if (v.servers[String(storeId)] === printerId) return v;
    return null;
  },
  async remove(localKey: string): Promise<void> {
    const d = await load();
    if (!(localKey in d)) return;
    delete d[localKey];
    await persist();
  },
};
