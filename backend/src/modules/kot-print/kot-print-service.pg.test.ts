/**
 * KOT print engine service (routing, device claims, reports, sweep, people's actions) on REAL
 * PostgreSQL with migration 0678 applied. Synthetic stores, devices, printers and orders only.
 *
 * What it proves:
 *   - routing: an order accepted on the printer's own device prints without asking; one accepted
 *     elsewhere waits for an owner/manager (print once / always allow); no printer → waiting for
 *     a printer, never lost; an offline host device → waiting for the device;
 *   - the device side: only the routed host device can claim; one claim wins a race; every report
 *     is fenced on (device, claim generation); finish reports must match the recorded tickets;
 *   - the sweep: an expired claim before dispatch is handed out again; a dispatch that went silent
 *     becomes OUTCOME_UNKNOWN and is never reassigned automatically; unsent jobs of cancelled
 *     orders are cancelled; an acceptance the trigger missed is repaired exactly once;
 *   - retry needs a duplicate-risk acknowledgement after a partial/unknown print and only resends
 *     the missing tickets; reprint is always a separate MANUAL_REPRINT job, idempotent per request;
 *   - the snapshot built from the real order loader passes the device-side validator, and the
 *     history API carries no customer details;
 *   - store isolation and role rules.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/kot-print/kot-print-service.pg.test.ts
 */
// First: local-only environment for the services below (see the file).
import "../../../test-support/pg-test-env.js";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "postgres";
// The device-side validator and ticket builders (pure TypeScript, no dependencies). Imported by
// relative path: the backend image does not ship the @gatimitra/kot-print package.
import { parseKotSnapshot, toKitchenTicketInput } from "../../../../packages/kot-print/src/engine/snapshot";
import { buildKitchenTicket } from "../../../../packages/kot-print/src/engine/kitchenTicket";
import { renderTicketText } from "../../../../packages/kot-print/src/engine/document";
import {
  approveRemotePrint,
  cancelJob,
  claimJob,
  confirmPrinted,
  grantRemotePrint,
  getSettings,
  heartbeat,
  jobAttempts,
  jobEvents,
  KotError,
  listJobs,
  listPrinters,
  pendingJobsForDevice,
  queueSummary,
  registerDevice,
  removePrinter,
  reportJob,
  reprintOrder,
  retryJob,
  revokeDevice,
  revokeRemotePrint,
  routeJob,
  runKotSweep,
  testPrint,
  updatePrinter,
  updateSettings,
  upsertPrinter,
  type KotActor,
  type KotRole,
} from "./kot-print.service.js";
import { readTicketToggles, saveTicketToggles } from "./ticket-toggles.js";
import { hmacHex, processExternalOrderDelivery } from "./external/external-order-adapter.js";
import { mockPosAdapter } from "./external/mock-adapters.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";
/** PGlite (local harness) serves one connection; CI's PostgreSQL gets real concurrency. */
const POOL = Math.max(1, Number(process.env.KOT_PG_POOL ?? 6) || 6);

const RUN = `KS${Date.now().toString(36).toUpperCase()}`;
const CUSTOMER_PHONE = "9000000077";

type JobRow = {
  id: string;
  job_kind: string;
  status: string;
  status_reason: string | null;
  tickets: string[];
  pending_tickets: string[];
  tickets_done: string[];
  claim_generation: number;
  target_printer_id: string | null;
  target_device_pk: string | null;
  reprint_of_job_id: string | null;
  snapshot: unknown;
};

describe("KOT print engine service on real PostgreSQL", { skip }, () => {
  let sql: Sql;
  let parentPk = 0;
  let storePk = 0;
  let otherStorePk = 0;
  let seq = 0;
  const corePks: number[] = [];
  const storePks: number[] = [];

  const DEV_A = `${RUN}-device-a`; // hosts the default printer
  const DEV_B = `${RUN}-device-b`; // another phone at the counter
  const DEV_C = `${RUN}-device-c`; // a spare device (revocation test)
  let devA = 0;
  let devB = 0;
  let printerA = 0;

  const actor = (role: KotRole, deviceId: string | null, store = storePk, staffId: number | null = null): KotActor => ({
    userSub: `${RUN}-${role.toLowerCase()}`,
    role,
    staffId,
    storeId: store,
    deviceId,
  });
  const ownerA = () => actor("OWNER", DEV_A);
  const managerB = () => actor("MANAGER", DEV_B);
  const staffB = () => actor("STAFF", DEV_B, storePk, 77);

  const kotErr = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (e) {
      if (e instanceof KotError) return `${e.status}:${e.code}`;
      throw e;
    }
  };

  /** A food order as checkout creates it (orders_core insert → orders_food via trigger), with two lines. */
  const newOrder = async (store = storePk) => {
    seq += 1;
    const orderIdText = `${RUN}${String(seq).padStart(3, "0")}`;
    const core = await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path = public, extensions`;
      const [c] = await tx`
        INSERT INTO orders_core (order_id, order_type, merchant_store_id, merchant_parent_id,
          pickup_address_raw, pickup_lat, pickup_lon, drop_address_raw, drop_lat, drop_lon,
          current_status, grand_total, item_total, placed_at, checkout_metadata)
        VALUES (${orderIdText}, 'food', ${store}, ${parentPk},
          'Synthetic pickup', 22.5726, 88.3639, 'Synthetic drop', 22.58, 88.37,
          'CREATED', 350, 330, now(), '{}'::jsonb)
        RETURNING id`;
      await tx`INSERT INTO orders_core_items (order_id, menu_item_id, item_name, quantity, base_price, total_price, veg_nonveg)
               VALUES (${orderIdText}, 1, 'Synthetic Paneer Roll', 2, 110, 220, 'veg'),
                      (${orderIdText}, 2, 'Synthetic Masala Chai', 1, 110, 110, 'veg')`;
      return Number(c!.id);
    });
    corePks.push(core);
    const [f] = await sql`SELECT id FROM orders_food WHERE order_id = ${core}`;
    assert.ok(f, "orders_core insert trigger must create the orders_food row");
    return { core, food: Number(f.id), orderIdText };
  };

  const accept = (foodId: number, onDevice: string | null, source = "merchant_app") =>
    sql`UPDATE orders_food SET order_status = 'ACCEPTED', accepted_at = now(), acceptance_source = ${source},
               decision_device_id = ${onDevice}
        WHERE id = ${foodId}`;

  const autoJob = async (core: number) => {
    const rows = await sql<JobRow[]>`SELECT id, job_kind, status, status_reason, tickets, pending_tickets, tickets_done, claim_generation,
                                            target_printer_id, target_device_pk, reprint_of_job_id, snapshot
                                     FROM kot_print_jobs WHERE orders_core_id = ${core} AND job_kind = 'AUTO_ACCEPT'`;
    assert.equal(rows.length, 1, "exactly one automatic job per accepted order");
    return rows[0]!;
  };
  const job = async (id: number | string) => {
    const [r] = await sql<JobRow[]>`SELECT id, job_kind, status, status_reason, tickets, pending_tickets, tickets_done, claim_generation,
                                           target_printer_id, target_device_pk, reprint_of_job_id, snapshot
                                    FROM kot_print_jobs WHERE id = ${id}`;
    assert.ok(r, `job ${id} exists`);
    return r!;
  };

  /** Accept on a device and route; returns the job id. */
  const acceptAndRoute = async (onDevice: string | null, store = storePk) => {
    const o = await newOrder(store);
    await accept(o.food, onDevice);
    const j = await autoJob(o.core);
    await routeJob(sql, Number(j.id));
    return { ...o, jobId: Number(j.id) };
  };

  /** The device prints every pending ticket and the printer acknowledges. */
  const printAll = async (dev: KotActor, jobId: number) => {
    const c = await claimJob(sql, dev, jobId);
    assert.ok(c, "claim succeeds");
    assert.deepEqual(await reportJob(sql, dev, jobId, c.claimGeneration, { type: "DISPATCHING" }), { ok: true, status: "DISPATCHING" });
    for (const t of c.pendingTickets) {
      assert.equal((await reportJob(sql, dev, jobId, c.claimGeneration, { type: "TICKET_WRITTEN", ticket: t })).ok, true);
    }
    return { claim: c, ack: await reportJob(sql, dev, jobId, c.claimGeneration, { type: "FINISHED", outcome: "PRINTER_ACKNOWLEDGED", ticketsDone: c.pendingTickets }) };
  };

  /** Puts a pre-dispatch job out of the way so later sweeps leave it alone. */
  const park = async (jobId: number) => {
    const j = await job(jobId);
    if (["CREATED", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE", "WAITING_FOR_APPROVAL", "CLAIMED"].includes(j.status)) {
      await cancelJob(sql, ownerA(), jobId);
    }
  };

  before(async () => {
    // The backend's own pool (same driver settings as production), shared by the services under test.
    process.env.DATABASE_POOL_MAX = String(POOL);
    process.env.KOT_PRINT_STORES = "all"; // every store (the pilot list is tested on its own below)
    sql = (await import("../../db/client.js")).getSql() as unknown as Sql;
    const [m] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.kot_print_jobs') AS j`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(m?.j, "migration 0678 is not applied (kot_print_jobs missing)");
    // The acceptance trigger records jobs only while the engine sweep is alive (0678 liveness gate).
    await sql`INSERT INTO kot_print_engine_state (id, last_sweep_at, alive_since) VALUES (true, now(), now())
              ON CONFLICT (id) DO UPDATE SET last_sweep_at = now(), store_ids = NULL`;

    const [p] = await sql`
      INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`${RUN}-P`}, 'Synthetic Parent', 'Synthetic Owner', ${`8${String(Date.now()).slice(-9)}`})
      RETURNING id`;
    parentPk = Number(p!.id);
    const mkStore = async (suffix: string) => {
      const [s] = await sql`
        INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
                                     store_type, latitude, longitude)
        VALUES (${`${RUN}-${suffix}`}, ${parentPk}, ${`Synthetic Kitchen ${suffix}`}, '12 Synthetic Lane', 'Kolkata',
                'West Bengal', '700001', 'RESTAURANT', 22.5726, 88.3639)
        RETURNING id`;
      storePks.push(Number(s!.id));
      return Number(s!.id);
    };
    storePk = await mkStore("S1");
    otherStorePk = await mkStore("S2");

    devA = (await registerDevice(sql, ownerA(), { platform: "simulator", deviceName: "Counter tablet" })).devicePk;
    devB = (await registerDevice(sql, managerB(), { platform: "simulator", deviceName: "Manager phone" })).devicePk;
    printerA = (
      await upsertPrinter(sql, ownerA(), {
        localKey: `${RUN}-bt-hash-a`,
        displayName: "Simulated 58mm",
        connectionType: "SIMULATED",
        paperWidthMm: 58,
        status: "CONNECTED",
      })
    ).printerId;
    await updateSettings(sql, ownerA(), { defaultPrinterId: printerA });
  });

  after(async () => {
    delete process.env.KOT_PRINT_STORES;
    if (!sql) return;
    try {
      for (const core of corePks) {
        await sql`DELETE FROM orders_food WHERE order_id = ${core}`.catch(() => undefined);
        await sql`DELETE FROM orders_core_items WHERE order_id = (SELECT order_id FROM orders_core WHERE id = ${core})`.catch(() => undefined);
        await sql`DELETE FROM orders_core WHERE id = ${core}`.catch(() => undefined);
      }
      for (const s of storePks) await sql`DELETE FROM merchant_stores WHERE id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM merchant_parents WHERE id = ${parentPk}`.catch(() => undefined);
    } finally {
      await (await import("../../db/client.js")).resetDbPoolAsync().catch(() => undefined);
    }
  });

  test("accepted on the printer's own device: routed, claimed, both tickets printed, history without customer data", async () => {
    const o = await acceptAndRoute(DEV_A);
    const j = await job(o.jobId);
    assert.equal(j.status, "CREATED");
    assert.equal(Number(j.target_printer_id), printerA);
    assert.equal(Number(j.target_device_pk), devA);
    assert.deepEqual(j.tickets, ["MANAGER", "KITCHEN"]);

    // The snapshot built from the real order loader is what the device validates and prints.
    const snap = parseKotSnapshot(j.snapshot);
    assert.equal(snap.order.ordersFoodId, o.food);
    assert.equal(snap.order.ordersCoreId, o.core);
    assert.equal(snap.store.name, "Synthetic Kitchen S1");
    assert.ok(snap.items.length >= 1, "order lines are in the snapshot");
    assert.equal(snap.money.lines.length, snap.items.length, "one money line per item");
    const kitchenText = renderTicketText(buildKitchenTicket(toKitchenTicketInput(snap), { printedAt: new Date() }), 32);
    // (Case-sensitive on purpose: "Total Units" is a count, not money.)
    assert.doesNotMatch(kitchenText, /Rs\.?\s?\d|₹|INR|TOTAL|Item total|Subtotal|Discount|Taxes|Packaging \(|paid|collect/, "kitchen ticket carries no money");
    assert.doesNotMatch(kitchenText, /\d+\.\d{2}\b/, "no decimal amounts on the kitchen ticket");

    const pending = await pendingJobsForDevice(sql, ownerA());
    assert.ok(pending.some((p) => p.jobId === String(o.jobId)));
    assert.equal((await pendingJobsForDevice(sql, managerB())).some((p) => p.jobId === String(o.jobId)), false, "only the host device sees it");

    const { claim, ack } = await printAll(ownerA(), o.jobId);
    assert.equal(claim.claimGeneration, 1);
    assert.equal(claim.printerLocalKey, `${RUN}-bt-hash-a`);
    assert.equal(claim.reprint, false);
    assert.deepEqual(ack, { ok: true, status: "COMPLETED" });
    const done = await job(o.jobId);
    assert.equal(done.status, "COMPLETED");
    assert.deepEqual(done.tickets_done, ["MANAGER", "KITCHEN"]);

    const [att] = await sql`SELECT transport_state, tickets_done, finished_at FROM kot_print_job_attempts WHERE job_id = ${o.jobId}`;
    assert.equal(att!.transport_state, "PRINTER_ACKNOWLEDGED");
    assert.ok(att!.finished_at);

    const ev = await jobEvents(sql, storePk, o.jobId);
    assert.deepEqual(ev.map((e) => e.to), ["CREATED", "CLAIMED", "DISPATCHING", "PRINTER_ACKNOWLEDGED", "COMPLETED"]);
    assert.equal(ev.find((e) => e.to === "CLAIMED")?.actor, "DEVICE");

    const hist = await listJobs(sql, storePk, { ordersFoodId: o.food });
    assert.equal(hist.length, 1);
    const histJson = JSON.stringify(hist);
    assert.doesNotMatch(histJson, new RegExp(CUSTOMER_PHONE));
    assert.doesNotMatch(histJson, /customerName|customerPhone|pickupOtp|pickupToken|money|snapshot/);
  });

  test("accepted on another device: waits for approval; print once, always allow, revoke", async () => {
    const o1 = await acceptAndRoute(DEV_B);
    const j1 = await job(o1.jobId);
    assert.equal(j1.status, "WAITING_FOR_APPROVAL");
    assert.equal(j1.status_reason, "REMOTE_PRINT_NOT_ALLOWED");
    assert.equal((await queueSummary(sql, storePk)).waitingForApproval >= 1, true);
    assert.equal(await kotErr(approveRemotePrint(sql, staffB(), o1.jobId, "ONCE")), "403:owner_or_manager_required");

    await approveRemotePrint(sql, managerB(), o1.jobId, "ONCE");
    assert.equal((await job(o1.jobId)).status, "CREATED");
    assert.equal(await kotErr(approveRemotePrint(sql, managerB(), o1.jobId, "ONCE")), "409:job_not_waiting_for_approval");
    await printAll(ownerA(), o1.jobId);

    // "Once" is not remembered: the next remote acceptance asks again.
    const o2 = await acceptAndRoute(DEV_B);
    assert.equal((await job(o2.jobId)).status, "WAITING_FOR_APPROVAL");
    await approveRemotePrint(sql, managerB(), o2.jobId, "ALWAYS");
    assert.equal((await job(o2.jobId)).status, "CREATED");
    await printAll(ownerA(), o2.jobId);

    // "Always allow" is remembered for the printer's device…
    const o3 = await acceptAndRoute(null); // e.g. partner website / backend auto-accept
    assert.equal((await job(o3.jobId)).status, "CREATED");
    await printAll(ownerA(), o3.jobId);

    // …until it is revoked.
    assert.equal((await revokeRemotePrint(sql, ownerA(), devA)).revoked, 1);
    const o4 = await acceptAndRoute(null);
    assert.equal((await job(o4.jobId)).status, "WAITING_FOR_APPROVAL");
    await park(o4.jobId);
  });

  test("no printer: the job waits (acceptance unaffected) and the sweep routes it once a printer exists", async () => {
    const o = await acceptAndRoute(null, otherStorePk);
    const [f] = await sql`SELECT order_status FROM orders_food WHERE id = ${o.food}`;
    assert.equal(f!.order_status, "ACCEPTED", "acceptance is never blocked by printing");
    const j = await job(o.jobId);
    assert.equal(j.status, "WAITING_FOR_PRINTER");
    assert.equal(j.status_reason, "NO_DEFAULT_PRINTER");
    assert.ok(j.snapshot, "the snapshot is captured at acceptance time even without a printer");
    assert.equal((await queueSummary(sql, otherStorePk)).waitingForPrinter, 1);

    const owner2 = actor("OWNER", `${RUN}-device-s2`, otherStorePk);
    await registerDevice(sql, owner2, { platform: "simulator" });
    const p2 = (await upsertPrinter(sql, owner2, { localKey: `${RUN}-net-s2`, displayName: "Simulated 80mm", connectionType: "SIMULATED", paperWidthMm: 80, status: "CONNECTED" })).printerId;
    await updateSettings(sql, owner2, { defaultPrinterId: p2 });

    await runKotSweep(sql);
    const routed = await job(o.jobId);
    assert.equal(routed.status, "WAITING_FOR_APPROVAL", "website/auto acceptances are remote for the printer's device");
    assert.equal(Number(routed.target_printer_id), p2);

    const [d2] = await sql`SELECT id FROM store_print_devices WHERE store_id = ${otherStorePk} AND device_id = ${`${RUN}-device-s2`}`;
    await grantRemotePrint(sql, owner2, Number(d2!.id));
    await runKotSweep(sql);
    assert.equal((await job(o.jobId)).status, "CREATED", "the sweep routes approval-waiting jobs once a grant exists");
    const c = await claimJob(sql, owner2, o.jobId);
    assert.equal(c?.paperWidthMm, 80);
    await cancelJob(sql, owner2, o.jobId);
  });

  test("host device offline: WAITING_FOR_DEVICE; it can still claim when it polls again", async () => {
    await sql`UPDATE store_print_devices SET last_heartbeat_at = now() - interval '10 minutes' WHERE id = ${devA}`;
    const o = await newOrder();
    await accept(o.food, DEV_A);
    const j = await autoJob(o.core);
    await routeJob(sql, Number(j.id));
    assert.equal((await job(j.id)).status, "WAITING_FOR_DEVICE");
    assert.equal((await job(j.id)).status_reason, "PRINTER_DEVICE_OFFLINE");

    await heartbeat(sql, ownerA(), [{ printerId: printerA, status: "CONNECTED" }]);
    assert.equal((await job(j.id)).status, "CREATED", "the heartbeat makes its waiting jobs claimable");
    await printAll(ownerA(), Number(j.id));

    // Manual failover: the waiting KOT stays with its printer until a person moves it.
    await sql`UPDATE store_print_devices SET last_heartbeat_at = now() - interval '10 minutes' WHERE id = ${devA}`;
    const o2 = await acceptAndRoute(DEV_A);
    assert.equal((await job(o2.jobId)).status, "WAITING_FOR_DEVICE");
    const pB = (await upsertPrinter(sql, managerB(), { localKey: `${RUN}-sys-b`, displayName: "Simulated B", connectionType: "SIMULATED", paperWidthMm: 80, status: "CONNECTED" })).printerId;
    await heartbeat(sql, managerB(), [{ printerId: pB, status: "CONNECTED" }]);
    await runKotSweep(sql);
    assert.equal((await job(o2.jobId)).status, "WAITING_FOR_DEVICE", "never moved to another printer by itself");
    await retryJob(sql, managerB(), o2.jobId, { printerId: pB });
    const moved = await job(o2.jobId);
    assert.equal(moved.status, "CREATED");
    assert.equal(Number(moved.target_printer_id), pB);
    assert.equal(Number(moved.target_device_pk), devB);
    await printAll(managerB(), o2.jobId);
    assert.equal((await job(o2.jobId)).status, "COMPLETED");
    await heartbeat(sql, ownerA(), [{ printerId: printerA, status: "CONNECTED" }]);
    assert.equal(await claimJob(sql, ownerA(), o2.jobId), null, "the old printer's device does not print it as well");
    await removePrinter(sql, ownerA(), pB);
  });

  test("claims are fenced: only the host device, one winner, stale or foreign reports refused", async () => {
    const o = await acceptAndRoute(DEV_A);
    assert.equal(await claimJob(sql, managerB(), o.jobId), null, "a device that does not host the printer cannot claim");
    assert.equal(await claimJob(sql, actor("OWNER", DEV_A, otherStorePk), o.jobId).catch((e) => (e instanceof KotError ? e.code : e)), "device_not_registered");

    const results = await Promise.all(Array.from({ length: 6 }, () => claimJob(sql, ownerA(), o.jobId)));
    const winners = results.filter(Boolean);
    assert.equal(winners.length, 1, "exactly one concurrent claim wins");
    const gen = winners[0]!.claimGeneration;
    assert.equal((await job(o.jobId)).claim_generation, gen);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM kot_print_job_attempts WHERE job_id = ${o.jobId}`;
    assert.equal(n, 1, "one attempt row per claim");

    assert.deepEqual(await reportJob(sql, ownerA(), o.jobId, gen + 1, { type: "DISPATCHING" }), { ok: false, reason: "STALE_CLAIM" });
    assert.deepEqual(await reportJob(sql, managerB(), o.jobId, gen, { type: "DISPATCHING" }), { ok: false, reason: "STALE_CLAIM" });
    assert.deepEqual(await reportJob(sql, actor("OWNER", DEV_A, otherStorePk), o.jobId, gen, { type: "DISPATCHING" }).catch((e) => (e as KotError).code), "device_not_registered");
    assert.deepEqual(await reportJob(sql, ownerA(), o.jobId, gen, { type: "TICKET_WRITTEN", ticket: "MANAGER" }), { ok: false, reason: "STALE_CLAIM" }, "no ticket before dispatch");

    assert.deepEqual(await reportJob(sql, ownerA(), o.jobId, gen, { type: "DISPATCHING" }), { ok: true, status: "DISPATCHING" });
    // Finish reports must match the evidence.
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, gen, { type: "FINISHED", outcome: "TRANSPORT_WRITE_COMPLETED", ticketsDone: ["MANAGER"] }),
      { ok: false, reason: "INVALID_TRANSITION" },
      "complete needs every ticket",
    );
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, gen, { type: "FINISHED", outcome: "FAILED", ticketsDone: ["MANAGER"] }),
      { ok: false, reason: "INVALID_TRANSITION" },
      "FAILED means nothing printed",
    );
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, gen, { type: "FINISHED", outcome: "PARTIALLY_PRINTED", ticketsDone: ["MANAGER", "KITCHEN"] }),
      { ok: false, reason: "INVALID_TRANSITION" },
      "partial cannot have every ticket",
    );
    assert.equal(await kotErr(cancelJob(sql, ownerA(), o.jobId)), "409:job_already_sent_to_printer");

    // Sent to the printer, no status reply available: "sent, not confirmed".
    await reportJob(sql, ownerA(), o.jobId, gen, { type: "TICKET_WRITTEN", ticket: "MANAGER" });
    await reportJob(sql, ownerA(), o.jobId, gen, { type: "TICKET_WRITTEN", ticket: "KITCHEN" });
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, gen, { type: "FINISHED", outcome: "TRANSPORT_WRITE_COMPLETED", ticketsDone: ["MANAGER", "KITCHEN"] }),
      { ok: true, status: "TRANSPORT_WRITE_COMPLETED" },
    );
    assert.equal((await job(o.jobId)).status, "TRANSPORT_WRITE_COMPLETED", "a transport write is not reported as printed");
    await confirmPrinted(sql, ownerA(), o.jobId);
    const done = await job(o.jobId);
    assert.equal(done.status, "COMPLETED");
    assert.equal(done.status_reason, "CONFIRMED_PRINTED_BY_STAFF");
  });

  test("leases: expired claim is handed out again; a silent dispatch becomes OUTCOME_UNKNOWN and is not reassigned", async () => {
    const o = await acceptAndRoute(DEV_A);
    const c1 = await claimJob(sql, ownerA(), o.jobId);
    assert.ok(c1);
    await sql`UPDATE kot_print_jobs SET lease_expires_at = now() - interval '1 second' WHERE id = ${o.jobId}`;
    const s1 = await runKotSweep(sql);
    assert.ok(s1.leaseReleased >= 1);
    assert.equal((await job(o.jobId)).status, "CREATED");
    const [a1] = await sql`SELECT transport_state, error_code FROM kot_print_job_attempts WHERE job_id = ${o.jobId} AND claim_generation = ${c1.claimGeneration}`;
    assert.equal(a1!.transport_state, "RELEASED_BEFORE_DISPATCH");
    assert.deepEqual(await reportJob(sql, ownerA(), o.jobId, c1.claimGeneration, { type: "DISPATCHING" }), { ok: false, reason: "STALE_CLAIM" }, "the expired claim cannot start printing");

    const c2 = await claimJob(sql, ownerA(), o.jobId);
    assert.equal(c2?.claimGeneration, c1.claimGeneration + 1);
    await reportJob(sql, ownerA(), o.jobId, c2!.claimGeneration, { type: "DISPATCHING" });
    await reportJob(sql, ownerA(), o.jobId, c2!.claimGeneration, { type: "TICKET_WRITTEN", ticket: "MANAGER" });
    await sql`UPDATE kot_print_jobs SET lease_expires_at = now() - interval '1 second' WHERE id = ${o.jobId}`;
    const s2 = await runKotSweep(sql);
    assert.ok(s2.leaseUnknown >= 1);
    const unk = await job(o.jobId);
    assert.equal(unk.status, "OUTCOME_UNKNOWN");
    assert.equal(unk.status_reason, "DEVICE_SILENT_DURING_PRINT");
    assert.deepEqual(unk.tickets_done, ["MANAGER"]);
    assert.equal(await claimJob(sql, ownerA(), o.jobId), null, "never handed out again automatically");
    assert.equal(await kotErr(cancelJob(sql, ownerA(), o.jobId)), "409:job_already_sent_to_printer");
    await runKotSweep(sql);
    assert.equal((await job(o.jobId)).status, "OUTCOME_UNKNOWN", "the sweep leaves it for a person");

    // The device was only slow: its late report is recorded at the strength a timely one would have
    // ("sent, not confirmed" — not "printed"), and a person's confirmation completes it.
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, c2!.claimGeneration, { type: "FINISHED", outcome: "TRANSPORT_WRITE_COMPLETED", ticketsDone: ["MANAGER", "KITCHEN"] }),
      { ok: true, status: "TRANSPORT_WRITE_COMPLETED" },
    );
    const late = await job(o.jobId);
    assert.equal(late.status, "TRANSPORT_WRITE_COMPLETED");
    assert.equal(late.status_reason, "LATE_DEVICE_REPORT");
    assert.deepEqual(late.tickets_done, ["MANAGER", "KITCHEN"]);
    const ev = await jobEvents(sql, storePk, o.jobId);
    assert.equal(ev.at(-1)?.reason, "LATE_DEVICE_REPORT");
    await confirmPrinted(sql, staffB(), o.jobId); // staff may confirm paper (any role)
    assert.equal((await job(o.jobId)).status, "COMPLETED");

    // A late report with a printer acknowledgement completes the job directly.
    const o2 = await acceptAndRoute(DEV_A);
    const d1 = await claimJob(sql, ownerA(), o2.jobId);
    await reportJob(sql, ownerA(), o2.jobId, d1!.claimGeneration, { type: "DISPATCHING" });
    await sql`UPDATE kot_print_jobs SET lease_expires_at = now() - interval '1 second' WHERE id = ${o2.jobId}`;
    await runKotSweep(sql);
    assert.equal((await job(o2.jobId)).status, "OUTCOME_UNKNOWN");
    assert.deepEqual(
      await reportJob(sql, ownerA(), o2.jobId, d1!.claimGeneration, { type: "FINISHED", outcome: "PRINTER_ACKNOWLEDGED", ticketsDone: ["MANAGER", "KITCHEN"] }),
      { ok: true, status: "COMPLETED" },
    );
    // A late report without full evidence changes nothing but the recorded tickets.
    const o3 = await acceptAndRoute(DEV_A);
    const e1 = await claimJob(sql, ownerA(), o3.jobId);
    await reportJob(sql, ownerA(), o3.jobId, e1!.claimGeneration, { type: "DISPATCHING" });
    await sql`UPDATE kot_print_jobs SET lease_expires_at = now() - interval '1 second' WHERE id = ${o3.jobId}`;
    await runKotSweep(sql);
    assert.deepEqual(
      await reportJob(sql, ownerA(), o3.jobId, e1!.claimGeneration, { type: "FINISHED", outcome: "PARTIALLY_PRINTED", ticketsDone: ["MANAGER"] }),
      { ok: true, status: "OUTCOME_UNKNOWN" },
    );
    assert.deepEqual((await job(o3.jobId)).tickets_done, ["MANAGER"]);
  });

  test("retry: duplicate risk must be acknowledged after a partial print; only the missing ticket is resent", async () => {
    const o = await acceptAndRoute(DEV_A);
    const c = await claimJob(sql, ownerA(), o.jobId);
    await reportJob(sql, ownerA(), o.jobId, c!.claimGeneration, { type: "DISPATCHING" });
    await reportJob(sql, ownerA(), o.jobId, c!.claimGeneration, { type: "TICKET_WRITTEN", ticket: "MANAGER" });
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, c!.claimGeneration, { type: "FINISHED", outcome: "PARTIALLY_PRINTED", ticketsDone: ["MANAGER"], errorCode: "PAPER_OUT" }),
      { ok: true, status: "PARTIALLY_PRINTED" },
    );
    assert.equal((await queueSummary(sql, storePk)).needsAttention >= 1, true);
    assert.equal(await kotErr(retryJob(sql, staffB(), o.jobId, { acknowledgeDuplicateRisk: true })), "403:reprint_not_allowed");
    assert.equal(await kotErr(retryJob(sql, managerB(), o.jobId, {})), "409:duplicate_risk_not_acknowledged");
    await retryJob(sql, managerB(), o.jobId, { acknowledgeDuplicateRisk: true });
    const r = await job(o.jobId);
    assert.equal(r.status, "CREATED");
    assert.equal(r.status_reason, null);
    assert.deepEqual(r.pending_tickets, ["KITCHEN"]);

    const c2 = await claimJob(sql, ownerA(), o.jobId);
    assert.deepEqual(c2?.pendingTickets, ["KITCHEN"]);
    assert.equal(c2?.claimGeneration, 2);
    await reportJob(sql, ownerA(), o.jobId, c2!.claimGeneration, { type: "DISPATCHING" });
    await reportJob(sql, ownerA(), o.jobId, c2!.claimGeneration, { type: "TICKET_WRITTEN", ticket: "KITCHEN" });
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, c2!.claimGeneration, { type: "FINISHED", outcome: "PRINTER_ACKNOWLEDGED", ticketsDone: ["KITCHEN"] }),
      { ok: true, status: "COMPLETED" },
    );
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM kot_print_job_attempts WHERE job_id = ${o.jobId}`;
    assert.equal(n, 2, "one attempt record per attempt");

    // FAILED with nothing printed: retry is safe and needs no acknowledgement.
    const f = await acceptAndRoute(DEV_A);
    const fc = await claimJob(sql, ownerA(), f.jobId);
    await reportJob(sql, ownerA(), f.jobId, fc!.claimGeneration, { type: "DISPATCHING" });
    await reportJob(sql, ownerA(), f.jobId, fc!.claimGeneration, { type: "FINISHED", outcome: "FAILED", ticketsDone: [], errorCode: "WRITE_FAILED_BEFORE_SEND" });
    await retryJob(sql, managerB(), f.jobId, {});
    assert.equal((await job(f.jobId)).status, "CREATED");
    await park(f.jobId);
  });

  test("printer unavailable at claim: released to WAITING_FOR_PRINTER; the heartbeat with the printer back requeues it", async () => {
    const o = await acceptAndRoute(DEV_A);
    const c = await claimJob(sql, ownerA(), o.jobId);
    assert.deepEqual(
      await reportJob(sql, ownerA(), o.jobId, c!.claimGeneration, { type: "RELEASE", reason: "PRINTER_UNAVAILABLE", errorCode: "PAPER_OUT" }),
      { ok: true, status: "WAITING_FOR_PRINTER" },
    );
    const [p] = await sql`SELECT status FROM store_printers WHERE id = ${printerA}`;
    assert.equal(p!.status, "ERROR");
    await heartbeat(sql, ownerA(), [{ printerId: printerA, status: "CONNECTED" }]);
    assert.equal((await job(o.jobId)).status, "CREATED");
    const { ack } = await printAll(ownerA(), o.jobId);
    assert.deepEqual(ack, { ok: true, status: "COMPLETED" });
  });

  test("reprint: separate MANUAL_REPRINT job, idempotent per request, same snapshot, never a second automatic job", async () => {
    const o = await acceptAndRoute(DEV_A);
    await printAll(ownerA(), o.jobId);
    const auto = await job(o.jobId);

    const requestId = `${RUN}-reprint-1`.replace(/[^A-Za-z0-9-]/g, "-");
    const [r1, r2] = await Promise.all([
      reprintOrder(sql, managerB(), { ordersFoodId: o.food, requestId }),
      reprintOrder(sql, managerB(), { ordersFoodId: o.food, requestId }),
    ]);
    assert.equal(r1.jobId, r2.jobId, "a double tap creates one reprint");
    const rp = await job(r1.jobId);
    assert.equal(rp.job_kind, "MANUAL_REPRINT");
    assert.equal(rp.reprint_of_job_id, auto.id);
    assert.deepEqual(rp.snapshot, auto.snapshot, "the reprint shows what was accepted");
    assert.equal(rp.status, "CREATED", "a person asked for it: no remote approval needed");
    assert.equal((await autoJob(o.core)).id, auto.id, "still exactly one automatic job");

    const c = await claimJob(sql, ownerA(), Number(r1.jobId));
    assert.equal(c?.reprint, true);
    await cancelJob(sql, ownerA(), Number(r1.jobId));

    const kitchenOnly = await reprintOrder(sql, managerB(), { ordersFoodId: o.food, requestId: `${requestId}-k`, tickets: ["KITCHEN"] });
    assert.deepEqual((await job(kitchenOnly.jobId)).tickets, ["KITCHEN"]);
    await park(Number(kitchenOnly.jobId));

    assert.equal(await kotErr(reprintOrder(sql, staffB(), { ordersFoodId: o.food, requestId: `${requestId}-s` })), "403:reprint_not_allowed");
    await updateSettings(sql, ownerA(), { staffCanReprint: true });
    const byStaff = await reprintOrder(sql, staffB(), { ordersFoodId: o.food, requestId: `${requestId}-s` });
    await park(Number(byStaff.jobId));
    await updateSettings(sql, ownerA(), { staffCanReprint: false });

    assert.equal(await kotErr(reprintOrder(sql, actor("OWNER", null, otherStorePk), { ordersFoodId: o.food, requestId: `${requestId}-x` })), "404:order_not_found");
    assert.equal(await kotErr(reprintOrder(sql, managerB(), { ordersFoodId: o.food, requestId: "bad id!" })), "400:invalid_request_id");
  });

  test("test print: TEST_PRINT job through the real path, synthetic content, owner/manager only", async () => {
    const requestId = `${RUN}-test-1`.replace(/[^A-Za-z0-9-]/g, "-");
    assert.equal(await kotErr(testPrint(sql, staffB(), { printerId: printerA, requestId })), "403:owner_or_manager_required");
    const t1 = await testPrint(sql, ownerA(), { printerId: printerA, requestId });
    const t2 = await testPrint(sql, ownerA(), { printerId: printerA, requestId });
    assert.equal(t1.jobId, t2.jobId);
    const t = await job(t1.jobId);
    assert.equal(t.job_kind, "TEST_PRINT");
    assert.equal(t.status, "CREATED");
    const snap = parseKotSnapshot(t.snapshot);
    assert.match(snap.store.name ?? "", /TEST PRINT/);
    assert.equal(snap.contact.customerPhone, null);
    const { ack } = await printAll(ownerA(), Number(t1.jobId));
    assert.deepEqual(ack, { ok: true, status: "COMPLETED" });
    assert.equal(await kotErr(testPrint(sql, actor("OWNER", null, otherStorePk), { printerId: printerA, requestId: `${requestId}-x` })), "404:printer_not_found");
  });

  test("sweep: cancels unsent jobs of cancelled orders, never one already sent; repairs a missed acceptance once", async () => {
    const waiting = await acceptAndRoute(DEV_B); // WAITING_FOR_APPROVAL
    const sending = await acceptAndRoute(DEV_A);
    const c = await claimJob(sql, ownerA(), sending.jobId);
    await reportJob(sql, ownerA(), sending.jobId, c!.claimGeneration, { type: "DISPATCHING" });
    await sql`UPDATE orders_food SET order_status = 'CANCELLED' WHERE id = ANY(${[waiting.food, sending.food]}::bigint[])`;
    const s = await runKotSweep(sql);
    assert.ok(s.cancelled >= 1);
    const w = await job(waiting.jobId);
    assert.equal(w.status, "CANCELLED_BEFORE_DISPATCH");
    assert.equal(w.status_reason, "ORDER_CANCELLED");
    assert.equal((await job(sending.jobId)).status, "DISPATCHING", "a job already sent to the printer keeps its truth");
    await reportJob(sql, ownerA(), sending.jobId, c!.claimGeneration, { type: "FINISHED", outcome: "FAILED", ticketsDone: [] });

    // An acceptance the trigger did not see (simulated with triggers off for that one statement).
    const missed = await newOrder();
    await sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE orders_food SET order_status = 'ACCEPTED', accepted_at = now(), decision_device_id = ${DEV_A} WHERE id = ${missed.food}`;
    });
    const [{ n0 }] = await sql`SELECT count(*)::int AS n0 FROM kot_print_jobs WHERE orders_core_id = ${missed.core}`;
    assert.equal(n0, 0, "the simulated miss left no job");
    const s2 = await runKotSweep(sql);
    assert.ok(s2.reconciled >= 1);
    const rec = await autoJob(missed.core);
    const [src] = await sql`SELECT trigger_source FROM kot_print_jobs WHERE id = ${rec.id}`;
    assert.equal(src!.trigger_source, "reconciler");
    await runKotSweep(sql);
    await autoJob(missed.core); // still exactly one
    assert.equal((await job(rec.id)).status, "CREATED", "the sweep routed it");
    await park(Number(rec.id));

    // Automatic printing was off at acceptance: turning it on later does not print old orders.
    await updateSettings(sql, ownerA(), { autoPrintEnabled: false });
    const off = await newOrder();
    await accept(off.food, DEV_A);
    await updateSettings(sql, ownerA(), { autoPrintEnabled: true });
    await runKotSweep(sql);
    const [{ n1 }] = await sql`SELECT count(*)::int AS n1 FROM kot_print_jobs WHERE orders_core_id = ${off.core}`;
    assert.equal(n1, 0, "orders accepted while automatic printing was off stay unprinted");
  });

  test("removing a printer or revoking its device sends unsent jobs back to waiting; a revoked device cannot claim", async () => {
    // A second printer on device A, made default.
    const p2 = (await upsertPrinter(sql, ownerA(), { localKey: `${RUN}-usb-a2`, displayName: "Simulated USB", connectionType: "SIMULATED", paperWidthMm: 80, status: "CONNECTED" })).printerId;
    await updateSettings(sql, ownerA(), { defaultPrinterId: p2 });
    const o = await acceptAndRoute(DEV_A);
    assert.equal(Number((await job(o.jobId)).target_printer_id), p2);
    await removePrinter(sql, ownerA(), p2);
    const j = await job(o.jobId);
    assert.equal(j.status, "WAITING_FOR_PRINTER");
    assert.equal(j.status_reason, "PRINTER_REMOVED");
    const [s] = await sql`SELECT default_printer_id FROM store_print_settings WHERE store_id = ${storePk}`;
    assert.equal(s!.default_printer_id, null, "the removed printer is no longer the default");
    await updateSettings(sql, ownerA(), { defaultPrinterId: printerA });
    await runKotSweep(sql);
    assert.equal(Number((await job(o.jobId)).target_printer_id), printerA, "the sweep routes it to the new default");
    await park(o.jobId);

    // A spare device with its own printer; a reprint targets it; then the device is revoked.
    const ownerC = actor("OWNER", DEV_C);
    const devC = (await registerDevice(sql, ownerC, { platform: "simulator" })).devicePk;
    const pc = (await upsertPrinter(sql, ownerC, { localKey: `${RUN}-bt-c`, displayName: "Simulated C", connectionType: "SIMULATED", paperWidthMm: 58, status: "CONNECTED" })).printerId;
    const done = await acceptAndRoute(DEV_A);
    await printAll(ownerA(), done.jobId);
    const rp = await reprintOrder(sql, ownerA(), { ordersFoodId: done.food, requestId: `${RUN}-rp-c`.replace(/[^A-Za-z0-9-]/g, "-"), printerId: pc });
    assert.equal(Number((await job(rp.jobId)).target_device_pk), devC);
    assert.equal(await kotErr(revokeDevice(sql, staffB(), devC)), "403:owner_or_manager_required");
    await revokeDevice(sql, ownerA(), devC);
    const rj = await job(rp.jobId);
    assert.equal(rj.status, "WAITING_FOR_PRINTER");
    assert.equal(rj.status_reason, "DEVICE_REVOKED");
    assert.equal(await kotErr(claimJob(sql, ownerC, Number(rp.jobId))), "403:device_revoked");
    assert.equal(await kotErr(registerDevice(sql, actor("STAFF", DEV_C, storePk, 78), { platform: "simulator" })), "403:device_revoked");
    await park(Number(rp.jobId));
  });

  test("store isolation and settings rules", async () => {
    const o = await acceptAndRoute(DEV_A);
    const foreign = actor("OWNER", null, otherStorePk);
    assert.equal(await kotErr(approveRemotePrint(sql, foreign, o.jobId, "ONCE")), "404:job_not_found");
    assert.equal(await kotErr(cancelJob(sql, foreign, o.jobId)), "404:job_not_found");
    assert.equal(await kotErr(retryJob(sql, foreign, o.jobId, {})), "404:job_not_found");
    assert.equal(await kotErr(confirmPrinted(sql, foreign, o.jobId)), "404:job_not_found");
    assert.equal((await listJobs(sql, otherStorePk)).some((j) => j.id === String(o.jobId)), false);
    assert.deepEqual(await jobEvents(sql, otherStorePk, o.jobId), []);
    await park(o.jobId);

    assert.equal(await kotErr(updateSettings(sql, staffB(), { autoPrintEnabled: false })), "403:owner_or_manager_required");
    assert.equal(await kotErr(updateSettings(sql, ownerA(), { managerTicketEnabled: false, kitchenTicketEnabled: false })), "400:at_least_one_ticket_required");
    const [p2] = await sql`SELECT id FROM store_printers WHERE store_id = ${otherStorePk} LIMIT 1`;
    assert.equal(await kotErr(updateSettings(sql, ownerA(), { defaultPrinterId: Number(p2!.id) })), "400:printer_not_available");
    assert.equal(await kotErr(upsertPrinter(sql, staffB(), { localKey: `${RUN}-x`, displayName: "x", connectionType: "SIMULATED", paperWidthMm: 58 })), "403:owner_or_manager_required");
    assert.equal(await kotErr(registerDevice(sql, actor("OWNER", "short"), { platform: "simulator" })), "400:device_id_required");
  });

  test("a GatiMitra acceptance plus a third-party (mock POS) acceptance of the same order: one automatic job", async () => {
    const o = await newOrder();
    await accept(o.food, DEV_A, "merchant_app");
    const secret = "synthetic-test-secret-not-real";
    const deps = {
      recordEventOnce: (() => {
        const seen = new Set<string>();
        return async (src: string, id: string) => (seen.has(`${src}:${id}`) ? false : (seen.add(`${src}:${id}`), true));
      })(),
      resolveOrder: async (ref: string) => (ref === o.orderIdText ? { ordersFoodId: o.food, storeId: storePk } : null),
      // Stands in for the normal acceptance path: the same orders_food write an acceptance makes.
      acceptOrder: async (ord: { ordersFoodId: number }, source: string) => {
        const [r] = await sql`SELECT order_status FROM orders_food WHERE id = ${ord.ordersFoodId}`;
        if (r!.order_status === "ACCEPTED") {
          await sql`UPDATE orders_food SET order_status = 'ACCEPTED', acceptance_source = ${source} WHERE id = ${ord.ordersFoodId}`;
          return "ALREADY_ACCEPTED" as const;
        }
        await accept(ord.ordersFoodId, null, source);
        return "ACCEPTED" as const;
      },
    };
    const rawBody = JSON.stringify({ event_id: `${RUN}-ev1`, event: "order.accepted", pos_order_id: "POS-1", gm_order_id: o.orderIdText });
    const delivery = { rawBody, headers: { "x-mock-pos-signature": hmacHex(secret, rawBody) }, receivedAt: new Date() };
    const out = await processExternalOrderDelivery(mockPosAdapter, delivery, secret, deps);
    assert.deepEqual(out, { result: "ACCEPTANCE_FORWARDED", eventId: `${RUN}-ev1`, acceptance: "ALREADY_ACCEPTED" });
    assert.equal((await processExternalOrderDelivery(mockPosAdapter, delivery, secret, deps)).result, "DUPLICATE_DELIVERY");
    const j = await autoJob(o.core); // asserts exactly one
    const [src] = await sql`SELECT trigger_source FROM kot_print_jobs WHERE id = ${j.id}`;
    assert.equal(src!.trigger_source, "merchant_app", "the first acceptance created the job");
    await park(Number(j.id));
  });

  // ─── Order state, engine liveness and the automatic print window ──────────

  /** Backdates a job (created_at is an identity field: guard triggers off for this one statement). */
  const backdate = (jobId: number, minutes: number, alsoApproval = false) =>
    sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE kot_print_jobs SET created_at = created_at - make_interval(mins => ${minutes}),
                      remote_approved_at = CASE WHEN ${alsoApproval} THEN remote_approved_at - make_interval(mins => ${minutes}) ELSE remote_approved_at END
               WHERE id = ${jobId}`;
    });
  const setOrderStatus = (foodId: number, status: string) => sql`UPDATE orders_food SET order_status = ${status} WHERE id = ${foodId}`;
  const countAttempts = async (jobId: number) =>
    Number((await sql`SELECT count(*)::int AS n FROM kot_print_job_attempts WHERE job_id = ${jobId}`)[0]!.n);
  const countEvents = async (jobId: number) =>
    Number((await sql`SELECT count(*)::int AS n FROM kot_print_job_events WHERE job_id = ${jobId}`)[0]!.n);

  /** An automatic job for a fresh order, put into one pre-dispatch state. */
  const preDispatchJob = async (state: "CREATED" | "WAITING_FOR_PRINTER" | "WAITING_FOR_DEVICE" | "WAITING_FOR_APPROVAL") => {
    await heartbeat(sql, ownerA());
    const o = await acceptAndRoute(state === "WAITING_FOR_APPROVAL" ? DEV_B : DEV_A);
    const now = (await job(o.jobId)).status;
    if (state === "WAITING_FOR_APPROVAL") assert.equal(now, "WAITING_FOR_APPROVAL");
    else {
      assert.equal(now, "CREATED");
      if (state !== "CREATED") {
        await sql`UPDATE kot_print_jobs SET status = ${state},
                         status_reason = ${state === "WAITING_FOR_PRINTER" ? "MANUAL_TEST_STATE" : "PRINTER_DEVICE_OFFLINE"}
                  WHERE id = ${o.jobId}`;
      }
    }
    return o;
  };

  test("order state (D8): unsent automatic jobs are cancelled for every finished or past-the-kitchen status, kept otherwise", async () => {
    const expectReason: Record<string, string> = {
      CANCELLED: "ORDER_CANCELLED",
      DELIVERED: "ORDER_FINISHED",
      RTO: "ORDER_FINISHED",
      READY_FOR_PICKUP: "ORDER_PROGRESSED",
      OUT_FOR_DELIVERY: "ORDER_PROGRESSED",
    };
    const states = ["CREATED", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE", "WAITING_FOR_APPROVAL"] as const;
    for (const orderStatus of [...Object.keys(expectReason), "ACCEPTED", "PREPARING"]) {
      for (const state of states) {
        const o = await preDispatchJob(state);
        if (orderStatus !== "ACCEPTED") await setOrderStatus(o.food, orderStatus);
        await runKotSweep(sql);
        const j = await job(o.jobId);
        const label = `${state} with order ${orderStatus}`;
        if (expectReason[orderStatus]) {
          assert.equal(j.status, "CANCELLED_BEFORE_DISPATCH", label);
          assert.equal(j.status_reason, expectReason[orderStatus], label);
        } else {
          assert.notEqual(j.status, "CANCELLED_BEFORE_DISPATCH", `${label}: the kitchen may still need it`);
          await park(o.jobId);
        }
      }
    }
  });

  test("order state (D8): a job already sent, partial, unknown, failed or done is never cancelled; attempts and events stay", async () => {
    await heartbeat(sql, ownerA());
    const sentTo = async (outcome: "DISPATCHING" | "TRANSPORT_WRITE_COMPLETED" | "PARTIALLY_PRINTED" | "OUTCOME_UNKNOWN" | "FAILED" | "COMPLETED") => {
      const o = await acceptAndRoute(DEV_A);
      if (outcome === "COMPLETED") {
        await printAll(ownerA(), o.jobId);
        return o;
      }
      const c = await claimJob(sql, ownerA(), o.jobId);
      assert.ok(c);
      await reportJob(sql, ownerA(), o.jobId, c.claimGeneration, { type: "DISPATCHING" });
      if (outcome === "DISPATCHING") return o;
      if (outcome === "PARTIALLY_PRINTED") {
        await reportJob(sql, ownerA(), o.jobId, c.claimGeneration, { type: "TICKET_WRITTEN", ticket: "MANAGER" });
        await reportJob(sql, ownerA(), o.jobId, c.claimGeneration, { type: "FINISHED", outcome, ticketsDone: ["MANAGER"] });
      } else if (outcome === "TRANSPORT_WRITE_COMPLETED") {
        for (const t of c.pendingTickets) await reportJob(sql, ownerA(), o.jobId, c.claimGeneration, { type: "TICKET_WRITTEN", ticket: t });
        await reportJob(sql, ownerA(), o.jobId, c.claimGeneration, { type: "FINISHED", outcome, ticketsDone: c.pendingTickets });
      } else {
        await reportJob(sql, ownerA(), o.jobId, c.claimGeneration, { type: "FINISHED", outcome, ticketsDone: [] });
      }
      return o;
    };
    for (const outcome of ["DISPATCHING", "TRANSPORT_WRITE_COMPLETED", "PARTIALLY_PRINTED", "OUTCOME_UNKNOWN", "FAILED", "COMPLETED"] as const) {
      const o = await sentTo(outcome);
      const before = await job(o.jobId);
      const attempts = await countAttempts(o.jobId);
      const events = await countEvents(o.jobId);
      for (const orderStatus of ["READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "DELIVERED", "RTO", "CANCELLED"]) {
        await setOrderStatus(o.food, orderStatus);
        await runKotSweep(sql);
        const after = await job(o.jobId);
        assert.equal(after.status, before.status, `${outcome} with order ${orderStatus}`);
        assert.deepEqual(after.tickets_done, before.tickets_done, `${outcome}: printed tickets stay recorded`);
      }
      assert.equal(await countAttempts(o.jobId), attempts, `${outcome}: attempts kept`);
      assert.ok((await countEvents(o.jobId)) >= events, `${outcome}: events kept`);
      if (outcome === "DISPATCHING") {
        const c = await sql`SELECT claim_generation FROM kot_print_jobs WHERE id = ${o.jobId}`;
        await reportJob(sql, ownerA(), o.jobId, Number(c[0]!.claim_generation), { type: "FINISHED", outcome: "FAILED", ticketsDone: [] });
      }
    }
  });

  test("engine liveness: with no recent sweep an acceptance records no job, and turning the engine on prints nothing older", async () => {
    await sql`UPDATE kot_print_engine_state SET last_sweep_at = now() - interval '11 minutes', alive_since = now() - interval '2 hours'`;
    const offline = await newOrder();
    await accept(offline.food, DEV_A);
    const none = await sql`SELECT id FROM kot_print_jobs WHERE orders_core_id = ${offline.core}`;
    assert.equal(none.length, 0, "engine off: no job, so nothing can print later");
    const [acc] = await sql`SELECT accepted_at FROM orders_food WHERE id = ${offline.food}`;

    await runKotSweep(sql); // the engine comes alive
    const [e1] = await sql`SELECT alive_since, last_sweep_at FROM kot_print_engine_state`;
    assert.ok(new Date(e1!.alive_since as string) > new Date(acc!.accepted_at as string), "alive_since restarts after a gap");
    await runKotSweep(sql);
    const [e2] = await sql`SELECT alive_since FROM kot_print_engine_state`;
    assert.equal(new Date(e2!.alive_since as string).getTime(), new Date(e1!.alive_since as string).getTime(), "no gap: alive_since kept");
    const stillNone = await sql`SELECT id FROM kot_print_jobs WHERE orders_core_id = ${offline.core}`;
    assert.equal(stillNone.length, 0, "the reconcile does not backfill acceptances from before the engine was on");

    const online = await newOrder();
    await accept(online.food, DEV_A);
    const j = await autoJob(online.core); // exactly one
    await park(Number(j.id));
  });

  test("print window: an automatic KOT not sent within the window never prints on its own; a person can still print it", async () => {
    await heartbeat(sql, ownerA());
    // CREATED on the host device, then the window passes before the device claims it.
    const a = await acceptAndRoute(DEV_A);
    assert.equal((await job(a.jobId)).status, "CREATED");
    await backdate(a.jobId, 31);
    const pending = await pendingJobsForDevice(sql, ownerA());
    assert.ok(!pending.some((p) => Number(p.jobId) === a.jobId), "not offered to the device");
    assert.equal(await claimJob(sql, ownerA(), a.jobId), null, "not claimable");
    await runKotSweep(sql);
    let ja = await job(a.jobId);
    assert.equal(ja.status, "WAITING_FOR_APPROVAL");
    assert.equal(ja.status_reason, "AUTO_PRINT_WINDOW_PASSED");
    await runKotSweep(sql);
    assert.equal((await job(a.jobId)).status_reason, "AUTO_PRINT_WINDOW_PASSED", "stays put");
    assert.equal(await kotErr(approveRemotePrint(sql, staffB(), a.jobId, "ONCE")), "403:owner_or_manager_required");
    await approveRemotePrint(sql, managerB(), a.jobId, "ONCE");
    ja = await job(a.jobId);
    assert.equal(ja.status, "CREATED", "a person released it: a fresh window");
    assert.deepEqual((await printAll(ownerA(), a.jobId)).ack, { ok: true, status: "COMPLETED" });

    // Waiting for the host device, which comes back after the window: no automatic print.
    const b = await acceptAndRoute(DEV_A);
    await sql`UPDATE kot_print_jobs SET status = 'WAITING_FOR_DEVICE', status_reason = 'PRINTER_DEVICE_OFFLINE' WHERE id = ${b.jobId}`;
    await backdate(b.jobId, 45);
    await heartbeat(sql, ownerA());
    assert.equal(await claimJob(sql, ownerA(), b.jobId), null);
    await runKotSweep(sql);
    assert.equal((await job(b.jobId)).status_reason, "AUTO_PRINT_WINDOW_PASSED");
    await park(b.jobId);

    // An approval long ago does not carry over: the window counts from the last release.
    const c = await acceptAndRoute(DEV_B);
    await approveRemotePrint(sql, managerB(), c.jobId, "ONCE");
    assert.equal((await job(c.jobId)).status, "CREATED");
    await backdate(c.jobId, 40, true);
    assert.equal(await claimJob(sql, ownerA(), c.jobId), null);
    await runKotSweep(sql);
    assert.equal((await job(c.jobId)).status_reason, "AUTO_PRINT_WINDOW_PASSED");
    await park(c.jobId);

    // Waiting for a printer past the window, then a default printer appears: it asks a person.
    const d = await acceptAndRoute(DEV_A);
    await sql`UPDATE kot_print_jobs SET status = 'WAITING_FOR_PRINTER', status_reason = 'NO_DEFAULT_PRINTER', target_printer_id = NULL, target_device_pk = NULL
              WHERE id = ${d.jobId}`;
    await backdate(d.jobId, 90);
    await runKotSweep(sql); // printerA is the store default
    const jd = await job(d.jobId);
    assert.equal(jd.status, "WAITING_FOR_APPROVAL", "the sweep alone never sends it");
    assert.equal(jd.status_reason, "AUTO_PRINT_WINDOW_PASSED");
    await approveRemotePrint(sql, ownerA(), d.jobId, "ONCE");
    assert.deepEqual((await printAll(ownerA(), d.jobId)).ack, { ok: true, status: "COMPLETED" });

    // Waiting for a printer past the window: a person's retry ("Print on default printer") prints it.
    const e = await acceptAndRoute(DEV_A);
    await sql`UPDATE kot_print_jobs SET status = 'WAITING_FOR_PRINTER', status_reason = 'MANUAL_TEST_STATE', target_printer_id = NULL, target_device_pk = NULL
              WHERE id = ${e.jobId}`;
    await backdate(e.jobId, 90);
    await retryJob(sql, managerB(), e.jobId, { printerId: printerA });
    assert.equal((await job(e.jobId)).status, "CREATED");
    assert.deepEqual((await printAll(ownerA(), e.jobId)).ack, { ok: true, status: "COMPLETED" });

    // A manual reprint was asked for by a person: it has no window.
    const r = await reprintOrder(sql, managerB(), { ordersFoodId: e.food, requestId: `${RUN}-win-reprint`.replace(/[^A-Za-z0-9-]/g, "-") });
    await backdate(Number(r.jobId), 90);
    const rc = await claimJob(sql, ownerA(), Number(r.jobId));
    assert.ok(rc, "a manual reprint stays claimable");
    await reportJob(sql, ownerA(), Number(r.jobId), rc.claimGeneration, { type: "RELEASE", reason: "PRINTER_UNAVAILABLE" });
    await park(Number(r.jobId));
  });

  test("pilot stores (KOT_PRINT_STORES): only listed stores get automatic jobs, from the trigger or the reconcile", async () => {
    const jobsOf = async (core: number) => (await sql`SELECT id FROM kot_print_jobs WHERE orders_core_id = ${core}`).map((r) => Number(r.id));
    try {
      await runKotSweep(sql, { storeIds: [storePk] });
      const [st] = await sql`SELECT store_ids FROM kot_print_engine_state`;
      assert.deepEqual((st!.store_ids as Array<string | number>).map(Number), [storePk], "the sweep records the pilot list");

      const outside = await newOrder(otherStorePk);
      await accept(outside.food, null);
      assert.deepEqual(await jobsOf(outside.core), [], "a store outside the pilot: no job");
      await runKotSweep(sql, { storeIds: [storePk] });
      assert.deepEqual(await jobsOf(outside.core), [], "and the reconcile does not add one");

      const inside = await newOrder();
      await accept(inside.food, DEV_A);
      const ids = await jobsOf(inside.core);
      assert.equal(ids.length, 1, "a pilot store: one job");
      await park(ids[0]!);

      await runKotSweep(sql, { storeIds: [] }); // KOT_PRINT_STORES unset: no store
      const none = await newOrder();
      await accept(none.food, DEV_A);
      assert.deepEqual(await jobsOf(none.core), [], "no store listed: no job anywhere");
    } finally {
      await runKotSweep(sql, { storeIds: null });
    }
    const [st] = await sql`SELECT store_ids FROM kot_print_engine_state`;
    assert.equal(st!.store_ids, null, "all stores again");
  });

  // ─── Printer choice, separate ticket printers, copies, audit (0683) ───
  /** A fresh store with two phones, each hosting one direct (non-simulated) printer. */
  const twoPrinterStore = async (suffix: string) => {
    const [st] = await sql`
      INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code, store_type, latitude, longitude)
      VALUES (${`${RUN}-${suffix}`}, ${parentPk}, ${`Synthetic Kitchen ${suffix}`}, '12 Synthetic Lane', 'Kolkata', 'West Bengal', '700001', 'RESTAURANT', 22.5726, 88.3639)
      RETURNING id`;
    const store = Number(st!.id);
    storePks.push(store);
    const mk = async (n: number, connectionType: "NETWORK" | "BLUETOOTH_CLASSIC" | "SIMULATED") => {
      const a = actor("OWNER", `${RUN}-${suffix}-phone${n}`, store);
      const { devicePk } = await registerDevice(sql, a, { platform: "android", deviceName: `Phone ${n}` });
      await grantRemotePrint(sql, a, devicePk);
      const { printerId } = await upsertPrinter(sql, a, { localKey: `${RUN}-${suffix}-p${n}`, displayName: `Printer ${n}`, connectionType, paperWidthMm: 80 });
      return { a, devicePk, printerId };
    };
    return { store, one: await mk(1, "BLUETOOTH_CLASSIC"), two: await mk(2, "NETWORK"), mk };
  };
  const beat = (d: { a: KotActor; printerId: number }, status: "CONNECTED" | "DISCONNECTED") => heartbeat(sql, d.a, [{ printerId: d.printerId, status }]);
  const autoJobs = (core: number) => sql<JobRow[]>`
    SELECT id, job_kind, status, status_reason, tickets, pending_tickets, tickets_done, claim_generation, target_printer_id, target_device_pk,
           reprint_of_job_id, snapshot FROM kot_print_jobs WHERE orders_core_id = ${core} AND job_kind = 'AUTO_ACCEPT' ORDER BY id`;

  test("no default printer: registered is not connected; the most recently connected printer is used; none → clear reason, job kept", async () => {
    const { store, one, two } = await twoPrinterStore("PICK");
    const o = await acceptAndRoute(null, store);
    let j = await job(o.jobId);
    assert.equal(j.status, "WAITING_FOR_PRINTER");
    assert.equal(j.status_reason, "NO_PRINTER_CONNECTED", "paired or registered printers are not connected printers");

    await beat(one, "CONNECTED");
    await sql`UPDATE store_printers SET last_connected_at = now() - interval '5 minutes' WHERE id = ${one.printerId}`;
    await beat(two, "CONNECTED");
    await runKotSweep(sql);
    j = await job(o.jobId);
    assert.equal(j.status, "CREATED", "the kept job prints once a printer is connected");
    assert.equal(Number(j.target_printer_id), two.printerId, "the most recently connected one");
    assert.ok((await jobEvents(sql, store, o.jobId)).some((e) => e.reason === "ROUTED_TO_LAST_CONNECTED_PRINTER"), "the choice is in the audit trail");
    await beat(one, "CONNECTED");
    assert.equal(Number((await job((await acceptAndRoute(null, store)).jobId)).target_printer_id), two.printerId, "another heartbeat is not a new connection");

    // The chosen printer goes away before anything was sent: the waiting job moves to the connected one.
    const c = await claimJob(sql, two.a, o.jobId);
    assert.equal((await reportJob(sql, two.a, o.jobId, c!.claimGeneration, { type: "RELEASE", reason: "PRINTER_UNAVAILABLE", errorCode: "OUT_OF_RANGE" })).ok, true);
    await runKotSweep(sql);
    assert.equal(Number((await job(o.jobId)).target_printer_id), one.printerId);
    await printAll(one.a, o.jobId);

    // Both away, then the one that printed last comes back first.
    await beat(one, "DISCONNECTED");
    await beat(two, "DISCONNECTED");
    const o2 = await acceptAndRoute(null, store);
    assert.equal((await job(o2.jobId)).status, "WAITING_FOR_PRINTER");
    await beat(one, "CONNECTED");
    await runKotSweep(sql);
    assert.equal(Number((await job(o2.jobId)).target_printer_id), one.printerId);
  });

  test("no silent switch while printing: a job being sent, or of unknown outcome, never moves to another printer", async () => {
    const { store, one, two } = await twoPrinterStore("MID");
    await beat(one, "CONNECTED");
    const o = await acceptAndRoute(null, store);
    const c = await claimJob(sql, one.a, o.jobId);
    await reportJob(sql, one.a, o.jobId, c!.claimGeneration, { type: "DISPATCHING" });
    await beat(one, "DISCONNECTED");
    await beat(two, "CONNECTED");
    await runKotSweep(sql);
    let j = await job(o.jobId);
    assert.equal(j.status, "DISPATCHING");
    assert.equal(Number(j.target_printer_id), one.printerId);
    await sql`UPDATE kot_print_jobs SET lease_expires_at = now() - interval '1 second' WHERE id = ${o.jobId}`;
    await runKotSweep(sql);
    await runKotSweep(sql);
    j = await job(o.jobId);
    assert.equal(j.status, "OUTCOME_UNKNOWN", "recorded as uncertain, not printed again");
    assert.equal(await claimJob(sql, two.a, o.jobId), null);
  });

  test("explicit default: used even when another printer connected later, and waited for when it is away", async () => {
    const { store, one, two } = await twoPrinterStore("DEF");
    await beat(one, "CONNECTED");
    await beat(two, "CONNECTED");
    await updateSettings(sql, one.a, { defaultPrinterId: one.printerId });
    assert.equal(Number((await job((await acceptAndRoute(null, store)).jobId)).target_printer_id), one.printerId);
    const o = await acceptAndRoute(null, store);
    const c = await claimJob(sql, one.a, o.jobId);
    await reportJob(sql, one.a, o.jobId, c!.claimGeneration, { type: "RELEASE", reason: "PRINTER_UNAVAILABLE", errorCode: "PAPER_OUT" });
    await runKotSweep(sql);
    const j = await job(o.jobId);
    assert.equal(j.status, "WAITING_FOR_PRINTER");
    assert.equal(j.status_reason, "PAPER_OUT", "the reason is shown");
    assert.equal(Number(j.target_printer_id), one.printerId);
    assert.equal((await getSettings(sql, store)).defaultPrinterId, one.printerId, "the choice is kept on the server");
  });

  test("a simulated printer is never chosen by itself", async () => {
    const { store, mk } = await twoPrinterStore("SIM");
    await beat(await mk(3, "SIMULATED"), "CONNECTED");
    assert.equal((await job((await acceptAndRoute(null, store)).jobId)).status, "WAITING_FOR_PRINTER");
  });

  test("separate printers: one automatic job per ticket, independent of each other, never doubled", async () => {
    const { store, one, two } = await twoPrinterStore("SPLIT");
    await beat(one, "CONNECTED");
    await beat(two, "CONNECTED");
    await updateSettings(sql, one.a, { defaultPrinterId: one.printerId, kitchenPrinterId: two.printerId, kitchenCopies: 2 });
    const o = await newOrder(store);
    await accept(o.food, null, "partner_website");
    // Repeated acceptance events.
    await sql`UPDATE orders_food SET order_status = 'PREPARING' WHERE id = ${o.food}`;
    await sql`UPDATE orders_food SET order_status = 'ACCEPTED' WHERE id = ${o.food}`;
    await runKotSweep(sql);
    let jobs = await autoJobs(o.core);
    assert.deepEqual(jobs.map((x) => [x.tickets, Number(x.target_printer_id)]), [[["MANAGER"], one.printerId], [["KITCHEN"], two.printerId]]);

    // The counter printer is out of paper: the kitchen ticket still prints.
    const m = await claimJob(sql, one.a, Number(jobs[0]!.id));
    await reportJob(sql, one.a, Number(jobs[0]!.id), m!.claimGeneration, { type: "RELEASE", reason: "PRINTER_UNAVAILABLE", errorCode: "PAPER_OUT" });
    const { claim } = await printAll(two.a, Number(jobs[1]!.id));
    assert.deepEqual(claim.tickets, ["KITCHEN"]);
    assert.deepEqual(claim.copies, { MANAGER: 1, KITCHEN: 2 });
    jobs = await autoJobs(o.core);
    assert.deepEqual(jobs.map((x) => x.status), ["WAITING_FOR_PRINTER", "COMPLETED"]);

    // The database itself refuses a second automatic job holding either ticket.
    for (const t of [["MANAGER"], ["KITCHEN"], ["MANAGER", "KITCHEN"]]) {
      await assert.rejects(
        sql`INSERT INTO kot_print_jobs (store_id, orders_core_id, orders_food_id, job_kind, trigger_source, idempotency_key, tickets, pending_tickets)
            VALUES (${store}, ${o.core}, ${o.food}, 'AUTO_ACCEPT', 'test', ${`dup:${o.core}:${t.join("-")}`}, ${t}::text[], ${t}::text[])`,
        /duplicate key/,
      );
    }

    // A full reprint goes to both printers, one copy each; a double tap adds nothing.
    const r1 = await reprintOrder(sql, one.a, { ordersFoodId: o.food, requestId: "split-reprint-1" });
    const r2 = await reprintOrder(sql, one.a, { ordersFoodId: o.food, requestId: "split-reprint-1" });
    assert.equal(r1.jobIds.length, 2);
    assert.deepEqual(r2.jobIds, r1.jobIds);
    const k = await claimJob(sql, two.a, Number(r1.jobIds[1]));
    assert.equal(k!.reprint, true);
    assert.deepEqual(k!.copies, { MANAGER: 1, KITCHEN: 1 });

    // Removing a printer clears it from the settings; the other choice stays.
    await removePrinter(sql, one.a, two.printerId);
    const s = await getSettings(sql, store);
    assert.equal(s.kitchenPrinterId, null);
    assert.equal(s.defaultPrinterId, one.printerId);
  });

  test("separate printers: an acceptance the trigger missed is repaired as two jobs; one ticket off means one job on its own printer", async () => {
    const { store, one, two } = await twoPrinterStore("RECON");
    await beat(one, "CONNECTED");
    await beat(two, "CONNECTED");
    await updateSettings(sql, one.a, { managerPrinterId: one.printerId, kitchenPrinterId: two.printerId });
    await sql`UPDATE store_print_settings SET updated_at = now() - interval '1 hour' WHERE store_id = ${store}`;
    const o = await newOrder(store);
    await sql`ALTER TABLE orders_food DISABLE TRIGGER gm_kot_enqueue_on_accept_upd`;
    try {
      await accept(o.food, null);
    } finally {
      await sql`ALTER TABLE orders_food ENABLE TRIGGER gm_kot_enqueue_on_accept_upd`;
    }
    assert.equal((await autoJobs(o.core)).length, 0);
    await sql`UPDATE kot_print_engine_state SET alive_since = now() - interval '5 minutes'`;
    await runKotSweep(sql);
    await runKotSweep(sql);
    assert.deepEqual((await autoJobs(o.core)).map((x) => [x.tickets[0], Number(x.target_printer_id)]), [["MANAGER", one.printerId], ["KITCHEN", two.printerId]]);

    await updateSettings(sql, one.a, { managerTicketEnabled: false });
    const k = await newOrder(store);
    await accept(k.food, null);
    await runKotSweep(sql);
    assert.deepEqual((await autoJobs(k.core)).map((x) => [x.tickets, Number(x.target_printer_id)]), [[["KITCHEN"], two.printerId]]);
  });

  test("two orders accepted at the same moment: each prints both tickets once, and two phones cannot both take one", async () => {
    const { store, one } = await twoPrinterStore("RAPID");
    await beat(one, "CONNECTED");
    const secondLogin = actor("OWNER", `${RUN}-RAPID-phone2`, store); // another phone signed in to the same account
    const [x, y] = [await newOrder(store), await newOrder(store)];
    await Promise.all([accept(x.food, null), accept(y.food, null)]);
    await runKotSweep(sql);
    for (const o of [x, y]) {
      const jobs = await autoJobs(o.core);
      assert.equal(jobs.length, 1);
      const claims = await Promise.all([claimJob(sql, one.a, Number(jobs[0]!.id)), claimJob(sql, secondLogin, Number(jobs[0]!.id))]);
      assert.equal(claims.filter(Boolean).length, 1);
      const c = claims.find(Boolean)!;
      await reportJob(sql, one.a, Number(jobs[0]!.id), c.claimGeneration, { type: "DISPATCHING" });
      await reportJob(sql, one.a, Number(jobs[0]!.id), c.claimGeneration, { type: "FINISHED", outcome: "TRANSPORT_WRITE_COMPLETED", ticketsDone: ["MANAGER", "KITCHEN"] });
      assert.deepEqual((await job(jobs[0]!.id)).tickets_done, ["MANAGER", "KITCHEN"]);
    }
  });

  test("audit: each attempt keeps device, printer, transport, times, tickets and the failure; no order content; store-scoped", async () => {
    const { store, one } = await twoPrinterStore("AUDIT");
    await beat(one, "CONNECTED");
    const o = await acceptAndRoute(null, store);
    const c1 = await claimJob(sql, one.a, o.jobId);
    await reportJob(sql, one.a, o.jobId, c1!.claimGeneration, { type: "DISPATCHING" });
    await reportJob(sql, one.a, o.jobId, c1!.claimGeneration, { type: "FINISHED", outcome: "PARTIALLY_PRINTED", ticketsDone: ["MANAGER"], errorCode: "WRITE_FAILED" });
    await retryJob(sql, one.a, o.jobId, { acknowledgeDuplicateRisk: true, useConfiguredPrinter: true });
    await printAll(one.a, o.jobId);
    const at = await jobAttempts(sql, store, o.jobId);
    assert.deepEqual(at.map((a) => [a.attemptNo, a.deviceId, a.printerId, a.transport, a.ticketsRequested, a.errorCode]), [
      [1, one.devicePk, one.printerId, "BLUETOOTH_CLASSIC", ["MANAGER", "KITCHEN"], "WRITE_FAILED"],
      [2, one.devicePk, one.printerId, "BLUETOOTH_CLASSIC", ["KITCHEN"], null],
    ]);
    for (const a of at) assert.ok(a.claimedAt && a.sendStartedAt && a.finishedAt);
    assert.ok(!JSON.stringify(at).includes(CUSTOMER_PHONE));
    assert.deepEqual(await jobAttempts(sql, storePk, o.jobId), [], "another store sees nothing");
    const [row] = await listJobs(sql, store, { limit: 1 });
    assert.equal(row!.transport, "BLUETOOTH_CLASSIC");
    assert.equal(row!.printerId, one.printerId);
  });

  test("printer profile saved on the server reaches the claiming device; an offline phone's printer is not shown as connected", async () => {
    const { store, one } = await twoPrinterStore("PROF");
    await beat(one, "CONNECTED");
    const profile = { paperWidthMm: 80 as const, columns: 42, density: 2, feedLines: 6 };
    await updatePrinter(sql, actor("OWNER", `${RUN}-website`, store), one.printerId, { profile });
    assert.equal(await kotErr(updatePrinter(sql, one.a, one.printerId, { paperWidthMm: 58, profile })), "400:invalid_request");
    const o = await acceptAndRoute(null, store);
    const c = await claimJob(sql, one.a, o.jobId);
    assert.deepEqual((c!.capabilities as { profile: unknown }).profile, profile);
    assert.equal((await listPrinters(sql, store)).find((p) => p.id === one.printerId)!.status, "CONNECTED");
    await sql`UPDATE store_print_devices SET last_heartbeat_at = now() - interval '10 minutes' WHERE id = ${one.devicePk}`;
    const away = (await listPrinters(sql, store)).find((p) => p.id === one.printerId)!;
    assert.equal(away.status, "UNKNOWN");
    assert.match(away.statusDetail!, /offline/);
  });

  test("the Auto Print KOT ticket choice and the engine settings are one setting, and one ticket always stays on", async () => {
    const { store, one } = await twoPrinterStore("TOGG");
    await sql`DELETE FROM store_print_settings WHERE store_id = ${store}`;
    assert.deepEqual(await readTicketToggles(sql, store), { merchantTicket: true, kitchenTicket: true }, "never chosen: both");
    assert.deepEqual(await saveTicketToggles(sql, store, { kitchenTicket: false }, "test"), { merchantTicket: true, kitchenTicket: false });
    assert.equal((await getSettings(sql, store)).kitchenTicketEnabled, false, "the engine sees it");
    assert.equal(await saveTicketToggles(sql, store, { merchantTicket: false }, "test"), null, "both off is refused");
    await updateSettings(sql, actor("OWNER", one.a.deviceId, store), { defaultPrinterId: one.printerId });
    assert.deepEqual(await saveTicketToggles(sql, store, { merchantTicket: false, kitchenTicket: true }, "test"), { merchantTicket: false, kitchenTicket: true });
    assert.equal((await getSettings(sql, store)).defaultPrinterId, one.printerId, "other settings are kept");
  });
});
