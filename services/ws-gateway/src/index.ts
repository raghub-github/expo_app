/**
 * ws-gateway — fan-out websocket service.
 *
 * Architecture:
 *
 *   client (customer/rider app)            backend
 *        │                                    │
 *        │ 1. GET /v1/auth/ws-ticket          │
 *        │ ──────────────────────────────────►│  (JWT-protected;
 *        │                              ticket JWT, 60s TTL,
 *        │                              "sub": userId, "channels": [...])
 *        │ ◄──────────────────────────────────│
 *        │ {"ticket":"eyJ..."}                │
 *        │                                    │
 *        │ 2. WS connect with ticket          │
 *        │ ─────────────────────────────►   ws-gateway ◄── Redis pub/sub
 *        │   wss://ws.host/v1/ws?ticket=…      │       channels:
 *        │                                     │         order:{id}
 *                                     │         rider:{id}
 *        │                                     │         store:{id}
 *        │                                     │         zone:{zoneKey}
 *        │                                     │         customer:{id}  (order-state hints)
 *
 * The ticket is single-use — once consumed, the gateway burns it in Redis so
 * a replay can't open a second socket on someone else's session. Auth lives
 * at backend (the JWT secret + customer/rider session check); the gateway
 * only verifies signature + expiry + ticket-not-burned.
 *
 * Why a separate service:
 *   - Long-lived sockets don't share the Fastify backend's request lifecycle
 *     (req hooks, rate limiting, etc.). Mixing them muddles ops + scaling.
 *   - The gateway scales horizontally — every replica subscribes to the same
 *     Redis channels and forwards to local sockets only.
 */
import "dotenv/config";
import { getRedis, getRedisSubscriber, closeRedis } from "@gatimitra/redis";
import {
  PATTERNS,
  buildGatewayApp,
  createRegistry,
  createTicketVerifier,
  startHeartbeat,
} from "./app.js";

const PORT = Number(process.env.PORT ?? 4100);
const JWT_SECRET = process.env.JWT_SECRET;
const BACKEND_INTERNAL_URL = (process.env.BACKEND_INTERNAL_URL ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN ?? "";

function zoneKeyFromChannel(channel: string): string | null {
  if (!channel.startsWith("zone:")) return null;
  return channel.slice("zone:".length);
}

function notifyZonePresence(action: "join" | "leave", channel: string, actorId: string, role?: string): void {
  const zoneKey = zoneKeyFromChannel(channel);
  if (!zoneKey || !INTERNAL_API_TOKEN) return;
  void fetch(`${BACKEND_INTERNAL_URL}/v1/internal/weather/zone-presence`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-internal-token": INTERNAL_API_TOKEN,
    },
    body: JSON.stringify({ action, zoneKey, actorId, role }),
  }).catch(() => undefined);
}

function notifyZoneChannelsPresence(
  action: "join" | "leave",
  channels: Iterable<string>,
  actorId: string,
  role?: string
): void {
  for (const ch of channels) {
    if (zoneKeyFromChannel(ch)) notifyZonePresence(action, ch, actorId, role);
  }
}

// Startup env validation — fail loud + early. JWT_SECRET_PREVIOUS is
// intentionally optional (used only during a rotation window).
function requireEnv(keys: string[]): void {
  const missing = keys.filter((k) => !process.env[k] || !process.env[k]!.trim());
  if (missing.length > 0) {
    console.error(`[ws-gateway] missing required env: ${missing.join(", ")}`);
    console.error("[ws-gateway] copy services/ws-gateway/.env.example → .env and fill it in");
    process.exit(2);
  }
}
requireEnv(["JWT_SECRET", "REDIS_URL"]);
if (!JWT_SECRET) {
  // Unreachable: requireEnv above already exited. Kept for the TS type narrowing.
  process.exit(2);
}
// JWT rotation support: optional secondary secret accepted during a rotation
// window. Procedure mirrors backend/src/plugins/auth.ts — set
// JWT_SECRET_PREVIOUS for a few days, then remove.
const verifyTicket = createTicketVerifier(JWT_SECRET, process.env.JWT_SECRET_PREVIOUS);

/* ─── In-process socket registry ─────────────────────────────────── */

const registry = createRegistry((leaving, sub) => notifyZoneChannelsPresence("leave", leaving, sub.userId));

/* ─── Redis pub/sub bridge (1 subscriber connection for all channels) ─── */

const subscriber = getRedisSubscriber();
subscriber.on("pmessage", (_pattern, channel, message) => {
  registry.deliver(channel, message);
});

let redisReady = false;

/**
 * Single-use enforcement: the ticket's `jti` claim is burned in Redis on
 * first connect. Replay attempts find the burn and get rejected.
 */
async function burnTicket(jti: string, ttlSec: number): Promise<boolean> {
  if (!jti) return true; // tickets without jti can't be single-use; accept
  if (!redisReady) return false;
  try {
    const redis = getRedis();
    if (redis.status === "wait") {
      await redis.connect();
    }
    const key = `ws:ticket-burn:${jti}`;
    const ok = await redis.set(key, "1", "EX", Math.max(ttlSec, 60), "NX");
    return ok === "OK";
  } catch {
    return false;
  }
}

const app = await buildGatewayApp({
  verifyTicket,
  burnTicket,
  registry,
  health: () => ({ ok: redisReady, redis: redisReady }),
  onJoin: (channels, sub, role) => notifyZoneChannelsPresence("join", channels, sub.userId, role),
  logger: { level: process.env.NODE_ENV === "production" ? "info" : "debug" },
});

try {
  if (subscriber.status === "wait") {
    await subscriber.connect();
  }
  // Pattern subscribe so we don't have to subscribe/unsubscribe per client.
  // Backend publishes onto these domains; `customer:*` carries W10-01 order-state hints.
  await subscriber.psubscribe(...PATTERNS);
  redisReady = true;
  app.log.info(`redis pattern-subscribed: ${PATTERNS.join(", ")}`);
} catch (err) {
  app.log.error(
    { err },
    "redis unavailable — start Redis (REDIS_URL) then restart ws-gateway; sockets will not receive dispatch events until then",
  );
}

/* ─── Heartbeat + stale socket reaper ─────────────────────────────── */

const heartbeat = startHeartbeat(registry);

/* ─── Graceful shutdown ──────────────────────────────────────────── */

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  clearInterval(heartbeat);
  for (const sub of registry.allSockets) {
    try { sub.close(1001, "server_shutdown"); } catch { /* ignore */ }
  }
  await subscriber.punsubscribe().catch(() => undefined);
  await app.close();
  await closeRedis();
  process.exit(0);
};
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: PORT, host: "0.0.0.0" });
app.log.info({ port: PORT }, "ws-gateway listening");
