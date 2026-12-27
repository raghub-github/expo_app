/**
 * Thin pub/sub wrapper. The ws-gateway service is the primary consumer; the
 * backend publishes here when an order's state changes so connected clients
 * can receive realtime pushes without polling.
 *
 * Channels follow the pattern `{domain}:{id}` — e.g. `order:GM10000042`,
 * `rider:42`, `store:45`. Channel names are NOT prefixed with
 * REDIS_KEY_PREFIX: the ws-gateway pattern-subscribes to these exact names.
 *
 * REDIS_REALTIME_ENABLED=false turns realtime fan-out off (clients fall back
 * to polling). `config:*` channels are configuration invalidation, not
 * realtime, and are always published.
 */
import { ensureRedisConnected, getRedisSubscriber, runCommand } from "./client.js";
import { isRedisRealtimeEnabled } from "./config.js";
import { familyOf, reportPublished } from "./metrics.js";

function isConfigChannel(channel: string): boolean {
  return channel.startsWith("config:");
}

export async function publish(channel: string, payload: unknown): Promise<void> {
  if (!isConfigChannel(channel) && !isRedisRealtimeEnabled()) return;
  await publishInternal(channel, payload);
}

/** Publish regardless of REDIS_REALTIME_ENABLED (internal control channels). Never throws. */
export async function publishInternal(channel: string, payload: unknown): Promise<void> {
  const fam = familyOf(channel);
  try {
    const message = JSON.stringify(payload);
    await runCommand("publish", fam, (r) => r.publish(channel, message));
    reportPublished(fam, true);
  } catch {
    /* Redis optional — realtime push skipped for this event. */
    reportPublished(fam, false);
  }
}

export type Unsubscribe = () => Promise<void>;

export async function subscribe(
  channel: string,
  handler: (payload: unknown) => void,
): Promise<Unsubscribe> {
  const sub = getRedisSubscriber();
  await ensureRedisConnected(sub);
  const listener = (ch: string, message: string) => {
    if (ch !== channel) return;
    let parsed: unknown = message;
    try {
      parsed = JSON.parse(message);
    } catch {
      /* deliver the raw string */
    }
    try {
      handler(parsed);
    } catch {
      /* a failing handler must not break the shared subscriber connection */
    }
  };
  sub.on("message", listener);
  try {
    await sub.subscribe(channel);
  } catch (err) {
    sub.off("message", listener);
    throw err;
  }
  return async () => {
    await sub.unsubscribe(channel).catch(() => undefined);
    sub.off("message", listener);
  };
}

/**
 * Subscribe and keep trying until it succeeds (Redis down at boot, breaker
 * open, …). Once subscribed, ioredis re-subscribes by itself after reconnects.
 * Returns immediately; the returned function stops retrying and unsubscribes.
 */
export function subscribeDurable(
  channel: string,
  handler: (payload: unknown) => void,
  retryMs = 30_000,
): Unsubscribe {
  let stopped = false;
  let unsub: Unsubscribe | null = null;
  let timer: NodeJS.Timeout | null = null;
  const attempt = async () => {
    if (stopped) return;
    try {
      const u = await subscribe(channel, handler);
      if (stopped) {
        await u();
        return;
      }
      unsub = u;
    } catch {
      if (stopped) return;
      timer = setTimeout(() => void attempt(), retryMs);
      if (timer.unref) timer.unref();
    }
  };
  void attempt();
  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (unsub) await unsub();
  };
}
