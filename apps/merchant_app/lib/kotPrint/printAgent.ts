/**
 * KOT print agent: runs on a merchant device that HOSTS a printer (registered in Printing & KOT
 * settings). While the app is in the foreground it:
 *   - settles any print this device started but did not finish (crash / kill / offline) first;
 *   - sends a heartbeat (keeps the device routable; reports its printers' status);
 *   - polls for jobs routed to it and prints them one at a time through the KOT engine
 *     (claim → dispatch gate → write → report), never two at once.
 *
 * Transports in THIS build (no native printer modules):
 *   - SIMULATED: the engine's simulated printer. Nothing is physically printed; the job is
 *     reported "sent, not confirmed" and the rendered text is kept for the on-screen preview.
 *   - SYSTEM_DIALOG: the OS print dialog (needs a tap; see systemDialogPrinter.ts).
 * Bluetooth / BLE / USB / network ESC/POS need native modules and a new app build (pending).
 * Jobs for a transport this build cannot drive are left untouched (never claimed).
 *
 * A device that never opened the printing settings is not registered and the agent stays idle.
 */
import { AppState, type AppStateStatus } from "react-native";
import {
  KotJobRunner,
  SimulatedPrinter,
  defaultEscPosCapabilities,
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

export const AGENT_TRANSPORTS: readonly KotConnectionType[] = ["SIMULATED", "SYSTEM_DIALOG"];

const POLL_MS = 5_000;
const HEARTBEAT_MS = 30_000;
/** How often settings are re-read: printer hosts often; other devices and a disabled engine rarely. */
const OVERVIEW_HOST_MS = 60_000;
const OVERVIEW_OTHER_MS = 5 * 60_000;
const OVERVIEW_DISABLED_MS = 10 * 60_000;
const LEDGER_MAX_AGE_MS = 3 * 86_400_000;

export type SimulatedOutput = { jobId: string; at: string; text: string; outcome: string };

export type AgentSnapshot = {
  state: "idle" | "disabled" | "not_host" | "running";
  hostedPrinters: number;
  lastRunAt: string | null;
  lastResult: string | null;
  lastError: string | null;
  simulated: SimulatedOutput[];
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
  private snap: AgentSnapshot = { state: "idle", hostedPrinters: 0, lastRunAt: null, lastResult: null, lastError: null, simulated: [] };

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
    if (storeId && token) this.start();
    else this.stop();
  }

  /** Re-read settings now (after the user changed printers in the settings screen). */
  refresh() {
    this.lastOverview = 0;
    this.lastHeartbeat = 0;
    void this.tick();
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

      // 2. Heartbeat: software transports are always reachable while the app runs.
      if (now - this.lastHeartbeat > HEARTBEAT_MS) {
        await kotPrintApi.heartbeat(
          storeId,
          token,
          this.hosted.filter((p) => AGENT_TRANSPORTS.includes(p.connectionType)).map((p) => ({ printerId: p.id, status: "CONNECTED" as const })),
        );
        this.lastHeartbeat = now;
      }

      // 3. Jobs routed here, one at a time.
      const { jobs } = await kotPrintApi.deviceJobs(storeId, token);
      for (const j of jobs) {
        if (this.appState !== "active") break;
        const printer = this.hosted.find((p) => p.id === j.printerId);
        if (!printer || !AGENT_TRANSPORTS.includes(printer.connectionType)) continue;
        const result = await this.runOne(api, j.jobId, printer);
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

  private async runOne(api: KotDeviceApi, jobId: string, printer: KotPrinter): Promise<RunResult> {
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
