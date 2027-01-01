/**
 * Device-side print job runner.
 *
 *   claim (server: CLAIMED, claim generation g)
 *   → validate snapshot, render both tickets, connect, check printer status   [nothing sent yet]
 *   → record "dispatching g" in the device ledger, then ask the server for DISPATCHING
 *   → write MANAGER, report it; write KITCHEN, report it                      [bytes on the wire]
 *   → report the outcome the evidence supports.
 *
 * Rules:
 *   - No byte is written before the server confirmed DISPATCHING for this claim generation; if the
 *     claim was lost (another device, expired lease) the server refuses and nothing prints.
 *   - Before dispatch every failure is safe: the job goes back to the queue (printer unavailable)
 *     or to FAILED (bad snapshot) — retrying cannot duplicate paper.
 *   - After dispatch the runner never retries on its own. It reports PARTIALLY_PRINTED (some
 *     tickets done), OUTCOME_UNKNOWN (bytes may have reached the printer) or FAILED (provably
 *     nothing sent). A person decides about any reprint.
 *   - The device ledger survives app restarts: an interrupted dispatch is reported as
 *     OUTCOME_UNKNOWN (or PARTIALLY_PRINTED) before this device claims anything for that job again.
 *     A dispatched job only becomes claimable again through a person's retry on the server.
 */
import { PrinterError, type PrinterAdapter } from "./adapter";
import { renderEscPosBundle, type TicketCopies, type TicketPayload } from "./bundle";
import type { EscPosCapabilities, TextRasterizer } from "./escpos";
import { KOT_TICKET_ORDER, parseKotSnapshot, type KotTicketKind } from "./snapshot";

export type ClaimedJob = {
  jobId: string;
  claimGeneration: number;
  tickets: KotTicketKind[];
  /** Tickets still to print (a manual retry after a partial print may hold only KITCHEN). */
  pendingTickets: KotTicketKind[];
  snapshot: unknown;
  reprint: boolean;
  printerLocalKey: string;
  /** Copies per ticket; a server without this setting sends nothing and one copy prints. */
  copies?: TicketCopies | null;
};

export type DispatchOutcome =
  | "TRANSPORT_WRITE_COMPLETED"
  | "PRINTER_ACKNOWLEDGED"
  | "PARTIALLY_PRINTED"
  | "FAILED"
  | "OUTCOME_UNKNOWN";

export type DeviceReport =
  | { type: "DISPATCHING" }
  | { type: "TICKET_WRITTEN"; ticket: KotTicketKind }
  | {
      type: "FINISHED";
      outcome: DispatchOutcome;
      ticketsDone: KotTicketKind[];
      errorCode?: string;
      errorMessage?: string;
      warnings?: string[];
    }
  | {
      /** Nothing was sent. PRINTER_UNAVAILABLE returns the job to the queue; the others fail it. */
      type: "RELEASE";
      reason: "PRINTER_UNAVAILABLE" | "SNAPSHOT_INVALID" | "RENDER_FAILED";
      errorCode?: string;
      errorMessage?: string;
    };

export type ReportAck = { ok: true; status: string } | { ok: false; reason: "STALE_CLAIM" | "INVALID_TRANSITION" | "NOT_FOUND" | "ERROR" };

export interface KotDeviceApi {
  claim(jobId: string): Promise<ClaimedJob | null>;
  report(jobId: string, claimGeneration: number, report: DeviceReport): Promise<ReportAck>;
}

export type LedgerEntry = {
  claimGeneration: number;
  phase: "DISPATCHING" | "FINISHED";
  ticketsDone: KotTicketKind[];
  at: string;
  /** A final report the server has not acknowledged yet (offline); re-sent by recoverInterrupted(). */
  unsentReport?: DeviceReport;
};

/** Persistent per-device record of dispatches (AsyncStorage / localStorage / file in apps). */
export interface DispatchLedger {
  get(jobId: string): Promise<LedgerEntry | null>;
  set(jobId: string, entry: LedgerEntry): Promise<void>;
  entries(): Promise<Array<[string, LedgerEntry]>>;
  remove(jobId: string): Promise<void>;
}

export class MemoryLedger implements DispatchLedger {
  readonly map = new Map<string, LedgerEntry>();
  async get(jobId: string) {
    return this.map.get(jobId) ?? null;
  }
  async set(jobId: string, entry: LedgerEntry) {
    this.map.set(jobId, JSON.parse(JSON.stringify(entry)) as LedgerEntry);
  }
  async entries() {
    return [...this.map.entries()];
  }
  async remove(jobId: string) {
    this.map.delete(jobId);
  }
}

export type RunResult =
  | { result: "NOT_CLAIMED" }
  | { result: "SKIPPED_ALREADY_DISPATCHED_HERE" }
  | { result: "RELEASED"; reason: string; errorCode?: string }
  | { result: "LOST_CLAIM" }
  | { result: "FINISHED"; outcome: DispatchOutcome; ticketsDone: KotTicketKind[]; errorCode?: string; warnings: string[] };

export type RunnerDeps = {
  api: KotDeviceApi;
  printer: PrinterAdapter;
  ledger: DispatchLedger;
  caps: EscPosCapabilities;
  rasterizer?: TextRasterizer;
  cutBetweenTickets?: boolean;
  now?: () => Date;
  connectTimeoutMs?: number;
  writeTimeoutMs?: number;
};

/**
 * What a write failure means for the job. `currentBytes`: bytes of the failing ticket that were
 * sent (0 none, n some, -1 unknown).
 */
export function classifyDispatchFailure(ticketsDone: readonly KotTicketKind[], currentBytes: number): DispatchOutcome {
  if (ticketsDone.length > 0) return "PARTIALLY_PRINTED";
  return currentBytes === 0 ? "FAILED" : "OUTCOME_UNKNOWN";
}

function orderTickets(t: readonly KotTicketKind[]): KotTicketKind[] {
  const set = new Set(t);
  return KOT_TICKET_ORDER.filter((k) => set.has(k));
}

/** A report that never throws: transport errors come back as { ok: false, reason: "ERROR" }. */
export async function safeReport(api: KotDeviceApi, jobId: string, gen: number, report: DeviceReport): Promise<ReportAck> {
  try {
    return await api.report(jobId, gen, report);
  } catch {
    return { ok: false, reason: "ERROR" };
  }
}

/**
 * Records the final report in the ledger BEFORE sending it, so an app that dies or goes offline
 * re-sends it later (recoverInterruptedDispatches) instead of leaving the job looking unfinished.
 */
export async function finishDispatch(
  api: KotDeviceApi,
  ledger: DispatchLedger,
  jobId: string,
  gen: number,
  f: { outcome: DispatchOutcome; ticketsDone: KotTicketKind[]; warnings?: string[]; errorCode?: string; errorMessage?: string },
  nowIso: () => string,
): Promise<ReportAck> {
  const report: DeviceReport = {
    type: "FINISHED",
    outcome: f.outcome,
    ticketsDone: [...f.ticketsDone],
    errorCode: f.errorCode,
    errorMessage: f.errorMessage ? f.errorMessage.slice(0, 300) : undefined,
    warnings: f.warnings?.length ? f.warnings : undefined,
  };
  const entry: LedgerEntry = { claimGeneration: gen, phase: "FINISHED", ticketsDone: [...f.ticketsDone], at: nowIso(), unsentReport: report };
  await ledger.set(jobId, entry);
  const ack = await safeReport(api, jobId, gen, report);
  if (ack.ok || ack.reason !== "ERROR") await ledger.set(jobId, { ...entry, unsentReport: undefined });
  return ack;
}

/**
 * Call on app start and when the connection returns: any dispatch this device began but never
 * finished is reported as OUTCOME_UNKNOWN / PARTIALLY_PRINTED (paper may or may not have come
 * out), and final reports that could not be sent are re-sent. The server refuses if the claim
 * moved on.
 */
export async function recoverInterruptedDispatches(
  api: KotDeviceApi,
  ledger: DispatchLedger,
  nowIso: () => string = () => new Date().toISOString(),
): Promise<Array<{ jobId: string; ack: ReportAck }>> {
  const out: Array<{ jobId: string; ack: ReportAck }> = [];
  for (const [jobId, e] of await ledger.entries()) {
    if (e.phase === "FINISHED" && e.unsentReport) {
      const ack = await safeReport(api, jobId, e.claimGeneration, e.unsentReport);
      if (ack.ok || ack.reason !== "ERROR") await ledger.set(jobId, { ...e, unsentReport: undefined });
      out.push({ jobId, ack });
      continue;
    }
    if (e.phase !== "DISPATCHING") continue;
    const ack = await safeReport(api, jobId, e.claimGeneration, {
      type: "FINISHED",
      outcome: e.ticketsDone.length > 0 ? "PARTIALLY_PRINTED" : "OUTCOME_UNKNOWN",
      ticketsDone: e.ticketsDone,
      errorCode: "APP_RESTARTED_DURING_PRINT",
      errorMessage: "The app stopped while sending this job to the printer.",
    });
    await ledger.set(jobId, { ...e, phase: "FINISHED", at: nowIso() });
    out.push({ jobId, ack });
  }
  return out;
}

/** Ledger housekeeping: drops settled entries (no unsent report) older than maxAgeMs. */
export async function pruneLedger(ledger: DispatchLedger, maxAgeMs: number, now: Date = new Date()): Promise<number> {
  let n = 0;
  for (const [jobId, e] of await ledger.entries()) {
    if (e.phase === "FINISHED" && !e.unsentReport && now.getTime() - Date.parse(e.at) > maxAgeMs) {
      await ledger.remove(jobId);
      n += 1;
    }
  }
  return n;
}

export class KotJobRunner {
  constructor(private readonly deps: RunnerDeps) {}

  /**
   * Call on app start and when the connection returns: any dispatch this device began but never
   * finished is reported as OUTCOME_UNKNOWN / PARTIALLY_PRINTED (paper may or may not have come
   * out), and final reports that could not be sent are re-sent. The server refuses if the claim
   * moved on.
   */
  async recoverInterrupted(): Promise<Array<{ jobId: string; ack: ReportAck }>> {
    return recoverInterruptedDispatches(this.deps.api, this.deps.ledger, () => this.nowIso());
  }

  async run(jobId: string): Promise<RunResult> {
    const { api, printer, ledger } = this.deps;
    const previous = await ledger.get(jobId);
    if (previous?.phase === "DISPATCHING" || previous?.unsentReport) {
      // This device was interrupted while printing this job: settle that first, print nothing now.
      await this.recoverInterrupted();
      return { result: "SKIPPED_ALREADY_DISPATCHED_HERE" };
    }

    const job = await api.claim(jobId);
    if (!job) return { result: "NOT_CLAIMED" };
    const gen = job.claimGeneration;
    const pending = orderTickets(job.pendingTickets.length ? job.pendingTickets : job.tickets);

    // ── Before dispatch: every failure here is safe (nothing sent). ──
    let payloads: TicketPayload[];
    try {
      const snapshot = parseKotSnapshot(job.snapshot);
      payloads = renderEscPosBundle(snapshot, pending, {
        printedAt: this.nowIso(),
        reprint: job.reprint,
        caps: this.deps.caps,
        rasterizer: this.deps.rasterizer,
        cutBetweenTickets: this.deps.cutBetweenTickets,
        copies: job.copies,
      });
    } catch (e) {
      const reason = (e as Error).name === "KotSnapshotError" ? "SNAPSHOT_INVALID" : "RENDER_FAILED";
      await this.safeReport(jobId, gen, { type: "RELEASE", reason, errorMessage: String((e as Error).message).slice(0, 300) });
      return { result: "RELEASED", reason };
    }
    if (payloads.length === 0) {
      await this.safeReport(jobId, gen, { type: "RELEASE", reason: "RENDER_FAILED", errorMessage: "No tickets to print" });
      return { result: "RELEASED", reason: "RENDER_FAILED" };
    }

    try {
      await printer.connect(job.printerLocalKey, { timeoutMs: this.deps.connectTimeoutMs ?? 10_000 });
      const st = await printer.status();
      if (st.paperOut) throw new PrinterError("PAPER_OUT", "Printer is out of paper", 0);
      if (st.coverOpen) throw new PrinterError("COVER_OPEN", "Printer cover is open", 0);
      if (st.state === "DISCONNECTED") throw new PrinterError("DISCONNECTED", "Printer disconnected", 0);
      // Any other error state (jam, cutter error…): do not send bytes to a faulted printer.
      if (st.state === "ERROR") throw new PrinterError("PRINTER_FAULT", `Printer reports an error${st.detail ? `: ${st.detail}` : ""}`, 0);
    } catch (e) {
      const code = e instanceof PrinterError ? e.code : "CONNECT_FAILED";
      await this.safeReport(jobId, gen, {
        type: "RELEASE",
        reason: "PRINTER_UNAVAILABLE",
        errorCode: code,
        errorMessage: String((e as Error).message).slice(0, 300),
      });
      return { result: "RELEASED", reason: "PRINTER_UNAVAILABLE", errorCode: code };
    }

    // ── Dispatch gate: ledger first (crash safety), then the server must confirm this claim. ──
    const ticketsDone: KotTicketKind[] = [];
    await ledger.set(jobId, { claimGeneration: gen, phase: "DISPATCHING", ticketsDone, at: this.nowIso() });
    const gate = await this.safeReport(jobId, gen, { type: "DISPATCHING" });
    if (!gate.ok) {
      // Nothing written: the claim is not ours any more (or the server is unreachable).
      await ledger.remove(jobId);
      return { result: "LOST_CLAIM" };
    }

    const warnings = [...new Set(payloads.flatMap((p) => p.warnings))];
    for (const p of payloads) {
      try {
        await printer.write(p.bytes, { timeoutMs: this.deps.writeTimeoutMs ?? 20_000 });
      } catch (e) {
        const bytes = e instanceof PrinterError ? e.bytesWritten : -1;
        const code = e instanceof PrinterError ? e.code : "WRITE_FAILED";
        const outcome = classifyDispatchFailure(ticketsDone, bytes);
        await this.finish(jobId, gen, outcome, ticketsDone, warnings, code, (e as Error).message);
        return { result: "FINISHED", outcome, ticketsDone: [...ticketsDone], errorCode: code, warnings };
      }
      ticketsDone.push(p.ticket);
      await ledger.set(jobId, { claimGeneration: gen, phase: "DISPATCHING", ticketsDone, at: this.nowIso() });
      const ack = await this.safeReport(jobId, gen, { type: "TICKET_WRITTEN", ticket: p.ticket });
      if (!ack.ok && ack.reason === "STALE_CLAIM") {
        // The server already settled this job (e.g. lease expired → OUTCOME_UNKNOWN). Stop here.
        await ledger.set(jobId, { claimGeneration: gen, phase: "FINISHED", ticketsDone, at: this.nowIso() });
        return { result: "LOST_CLAIM" };
      }
    }

    let outcome: DispatchOutcome = "TRANSPORT_WRITE_COMPLETED";
    let errorCode: string | undefined;
    if (printer.confirmAfterWrite) {
      try {
        const confirmed = await printer.confirmAfterWrite();
        if (confirmed === true) outcome = "PRINTER_ACKNOWLEDGED";
        else if (confirmed === false) {
          // The printer reported a problem after receiving the data: paper may be incomplete.
          outcome = "OUTCOME_UNKNOWN";
          errorCode = "PRINTER_REPORTED_ERROR_AFTER_WRITE";
        }
      } catch {
        /* no status reply: keep TRANSPORT_WRITE_COMPLETED */
      }
    }
    await this.finish(jobId, gen, outcome, ticketsDone, warnings, errorCode);
    return { result: "FINISHED", outcome, ticketsDone: [...ticketsDone], errorCode, warnings };
  }

  private async finish(
    jobId: string,
    gen: number,
    outcome: DispatchOutcome,
    ticketsDone: KotTicketKind[],
    warnings: string[],
    errorCode?: string,
    errorMessage?: string,
  ) {
    await finishDispatch(this.deps.api, this.deps.ledger, jobId, gen, { outcome, ticketsDone, warnings, errorCode, errorMessage }, () => this.nowIso());
  }

  private safeReport(jobId: string, gen: number, report: DeviceReport): Promise<ReportAck> {
    return safeReport(this.deps.api, jobId, gen, report);
  }

  private nowIso(): string {
    return (this.deps.now ? this.deps.now() : new Date()).toISOString();
  }
}
