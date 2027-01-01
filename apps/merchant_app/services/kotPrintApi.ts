/**
 * KOT print engine API (backend /v1/merchant-partner/stores/:storeId/print/…).
 *
 * Every call sends this install's device id (the same id the order accept/reject path sends), so
 * "accepted on this device" and "this device hosts the printer" match on the server.
 * The engine is off unless the backend enables it: calls then fail with
 * KotPrintApiError(503, "kot_print_engine_disabled") and the UI hides the feature.
 */
import { getConfig } from "@/config/env";
import { authFetch } from "@/services/authFetch";
import { getOrCreateMerchantDeviceId } from "@/lib/merchantDeviceId";
import type { ClaimedJob, DeviceReport, JobAttempt, PrinterProfile, ReportAck } from "@gatimitra/kot-print";

export class KotPrintApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = "KotPrintApiError";
  }
}

export const isEngineDisabled = (e: unknown) =>
  e instanceof KotPrintApiError && e.status === 503 && (e.code === "kot_print_engine_disabled" || e.code === "kot_print_engine_unavailable");

export type KotTicket = "MANAGER" | "KITCHEN";
export type KotConnectionType = "BLUETOOTH_CLASSIC" | "BLE" | "USB" | "NETWORK" | "SYSTEM_DIALOG" | "BROWSER" | "LOCAL_AGENT" | "SIMULATED";

export type KotSettings = {
  autoPrintEnabled: boolean;
  managerTicketEnabled: boolean;
  kitchenTicketEnabled: boolean;
  defaultPrinterId: number | null;
  failoverPolicy: "MANUAL";
  staffCanReprint: boolean;
  /** Separate printers and copies per ticket; only usable when `ticketPrintersSupported`. */
  managerPrinterId: number | null;
  kitchenPrinterId: number | null;
  managerCopies: number;
  kitchenCopies: number;
  ticketPrintersSupported: boolean;
  updatedAt: string | null;
};

export type KotPrinter = {
  id: number;
  displayName: string;
  manufacturer: string | null;
  model: string | null;
  connectionType: KotConnectionType;
  protocol: string;
  paperWidthMm: 58 | 80;
  status: "CONNECTED" | "DISCONNECTED" | "ERROR" | "UNKNOWN";
  statusDetail: string | null;
  hostDeviceId: number;
  hostDeviceName: string | null;
  hostPlatform: string;
  hostOnline: boolean;
  isDefault: boolean;
  lastConnectedAt?: string | null;
  lastSuccessAt: string | null;
  /** What the host device reported: { profile, statusQueries, transport, … } (never addresses). */
  capabilities?: Record<string, unknown>;
};

export type KotDevice = {
  id: number;
  platform: string;
  deviceName: string | null;
  appVersion: string | null;
  online: boolean;
  revoked: boolean;
  remotePrintAllowed: boolean;
  lastSeenAt: string | null;
};

export type KotQueue = { waitingForPrinter: number; waitingForDevice: number; waitingForApproval: number; needsAttention: number };

export type KotOverview = {
  role: "OWNER" | "MANAGER" | "STAFF";
  thisDeviceId: number | null;
  settings: KotSettings;
  printers: KotPrinter[];
  devices: KotDevice[];
  grants: Array<{ id: number; deviceId: number; deviceName: string | null; grantedByRole: string; grantedAt: string; revokedAt: string | null }>;
  queue: KotQueue;
};

export type KotJobSummary = {
  id: string;
  kind: "AUTO_ACCEPT" | "MANUAL_REPRINT" | "TEST_PRINT";
  status: string;
  statusReason: string | null;
  tickets: KotTicket[];
  ticketsDone: KotTicket[];
  pendingTickets: KotTicket[];
  ordersCoreId: number | null;
  ordersFoodId: number | null;
  publicOrderId: string | null;
  kotNumber: string | null;
  reprintOfJobId: string | null;
  printerId: number | null;
  printerName: string | null;
  transport: string | null;
  deviceName: string | null;
  attempts: number;
  createdAt: string;
  finishedAt: string | null;
};

export type KotJobEvent = { from: string | null; to: string; claimGeneration: number; actor: string; deviceId: number | null; reason: string | null; at: string };

export type ClaimResponse = ClaimedJob & { printerId: number; paperWidthMm: 58 | 80; capabilities: unknown; leaseExpiresAt: string };

const base = () => getConfig().apiBaseUrl.replace(/\/+$/, "");

async function call<T>(storeId: number, token: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  const deviceId = await getOrCreateMerchantDeviceId();
  const res = await authFetch(`${base()}/v1/merchant-partner/stores/${storeId}/print${path}`, token, {
    method,
    timeoutMs: 15_000,
    headers: { "Content-Type": "application/json", "x-gm-device-id": deviceId },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new KotPrintApiError(res.status, data?.error ?? `http_${res.status}`);
  return data as T;
}

/** Client-generated id that makes a double tap create one job (8–64 of [A-Za-z0-9-]). */
export function newRequestId(): string {
  return `r${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export const kotPrintApi = {
  overview: (storeId: number, token: string) => call<KotOverview>(storeId, token, "GET", "/overview"),
  updateSettings: (storeId: number, token: string, patch: Partial<Omit<KotSettings, "failoverPolicy" | "updatedAt" | "ticketPrintersSupported">>) =>
    call<{ settings: KotSettings }>(storeId, token, "PUT", "/settings", patch),

  registerDevice: (storeId: number, token: string, body: { platform: "android" | "ios" | "web"; appVersion?: string | null; deviceName?: string | null; capabilities?: Record<string, unknown> }) =>
    call<{ devicePk: number }>(storeId, token, "POST", "/devices/register", body),
  heartbeat: (storeId: number, token: string, printers: Array<{ printerId: number; status: KotPrinter["status"]; detail?: string | null }>) =>
    call<{ devicePk: number }>(storeId, token, "POST", "/devices/heartbeat", { printers }),
  revokeDevice: (storeId: number, token: string, devicePk: number) => call<{ ok: true }>(storeId, token, "POST", `/devices/${devicePk}/revoke`),
  allowRemotePrint: (storeId: number, token: string, devicePk: number) => call<{ ok: true }>(storeId, token, "POST", `/devices/${devicePk}/remote-print`),
  disallowRemotePrint: (storeId: number, token: string, devicePk: number) => call<{ ok: true }>(storeId, token, "DELETE", `/devices/${devicePk}/remote-print`),

  addPrinter: (
    storeId: number,
    token: string,
    body: {
      localKey: string;
      displayName: string;
      connectionType: KotConnectionType;
      paperWidthMm: 58 | 80;
      protocol?: "ESC_POS" | "SYSTEM_PRINT" | "UNKNOWN";
      status?: KotPrinter["status"];
      manufacturer?: string | null;
      model?: string | null;
      capabilities?: Record<string, unknown>;
    },
  ) => call<{ printerId: number }>(storeId, token, "POST", "/printers", body),
  /** Rename, change the paper or the print settings from any device of the store (owner or manager). */
  updatePrinter: (storeId: number, token: string, printerId: number, patch: { displayName?: string; paperWidthMm?: 58 | 80; profile?: PrinterProfile }) =>
    call<{ ok: true }>(storeId, token, "PUT", `/printers/${printerId}`, patch),
  removePrinter: (storeId: number, token: string, printerId: number) => call<{ ok: true }>(storeId, token, "DELETE", `/printers/${printerId}`),
  testPrint: (storeId: number, token: string, printerId: number) =>
    call<{ jobId: string }>(storeId, token, "POST", `/printers/${printerId}/test`, { requestId: newRequestId() }),

  jobs: (storeId: number, token: string, q: { status?: "ACTIVE" | "ATTENTION" | "ALL"; limit?: number; ordersFoodId?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.status) p.set("status", q.status);
    if (q.limit) p.set("limit", String(q.limit));
    if (q.ordersFoodId) p.set("orders_food_id", String(q.ordersFoodId));
    const qs = p.toString();
    return call<{ jobs: KotJobSummary[] }>(storeId, token, "GET", `/jobs${qs ? `?${qs}` : ""}`);
  },
  jobEvents: (storeId: number, token: string, jobId: string) => call<{ events: KotJobEvent[]; attempts: JobAttempt[] }>(storeId, token, "GET", `/jobs/${jobId}/events`),
  approve: (storeId: number, token: string, jobId: string, mode: "ONCE" | "ALWAYS") => call<{ ok: true }>(storeId, token, "POST", `/jobs/${jobId}/approve`, { mode }),
  /** Same job again (only tickets not yet printed), on the printer the store uses now for those tickets. */
  retry: (storeId: number, token: string, jobId: string, acknowledgeDuplicateRisk: boolean) =>
    call<{ ok: true }>(storeId, token, "POST", `/jobs/${jobId}/retry`, { acknowledgeDuplicateRisk, useConfiguredPrinter: true }),
  cancel: (storeId: number, token: string, jobId: string) => call<{ ok: true }>(storeId, token, "POST", `/jobs/${jobId}/cancel`),
  confirmPrinted: (storeId: number, token: string, jobId: string) => call<{ ok: true }>(storeId, token, "POST", `/jobs/${jobId}/confirm-printed`),
  reprint: (storeId: number, token: string, body: { ordersFoodId: number; tickets?: KotTicket[]; printerId?: number | null }) =>
    call<{ jobId: string; jobIds: string[] }>(storeId, token, "POST", "/reprint", { ...body, requestId: newRequestId() }),

  // Device side (this device hosts a printer).
  deviceJobs: (storeId: number, token: string) => call<{ jobs: Array<{ jobId: string; jobKind: string; status: string; printerId: number | null }> }>(storeId, token, "GET", "/device/jobs"),
  claim: (storeId: number, token: string, jobId: string) => call<{ job: ClaimResponse | null }>(storeId, token, "POST", `/device/jobs/${jobId}/claim`),
  report: (storeId: number, token: string, jobId: string, claimGeneration: number, report: DeviceReport) =>
    call<ReportAck>(storeId, token, "POST", `/device/jobs/${jobId}/report`, { claimGeneration, report }),
};
