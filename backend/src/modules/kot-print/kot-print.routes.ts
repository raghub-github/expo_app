/**
 * KOT print engine HTTP API — /v1/merchant-partner/stores/:storeId/print/…
 *
 * Off unless KOT_PRINT_ENGINE=on and the store is in KOT_PRINT_STORES (otherwise every route answers
 * 503 kot_print_engine_disabled). Every route:
 * merchant session, the store belongs to the caller's parent account and is not deleted, and
 * managers/staff only reach their own scoped store. Device routes identify the calling device by
 * the x-gm-device-id header and act only for jobs routed to that registered, non-revoked device.
 * Ticket snapshots (which hold customer contact and pickup codes) are returned only by /claim,
 * to the device that holds the claim.
 *
 * The same route table is also served at /v1/internal/kot-print/stores/:storeId/print/… for the
 * Partner Site's server (its merchants sign in with Supabase sessions, not backend tokens). That
 * scope requires X-Internal-Secret = INTERNAL_API_TOKEN and takes the actor from headers the
 * Partner Site sets AFTER its own store-access check: x-gm-actor-sub, x-gm-actor-role
 * (OWNER | MANAGER | STAFF | VIEWER), x-gm-actor-staff-id, x-gm-device-id. VIEWER (platform staff
 * browsing a store) is read-only.
 */
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { getEnv } from "../../config/env.js";
import { getSql } from "../../db/client.js";
import { auth } from "../../plugins/auth.js";
import { effectiveMerchantAccessRole, storeInMerchantScope } from "../merchant-partner/merchant-staff-access.js";
import { isKotPrintEnabledForStore, isKotPrintEngineEnabled } from "./kot-print.flags.js";
import {
  KotError,
  approveRemotePrint,
  cancelJob,
  claimJob,
  confirmPrinted,
  getSettings,
  grantRemotePrint,
  heartbeat,
  jobAttempts,
  jobEvents,
  listDevices,
  listGrants,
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
  testPrint,
  updatePrinter,
  updateSettings,
  upsertPrinter,
  type KotActor,
} from "./kot-print.service.js";

const id = z.coerce.number().int().positive();
const Ticket = z.enum(["MANAGER", "KITCHEN"]);

const SettingsBody = z
  .object({
    autoPrintEnabled: z.boolean().optional(),
    managerTicketEnabled: z.boolean().optional(),
    kitchenTicketEnabled: z.boolean().optional(),
    defaultPrinterId: id.nullable().optional(),
    staffCanReprint: z.boolean().optional(),
    managerPrinterId: id.nullable().optional(),
    kitchenPrinterId: id.nullable().optional(),
    managerCopies: z.number().int().min(1).max(3).optional(),
    kitchenCopies: z.number().int().min(1).max(3).optional(),
  })
  .strict();

const DeviceBody = z
  .object({
    platform: z.enum(["android", "ios", "web", "agent", "simulator"]),
    appVersion: z.string().max(40).nullish(),
    deviceName: z.string().max(80).nullish(),
    capabilities: z.record(z.string(), z.unknown()).nullish(),
    pushToken: z.string().max(400).nullish(),
  })
  .strict();

const HeartbeatBody = z
  .object({
    printers: z
      .array(
        z.object({
          printerId: id,
          status: z.enum(["CONNECTED", "DISCONNECTED", "ERROR", "UNKNOWN"]),
          detail: z.string().max(200).nullish(),
        }),
      )
      .max(20)
      .default([]),
  })
  .strict();

const PrinterBody = z
  .object({
    localKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/),
    displayName: z.string().trim().min(1).max(80),
    connectionType: z.enum(["BLUETOOTH_CLASSIC", "BLE", "USB", "NETWORK", "SYSTEM_DIALOG", "BROWSER", "LOCAL_AGENT", "SIMULATED"]),
    protocol: z.enum(["ESC_POS", "SYSTEM_PRINT", "UNKNOWN"]).optional(),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]),
    manufacturer: z.string().max(80).nullish(),
    model: z.string().max(80).nullish(),
    capabilities: z
      .record(z.string(), z.unknown())
      .refine((c) => JSON.stringify(c).length <= 4000, "capabilities too large")
      .nullish(),
    status: z.enum(["CONNECTED", "DISCONNECTED", "ERROR", "UNKNOWN"]).optional(),
  })
  .strict();

/** Mirrors PrinterProfile in @gatimitra/kot-print (the backend image does not ship that package). */
const ProfileBody = z
  .object({
    paperWidthMm: z.union([z.literal(58), z.literal(80)]),
    columns: z.number().int().min(24).max(64),
    dotsPerLine: z.number().int().min(256).max(640),
    cut: z.enum(["full", "partial", "none"]),
    qr: z.enum(["native", "raster", "none"]),
    bigText: z.boolean(),
    unicodeRaster: z.boolean(),
    chunkSize: z.number().int().min(20).max(16384).nullable(),
    chunkDelayMs: z.number().int().min(0).max(200).nullable(),
    keepConnected: z.boolean(),
    density: z.number().int().min(-2).max(3),
    densityCommand: z.enum(["GS_K", "ESC_7"]),
    feedLines: z.number().int().min(0).max(12).nullable(),
  })
  .strict();

const PrinterPatchBody = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
    profile: ProfileBody.optional(),
  })
  .strict()
  .refine((b) => b.displayName !== undefined || b.paperWidthMm !== undefined || b.profile !== undefined, "nothing to change");

const ReportBody = z
  .object({
    claimGeneration: z.number().int().positive(),
    report: z.discriminatedUnion("type", [
      z.object({ type: z.literal("DISPATCHING") }),
      z.object({ type: z.literal("TICKET_WRITTEN"), ticket: Ticket }),
      z.object({
        type: z.literal("FINISHED"),
        outcome: z.enum(["TRANSPORT_WRITE_COMPLETED", "PRINTER_ACKNOWLEDGED", "PARTIALLY_PRINTED", "FAILED", "OUTCOME_UNKNOWN"]),
        ticketsDone: z.array(Ticket).max(2),
        errorCode: z.string().max(64).optional(),
        errorMessage: z.string().max(300).optional(),
        warnings: z.array(z.string().max(64)).max(10).optional(),
      }),
      z.object({
        type: z.literal("RELEASE"),
        reason: z.enum(["PRINTER_UNAVAILABLE", "SNAPSHOT_INVALID", "RENDER_FAILED"]),
        errorCode: z.string().max(64).optional(),
        errorMessage: z.string().max(300).optional(),
      }),
    ]),
  })
  .strict();

const RequestId = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

function readDeviceId(raw: string | string[] | undefined): string | null {
  const v = String((Array.isArray(raw) ? raw[0] : raw) ?? "").trim();
  return /^[A-Za-z0-9_.:-]{8,128}$/.test(v) ? v : null;
}

async function resolveActor(req: FastifyRequest): Promise<KotActor> {
  const a = req.auth;
  if (a?.role !== "merchant" || !a.sub) throw new KotError(401, "merchant_required");
  const storeId = id.safeParse((req.params as { storeId?: string }).storeId);
  if (!storeId.success) throw new KotError(400, "invalid_store");
  if (!storeInMerchantScope(a, storeId.data)) throw new KotError(403, "store_not_in_scope");
  const sql = getSql();
  const rows = await sql`
    SELECT ms.id FROM merchant_stores ms JOIN merchant_parents mp ON mp.id = ms.parent_id
    WHERE ms.id = ${storeId.data} AND mp.parent_merchant_id = ${a.sub} AND ms.deleted_at IS NULL LIMIT 1`;
  if (!rows[0]) throw new KotError(404, "store_not_found");
  return {
    userSub: a.sub,
    role: effectiveMerchantAccessRole(a),
    staffId: a.merchant_staff_id ?? null,
    storeId: storeId.data,
    deviceId: readDeviceId(req.headers["x-gm-device-id"]),
  };
}

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

const ActorRole = z.enum(["OWNER", "MANAGER", "STAFF", "VIEWER"]);

/** Partner Site server → backend. The Partner Site has already checked the user's access to the store. */
async function resolveInternalActor(req: FastifyRequest): Promise<KotActor> {
  const expected = (getEnv().INTERNAL_API_TOKEN ?? "").trim();
  const given = String(req.headers["x-internal-secret"] ?? "").trim();
  if (!expected || !given || !secretMatches(given, expected)) throw new KotError(401, "internal_auth_required");
  const storeId = id.safeParse((req.params as { storeId?: string }).storeId);
  if (!storeId.success) throw new KotError(400, "invalid_store");
  const sub = String(req.headers["x-gm-actor-sub"] ?? "").trim();
  const role = ActorRole.safeParse(String(req.headers["x-gm-actor-role"] ?? "").trim().toUpperCase());
  if (!sub || sub.length > 128 || !role.success) throw new KotError(400, "invalid_actor");
  if (role.data === "VIEWER" && req.method !== "GET") throw new KotError(403, "read_only");
  const staff = id.safeParse(req.headers["x-gm-actor-staff-id"]);
  const rows = await getSql()`SELECT id FROM merchant_stores WHERE id = ${storeId.data} AND deleted_at IS NULL LIMIT 1`;
  if (!rows[0]) throw new KotError(404, "store_not_found");
  return {
    userSub: `partnersite:${sub}`,
    role: role.data === "VIEWER" ? "STAFF" : role.data,
    staffId: staff.success ? staff.data : null,
    storeId: storeId.data,
    deviceId: readDeviceId(req.headers["x-gm-device-id"]),
  };
}

function sendError(reply: FastifyReply, req: FastifyRequest, err: unknown) {
  if (err instanceof KotError) return reply.code(err.status).send({ error: err.code });
  if (err instanceof z.ZodError) return reply.code(400).send({ error: "invalid_request" });
  // Tables missing (migration 0678 not applied) → treat as disabled, never 500 the app.
  const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (code === "42P01") return reply.code(503).send({ error: "kot_print_engine_unavailable" });
  req.log.error({ err }, "[kot-print] request failed");
  return reply.code(500).send({ error: "internal_error" });
}

type Handler = (req: FastifyRequest, actor: KotActor) => Promise<unknown>;

const flagGate = async (req: FastifyRequest, reply: FastifyReply) => {
  if (!isKotPrintEngineEnabled()) return reply.code(503).send({ error: "kot_print_engine_disabled" });
  // Store not in KOT_PRINT_STORES: the same answer as the engine being off (the apps already show it).
  const storeId = Number((req.params as { storeId?: string } | undefined)?.storeId);
  if (Number.isSafeInteger(storeId) && storeId > 0 && !isKotPrintEnabledForStore(storeId)) {
    return reply.code(503).send({ error: "kot_print_engine_disabled" });
  }
};

/** The route table, served by both scopes; only how the actor is resolved differs. */
function registerRouteTable(r: FastifyInstance, resolve: (req: FastifyRequest) => Promise<KotActor>) {
  const route = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, handler: Handler) =>
    r.route({
      method,
      url: `/stores/:storeId/print${path}`,
      handler: async (req, reply) => {
        try {
          const actor = await resolve(req);
          return reply.send(await handler(req, actor));
        } catch (err) {
          return sendError(reply, req, err);
        }
      },
    });
  const params = (req: FastifyRequest) => req.params as Record<string, string>;
  const sql = () => getSql();

  // Overview for the settings screen: settings, printers, devices, grants and the queue.
  route("GET", "/overview", async (_req, a) => {
    const s = sql();
    const [settings, printers, devices, grants, queue] = await Promise.all([
      getSettings(s, a.storeId),
      listPrinters(s, a.storeId),
      listDevices(s, a.storeId),
      listGrants(s, a.storeId),
      queueSummary(s, a.storeId),
    ]);
    const [mine] = a.deviceId
      ? await s`SELECT id FROM store_print_devices WHERE store_id = ${a.storeId} AND device_id = ${a.deviceId} AND revoked_at IS NULL`
      : [];
    return { role: a.role, thisDeviceId: mine ? Number(mine.id) : null, settings, printers, devices, grants, queue };
  });
  route("PUT", "/settings", async (req, a) => ({ settings: await updateSettings(sql(), a, SettingsBody.parse(req.body ?? {})) }));

  route("POST", "/devices/register", async (req, a) => registerDevice(sql(), a, DeviceBody.parse(req.body ?? {})));
  route("POST", "/devices/heartbeat", async (req, a) => heartbeat(sql(), a, HeartbeatBody.parse(req.body ?? {}).printers));
  route("POST", "/devices/:devicePk/revoke", async (req, a) => revokeDevice(sql(), a, id.parse(params(req).devicePk)));
  route("POST", "/devices/:devicePk/remote-print", async (req, a) => grantRemotePrint(sql(), a, id.parse(params(req).devicePk)));
  route("DELETE", "/devices/:devicePk/remote-print", async (req, a) => revokeRemotePrint(sql(), a, id.parse(params(req).devicePk)));

  route("POST", "/printers", async (req, a) => upsertPrinter(sql(), a, PrinterBody.parse(req.body ?? {})));
  route("PUT", "/printers/:printerId", async (req, a) =>
    updatePrinter(sql(), a, id.parse(params(req).printerId), PrinterPatchBody.parse(req.body ?? {})),
  );
  route("DELETE", "/printers/:printerId", async (req, a) => removePrinter(sql(), a, id.parse(params(req).printerId)));
  route("POST", "/printers/:printerId/test", async (req, a) =>
    testPrint(sql(), a, { printerId: id.parse(params(req).printerId), requestId: RequestId.parse((req.body as { requestId?: string })?.requestId) }),
  );

  route("GET", "/jobs", async (req, a) => {
    const q = z
      .object({
        status: z.enum(["ACTIVE", "ATTENTION", "ALL"]).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        orders_food_id: id.optional(),
      })
      .parse(req.query ?? {});
    return { jobs: await listJobs(sql(), a.storeId, { status: q.status, limit: q.limit, ordersFoodId: q.orders_food_id ?? null }) };
  });
  // The job's audit trail: state changes, and each attempt with its device, printer, transport and times.
  route("GET", "/jobs/:jobId/events", async (req, a) => {
    const jobId = id.parse(params(req).jobId);
    const [events, attempts] = await Promise.all([jobEvents(sql(), a.storeId, jobId), jobAttempts(sql(), a.storeId, jobId)]);
    return { events, attempts };
  });
  route("POST", "/jobs/:jobId/approve", async (req, a) =>
    approveRemotePrint(sql(), a, id.parse(params(req).jobId), z.object({ mode: z.enum(["ONCE", "ALWAYS"]) }).parse(req.body ?? {}).mode),
  );
  route("POST", "/jobs/:jobId/retry", async (req, a) => {
    const b = z
      .object({ acknowledgeDuplicateRisk: z.boolean().optional(), printerId: id.nullish(), useConfiguredPrinter: z.boolean().optional() })
      .strict().parse(req.body ?? {});
    return retryJob(sql(), a, id.parse(params(req).jobId), b);
  });
  route("POST", "/jobs/:jobId/cancel", async (req, a) => cancelJob(sql(), a, id.parse(params(req).jobId)));
  route("POST", "/jobs/:jobId/confirm-printed", async (req, a) => confirmPrinted(sql(), a, id.parse(params(req).jobId)));
  route("POST", "/reprint", async (req, a) => {
    const b = z
      .object({ ordersFoodId: id, requestId: RequestId, tickets: z.array(Ticket).min(1).max(2).optional(), printerId: id.nullish() })
      .strict()
      .parse(req.body ?? {});
    return reprintOrder(sql(), a, b);
  });

  // Device endpoints (the printer host).
  route("GET", "/device/jobs", async (_req, a) => ({ jobs: await pendingJobsForDevice(sql(), a) }));
  route("POST", "/device/jobs/:jobId/claim", async (req, a) => ({ job: await claimJob(sql(), a, id.parse(params(req).jobId)) }));
  route("POST", "/device/jobs/:jobId/report", async (req, a) => {
    const b = ReportBody.parse(req.body ?? {});
    return reportJob(sql(), a, id.parse(params(req).jobId), b.claimGeneration, b.report);
  });
}

export async function kotPrintRoutes(app: FastifyInstance) {
  // Merchant app (and any client holding a backend merchant session).
  await app.register(
    async (r) => {
      await r.register(auth, { required: true });
      r.addHook("onRequest", flagGate);
      registerRouteTable(r, resolveActor);
    },
    { prefix: "/merchant-partner" },
  );
  // Partner Site server (internal secret + actor headers).
  await app.register(
    async (r) => {
      r.addHook("onRequest", flagGate);
      registerRouteTable(r, resolveInternalActor);
    },
    { prefix: "/internal/kot-print" },
  );
}
