/**
 * Mints a short-lived ticket the customer/rider apps trade for a websocket
 * connection at the ws-gateway. The ticket is a JWT signed with the same
 * JWT_SECRET the backend already uses for session tokens, but with:
 *   - aud: "ws-gateway"           (gateway rejects anything else)
 *   - exp: now + 60s              (single-use, time-boxed)
 *   - jti: random ulid            (gateway burns on first use)
 *   - sub: <userId>               (server-authoritative, NOT from client)
 *   - channels: ["order:GM…", …]  (whitelist; gateway uses verbatim; order channels are
 *                                  decided by ws-ticket-order-access.ts)
 *
 * Auth:
 *   1. Bearer JWT (customer/rider apps) — auth plugin required:false + sub check
 *   2. X-Internal-Secret (Control Dashboard proxy) — dashboard already verified
 *      the admin via Supabase cookies; admin JWTs often fail HS256 verify here
 *      (asymmetric Supabase signing keys), so internal secret is the gate.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { SignJWT } from "jose";
import { ulid } from "ulid";
import { auth } from "../../plugins/auth.js";
import { getEnv } from "../../config/env.js";
import { handleZonePresenceJoin } from "../weather/weather.presence.js";
import { getCachedZoneWeatherContext } from "../weather/weather.service.js";
import { normalizeTicketOrderIds, resolveCustomerPk, ticketOrderAccess } from "./ws-ticket-order-access.js";
import {
  CUSTOMER_ORDER_STATE_FEATURE,
  customerChannel,
  customerOrderStatePushEnabled,
} from "../realtime/customer-order-state.js";

const body = z.object({
  orderIds: z.array(z.string().min(1).max(64)).max(20).optional(),
  riderId: z.coerce.string().min(1).max(64).optional(),
  /** Grid weather channels — `grid:lat_lng` keys from /v1/weather/location.zoneKey */
  zoneKeys: z.array(z.string().min(4).max(64)).max(8).optional(),
});

const ZONE_KEY_RE = /^grid:-?\d+(\.\d+)?_-?\d+(\.\d+)?$/;

const TICKET_TTL_SEC = 60;

/** Requests authorised by the internal secret (Control Dashboard proxy), not by a session token. */
const internalCallers = new WeakSet<FastifyRequest>();

function internalSecretGrantsAccess(req: FastifyRequest): boolean {
  const env = getEnv();
  const header = String(req.headers["x-internal-secret"] ?? "").trim();
  if (!header) return false;
  const candidates = [env.INTERNAL_API_TOKEN, env.BACKEND_SCHEDULE_TICK_SECRET]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter(Boolean);
  return candidates.includes(header);
}

export async function wsTicketRoutes(app: FastifyInstance) {
  /** REST backend does not host websockets — avoids opaque 404 in dev logs. */
  app.get("/ws", async (_req, reply) => {
    return reply.status(426).send({
      error: "websocket_upgrade_required",
      message:
        "WebSocket connections use ws-gateway (default port 4100). Set EXPO_PUBLIC_WS_BASE_URL on the rider app.",
      wsPath: "/v1/ws",
    });
  });

  app.register(async (scoped) => {
    // Optional JWT so dashboard internal-secret callers are not rejected before
    // our preHandler can grant access.
    await scoped.register(auth, { required: false });

    scoped.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
      if (req.auth?.sub) return;
      if (!internalSecretGrantsAccess(req)) {
        return reply.code(401).send({ ok: false, error: "unauthorized" });
      }
      internalCallers.add(req);
      const actorSubRaw = String(req.headers["x-actor-sub"] ?? "").trim();
      const actorRoleRaw = String(req.headers["x-actor-role"] ?? "").trim();
      req.auth = {
        sub: actorSubRaw || "dashboard",
        role: actorRoleRaw || "admin",
      };
    });

    scoped.post(
      "/auth/ws-ticket",
      { schema: { body } },
      async (req, reply) => {
        try {
          const env = getEnv();
          // Reuse the same Supabase JWT secret the auth plugin verifies session
          // tokens against. The ws-gateway is configured with the same value
          // via its own .env so the ticket signature checks out there.
          const secret = env.SUPABASE_JWT_SECRET;
          if (!secret) {
            return reply.code(503).send({ ok: false, error: "jwt_secret_missing" });
          }
          const input = req.body as z.infer<typeof body>;
          const userId = req.auth?.sub;
          const role = req.auth?.role ?? "customer";
          if (!userId) {
            return reply.code(401).send({ ok: false, error: "no_user_context" });
          }

          // Channel whitelist. The gateway accepts these verbatim, so any
          // server-side check we do here is the ENTIRE access-control story.
          const channels: string[] = [];
          const features: string[] = [];
          const riderIdText = input.riderId != null ? String(input.riderId).trim() : "";
          const { getSql } = await import("../../db/client.js");
          const sql = getSql();
          const internal = internalCallers.has(req);
          const access = await ticketOrderAccess(
            {
              auth: { ...req.auth!, role },
              internal,
              orderIds: normalizeTicketOrderIds(input.orderIds),
              riderIdText,
            },
            { sql, log: req.log },
          );
          if (role === "customer" && !internal && customerOrderStatePushEnabled()) {
            // The customer's own channel, derived from the verified session (never from the body).
            let customerPk: number | null = null;
            try {
              customerPk = await resolveCustomerPk(sql, { ...req.auth!, role });
            } catch (err) {
              req.log.warn({ err }, "ws_ticket_customer_lookup_failed");
            }
            if (customerPk != null) {
              channels.push(customerChannel(customerPk));
              features.push(CUSTOMER_ORDER_STATE_FEATURE);
            }
          }
          for (const id of access.orderIds) channels.push(`order:${id}`);
          if (access.riderChannel) channels.push(`rider:${riderIdText}`);
          if (Array.isArray(input.zoneKeys)) {
            for (const zk of input.zoneKeys) {
              const trimmed = zk.trim();
              if (ZONE_KEY_RE.test(trimmed)) {
                channels.push(`zone:${trimmed}`);
                void handleZonePresenceJoin({
                  zoneKey: trimmed,
                  actorId: String(userId),
                  role,
                });
              }
            }
          }
          // Live referral/rewards config broadcasts (Super Admin CRUD → apps).
          channels.push("config:referral");

          const jti = ulid();
          const ticket = await new SignJWT({ channels, role })
            .setProtectedHeader({ alg: "HS256" })
            .setIssuer("backend")
            .setAudience("ws-gateway")
            .setSubject(String(userId))
            .setJti(jti)
            .setIssuedAt()
            .setExpirationTime(`${TICKET_TTL_SEC}s`)
            .sign(new TextEncoder().encode(secret));

          const zoneWeather: Record<string, unknown> = {};
          if (Array.isArray(input.zoneKeys)) {
            for (const zk of input.zoneKeys) {
              const trimmed = zk.trim();
              if (!ZONE_KEY_RE.test(trimmed)) continue;
              const cached = await getCachedZoneWeatherContext(trimmed);
              if (cached?.showBanner && cached.rainDetected) {
                zoneWeather[trimmed] = cached;
              }
            }
          }

          return reply.send({
            ok: true,
            ticket,
            expiresIn: TICKET_TTL_SEC,
            channels,
            features,
            zoneWeather: Object.keys(zoneWeather).length > 0 ? zoneWeather : undefined,
          });
        } catch (err) {
          req.log.error({ err }, "ws_ticket_mint_failed");
          return reply.code(500).send({ ok: false, error: "ws_ticket_failed" });
        }
      },
    );
  });
}
