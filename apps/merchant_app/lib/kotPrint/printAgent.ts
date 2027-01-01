/**
 * KOT print agent: runs on a merchant device that HOSTS a printer (registered in Printing & KOT
 * settings). While the app is in the foreground it:
 *   - settles any print this device started but did not finish (crash / kill / offline) first;
 *   - sends a heartbeat (keeps the device routable; reports its printers' status);
 *   - polls for jobs routed to it and prints them one at a time through the KOT engine
 *     (claim → dispatch gate → write → report), never two at once.
 *
 * Transports:
 *   - BLUETOOTH_CLASSIC / BLE / USB / NETWORK (Android builds with the GmPrinter module): ESC/POS
 *     over the native transport (lib/kotPrint/native). The printer's connection details live on
 *     this phone only; a printer whose details are missing here (app data cleared) is reported as
 *     needing to be added again and its jobs are never claimed. Each printer is checked at most
 *     once a minute while it is unreachable (every 10 minutes while it works), so the server knows
 *     when waiting KOTs can print, and the link is closed after each job unless the printer's
 *     profile keeps it open.
 *   - SIMULATED: the engine's simulated printer. Nothing is physically printed; the job is
 *     reported "sent, not confirmed" and the rendered text is kept for the on-screen preview.
 *   - SYSTEM_DIALOG: the OS print dialog (needs a tap; see systemDialogPrinter.ts).
 * Jobs for a transport this build cannot drive are left untouched (never claimed).
 *
 * A device that never opened the printing settings is not registered and the agent stays idle.
 */
import { AppState, type AppStateStatus } from "react-native";
import {
  KotJobRunner,
  SimulatedPrinter,
  defaultEscPosCapabilities,
  effectivePrinterProfile,
  profileToEscPosCaps,
  pruneLedger,
  recoverInterruptedDispatches,
  renderTextBundle,
  runDocumentJob,
  parseKotSnapshot,
  PrinterError,
  type KotDeviceApi,
  type PrinterAdapter,
  type RunResult,
} from "@gatimitra/kot-print";
import { isEngineDisabled, KotPrintApiError, kotPrintApi, type KotConnectionType, type KotPrinter } from "@/services/kotPrintApi";
import { kotDispatchLedger } from "./fileLedger";
import { systemDialogPrinter } from "./systemDialogPrinter";
import { NATIVE_TRANSPORTS, gmPrinter, isNativeTransport } from "./native/gmPrinter";
import { localPrinters, type LocalPrinter } from "./native/localPrinters";
import { NativePrinterAdapter, nativeRasterizer, probePrinter, withPrinterLock, type ProbeResult } from "./native/nativeAdapter";

export const AGENT_TRANSPORTS: readonly KotConnectionType[] = ["SIMULATED", "SYSTEM_DIALOG", ...NATIVE_TRANSPORTS];

const POLL_MS = 5_000;
const HEARTBEAT_MS = 30_000;
/** How often settings are re-read: printer hosts often; other devices and a disabled engine rarely. */
const OVERVIEW_HOST_MS = 60_000;
const OVERVIEW_OTHER_MS = 5 * 60_000;
const OVERVIEW_DISABLED_MS = 10 * 60_000;
const LEDGER_MAX_AGE_MS = 3 * 86_400_000;
/** Native printer checks: unreachable printers once a minute, working ones every 10 minutes. */
const PROBE_DOWN_MS = 60_000;
const PROBE_UP_MS = 10 * 60_000;
const MISSING_DETAIL = "Printer details are not on this phone (app data was cleared?). Add the printer again.";

export type SimulatedOutput = { jobId: string; at: string; text: string; outcome: string };

/** Live state of a printer hosted by this phone, for the settings screen. */
export type HostedPrinterState = {
  printerId: number;
  phase: "UNKNOWN" | "CONNECTING" | "CONNECTED" | "DISCONNECTED" | "UNAVAILABLE" | "PRINTING" | "SENT" | "OUTCOME_UNKNOWN" | "FAILED" | "MISSING";
  detail: string | null;
  code: string | null;
  at: string;
};

export type AgentSnapshot = {
  state: "idle" | "disabled" | "not_host" | "running";
  hostedPrinters: number;
  lastRunAt: string | null;
  lastResult: string | null;
  lastError: string | null;
  simulated: SimulatedOutput[];
  printers: Record<number, HostedPrinterState>;
};

type Listener = (s: AgentSnapshot) => void;

class KotPrintAgent {
  private storeId: number | null = null;
  private token: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private appState: AppStateStatus = AppState.currentState;
  private appSub: { remove(): void } | null = null;
  private busy = false;
  private lastHeartbeat = 0;
  private lastOverview = 0;
  private overviewEveryMs = OVERVIEW_HOST_MS;
  private hosted: KotPrinter[] = [];
  private thisDevicePk: number | null = null;
  private listeners = new Set<Listener>();
  private snap: AgentSnapshot = { state: "idle", hostedPrinters: 0, lastRunAt: null, lastResult: null, lastError: null, simulated: [], printers: {} };
  /** Last native check per server printer id (drives the heartbeat status). */
  private probes = new Map<number, { state: "CONNECTED" | "DISCONNECTED" | "ERROR"; detail: string | null; at: number }>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.snap);
    return () => this.listeners.delete(fn);
  }

  private emit(patch: Partial<AgentSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l(this.snap);
  }

  /** Called by the host component when the signed-in store or token changes. */
  configure(storeId: number | null, token: string | null) {
    const changed = storeId !== this.storeId || token !== this.token;
    this.storeId = storeId;
    this.token = token;
    if (!changed) return;
    this.lastOverview = 0;
    this.lastHeartbeat = 0;
    this.hosted = [];
    this.thisDevicePk = null;
    this.probes.clear();
    this.emit({ printers: {} });
    if (storeId && token) this.start();
    else this.stop();
  }

  /** Re-read settings now (after the user changed printers in the settings screen). */
  refresh() {
    this.lastOverview = 0;
    this.lastHeartbeat = 0;
    void this.tick();
  }

  /** A check done from the settings screen counts as this printer's latest probe. */
  noteProbe(printerId: number, r: ProbeResult) {
    this.probes.set(printerId, { state: r.state, detail: r.detail, at: Date.now() });
    this.setPrinter(printerId, r.state === "CONNECTED" ? "CONNECTED" : r.state === "ERROR" ? "UNAVAILABLE" : "DISCONNECTED", r.detail, r.code);
    this.lastHeartbeat = 0;
  }

  private setPrinter(printerId: number, phase: HostedPrinterState["phase"], detail: string | null, code: string | null = null) {
    this.emit({ printers: { ...this.snap.printers, [printerId]: { printerId, phase, detail, code, at: new Date().toISOString() } } });
  }

  /** Server printers hosted here → this phone's record (null when the details are missing here). */
  private async localFor(storeId: number, p: KotPrinter): Promise<LocalPrinter | null> {
    return isNativeTransport(p.connectionType) ? localPrinters.byServerPrinter(storeId, p.id) : null;
  }

  /** Bounded periodic checks so the server learns when an unreachable printer is back. */
  private async probeNative(storeId: number) {
    const now = Date.now();
    let changed = false;
    for (const p of this.hosted) {
      if (!isNativeTransport(p.connectionType) || this.appState !== "active") continue;
      const local = await this.localFor(storeId, p);
      if (!local) {
        if (this.snap.printers[p.id]?.phase !== "MISSING") this.setPrinter(p.id, "MISSING", MISSING_DETAIL, "NOT_FOUND");
        continue;
      }
      const last = this.probes.get(p.id);
      const due = !last || now - last.at > (last.state === "CONNECTED" ? PROBE_UP_MS : PROBE_DOWN_MS);
      if (!due) continue;
      this.setPrinter(p.id, "CONNECTING", null);
      const r = await probePrinter(local.localKey);
      changed = changed || last?.state !== r.state;
      this.noteProbe(p.id, r);
    }
    if (changed) this.lastHeartbeat = 0;
  }

  private async heartbeatStatuses(storeId: number) {
    const out: Array<{ printerId: number; status: KotPrinter["status"]; detail?: string | null }> = [];
    for (const p of this.hosted) {
      if (!AGENT_TRANSPORTS.includes(p.connectionType)) continue;
      if (!isNativeTransport(p.connectionType)) {
        out.push({ printerId: p.id, status: "CONNECTED" });
        continue;
      }
      const local = await this.localFor(storeId, p);
      if (!local) {
        out.push({ printerId: p.id, status: "ERROR", detail: MISSING_DETAIL.slice(0, 200) });
        continue;
      }
      const s = this.probes.get(p.id);
      out.push({ printerId: p.id, status: s ? s.state : "UNKNOWN", detail: s?.detail?.slice(0, 200) ?? null });
    }
    return out;
  }

  private start() {
    if (this.timer) return;
    this.appSub = AppState.addEventListener("change", (s) => {
      this.appState = s;
      if (s === "active") void this.tick();
    });
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.appSub?.remove();
    this.appSub = null;
    // Printers kept connected by their profile are released when printing stops (sign-out / store change).
    void gmPrinter?.disconnectAll();
    this.emit({ state: "idle", hostedPrinters: 0 });
  }

  private api(storeId: number, token: string): KotDeviceApi {
    return {
      claim: async (jobId) => (await kotPrintApi.claim(storeId, token, jobId)).job,
      report: (jobId, gen, report) => kotPrintApi.report(storeId, token, jobId, gen, report),
    };
  }

  private async tick() {
    const storeId = this.storeId;
    const token = this.token;
    if (!storeId || !token || this.busy || this.appState !== "active") return;
    this.busy = true;
    try {
      const now = Date.now();
      if (now - this.lastOverview > this.overviewEveryMs) {
        this.lastOverview = now;
        const ov = await kotPrintApi.overview(storeId, token);
        this.thisDevicePk = ov.thisDeviceId;
        this.hosted = ov.thisDeviceId == null ? [] : ov.printers.filter((p) => p.hostDeviceId === ov.thisDeviceId);
        this.overviewEveryMs = this.hosted.length > 0 ? OVERVIEW_HOST_MS : OVERVIEW_OTHER_MS;
      }
      if (this.thisDevicePk == null || this.hosted.length === 0) {
        this.emit({ state: "not_host", hostedPrinters: 0 });
        return;
      }
      this.emit({ state: "running", hostedPrinters: this.hosted.length });
      const api = this.api(storeId, token);

      // 1. Anything this device left half-done is settled before anything new prints.
      await recoverInterruptedDispatches(api, kotDispatchLedger);
      await pruneLedger(kotDispatchLedger, LEDGER_MAX_AGE_MS).catch(() => 0);

      // 2. Native printers: bounded reachability checks. Heartbeat: software transports are always
      //    reachable while the app runs; native printers report their last real check.
      await this.probeNative(storeId);
      if (Date.now() - this.lastHeartbeat > HEARTBEAT_MS) {
        await kotPrintApi.heartbeat(storeId, token, await this.heartbeatStatuses(storeId));
        this.lastHeartbeat = Date.now();
      }

      // 3. Jobs routed here, one at a time.
      const { jobs } = await kotPrintApi.deviceJobs(storeId, token);
      for (const j of jobs) {
        if (this.appState !== "active") break;
        const printer = this.hosted.find((p) => p.id === j.printerId);
        if (!printer || !AGENT_TRANSPORTS.includes(printer.connectionType)) continue;
        // A native printer this phone has no details for is never claimed (it could not print).
        if (isNativeTransport(printer.connectionType) && !(await this.localFor(storeId, printer))) continue;
        const result = await this.runOne(api, j.jobId, printer, storeId);
        this.emit({ lastRunAt: new Date().toISOString(), lastResult: `${j.jobId}: ${describe(result)}`, lastError: null });
      }
    } catch (e) {
      if (isEngineDisabled(e)) {
        this.hosted = [];
        this.thisDevicePk = null;
        this.overviewEveryMs = OVERVIEW_DISABLED_MS;
        this.emit({ state: "disabled", hostedPrinters: 0 });
      } else if (e instanceof KotPrintApiError && (e.code === "device_revoked" || e.code === "device_not_registered")) {
        // Removed from printing by the owner/manager (or never registered): stop at once; the next
        // overview decides again whether this phone hosts a printer.
        this.hosted = [];
        this.thisDevicePk = null;
        this.lastOverview = 0;
        this.overviewEveryMs = OVERVIEW_OTHER_MS;
        this.emit({ state: "not_host", hostedPrinters: 0, lastError: "This phone is not allowed to print for this store." });
      } else {
        this.emit({ lastError: String((e as Error)?.message ?? e).slice(0, 160) });
      }
    } finally {
      this.busy = false;
    }
  }

  private async runNative(api: KotDeviceApi, jobId: string, printer: KotPrinter, storeId: number): Promise<RunResult> {
    const local = await this.localFor(storeId, printer);
    if (!local || !isNativeTransport(printer.connectionType)) return { result: "NOT_CLAIMED" };
    const type = printer.connectionType;
    // The settings saved on the server win (they can be changed from another device); this phone's
    // copy follows them, because the connection (chunk size, delay) is opened from it.
    const profile = effectivePrinterProfile(printer.capabilities, local.profile, printer.paperWidthMm);
    if (JSON.stringify(profile) !== JSON.stringify(local.profile)) await localPrinters.update(local.localKey, { profile });
    return withPrinterLock(local.localKey, async () => {
      const adapter = new NativePrinterAdapter(type);
      this.setPrinter(printer.id, "PRINTING", null);
      try {
        const runner = new KotJobRunner({
          api,
          printer: adapter,
          ledger: kotDispatchLedger,
          caps: profileToEscPosCaps(profile),
          rasterizer: nativeRasterizer(profile),
        });
        const r = await runner.run(jobId);
        if (r.result === "FINISHED") {
          const phase = r.outcome === "PRINTER_ACKNOWLEDGED" || r.outcome === "TRANSPORT_WRITE_COMPLETED" ? "SENT" : r.outcome === "FAILED" ? "FAILED" : "OUTCOME_UNKNOWN";
          this.setPrinter(printer.id, phase, r.outcome === "PRINTER_ACKNOWLEDGED" ? "Printer reported ready after receiving the KOT" : r.errorCode ?? null, r.errorCode ?? null);
          if (r.outcome !== "FAILED") this.probes.set(printer.id, { state: "CONNECTED", detail: null, at: Date.now() });
        } else if (r.result === "RELEASED" && r.reason === "PRINTER_UNAVAILABLE") {
          this.setPrinter(printer.id, "UNAVAILABLE", r.errorCode ?? null, r.errorCode ?? null);
          this.probes.set(printer.id, { state: r.errorCode === "PAPER_OUT" || r.errorCode === "COVER_OPEN" || r.errorCode === "PRINTER_FAULT" ? "ERROR" : "DISCONNECTED", detail: r.errorCode ?? null, at: Date.now() });
          this.lastHeartbeat = 0;
        } else {
          this.setPrinter(printer.id, this.probes.get(printer.id)?.state === "CONNECTED" ? "CONNECTED" : "UNKNOWN", null);
        }
        return r;
      } finally {
        if (!profile.keepConnected) await adapter.disconnect();
      }
    });
  }

  private async runOne(api: KotDeviceApi, jobId: string, printer: KotPrinter, storeId: number): Promise<RunResult> {
    if (isNativeTransport(printer.connectionType)) return this.runNative(api, jobId, printer, storeId);
    if (printer.connectionType === "SYSTEM_DIALOG") {
      return runDocumentJob({ api, printer: systemDialogPrinter, ledger: kotDispatchLedger, paperWidthMm: printer.paperWidthMm }, jobId);
    }
    // SIMULATED: the engine's simulated printer, created for the claimed printer's local key.
    let claimed: { snapshot: unknown; reprint: boolean; tickets: Array<"MANAGER" | "KITCHEN"> } | null = null;
    const recordingApi: KotDeviceApi = {
      claim: async (id) => {
        const c = await api.claim(id);
        if (c) claimed = { snapshot: c.snapshot, reprint: c.reprint, tickets: c.pendingTickets.length ? c.pendingTickets : c.tickets };
        return c;
      },
      report: api.report,
    };
    const runner = new KotJobRunner({
      api: recordingApi,
      printer: lazySimulatedPrinter(printer.paperWidthMm),
      ledger: kotDispatchLedger,
      caps: defaultEscPosCapabilities(printer.paperWidthMm),
    });
    const result = await runner.run(jobId);
    const c = claimed as { snapshot: unknown; reprint: boolean; tickets: Array<"MANAGER" | "KITCHEN"> } | null;
    if (result.result === "FINISHED" && c) {
      try {
        const text = renderTextBundle(parseKotSnapshot(c.snapshot), c.tickets, {
          printedAt: new Date().toISOString(),
          reprint: c.reprint,
          columns: printer.paperWidthMm === 58 ? 32 : 48,
        });
        this.emit({ simulated: [{ jobId, at: new Date().toISOString(), text, outcome: result.outcome }, ...this.snap.simulated].slice(0, 5) });
      } catch {
        /* preview only */
      }
    }
    return result;
  }
}

/**
 * The engine's simulated printer behind the adapter interface, created on connect() for the
 * claimed printer's local key. No status replies: a simulated print is never reported as
 * acknowledged by a printer.
 */
function lazySimulatedPrinter(width: 58 | 80): PrinterAdapter {
  let inner: SimulatedPrinter | null = null;
  const need = () => {
    if (!inner) throw new PrinterError("DISCONNECTED", "Simulated printer not connected", 0);
    return inner;
  };
  return {
    connectionType: "SIMULATED",
    discover: async () => [],
    connect: async (localKey) => {
      inner = new SimulatedPrinter({ localKey, paperWidthMm: width, statusQueries: false });
      await inner.connect(localKey);
    },
    disconnect: async () => {
      await inner?.disconnect();
    },
    capabilities: () => need().capabilities(),
    status: () => need().status(),
    write: (bytes) => need().write(bytes),
  };
}

function describe(r: RunResult): string {
  switch (r.result) {
    case "FINISHED":
      return r.outcome === "TRANSPORT_WRITE_COMPLETED" ? "sent, not confirmed" : r.outcome.toLowerCase().replace(/_/g, " ");
    case "RELEASED":
      return `not printed (${r.reason.toLowerCase().replace(/_/g, " ")})`;
    case "LOST_CLAIM":
      return "another device or the server took over";
    case "NOT_CLAIMED":
      return "already taken";
    case "SKIPPED_ALREADY_DISPATCHED_HERE":
      return "settled an interrupted print";
  }
}

export const kotPrintAgent = new KotPrintAgent();
