/**
 * Job runner against the simulated printer and an in-memory job server that enforces the same
 * rules as the database (claim generation fencing, DISPATCHING gate, outcome consistency).
 * Proves the job logic for every failure mode the simulated printer can produce. It does not
 * prove that any real printer behaves like the simulation.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KotJobRunner,
  MemoryLedger,
  SimulatedPrinter,
  classifyDispatchFailure,
  defaultEscPosCapabilities,
  type ClaimedJob,
  type DeviceReport,
  type KotDeviceApi,
  type KotTicketKind,
  type ReportAck,
  type SimulatedFault,
} from "../index";

const here = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = JSON.parse(readFileSync(join(here, "fixtures", "snapshot-v1.sample.json"), "utf8"));
const KEY = "sim-printer-0001";

type ServerJob = {
  id: string;
  status: string;
  gen: number;
  claimedBy: string | null;
  tickets: KotTicketKind[];
  pending: KotTicketKind[];
  done: KotTicketKind[];
  snapshot: unknown;
  reprint: boolean;
  history: string[];
};

/** In-memory stand-in for the backend job endpoints, with the database's rules. */
class FakeServer {
  jobs = new Map<string, ServerJob>();
  failNextReportOf: DeviceReport["type"] | null = null;

  add(id: string, over: Partial<ServerJob> = {}): ServerJob {
    const j: ServerJob = {
      id,
      status: "CREATED",
      gen: 0,
      claimedBy: null,
      tickets: ["MANAGER", "KITCHEN"],
      pending: ["MANAGER", "KITCHEN"],
      done: [],
      snapshot: structuredClone(SNAPSHOT),
      reprint: false,
      history: ["CREATED"],
      ...over,
    };
    this.jobs.set(id, j);
    return j;
  }

  private set(j: ServerJob, status: string) {
    j.status = status;
    j.history.push(status);
  }

  /** Lease expiry, as the backend sweep does it. */
  expireLease(id: string) {
    const j = this.jobs.get(id)!;
    if (j.status === "CLAIMED") {
      this.set(j, "CREATED");
      j.claimedBy = null;
    } else if (j.status === "DISPATCHING") this.set(j, "OUTCOME_UNKNOWN");
  }

  api(device: string): KotDeviceApi {
    return {
      claim: async (jobId) => {
        const j = this.jobs.get(jobId);
        if (!j || !["CREATED", "WAITING_FOR_DEVICE", "WAITING_FOR_PRINTER"].includes(j.status) || !j.snapshot) return null;
        j.gen += 1;
        j.claimedBy = device;
        this.set(j, "CLAIMED");
        const c: ClaimedJob = {
          jobId,
          claimGeneration: j.gen,
          tickets: [...j.tickets],
          pendingTickets: [...j.pending],
          snapshot: j.snapshot,
          reprint: j.reprint,
          printerLocalKey: KEY,
        };
        return c;
      },
      report: async (jobId, gen, r): Promise<ReportAck> => {
        if (this.failNextReportOf === r.type) {
          this.failNextReportOf = null;
          throw new Error("network down");
        }
        const j = this.jobs.get(jobId);
        if (!j) return { ok: false, reason: "NOT_FOUND" };
        if (gen !== j.gen || j.claimedBy !== device) return { ok: false, reason: "STALE_CLAIM" };
        switch (r.type) {
          case "DISPATCHING":
            if (j.status !== "CLAIMED") return { ok: false, reason: "STALE_CLAIM" };
            this.set(j, "DISPATCHING");
            return { ok: true, status: j.status };
          case "TICKET_WRITTEN":
            if (j.status !== "DISPATCHING") return { ok: false, reason: "STALE_CLAIM" };
            if (!j.done.includes(r.ticket)) j.done.push(r.ticket);
            j.pending = j.pending.filter((t) => t !== r.ticket);
            return { ok: true, status: j.status };
          case "RELEASE":
            if (j.status !== "CLAIMED") return { ok: false, reason: "INVALID_TRANSITION" };
            j.claimedBy = null;
            this.set(j, r.reason === "PRINTER_UNAVAILABLE" ? "WAITING_FOR_PRINTER" : "FAILED");
            return { ok: true, status: j.status };
          case "FINISHED": {
            for (const t of r.ticketsDone) if (!j.done.includes(t)) j.done.push(t);
            j.pending = j.tickets.filter((t) => !j.done.includes(t));
            const all = j.pending.length === 0;
            if (j.status === "OUTCOME_UNKNOWN") {
              // A late report from the same claim settles an unknown outcome only with full evidence.
              if ((r.outcome === "TRANSPORT_WRITE_COMPLETED" || r.outcome === "PRINTER_ACKNOWLEDGED") && all) {
                this.set(j, "COMPLETED");
                return { ok: true, status: j.status };
              }
              return { ok: true, status: j.status };
            }
            if (j.status !== "DISPATCHING") return { ok: false, reason: "INVALID_TRANSITION" };
            if (r.outcome === "FAILED" && j.done.length) return { ok: false, reason: "INVALID_TRANSITION" };
            if ((r.outcome === "TRANSPORT_WRITE_COMPLETED" || r.outcome === "PRINTER_ACKNOWLEDGED") && !all) {
              return { ok: false, reason: "INVALID_TRANSITION" };
            }
            this.set(j, r.outcome);
            return { ok: true, status: j.status };
          }
        }
      },
    };
  }
}

function setup(fault: SimulatedFault = "none", faultOnWrite = 1, opts: { statusQueries?: boolean } = {}) {
  const server = new FakeServer();
  const job = server.add("job-1");
  const printer = new SimulatedPrinter({ localKey: KEY, fault, faultOnWrite, statusQueries: opts.statusQueries });
  const ledger = new MemoryLedger();
  const runner = new KotJobRunner({
    api: server.api("device-A"),
    printer,
    ledger,
    caps: defaultEscPosCapabilities(80),
    now: () => new Date("2026-12-29T14:05:12.000Z"),
  });
  return { server, job, printer, ledger, runner };
}

const text = (p: SimulatedPrinter) => Buffer.from(p.allBytes()).toString("latin1");

test("happy path: both tickets in order; printer status confirms → PRINTER_ACKNOWLEDGED", async () => {
  const { runner, job, printer } = setup();
  const r = await runner.run("job-1");
  assert.deepEqual(r, { result: "FINISHED", outcome: "PRINTER_ACKNOWLEDGED", ticketsDone: ["MANAGER", "KITCHEN"], errorCode: undefined, warnings: ["UNENCODABLE_TEXT"] });
  assert.deepEqual(job.history, ["CREATED", "CLAIMED", "DISPATCHING", "PRINTER_ACKNOWLEDGED"]);
  assert.equal(printer.received.length, 2, "two writes: one per ticket");
  const t = text(printer);
  assert.ok(t.indexOf("MANAGER COPY") >= 0 && t.indexOf("MANAGER COPY") < t.indexOf("KITCHEN COPY"));
});

test("printer without status replies → TRANSPORT_WRITE_COMPLETED (never claims paper came out)", async () => {
  const { runner, job } = setup("no_status");
  const r = await runner.run("job-1");
  assert.equal(r.result === "FINISHED" && r.outcome, "TRANSPORT_WRITE_COMPLETED");
  assert.equal(job.status, "TRANSPORT_WRITE_COMPLETED");
});

for (const fault of ["paper_out", "cover_open", "paper_jam", "offline", "out_of_range", "connect_timeout", "permission_denied", "bluetooth_off", "busy", "not_found"] as const) {
  test(`before dispatch (${fault}): nothing sent, job back to WAITING_FOR_PRINTER`, async () => {
    const { runner, job, printer } = setup(fault);
    const r = await runner.run("job-1");
    assert.equal(r.result, "RELEASED");
    assert.equal(job.status, "WAITING_FOR_PRINTER");
    assert.equal(printer.allBytes().length, 0);
    assert.ok(!job.history.includes("DISPATCHING"));
  });
}

test("write rejected before any byte of the first ticket → FAILED (safe to retry)", async () => {
  const { runner, job, printer } = setup("write_fails_before_send", 1);
  const r = await runner.run("job-1");
  assert.equal(r.result === "FINISHED" && r.outcome, "FAILED");
  assert.equal(job.status, "FAILED");
  assert.equal(printer.allBytes().length, 0);
});

test("link lost in the middle of the first ticket → OUTCOME_UNKNOWN, no automatic retry", async () => {
  const { runner, job, printer } = setup("disconnect_mid_write", 1);
  const r = await runner.run("job-1");
  assert.equal(r.result === "FINISHED" && r.outcome, "OUTCOME_UNKNOWN");
  assert.equal(job.status, "OUTCOME_UNKNOWN");
  assert.equal(printer.received.length, 1, "no second write attempt");
  assert.equal(await runner.run("job-1").then((x) => x.result), "NOT_CLAIMED", "the server does not offer it again");
});

test("manager printed, kitchen rejected → PARTIALLY_PRINTED with MANAGER recorded", async () => {
  const { runner, job } = setup("write_fails_before_send", 2);
  const r = await runner.run("job-1");
  assert.equal(r.result === "FINISHED" && r.outcome, "PARTIALLY_PRINTED");
  assert.deepEqual(job.done, ["MANAGER"]);
  assert.deepEqual(job.pending, ["KITCHEN"]);
});

test("manager printed, kitchen write timed out (unknown) → PARTIALLY_PRINTED, not retried", async () => {
  const { runner, job, printer } = setup("write_timeout_unknown", 2);
  const r = await runner.run("job-1");
  assert.equal(r.result === "FINISHED" && r.outcome, "PARTIALLY_PRINTED");
  assert.equal(r.result === "FINISHED" && r.errorCode, "WRITE_TIMEOUT");
  assert.deepEqual(job.done, ["MANAGER"]);
  assert.equal(printer.received.length, 2);
});

test("printer reports a fault after receiving everything → OUTCOME_UNKNOWN", async () => {
  const { runner, job } = setup("paper_out_after_write");
  const r = await runner.run("job-1");
  assert.equal(r.result === "FINISHED" && r.outcome, "OUTCOME_UNKNOWN");
  assert.equal(job.status, "OUTCOME_UNKNOWN");
});

test("a device whose claim was taken over writes nothing", async () => {
  const server = new FakeServer();
  server.add("job-1");
  const printerA = new SimulatedPrinter({ localKey: KEY });
  const printerB = new SimulatedPrinter({ localKey: KEY });
  const caps = defaultEscPosCapabilities(80);
  // Device A claims, then stalls before dispatch; its lease expires and device B claims.
  const apiA = server.api("device-A");
  const stalledA: KotDeviceApi = {
    claim: async (id) => {
      const c = await apiA.claim(id);
      server.expireLease(id);
      await server.api("device-B").claim(id);
      return c;
    },
    report: apiA.report,
  };
  const runnerA = new KotJobRunner({ api: stalledA, printer: printerA, ledger: new MemoryLedger(), caps });
  const ra = await runnerA.run("job-1");
  assert.equal(ra.result, "LOST_CLAIM");
  assert.equal(printerA.allBytes().length, 0, "device A printed nothing");
  assert.equal(server.jobs.get("job-1")!.claimedBy, "device-B");
});

test("two devices race for one job: exactly one prints", async () => {
  const server = new FakeServer();
  server.add("job-1");
  const caps = defaultEscPosCapabilities(58);
  const printers = [new SimulatedPrinter({ localKey: KEY, paperWidthMm: 58 }), new SimulatedPrinter({ localKey: KEY, paperWidthMm: 58 })];
  const runners = printers.map((p, i) => new KotJobRunner({ api: server.api(`device-${i}`), printer: p, ledger: new MemoryLedger(), caps }));
  const results = await Promise.all(runners.map((r) => r.run("job-1")));
  assert.equal(results.filter((r) => r.result === "FINISHED").length, 1);
  assert.equal(results.filter((r) => r.result === "NOT_CLAIMED").length, 1);
  assert.equal(printers.filter((p) => p.allBytes().length > 0).length, 1);
});

test("app killed during dispatch: restart reports OUTCOME_UNKNOWN and never auto-prints it again", async () => {
  const { server, runner, ledger, printer } = setup();
  const job = server.jobs.get("job-1")!;
  // State left behind by a crash: server DISPATCHING for generation 1, device ledger says dispatching.
  const api = server.api("device-A");
  await api.claim("job-1");
  await api.report("job-1", 1, { type: "DISPATCHING" });
  await ledger.set("job-1", { claimGeneration: 1, phase: "DISPATCHING", ticketsDone: [], at: "2026-12-29T14:05:12.000Z" });
  const rec = await runner.recoverInterrupted();
  assert.deepEqual(rec.map((x) => x.ack.ok), [true]);
  assert.equal(job.status, "OUTCOME_UNKNOWN");
  assert.equal((await runner.run("job-1")).result, "NOT_CLAIMED");
  assert.equal(printer.allBytes().length, 0);
});

test("an interrupted dispatch is settled before the device claims that job again", async () => {
  const { server, runner, ledger, printer } = setup();
  const job = server.jobs.get("job-1")!;
  const api = server.api("device-A");
  await api.claim("job-1");
  await api.report("job-1", 1, { type: "DISPATCHING" });
  await ledger.set("job-1", { claimGeneration: 1, phase: "DISPATCHING", ticketsDone: ["MANAGER"], at: "2026-12-29T14:05:12.000Z" });
  const r = await runner.run("job-1");
  assert.equal(r.result, "SKIPPED_ALREADY_DISPATCHED_HERE");
  assert.equal(job.status, "PARTIALLY_PRINTED");
  assert.deepEqual(job.done, ["MANAGER"]);
  assert.equal(printer.allBytes().length, 0);
});

test("after a person retries an unknown outcome, the same device prints the job again", async () => {
  const { server, runner, printer } = setup("disconnect_mid_write", 1);
  const job = server.jobs.get("job-1")!;
  await runner.run("job-1");
  assert.equal(job.status, "OUTCOME_UNKNOWN");
  // Manager acknowledges the duplicate risk and retries (server side): back to CREATED.
  job.status = "CREATED";
  job.claimedBy = null;
  printer.setFault("none");
  await printer.connect(KEY);
  const r = await runner.run("job-1");
  assert.equal(r.result === "FINISHED" && r.outcome, "PRINTER_ACKNOWLEDGED");
  assert.equal(job.gen, 2);
});

test("final report lost to a network drop is re-sent later and settles the job", async () => {
  const { server, runner, job, ledger } = setup();
  server.failNextReportOf = "FINISHED";
  const r = await runner.run("job-1");
  assert.equal(r.result, "FINISHED");
  assert.equal(job.status, "DISPATCHING", "server never heard the outcome");
  assert.ok((await ledger.get("job-1"))?.unsentReport, "outcome kept on the device");
  server.expireLease("job-1"); // the sweep marks it OUTCOME_UNKNOWN meanwhile
  assert.equal(job.status, "OUTCOME_UNKNOWN");
  await runner.recoverInterrupted();
  assert.equal(job.status, "COMPLETED", "late full-evidence report settles it");
  assert.equal((await ledger.get("job-1"))?.unsentReport, undefined);
});

test("unreadable snapshot: nothing sent, job FAILED for a person to look at", async () => {
  const { server, runner, printer } = setup();
  const job = server.add("job-bad", { snapshot: { v: 99 } });
  const r = await runner.run("job-bad");
  assert.deepEqual(r, { result: "RELEASED", reason: "SNAPSHOT_INVALID" });
  assert.equal(job.status, "FAILED");
  assert.equal(printer.allBytes().length, 0);
});

test("manual retry after a partial print sends only the missing ticket; reprints are labelled", async () => {
  const { server, runner, printer } = setup();
  server.add("job-retry", { pending: ["KITCHEN"], done: ["MANAGER"], reprint: false });
  await runner.run("job-retry");
  const t = text(printer);
  assert.ok(t.includes("KITCHEN COPY") && !t.includes("MANAGER COPY"));

  const p2 = new SimulatedPrinter({ localKey: KEY });
  const r2 = new KotJobRunner({ api: server.api("device-A"), printer: p2, ledger: new MemoryLedger(), caps: defaultEscPosCapabilities(80) });
  server.add("job-reprint", { reprint: true });
  await r2.run("job-reprint");
  assert.equal((text(p2).match(/\*\*\* REPRINT \*\*\*/g) ?? []).length, 2);
});

test("outcome classification", () => {
  assert.equal(classifyDispatchFailure([], 0), "FAILED");
  assert.equal(classifyDispatchFailure([], 120), "OUTCOME_UNKNOWN");
  assert.equal(classifyDispatchFailure([], -1), "OUTCOME_UNKNOWN");
  assert.equal(classifyDispatchFailure(["MANAGER"], 0), "PARTIALLY_PRINTED");
  assert.equal(classifyDispatchFailure(["MANAGER"], -1), "PARTIALLY_PRINTED");
});
