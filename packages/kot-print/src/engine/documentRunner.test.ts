/**
 * Document runner (system print dialog / browser print) against an in-memory server with the
 * backend's rules, and the shared ledger helpers. No printer, no OS dialog: a fake DocumentPrinter.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runDocumentJob, type DocumentPrinter } from "./documentRunner";
import { MemoryLedger, pruneLedger, type ClaimedJob, type DeviceReport, type KotDeviceApi, type ReportAck } from "./runner";
import type { KotTicketKind } from "./snapshot";

const here = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = JSON.parse(readFileSync(join(here, "fixtures", "snapshot-v1.sample.json"), "utf8"));

type J = { status: string; gen: number; tickets: KotTicketKind[]; pending: KotTicketKind[]; done: KotTicketKind[]; snapshot: unknown; reprint: boolean };

function server() {
  const jobs = new Map<string, J>();
  const reports: DeviceReport[] = [];
  let failNext: DeviceReport["type"] | null = null;
  const api: KotDeviceApi = {
    async claim(id) {
      const j = jobs.get(id);
      if (!j || j.status !== "CREATED") return null;
      j.gen += 1;
      j.status = "CLAIMED";
      const c: ClaimedJob = { jobId: id, claimGeneration: j.gen, tickets: [...j.tickets], pendingTickets: [...j.pending], snapshot: j.snapshot, reprint: j.reprint, printerLocalKey: "system-dialog" };
      return c;
    },
    async report(id, gen, r): Promise<ReportAck> {
      if (failNext === r.type) {
        failNext = null;
        throw new Error("network down");
      }
      reports.push(r);
      const j = jobs.get(id)!;
      if (gen !== j.gen) return { ok: false, reason: "STALE_CLAIM" };
      if (r.type === "DISPATCHING") {
        if (j.status !== "CLAIMED") return { ok: false, reason: "STALE_CLAIM" };
        j.status = "DISPATCHING";
      } else if (r.type === "RELEASE") {
        j.status = r.reason === "PRINTER_UNAVAILABLE" ? "WAITING_FOR_PRINTER" : "FAILED";
      } else if (r.type === "FINISHED") {
        for (const t of r.ticketsDone) if (!j.done.includes(t)) j.done.push(t);
        const all = j.tickets.every((t) => j.done.includes(t));
        if (r.outcome === "TRANSPORT_WRITE_COMPLETED" && !all) return { ok: false, reason: "INVALID_TRANSITION" };
        if (j.status !== "DISPATCHING") return { ok: false, reason: "INVALID_TRANSITION" };
        j.status = r.outcome;
      }
      return { ok: true, status: j.status };
    },
  };
  return {
    api,
    reports,
    jobs,
    add(id: string, over: Partial<J> = {}) {
      jobs.set(id, { status: "CREATED", gen: 0, tickets: ["MANAGER", "KITCHEN"], pending: ["MANAGER", "KITCHEN"], done: [], snapshot: structuredClone(SNAPSHOT), reprint: false, ...over });
    },
    failNextReportOf(t: DeviceReport["type"]) {
      failNext = t;
    },
  };
}

function printer(result: "SENT" | "CANCELLED" | Error) {
  const out = result === "SENT" ? { sent: true as const } : result === "CANCELLED" ? { sent: false as const, reason: "PRINT_DIALOG_CANCELLED" } : null;
  const docs: Array<{ html: string; title: string; paperWidthMm: number }> = [];
  const p: DocumentPrinter = {
    async printDocument(d) {
      docs.push(d);
      if (result instanceof Error) throw result;
      return out!;
    },
  };
  return { p, docs };
}

test("handed to the print service: both tickets in one document, reported as sent-not-confirmed", async () => {
  const s = server();
  s.add("1");
  const pr = printer("SENT");
  const ledger = new MemoryLedger();
  const r = await runDocumentJob({ api: s.api, printer: pr.p, ledger, paperWidthMm: 80 }, "1");
  assert.deepEqual(r, { result: "FINISHED", outcome: "TRANSPORT_WRITE_COMPLETED", ticketsDone: ["MANAGER", "KITCHEN"], errorCode: undefined, warnings: [] });
  assert.equal(s.jobs.get("1")!.status, "TRANSPORT_WRITE_COMPLETED", "never claimed as physically printed");
  assert.equal(pr.docs.length, 1);
  const html = pr.docs[0]!.html;
  assert.ok(html.indexOf("MANAGER COPY") >= 0 && html.indexOf("KITCHEN COPY") > html.indexOf("MANAGER COPY"), "manager first, then kitchen");
  assert.equal((await ledger.get("1"))?.unsentReport, undefined);
});

test("nothing was sent (e.g. cancelled before hand-over): FAILED, safe to retry", async () => {
  const s = server();
  s.add("2");
  const r = await runDocumentJob({ api: s.api, printer: printer("CANCELLED").p, ledger: new MemoryLedger(), paperWidthMm: 58 }, "2");
  assert.equal(r.result === "FINISHED" && r.outcome, "FAILED");
  assert.equal(s.jobs.get("2")!.status, "FAILED");
  assert.equal(r.result === "FINISHED" && r.errorCode, "PRINT_DIALOG_CANCELLED");
});

test("a print-service error after hand-over is OUTCOME_UNKNOWN, not FAILED", async () => {
  const s = server();
  s.add("3");
  const r = await runDocumentJob({ api: s.api, printer: printer(new Error("spooler error")).p, ledger: new MemoryLedger(), paperWidthMm: 80 }, "3");
  assert.equal(r.result === "FINISHED" && r.outcome, "OUTCOME_UNKNOWN");
  assert.equal(s.jobs.get("3")!.status, "OUTCOME_UNKNOWN");
});

test("lost claim at the dispatch gate: nothing is printed", async () => {
  const s = server();
  s.add("4");
  s.failNextReportOf("DISPATCHING");
  const pr = printer("SENT");
  const ledger = new MemoryLedger();
  const r = await runDocumentJob({ api: s.api, printer: pr.p, ledger, paperWidthMm: 80 }, "4");
  assert.deepEqual(r, { result: "LOST_CLAIM" });
  assert.equal(pr.docs.length, 0);
  assert.equal(await ledger.get("4"), null);
});

test("offline at the final report: kept in the ledger and re-sent before anything else runs", async () => {
  const s = server();
  s.add("5");
  s.failNextReportOf("FINISHED");
  const ledger = new MemoryLedger();
  const pr = printer("SENT");
  await runDocumentJob({ api: s.api, printer: pr.p, ledger, paperWidthMm: 80 }, "5");
  assert.ok((await ledger.get("5"))?.unsentReport, "final report kept");
  assert.equal(s.jobs.get("5")!.status, "DISPATCHING");
  const again = await runDocumentJob({ api: s.api, printer: pr.p, ledger, paperWidthMm: 80 }, "5");
  assert.deepEqual(again, { result: "SKIPPED_ALREADY_DISPATCHED_HERE" });
  assert.equal(pr.docs.length, 1, "not printed twice");
  assert.equal(s.jobs.get("5")!.status, "TRANSPORT_WRITE_COMPLETED");
});

test("invalid snapshot is released before anything is sent; only pending tickets are printed on retry", async () => {
  const s = server();
  s.add("6", { snapshot: { v: 99 } });
  const pr = printer("SENT");
  assert.deepEqual(await runDocumentJob({ api: s.api, printer: pr.p, ledger: new MemoryLedger(), paperWidthMm: 80 }, "6"), { result: "RELEASED", reason: "SNAPSHOT_INVALID" });
  assert.equal(pr.docs.length, 0);

  s.add("7", { pending: ["KITCHEN"], done: ["MANAGER"], reprint: true });
  await runDocumentJob({ api: s.api, printer: pr.p, ledger: new MemoryLedger(), paperWidthMm: 80 }, "7");
  const html = pr.docs[0]!.html;
  assert.ok(!html.includes("MANAGER COPY") && html.includes("KITCHEN COPY"));
  assert.ok(html.includes("REPRINT"));
});

test("pruneLedger drops only settled, old entries", async () => {
  const l = new MemoryLedger();
  const now = new Date("2026-12-30T12:00:00.000Z");
  await l.set("old", { claimGeneration: 1, phase: "FINISHED", ticketsDone: [], at: "2026-12-20T00:00:00.000Z" });
  await l.set("unsent", { claimGeneration: 1, phase: "FINISHED", ticketsDone: [], at: "2026-12-20T00:00:00.000Z", unsentReport: { type: "DISPATCHING" } });
  await l.set("dispatching", { claimGeneration: 1, phase: "DISPATCHING", ticketsDone: [], at: "2026-12-20T00:00:00.000Z" });
  await l.set("fresh", { claimGeneration: 1, phase: "FINISHED", ticketsDone: [], at: "2026-12-30T11:00:00.000Z" });
  assert.equal(await pruneLedger(l, 2 * 86_400_000, now), 1);
  assert.deepEqual((await l.entries()).map(([k]) => k).sort(), ["dispatching", "fresh", "unsent"]);
});
