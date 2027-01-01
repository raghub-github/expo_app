/**
 * Runs one print job through a DOCUMENT printer: the operating system's print service (Android
 * print framework / iOS AirPrint via expo-print) or a browser's print dialog. Both tickets go in
 * one document, MANAGER first, with a page break before KITCHEN.
 *
 * Truthfulness: the OS accepting a document is not proof that paper came out, so a document that
 * was handed over is reported TRANSPORT_WRITE_COMPLETED ("sent, not confirmed"); a person confirms
 * the paper. When the adapter is certain nothing was sent (e.g. rendering failed) it is FAILED and
 * safe to retry. Any other error from the print service is OUTCOME_UNKNOWN: paper may or may not
 * have come out.
 *
 * Same discipline as KotJobRunner: ledger entry before the dispatch gate, final report kept in
 * the ledger until the server acknowledges it.
 */
import { buildTicketDocuments, copiesOf } from "./bundle";
import { renderTicketsHtml } from "./html";
import {
  finishDispatch,
  recoverInterruptedDispatches,
  safeReport,
  type DispatchLedger,
  type KotDeviceApi,
  type RunResult,
} from "./runner";
import { KOT_TICKET_ORDER, parseKotSnapshot, type KotTicketKind } from "./snapshot";

/** sent: the print service accepted the document (not proof of paper). Not sent: nothing left this device. */
export type DocumentPrintResult = { sent: true } | { sent: false; reason: string };

export interface DocumentPrinter {
  /**
   * Hands the document to the print service. Resolve { sent: true } when the service accepted it,
   * { sent: false } only when it is certain nothing was sent (rendering failed, a person cancelled
   * before hand-over). Throw when the outcome is not known.
   */
  printDocument(doc: { html: string; paperWidthMm: 58 | 80; jobId: string; title: string }): Promise<DocumentPrintResult>;
}

export type DocumentRunnerDeps = {
  api: KotDeviceApi;
  printer: DocumentPrinter;
  ledger: DispatchLedger;
  paperWidthMm: 58 | 80;
  now?: () => Date;
};

export async function runDocumentJob(deps: DocumentRunnerDeps, jobId: string): Promise<RunResult> {
  const nowIso = () => (deps.now ? deps.now() : new Date()).toISOString();
  const previous = await deps.ledger.get(jobId);
  if (previous?.phase === "DISPATCHING" || previous?.unsentReport) {
    await recoverInterruptedDispatches(deps.api, deps.ledger, nowIso);
    return { result: "SKIPPED_ALREADY_DISPATCHED_HERE" };
  }

  const job = await deps.api.claim(jobId);
  if (!job) return { result: "NOT_CLAIMED" };
  const gen = job.claimGeneration;
  const want = new Set<KotTicketKind>(job.pendingTickets.length ? job.pendingTickets : job.tickets);
  const tickets = KOT_TICKET_ORDER.filter((k) => want.has(k));

  let html: string;
  let title: string;
  try {
    const snapshot = parseKotSnapshot(job.snapshot);
    const docs = buildTicketDocuments(snapshot, tickets, { printedAt: nowIso(), reprint: job.reprint });
    if (docs.length === 0) throw new Error("No tickets to print");
    title = `KOT ${snapshot.order.kotNumber ?? snapshot.order.publicOrderId}`;
    html = renderTicketsHtml(docs.flatMap((d) => Array.from({ length: copiesOf(job.copies, d.kind) }, () => d)), deps.paperWidthMm, title);
  } catch (e) {
    const reason = (e as Error).name === "KotSnapshotError" ? "SNAPSHOT_INVALID" : "RENDER_FAILED";
    await safeReport(deps.api, jobId, gen, { type: "RELEASE", reason, errorMessage: String((e as Error).message).slice(0, 300) });
    return { result: "RELEASED", reason };
  }

  await deps.ledger.set(jobId, { claimGeneration: gen, phase: "DISPATCHING", ticketsDone: [], at: nowIso() });
  const gate = await safeReport(deps.api, jobId, gen, { type: "DISPATCHING" });
  if (!gate.ok) {
    await deps.ledger.remove(jobId);
    return { result: "LOST_CLAIM" };
  }

  let outcome: "TRANSPORT_WRITE_COMPLETED" | "FAILED" | "OUTCOME_UNKNOWN";
  let ticketsDone: KotTicketKind[] = [];
  let errorCode: string | undefined;
  let errorMessage: string | undefined;
  try {
    const r = await deps.printer.printDocument({ html, paperWidthMm: deps.paperWidthMm, jobId, title });
    if (r.sent) {
      outcome = "TRANSPORT_WRITE_COMPLETED";
      ticketsDone = tickets;
    } else {
      outcome = "FAILED";
      errorCode = r.reason.slice(0, 64) || "NOT_SENT";
    }
  } catch (e) {
    outcome = "OUTCOME_UNKNOWN";
    errorCode = "SYSTEM_PRINT_ERROR";
    errorMessage = String((e as Error)?.message ?? e);
  }
  await finishDispatch(deps.api, deps.ledger, jobId, gen, { outcome, ticketsDone, errorCode, errorMessage }, nowIso);
  return { result: "FINISHED", outcome, ticketsDone: [...ticketsDone], errorCode, warnings: [] };
}
