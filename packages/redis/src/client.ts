/**
 * ioredis connections + lazy bootstrap.
 *
 * Three connection roles (one TCP connection each, created on first use):
 *
 *   cmd    getRedis()            cache, locks, rate limits, publish, ad-hoc commands.
 *                                Every command has a reply ceiling
 *                                (REDIS_COMMAND_TIMEOUT_MS, default 500 ms); cache calls
 *                                have a tighter per-call deadline (REDIS_CACHE_TIMEOUT_MS,
 *                                default 250 ms, connect included) so a stalled
 *                                Redis costs a bounded wait instead of a hang. In-flight
 *                                commands are failed (not re-sent) when the socket drops,
 *                                so a counter is never applied twice after a timeout.
 *   sub    getRedisSubscriber()  Pub/Sub only (a subscribed connection cannot run
 *                                normal commands). No command deadline.
 *   queue  getQueueRedis()       BullMQ. Blocking pops must never get the cmd deadline,
 *                                and BullMQ requires maxRetriesPerRequest: null.
 *
 * Why "lazy": route files, services and workers import this package at load
 * time. Opening a socket at import would make every test and CLI script dial
 * Redis. The getters open the connection on first use.
 *
 * REDIS_URL semantics:
 *   redis://[:password@]host[:port][/db]
 *   rediss://...                         TLS, certificate and host name always verified;
 *                                        CA bundle / servername / TLS-required settings in tls.ts
 *
 * Missing env: getters throw on first call, never at import time. Helpers in
 * cache.ts / lock.ts / pubsub.ts / ratelimit.ts degrade instead of throwing.
 */
// Use namespace import + .default — ioredis ships its class as default
// export but NodeNext-resolved consumers see only the namespace under the
// default name unless we dereference explicitly. ESM-friendly + CJS-safe.
import * as IORedisNs from "ioredis";
import type { Redis as RedisInstance, RedisOptions } from "ioredis";
import { breakerAllows, breakerState, isReplyError, onBreakerOpen, recordFailure, recordSuccess, RedisUnavailableError } from "./breaker.js";
import { commandTimeoutMs, connectTimeoutMs, keepAliveMs } from "./config.js";
import { getRedisStats, reportCommand } from "./metrics.js";
import { redisTlsOptions } from "./tls.js";

const RedisCtor = (IORedisNs as unknown as {
  default: new (url: string, options?: RedisOptions) => RedisInstance;
}).default;

type Role = "client" | "subscriber" | "queue";

let _client: RedisInstance | null = null;
let _subscriber: RedisInstance | null = null;
let _queue: RedisInstance | null = null;
let _redisMarkedUnavailable = false;
let _lastConnectAttemptMs = 0;
let _lastErrorLogMs = 0;
let _suppressedErrorCount = 0;
let _lastForcedReconnectMs = 0;

const UNAVAILABLE_RETRY_MS = 30_000;
const ERROR_LOG_INTERVAL_MS = 60_000;
const FORCED_RECONNECT_MIN_INTERVAL_MS = 30_000;
const QUIT_TIMEOUT_MS = 1_000;

export type RedisClient = RedisInstance;

/** True when REDIS_URL is set. */
export function isRedisConfigured(): boolean {
  const url = process.env.REDIS_URL?.trim();
  return Boolean(url && url.length >= 10);
}

/**
 * When true, cache/lock/pubsub degrade instead of crashing or spamming logs.
 * Defaults to true in non-production unless REDIS_OPTIONAL=false.
 */
export function isRedisOptional(): boolean {
  const raw = (process.env.REDIS_OPTIONAL ?? "").trim().toLowerCase();
  if (raw === "false" || raw === "0") return false;
  if (raw === "true" || raw === "1") return true;
  return process.env.NODE_ENV !== "production";
}

function logRedisError(message: string): void {
  const now = Date.now();
  if (now - _lastErrorLogMs < ERROR_LOG_INTERVAL_MS) {
    _suppressedErrorCount += 1;
    return;
  }
  const suffix =
    _suppressedErrorCount > 0 ? ` (+${_suppressedErrorCount} similar)` : "";
  _suppressedErrorCount = 0;
  _lastErrorLogMs = now;
  // eslint-disable-next-line no-console
  console.warn(`[redis] ${message}${suffix}`);
}

function markUnavailable(): void {
  _redisMarkedUnavailable = true;
  _lastConnectAttemptMs = Date.now();
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RedisUnavailableError(message)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([p, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * One shared "becomes ready" wait per connection: a burst of callers arriving
 * while the socket is still opening (cold start, reconnect under load) attaches
 * three listeners once, not three per caller. Each caller still applies its
 * own deadline.
 */
const readyWaits = new WeakMap<RedisInstance, Promise<void>>();

function waitForReady(instance: RedisInstance, ms: number): Promise<void> {
  if (instance.status === "ready") return Promise.resolve();
  let shared = readyWaits.get(instance);
  if (!shared) {
    shared = new Promise<void>((resolve, reject) => {
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onClosed = () => {
        cleanup();
        reject(new RedisUnavailableError("@gatimitra/redis: connection closed before ready"));
      };
      const cleanup = () => {
        instance.off("ready", onReady);
        instance.off("close", onClosed);
        instance.off("end", onClosed);
        readyWaits.delete(instance);
      };
      instance.on("ready", onReady);
      instance.on("close", onClosed);
      instance.on("end", onClosed);
    });
    shared.catch(() => undefined);
    readyWaits.set(instance, shared);
  }
  return withTimeout(shared, ms, "@gatimitra/redis: connect timed out");
}

/**
 * ioredis lazyConnect leaves status "wait" until connect(); commands sent
 * while connecting are refused (offline queue is off). This opens the socket
 * if needed and waits for "ready" — bounded by REDIS_CONNECT_TIMEOUT_MS, so a
 * dead or stalled server can never hang the caller.
 *
 * While ioredis is already in its reconnect back-off ("reconnecting"), this
 * fails immediately instead of waiting: the caller falls back right away.
 */
export async function ensureRedisConnected(instance: RedisInstance, timeoutMs?: number): Promise<void> {
  const budget = timeoutMs ?? connectTimeoutMs();
  switch (instance.status) {
    case "ready":
      return;
    case "wait":
      // connect() resolves on "ready" and rejects on a refused/closed socket;
      // the deadline bounds a server that accepts TCP but never answers.
      await withTimeout(instance.connect(), budget, "@gatimitra/redis: connect timed out");
      return;
    case "connecting":
    case "connect":
      await waitForReady(instance, budget);
      return;
    default:
      throw new RedisUnavailableError(`@gatimitra/redis: connection is ${instance.status}`);
  }
}

function shouldAttemptConnect(): boolean {
  if (!_redisMarkedUnavailable) return true;
  return Date.now() - _lastConnectAttemptMs >= UNAVAILABLE_RETRY_MS;
}

function buildOptions(role: Role): RedisOptions {
  const optional = isRedisOptional();
  const base: RedisOptions = {
    lazyConnect: true,
    enableOfflineQueue: false,
    enableReadyCheck: true,
    maxRetriesPerRequest: null,
    keepAlive: keepAliveMs(),
    retryStrategy: (times) => {
      if (optional && times >= 5) {
        markUnavailable();
        return null;
      }
      return Math.min(times * 200, 2000);
    },
    reconnectOnError: (err) => {
      const msg = (err.message || "").toUpperCase();
      // Reconnect on READONLY failover AND transient socket drops (same class as DB ECONNRESET).
      return (
        msg.includes("READONLY") ||
        msg.includes("ECONNRESET") ||
        msg.includes("EPIPE") ||
        msg.includes("ETIMEDOUT") ||
        msg.includes("CONNECTION")
      );
    },
  };
  if (role === "client") {
    return {
      ...base,
      connectTimeout: connectTimeoutMs(),
      commandTimeout: commandTimeoutMs(),
      // Fail in-flight commands when the socket drops instead of parking them
      // until reconnect, and never re-send them: the caller has already been
      // told the call failed (or timed out) and has taken its fallback.
      maxRetriesPerRequest: 0,
      autoResendUnfulfilledCommands: false,
    };
  }
  return base;
}

function attachErrorHandler(instance: RedisInstance, label: Role): void {
  instance.on("error", (err: Error) => {
    if (isRedisOptional()) {
      markUnavailable();
    }
    logRedisError(`${label} error ${err.message}`);
  });
  instance.on("connect", () => {
    _redisMarkedUnavailable = false;
  });
  instance.on("ready", () => {
    _redisMarkedUnavailable = false;
  });
}

function requireUrl(label: string): string {
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    throw new Error(`@gatimitra/redis: REDIS_URL is not set (${label}). Required for cache + locks + queue.`);
  }
  return url;
}

/** A client whose retry strategy gave up is permanently closed; replace it after the back-off. */
function isDead(instance: RedisInstance | null): boolean {
  return instance != null && instance.status === "end";
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal", "redis"]);
let _isolationWarned = false;

/**
 * Development ↔ production isolation: outside production (NODE_ENV !==
 * "production") refuse a non-local Redis unless REDIS_ALLOW_REMOTE_IN_DEV=true.
 * Local `.env` files used to point at the production Redis, so a local worker
 * could consume production jobs. Production containers set NODE_ENV=production.
 */
export function assertRedisIsolation(url: string): void {
  if (process.env.NODE_ENV === "production") return;
  const allow = (process.env.REDIS_ALLOW_REMOTE_IN_DEV ?? "").trim().toLowerCase();
  if (allow === "true" || allow === "1" || allow === "yes") return;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    host = "";
  }
  if (host && (LOCAL_HOSTS.has(host) || host.startsWith("127.") || host.endsWith(".localhost"))) return;
  const message =
    "@gatimitra/redis: refusing a non-local REDIS_URL outside production (NODE_ENV is not 'production'). " +
    "Use a local/test Redis, or set REDIS_ALLOW_REMOTE_IN_DEV=true if you really intend to.";
  if (!_isolationWarned) {
    _isolationWarned = true;
    // eslint-disable-next-line no-console
    console.error(`[redis] ${message}`);
  }
  throw new RedisUnavailableError(message);
}

function create(role: Role): RedisInstance {
  const url = requireUrl(role);
  assertRedisIsolation(url);
  if (_redisMarkedUnavailable && !shouldAttemptConnect()) {
    throw new RedisUnavailableError(`@gatimitra/redis: Redis ${role} unavailable (optional mode backoff).`);
  }
  const instance = new RedisCtor(url, { ...buildOptions(role), ...redisTlsOptions(url) });
  attachErrorHandler(instance, role);
  return instance;
}

/** The command connection (bounded command deadline). */
export function getRedis(): RedisInstance {
  if (_client && !isDead(_client)) return _client;
  _client = create("client");
  return _client;
}

/**
 * A dedicated subscriber connection. Redis pub/sub requires a separate
 * connection from the command client because a subscribed client cannot run
 * normal commands. Used by the ws-gateway and the backend config listeners.
 */
export function getRedisSubscriber(): RedisInstance {
  if (_subscriber && !isDead(_subscriber)) return _subscriber;
  _subscriber = create("subscriber");
  return _subscriber;
}

/**
 * The BullMQ connection: no command deadline (blocking pops wait for jobs),
 * maxRetriesPerRequest null as BullMQ requires. Never use it for cache/lock calls.
 */
export function getQueueRedis(): RedisInstance {
  if (_queue && !isDead(_queue)) return _queue;
  _queue = create("queue");
  return _queue;
}

function isTimeoutError(err: unknown): boolean {
  const msg = String((err as { message?: string } | null)?.message ?? "").toLowerCase();
  return msg.includes("timed out") || msg.includes("timeout");
}

/**
 * Run one unit of work on the command connection behind the circuit breaker.
 * Throws RedisUnavailableError immediately while the breaker is open, so a
 * Redis outage costs callers nothing after the first few failures.
 */
export type RunCommandOptions = {
  /**
   * Per-call deadline (connect + reply). Shorter than the connection ceiling
   * for cache calls. A command that misses it may still execute on the server
   * later — use deadlines only where a late execution is harmless (cache
   * reads/writes), never as a reason to re-send a mutation.
   */
  deadlineMs?: number;
};

export async function runCommand<T>(
  op: string,
  family: string,
  fn: (redis: RedisInstance) => Promise<T>,
  opts?: RunCommandOptions,
): Promise<T> {
  if (!isRedisConfigured()) {
    reportCommand(op, family, "unavailable", 0);
    throw new RedisUnavailableError("@gatimitra/redis: REDIS_URL is not set");
  }
  if (!breakerAllows()) {
    reportCommand(op, family, "breaker_open", 0);
    throw new RedisUnavailableError("@gatimitra/redis: circuit open");
  }
  const started = Date.now();
  try {
    const work = (async () => {
      const redis = getRedis();
      await ensureRedisConnected(redis);
      return fn(redis);
    })();
    const out = opts?.deadlineMs
      ? await withTimeout(work, opts.deadlineMs, "@gatimitra/redis: call timed out (deadline)")
      : await work;
    recordSuccess();
    reportCommand(op, family, "ok", Date.now() - started);
    return out;
  } catch (err) {
    if (isReplyError(err)) {
      // Redis answered: the transport is fine.
      recordSuccess();
      reportCommand(op, family, "error", Date.now() - started);
    } else {
      recordFailure();
      reportCommand(op, family, isTimeoutError(err) ? "timeout" : "unavailable", Date.now() - started);
    }
    throw err;
  }
}

// When the breaker opens, the socket may be silently dead (NAT drop, failover):
// force a fresh one so recovery does not wait for TCP keepalive to notice.
onBreakerOpen(() => {
  const now = Date.now();
  if (now - _lastForcedReconnectMs < FORCED_RECONNECT_MIN_INTERVAL_MS) return;
  if (_client && (_client.status === "ready" || _client.status === "connect")) {
    _lastForcedReconnectMs = now;
    try {
      _client.disconnect(true);
    } catch {
      /* ignored */
    }
  }
});

export type RedisHealth = {
  configured: boolean;
  connections: { client: string; subscriber: string; queue: string };
  breaker: string;
  stats: ReturnType<typeof getRedisStats>;
};

/** Connection state without any network call (safe for frequent health probes). */
export function redisHealth(): RedisHealth {
  return {
    configured: isRedisConfigured(),
    connections: {
      client: _client?.status ?? "not_created",
      subscriber: _subscriber?.status ?? "not_created",
      queue: _queue?.status ?? "not_created",
    },
    breaker: breakerState(),
    stats: getRedisStats(),
  };
}

/** One PING on the command connection, bounded; returns round-trip ms or null. */
export async function pingRedis(): Promise<number | null> {
  try {
    const started = Date.now();
    await runCommand("ping", "health", (r) => r.ping());
    return Date.now() - started;
  } catch {
    return null;
  }
}

async function quitBounded(instance: RedisInstance): Promise<void> {
  try {
    await withTimeout(instance.quit(), QUIT_TIMEOUT_MS, "quit timed out");
  } catch {
    try {
      instance.disconnect();
    } catch {
      /* ignored */
    }
  }
}

/** Close all open connections. Wire into your service's graceful-shutdown handler. */
export async function closeRedis(): Promise<void> {
  const tasks: Array<Promise<unknown>> = [];
  for (const instance of [_client, _subscriber, _queue]) {
    if (instance) tasks.push(quitBounded(instance));
  }
  _client = null;
  _subscriber = null;
  _queue = null;
  _redisMarkedUnavailable = false;
  await Promise.all(tasks);
}
