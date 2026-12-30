/**
 * KOT print engine HTTP API on REAL PostgreSQL (migration 0678): the real Fastify routes and the
 * real auth plugin with locally signed test tokens. Synthetic data only.
 *
 * Proves at the HTTP boundary:
 *   - the feature flag: every route answers 503 kot_print_engine_disabled while it is off;
 *   - authentication and store scope: no token / customer token → 401; another merchant's store →
 *     404; a manager or staff member scoped to one store cannot reach a sibling store → 403;
 *   - strict request bodies (unknown fields, bad claim generation) → 400, never a 500;
 *   - the full device flow over HTTP (register, add printer, default printer, accept, sweep routes,
 *     poll, claim, report, history), and that only /claim returns ticket content;
 *   - reprint permission by role.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/kot-print/kot-print-routes.pg.test.ts
 */
// First: local-only environment for the backend modules below (see the file).
import "../../../test-support/pg-test-env.js";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import Fastify, { type FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import type { Sql } from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";
/** PGlite (local harness) serves one connection; CI's PostgreSQL gets real concurrency. */
const POOL = Math.max(1, Number(process.env.KOT_PG_POOL ?? 6) || 6);
/** Must match test-support/pg-test-env.ts. */
const JWT_SECRET = "dev-jwt-secret-for-local-tests-only-0123456789";

const RUN = `KR${Date.now().toString(36).toUpperCase()}`;
/** Same shape as the merchant app's id (lib/merchantDeviceId.ts): merchant_<time36>_<random>. */
const DEVICE = `merchant_${Date.now().toString(36)}_${RUN.toLowerCase().slice(-10)}`;
const MANAGER_STAFF_ID = 990001;
const STAFF_STAFF_ID = 990002;

type Res = { statusCode: number; json: () => any };

describe("KOT print engine HTTP API on real PostgreSQL", { skip }, () => {
  let app: FastifyInstance;
  let sql: Sql;
  let runKotSweep: (sql: Sql) => Promise<unknown>;
  const ids = { parent: 0, otherParent: 0, s1: 0, s2: 0, foreign: 0, cores: [] as number[] };
  const subs = { owner: `${RUN}-OWNER`, other: `${RUN}-OTHER` };
  let ownerToken = "";
  let managerS1Token = "";
  let staffS1Token = "";
  let otherOwnerToken = "";
  let customerToken = "";

  const sign = (sub: string, claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(new TextEncoder().encode(JWT_SECRET));

  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, opts: { token?: string; body?: unknown; device?: string } = {}) =>
    app.inject({
      method,
      url: `/v1/merchant-partner${url}`,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.device ? { "x-gm-device-id": opts.device } : {}),
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(opts.body !== undefined ? { payload: JSON.stringify(opts.body) } : {}),
    }) as Promise<Res>;

  const newAcceptedOrder = async (store: number, onDevice: string | null) => {
    const orderIdText = `${RUN}${String(ids.cores.length + 1).padStart(3, "0")}`;
    const core = await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path = public, extensions`;
      const [c] = await tx`
        INSERT INTO orders_core (order_id, order_type, merchant_store_id, merchant_parent_id,
          pickup_address_raw, pickup_lat, pickup_lon, drop_address_raw, drop_lat, drop_lon,
          current_status, grand_total, item_total, placed_at, checkout_metadata)
        VALUES (${orderIdText}, 'food', ${store}, ${ids.parent},
          'Synthetic pickup', 22.5726, 88.3639, 'Synthetic drop', 22.58, 88.37,
          'CREATED', 150, 140, now(), '{}'::jsonb)
        RETURNING id`;
      await tx`INSERT INTO orders_core_items (order_id, menu_item_id, item_name, quantity, base_price, total_price, veg_nonveg)
               VALUES (${orderIdText}, 1, 'Synthetic Dosa', 1, 140, 140, 'veg')`;
      return Number(c!.id);
    });
    ids.cores.push(core);
    const [f] = await sql`SELECT id FROM orders_food WHERE order_id = ${core}`;
    await sql`UPDATE orders_food SET order_status = 'ACCEPTED', accepted_at = now(), acceptance_source = 'merchant_app',
                     decision_device_id = ${onDevice} WHERE id = ${f!.id}`;
    const [j] = await sql`SELECT id FROM kot_print_jobs WHERE orders_core_id = ${core} AND job_kind = 'AUTO_ACCEPT'`;
    return { core, food: Number(f!.id), jobId: Number(j!.id) };
  };

  before(async () => {
    process.env.DATABASE_POOL_MAX = String(POOL);
    process.env.KOT_PRINT_ENGINE = "on";
    process.env.KOT_PRINT_STORES = "all";
    const db = await import("../../db/client.js");
    sql = db.getSql() as unknown as Sql; // one pool shared with the routes (the local harness allows one connection)
    const [m] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.kot_print_jobs') AS j`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(m?.j, "migration 0678 is not applied (kot_print_jobs missing)");
    // The acceptance trigger records jobs only while the engine sweep is alive (0678 liveness gate).
    await sql`INSERT INTO kot_print_engine_state (id, last_sweep_at, alive_since) VALUES (true, now(), now())
              ON CONFLICT (id) DO UPDATE SET last_sweep_at = now(), store_ids = NULL`;

    const mkParent = async (sub: string, phoneTail: string) => {
      const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
                            VALUES (${sub}, 'Synthetic Parent', 'Synthetic Owner', ${`7${phoneTail}`}) RETURNING id`;
      return Number(p!.id);
    };
    const tail = String(Date.now()).slice(-8);
    ids.parent = await mkParent(subs.owner, `${tail}1`);
    ids.otherParent = await mkParent(subs.other, `${tail}2`);
    const mkStore = async (parent: number, suffix: string) => {
      const [s] = await sql`
        INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code, store_type, latitude, longitude)
        VALUES (${`${RUN}-${suffix}`}, ${parent}, ${`Synthetic ${suffix}`}, '1 Synthetic Road', 'Kolkata', 'West Bengal', '700001',
                'RESTAURANT', 22.5726, 88.3639)
        RETURNING id`;
      return Number(s!.id);
    };
    ids.s1 = await mkStore(ids.parent, "S1");
    ids.s2 = await mkStore(ids.parent, "S2");
    ids.foreign = await mkStore(ids.otherParent, "F1");

    ownerToken = await sign(subs.owner, { role: "merchant", merchant_access_role: "OWNER" });
    otherOwnerToken = await sign(subs.other, { role: "merchant", merchant_access_role: "OWNER" });
    managerS1Token = await sign(subs.owner, { role: "merchant", merchant_access_role: "MANAGER", merchant_staff_id: MANAGER_STAFF_ID, merchant_store_id: ids.s1 });
    staffS1Token = await sign(subs.owner, { role: "merchant", merchant_access_role: "STAFF", merchant_staff_id: STAFF_STAFF_ID, merchant_store_id: ids.s1 });
    customerToken = await sign(`${RUN}-customer`, { role: "customer" });

    ({ runKotSweep } = (await import("./kot-print.service.js")) as unknown as { runKotSweep: (sql: Sql) => Promise<unknown> });
    const { kotPrintRoutes } = await import("./kot-print.routes.js");
    app = Fastify({ logger: process.env.KOT_TEST_LOG === "1" ? { level: "error" } : false });
    await app.register(kotPrintRoutes, { prefix: "/v1" });
    await app.ready();
    // store_staff is not in every schema: mark the synthetic staff sessions active in the cache the auth plugin reads first.
    // Written last: the entries live 30 s, and loading the routes can take longer than that on a slow machine.
    const { writeMerchantStaffActiveCache } = await import("../../lib/merchant-staff-session.js");
    writeMerchantStaffActiveCache(MANAGER_STAFF_ID, true);
    writeMerchantStaffActiveCache(STAFF_STAFF_ID, true);
  });

  after(async () => {
    try {
      await app?.close();
      if (sql) {
        for (const core of ids.cores) {
          await sql`DELETE FROM orders_food WHERE order_id = ${core}`.catch(() => undefined);
          await sql`DELETE FROM orders_core_items WHERE order_id = (SELECT order_id FROM orders_core WHERE id = ${core})`.catch(() => undefined);
          await sql`DELETE FROM orders_core WHERE id = ${core}`.catch(() => undefined);
        }
        for (const s of [ids.s1, ids.s2, ids.foreign]) await sql`DELETE FROM merchant_stores WHERE id = ${s}`.catch(() => undefined);
        for (const p of [ids.parent, ids.otherParent]) await sql`DELETE FROM merchant_parents WHERE id = ${p}`.catch(() => undefined);
      }
    } finally {
      delete process.env.KOT_PRINT_ENGINE;
      delete process.env.KOT_PRINT_STORES;
      const { resetDbPoolAsync } = await import("../../db/client.js");
      await resetDbPoolAsync().catch(() => undefined);
    }
  });

  test("feature flag off: every route answers 503 and touches nothing", async () => {
    process.env.KOT_PRINT_ENGINE = "off";
    try {
      for (const [method, url] of [
        ["GET", `/stores/${ids.s1}/print/overview`],
        ["POST", `/stores/${ids.s1}/print/devices/register`],
        ["GET", `/stores/${ids.s1}/print/device/jobs`],
      ] as const) {
        const r = await call(method, url, { token: ownerToken, device: DEVICE, body: method === "POST" ? { platform: "simulator" } : undefined });
        assert.equal(r.statusCode, 503, url);
        assert.equal(r.json().error, "kot_print_engine_disabled");
      }
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM store_print_devices WHERE store_id = ${ids.s1}`;
      assert.equal(n, 0);
    } finally {
      process.env.KOT_PRINT_ENGINE = "on";
    }
  });

  test("pilot stores: a store not in KOT_PRINT_STORES answers 503 like the engine being off; unset means no store", async () => {
    try {
      process.env.KOT_PRINT_STORES = String(ids.s2);
      const out = await call("GET", `/stores/${ids.s1}/print/overview`, { token: ownerToken });
      assert.equal(out.statusCode, 503);
      assert.equal(out.json().error, "kot_print_engine_disabled");
      assert.equal((await call("GET", `/stores/${ids.s2}/print/overview`, { token: ownerToken })).statusCode, 200, "the listed store works");
      delete process.env.KOT_PRINT_STORES;
      assert.equal((await call("GET", `/stores/${ids.s2}/print/overview`, { token: ownerToken })).statusCode, 503, "unset: no store");
      process.env.KOT_PRINT_STORES = "12,abc";
      assert.equal((await call("GET", `/stores/${ids.s2}/print/overview`, { token: ownerToken })).statusCode, 503, "invalid list: no store");
    } finally {
      process.env.KOT_PRINT_STORES = "all";
    }
  });

  test("authentication and store scope", async () => {
    assert.equal((await call("GET", `/stores/${ids.s1}/print/overview`)).statusCode, 401);
    assert.equal((await call("GET", `/stores/${ids.s1}/print/overview`, { token: customerToken })).statusCode, 401);
    const foreign = await call("GET", `/stores/${ids.foreign}/print/overview`, { token: ownerToken });
    assert.equal(foreign.statusCode, 404, "another merchant's store");
    assert.equal(foreign.json().error, "store_not_found");
    assert.equal((await call("GET", `/stores/${ids.s1}/print/overview`, { token: otherOwnerToken })).statusCode, 404);
    assert.equal((await call("GET", `/stores/abc/print/overview`, { token: ownerToken })).statusCode, 400);
    const sibling = await call("GET", `/stores/${ids.s2}/print/overview`, { token: managerS1Token });
    assert.equal(sibling.statusCode, 403, "a scoped manager cannot reach a sibling store");
    assert.equal(sibling.json().error, "store_not_in_scope");
    assert.equal((await call("GET", `/stores/${ids.s2}/print/jobs`, { token: staffS1Token })).statusCode, 403);
    const own = await call("GET", `/stores/${ids.s1}/print/overview`, { token: managerS1Token });
    assert.equal(own.statusCode, 200);
    assert.equal(own.json().role, "MANAGER");
    assert.equal((await call("GET", `/stores/${ids.s2}/print/overview`, { token: ownerToken })).statusCode, 200, "the owner reaches every store of the account");
  });

  test("device flow over HTTP; only /claim returns ticket content", async () => {
    const noDevice = await call("POST", `/stores/${ids.s1}/print/devices/register`, { token: ownerToken, body: { platform: "simulator" } });
    assert.equal(noDevice.statusCode, 400);
    assert.equal(noDevice.json().error, "device_id_required");
    const extra = await call("POST", `/stores/${ids.s1}/print/devices/register`, { token: ownerToken, device: DEVICE, body: { platform: "simulator", admin: true } });
    assert.equal(extra.statusCode, 400, "unknown body fields are refused");
    assert.equal(extra.json().error, "invalid_request");

    const reg = await call("POST", `/stores/${ids.s1}/print/devices/register`, { token: ownerToken, device: DEVICE, body: { platform: "simulator", deviceName: "HTTP test device" } });
    assert.equal(reg.statusCode, 200);
    const devicePk = reg.json().devicePk as number;
    const printer = await call("POST", `/stores/${ids.s1}/print/printers`, {
      token: ownerToken,
      device: DEVICE,
      body: { localKey: `${RUN}-sim-key`, displayName: "Simulated", connectionType: "SIMULATED", paperWidthMm: 80, status: "CONNECTED" },
    });
    assert.equal(printer.statusCode, 200);
    const printerId = printer.json().printerId as number;
    assert.equal((await call("PUT", `/stores/${ids.s1}/print/settings`, { token: staffS1Token, body: { defaultPrinterId: printerId } })).statusCode, 403);
    const set = await call("PUT", `/stores/${ids.s1}/print/settings`, { token: ownerToken, body: { defaultPrinterId: printerId } });
    assert.equal(set.statusCode, 200);
    assert.equal(set.json().settings.defaultPrinterId, printerId);

    const ov = (await call("GET", `/stores/${ids.s1}/print/overview`, { token: ownerToken, device: DEVICE })).json();
    assert.equal(ov.thisDeviceId, devicePk);
    assert.equal(ov.printers[0].isDefault, true);

    const o = await newAcceptedOrder(ids.s1, DEVICE);
    await runKotSweep(sql); // the backend tick routes new jobs
    const poll = await call("GET", `/stores/${ids.s1}/print/device/jobs`, { token: ownerToken, device: DEVICE });
    assert.equal(poll.statusCode, 200);
    assert.ok(poll.json().jobs.some((j: { jobId: string }) => j.jobId === String(o.jobId)));
    assert.doesNotMatch(JSON.stringify(poll.json()), /snapshot|customer/i, "polling returns ids only");

    const claim = await call("POST", `/stores/${ids.s1}/print/device/jobs/${o.jobId}/claim`, { token: ownerToken, device: DEVICE });
    assert.equal(claim.statusCode, 200);
    const job = claim.json().job;
    assert.equal(job.claimGeneration, 1);
    assert.equal(job.paperWidthMm, 80);
    assert.equal(job.snapshot.order.ordersCoreId, o.core, "the claiming device receives the ticket snapshot");
    const again = await call("POST", `/stores/${ids.s1}/print/device/jobs/${o.jobId}/claim`, { token: ownerToken, device: DEVICE });
    assert.equal(again.json().job, null, "a claimed job cannot be claimed twice");

    const badGen = await call("POST", `/stores/${ids.s1}/print/device/jobs/${o.jobId}/report`, { token: ownerToken, device: DEVICE, body: { claimGeneration: 0, report: { type: "DISPATCHING" } } });
    assert.equal(badGen.statusCode, 400);
    const report = (body: unknown) => call("POST", `/stores/${ids.s1}/print/device/jobs/${o.jobId}/report`, { token: ownerToken, device: DEVICE, body });
    assert.deepEqual((await report({ claimGeneration: 1, report: { type: "DISPATCHING" } })).json(), { ok: true, status: "DISPATCHING" });
    assert.equal((await report({ claimGeneration: 1, report: { type: "TICKET_WRITTEN", ticket: "MANAGER" } })).json().ok, true);
    assert.equal((await report({ claimGeneration: 1, report: { type: "TICKET_WRITTEN", ticket: "KITCHEN" } })).json().ok, true);
    assert.deepEqual(
      (await report({ claimGeneration: 1, report: { type: "FINISHED", outcome: "PRINTER_ACKNOWLEDGED", ticketsDone: ["MANAGER", "KITCHEN"] } })).json(),
      { ok: true, status: "COMPLETED" },
    );

    const hist = await call("GET", `/stores/${ids.s1}/print/jobs?orders_food_id=${o.food}`, { token: staffS1Token });
    assert.equal(hist.statusCode, 200);
    assert.equal(hist.json().jobs[0].status, "COMPLETED");
    assert.doesNotMatch(JSON.stringify(hist.json()), /snapshot|customerName|customerPhone|pickupOtp|pickupToken|amountPaise/);
    const ev = await call("GET", `/stores/${ids.s1}/print/jobs/${o.jobId}/events`, { token: ownerToken });
    assert.deepEqual(ev.json().events.map((e: { to: string }) => e.to), ["CREATED", "CLAIMED", "DISPATCHING", "PRINTER_ACKNOWLEDGED", "COMPLETED"]);

    // Reprint by role: manager yes, staff no (staff_can_reprint defaults to false).
    const rp = await call("POST", `/stores/${ids.s1}/print/reprint`, { token: managerS1Token, body: { ordersFoodId: o.food, requestId: `${RUN}-rp-1` } });
    assert.equal(rp.statusCode, 200);
    const rpStaff = await call("POST", `/stores/${ids.s1}/print/reprint`, { token: staffS1Token, body: { ordersFoodId: o.food, requestId: `${RUN}-rp-2` } });
    assert.equal(rpStaff.statusCode, 403);
    assert.equal(rpStaff.json().error, "reprint_not_allowed");
    const rpExtra = await call("POST", `/stores/${ids.s1}/print/reprint`, { token: managerS1Token, body: { ordersFoodId: o.food, requestId: `${RUN}-rp-3`, jobKind: "AUTO_ACCEPT" } });
    assert.equal(rpExtra.statusCode, 400, "a client cannot ask for an automatic job");
    const cancel = await call("POST", `/stores/${ids.s1}/print/jobs/${rp.json().jobId}/cancel`, { token: managerS1Token });
    assert.equal(cancel.statusCode, 200);
  });

  test("printer edit: owner/manager rename and paper width, staff refused, store-scoped, strict body; capabilities listed", async () => {
    const reg = await call("POST", `/stores/${ids.s1}/print/devices/register`, { token: ownerToken, device: DEVICE, body: { platform: "simulator" } });
    assert.equal(reg.statusCode, 200);
    const caps = { profile: { paperWidthMm: 58, columns: 32, dotsPerLine: 384, cut: "none", qr: "raster", unicodeRaster: true }, statusQueries: false };
    const add = await call("POST", `/stores/${ids.s1}/print/printers`, {
      token: ownerToken,
      device: DEVICE,
      body: { localKey: `${RUN}-edit-key`, displayName: "Counter BT", connectionType: "BLUETOOTH_CLASSIC", paperWidthMm: 58, capabilities: caps },
    });
    assert.equal(add.statusCode, 200);
    const printerId = add.json().printerId as number;
    const url = `/stores/${ids.s1}/print/printers/${printerId}`;

    assert.equal((await call("PUT", url, { token: staffS1Token, body: { displayName: "Staff rename" } })).statusCode, 403);
    assert.equal((await call("PUT", `/stores/${ids.s2}/print/printers/${printerId}`, { token: ownerToken, body: { displayName: "Wrong store" } })).statusCode, 404);
    assert.equal((await call("PUT", url, { token: otherOwnerToken, body: { displayName: "Other merchant" } })).statusCode, 404);
    assert.equal((await call("PUT", url, { token: ownerToken, body: {} })).statusCode, 400, "nothing to change");
    assert.equal((await call("PUT", url, { token: ownerToken, body: { displayName: "   " } })).statusCode, 400);
    assert.equal((await call("PUT", url, { token: ownerToken, body: { paperWidthMm: 76 } })).statusCode, 400);
    assert.equal((await call("PUT", url, { token: ownerToken, body: { displayName: "X", connectionType: "NETWORK" } })).statusCode, 400, "only name and width are editable");

    const rename = await call("PUT", url, { token: managerS1Token, body: { displayName: "Kitchen printer" } });
    assert.equal(rename.statusCode, 200);
    const width = await call("PUT", url, { token: ownerToken, body: { paperWidthMm: 80 } });
    assert.equal(width.statusCode, 200);

    const ov = (await call("GET", `/stores/${ids.s1}/print/overview`, { token: staffS1Token })).json();
    const p = ov.printers.find((x: { id: number }) => x.id === printerId);
    assert.equal(p.displayName, "Kitchen printer", "rename kept when only the width changed");
    assert.equal(p.paperWidthMm, 80);
    assert.equal(p.connectionType, "BLUETOOTH_CLASSIC");
    assert.deepEqual(p.capabilities, caps, "the host device's capability report is returned as an object");

    const tooBig = await call("POST", `/stores/${ids.s1}/print/printers`, {
      token: ownerToken,
      device: DEVICE,
      body: { localKey: `${RUN}-big-key`, displayName: "Big", connectionType: "USB", paperWidthMm: 80, capabilities: { blob: "x".repeat(5000) } },
    });
    assert.equal(tooBig.statusCode, 400, "capability reports are size-limited");

    assert.equal((await call("DELETE", url, { token: ownerToken })).statusCode, 200);
    assert.equal((await call("PUT", url, { token: ownerToken, body: { displayName: "Gone" } })).statusCode, 404, "a removed printer cannot be edited");
  });

  test("Partner Site internal scope: secret required, actor from headers, VIEWER read-only, roles enforced", async () => {
    const internal = (method: "GET" | "POST" | "PUT", url: string, headers: Record<string, string>, body?: unknown) =>
      app.inject({
        method,
        url: `/v1/internal/kot-print${url}`,
        headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
      }) as Promise<Res>;
    const SECRET = "dev-internal-token-for-local-tests-only"; // test-support/pg-test-env.ts
    const as = (role: string, extra: Record<string, string> = {}) => ({ "x-internal-secret": SECRET, "x-gm-actor-sub": "synthetic-partner-user", "x-gm-actor-role": role, ...extra });

    assert.equal((await internal("GET", `/stores/${ids.s1}/print/overview`, {})).statusCode, 401, "no secret");
    assert.equal((await internal("GET", `/stores/${ids.s1}/print/overview`, { ...as("OWNER"), "x-internal-secret": "wrong-secret-value" })).statusCode, 401);
    assert.equal((await internal("GET", `/stores/${ids.s1}/print/overview`, { "x-internal-secret": SECRET })).statusCode, 400, "actor headers required");
    assert.equal((await internal("GET", `/stores/${ids.s1}/print/overview`, as("ROOT"))).statusCode, 400, "unknown role");

    const ov = await internal("GET", `/stores/${ids.s1}/print/overview`, as("OWNER"));
    assert.equal(ov.statusCode, 200);
    assert.equal(ov.json().role, "OWNER");
    const viewerRead = await internal("GET", `/stores/${ids.s1}/print/jobs`, as("VIEWER"));
    assert.equal(viewerRead.statusCode, 200, "platform staff can look");
    const viewerWrite = await internal("PUT", `/stores/${ids.s1}/print/settings`, as("VIEWER"), { staffCanReprint: true });
    assert.equal(viewerWrite.statusCode, 403, "platform staff cannot change anything");
    assert.equal(viewerWrite.json().error, "read_only");
    const staffWrite = await internal("PUT", `/stores/${ids.s1}/print/settings`, as("STAFF", { "x-gm-actor-staff-id": "5" }), { staffCanReprint: true });
    assert.equal(staffWrite.statusCode, 403, "staff rules are the same as in the app");
    const ownerWrite = await internal("PUT", `/stores/${ids.s1}/print/settings`, as("OWNER"), { staffCanReprint: false });
    assert.equal(ownerWrite.statusCode, 200);

    // A browser registers as a print device through the same path.
    const browserDevice = `web_${RUN.toLowerCase()}_browser01`;
    const reg = await internal("POST", `/stores/${ids.s1}/print/devices/register`, as("OWNER", { "x-gm-device-id": browserDevice }), { platform: "web", deviceName: "Kitchen browser" });
    assert.equal(reg.statusCode, 200);
    const ov2 = await internal("GET", `/stores/${ids.s1}/print/overview`, as("STAFF", { "x-gm-device-id": browserDevice }));
    assert.equal(ov2.json().thisDeviceId, reg.json().devicePk);

    process.env.KOT_PRINT_ENGINE = "off";
    try {
      assert.equal((await internal("GET", `/stores/${ids.s1}/print/overview`, as("OWNER"))).statusCode, 503, "flag applies to the internal scope too");
    } finally {
      process.env.KOT_PRINT_ENGINE = "on";
    }
    process.env.KOT_PRINT_STORES = String(ids.s2);
    try {
      assert.equal((await internal("GET", `/stores/${ids.s1}/print/overview`, as("OWNER"))).statusCode, 503, "pilot list applies to the internal scope too");
    } finally {
      process.env.KOT_PRINT_STORES = "all";
    }
  });
});
