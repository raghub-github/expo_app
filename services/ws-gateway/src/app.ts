/**
 * ws-gateway core, separated from process bootstrap (index.ts) so it can be tested in process:
 * channel registry, ticket verification, the /v1/ws and /healthz routes, Redis pattern fan-out
 * and the heartbeat reaper. Behaviour is the same as the earlier single-file gateway, plus:
 *
 *   - `customer:*` is pattern-subscribed (W10-01 per-customer order-state hints), and
 *   - the `ready` frame lists `features`, so an app can tell a gateway that forwards customer
 *     hints from an older one that would accept the channel name but never deliver on it.
 *
 * Access control is unchanged: a socket receives exactly the channels named in its signed,
 * single-use ticket (minted by the backend, which alone decides who may hear what).
 */
import Fastify, { type FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import { jwtVerify, type JWTPayload } from "jose";

export const PATTERNS = ["order:*", "rider:*", "store:*", "zone:*", "config:*", "customer:*"] as const;
export const GATEWAY_FEATURES = ["order-state-v1"] as const;
export const CHANNEL_RE = /^[a-z][a-z0-9_-]*:[A-Za-z0-9_:-]+$/;
export const HEARTBEAT_MS = 25_000;
export const STALE_SOCKET_MS = 60_000;

export type TicketClaims = JWTPayload & {
  sub: string;
  channels: string[];
  /** "customer" | "rider" | "merchant" — surfaced in metrics, not used for auth */
  role?: string;
};

export type Subscriber = {
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  ping: () => void;
  lastPong: number;
  channels: Set<string>;
  userId: string;
};

/** Channels a ticket may open: strings matching the channel pattern, nothing else. */
export function channelsFromClaims(claims: Pick<TicketClaims, "channels">): string[] {
  const out: string[] = [];
  for (const ch of claims.channels ?? []) {
    if (typeof ch === "string" && CHANNEL_RE.test(ch) && !out.includes(ch)) out.push(ch);
  }
  return out;
}

export function readyFrame(channels: Iterable<string>): string {
  return JSON.stringify({ type: "ready", channels: Array.from(channels), features: [...GATEWAY_FEATURES] });
}

export function createRegistry(onLeave?: (channels: string[], sub: Subscriber) => void) {
  const channelSubscribers = new Map<string, Set<Subscriber>>();
  const allSockets = new Set<Subscriber>();
  return {
    channelSubscribers,
    allSockets,
    add(sub: Subscriber): void {
      allSockets.add(sub);
    },
    subscribe(channel: string, sub: Subscriber): void {
      let set = channelSubscribers.get(channel);
      if (!set) {
        set = new Set();
        channelSubscribers.set(channel, set);
      }
      set.add(sub);
      sub.channels.add(channel);
    },
    unsubscribeAll(sub: Subscriber): void {
      const leaving = Array.from(sub.channels);
      for (const channel of sub.channels) {
        const set = channelSubscribers.get(channel);
        if (set) {
          set.delete(sub);
          if (set.size === 0) channelSubscribers.delete(channel);
        }
      }
      sub.channels.clear();
      const wasPresent = allSockets.delete(sub);
      if (wasPresent || leaving.length > 0) onLeave?.(leaving, sub);
    },
    /** Forward one Redis message to the local sockets of exactly that channel. Returns deliveries. */
    deliver(channel: string, message: string): number {
      const set = channelSubscribers.get(channel);
      if (!set || set.size === 0) return 0;
      let n = 0;
      for (const sub of set) {
        try {
          sub.send(message);
          n += 1;
        } catch {
          // socket broke during write — clean up on next heartbeat
        }
      }
      return n;
    },
  };
}
export type Registry = ReturnType<typeof createRegistry>;

export function createTicketVerifier(secret: string, previousSecret?: string | null) {
  const secretBytes = new TextEncoder().encode(secret);
  const prevSecretBytes = previousSecret ? new TextEncoder().encode(previousSecret) : null;
  return async function verifyTicket(ticket: string): Promise<TicketClaims | null> {
    try {
      const { payload } = await jwtVerify(ticket, secretBytes, { algorithms: ["HS256"], audience: "ws-gateway" });
      return payload as TicketClaims;
    } catch {
      // Fall back to the previous secret during rotation windows.
      if (prevSecretBytes) {
        try {
          const { payload } = await jwtVerify(ticket, prevSecretBytes, {
            algorithms: ["HS256"],
            audience: "ws-gateway",
          });
          return payload as TicketClaims;
        } catch {
          return null;
        }
      }
      return null;
    }
  };
}

export type GatewayDeps = {
  verifyTicket: (ticket: string) => Promise<TicketClaims | null>;
  /** Single-use enforcement; false rejects the socket (replay or Redis unavailable). */
  burnTicket: (jti: string, ttlSec: number) => Promise<boolean>;
  registry: Registry;
  health: () => { ok: boolean; redis: boolean };
  onJoin?: (channels: Iterable<string>, sub: Subscriber, role?: string) => void;
  logger?: boolean | Record<string, unknown>;
};

export async function buildGatewayApp(deps: GatewayDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });
  const { registry } = deps;

  app.get("/healthz", async () => ({
    ...deps.health(),
    sockets: registry.allSockets.size,
    channels: registry.channelSubscribers.size,
  }));

  app.register(async (instance) => {
    instance.get("/v1/ws", { websocket: true }, async (socket, req) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const ticket = url.searchParams.get("ticket") ?? "";
      const claims = await deps.verifyTicket(ticket);
      if (!claims) {
        socket.close(4001, "invalid_ticket");
        return;
      }
      const exp = typeof claims.exp === "number" ? claims.exp : Math.floor(Date.now() / 1000) + 60;
      const ttlSec = Math.max(60, exp - Math.floor(Date.now() / 1000));
      const ok = await deps.burnTicket(String(claims.jti ?? ""), ttlSec);
      if (!ok) {
        socket.close(4002, "ticket_replay");
        return;
      }

      const sub: Subscriber = {
        send: (s) => socket.send(s),
        close: (c, r) => socket.close(c, r),
        ping: () => socket.ping(),
        lastPong: Date.now(),
        channels: new Set(),
        userId: claims.sub,
      };
      registry.add(sub);
      // Subscribe to whatever channels the ticket authorized.
      for (const ch of channelsFromClaims(claims)) registry.subscribe(ch, sub);
      deps.onJoin?.(sub.channels, sub, claims.role);
      socket.send(readyFrame(sub.channels));

      socket.on("pong", () => {
        sub.lastPong = Date.now();
      });
      socket.on("message", (raw: unknown) => {
        // Inbound is rare today — accept "ping" keepalive and echo, ignore everything else.
        try {
          const msg = JSON.parse(String(raw));
          if (msg?.type === "ping") socket.send(JSON.stringify({ type: "pong" }));
        } catch {
          /* ignore */
        }
      });
      socket.on("close", () => registry.unsubscribeAll(sub));
      socket.on("error", () => registry.unsubscribeAll(sub));
    });
  });

  return app;
}

/** Heartbeat + stale socket reaper. Returns the timer so the caller can stop it. */
export function startHeartbeat(registry: Registry, intervalMs = HEARTBEAT_MS, staleMs = STALE_SOCKET_MS) {
  return setInterval(() => {
    const now = Date.now();
    for (const sub of registry.allSockets) {
      if (now - sub.lastPong > staleMs) {
        sub.close(4003, "stale");
        registry.unsubscribeAll(sub);
        continue;
      }
      try {
        sub.ping();
      } catch {
        /* socket already dead */
      }
    }
  }, intervalMs);
}
