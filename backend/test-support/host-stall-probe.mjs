/**
 * Host stall probe for local benchmarks: `SELECT 1` and Redis `PING` every 50 ms on their own connections (no client
 * timeouts), plus this process's event-loop lag. Prints every call slower than 300 ms with its start time, then
 * p50/p99/max per probe. Run it next to a benchmark started with BENCH_SLOW_MS to tell host pauses (both services
 * stall at the same instant) from slow application code. Local services only.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… REDIS_INTEGRATION_URL=redis://127.0.0.1:6380/9 \
 *   node test-support/host-stall-probe.mjs [seconds]
 */
import postgres from "postgres";
import Redis from "ioredis";

const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const RU = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");
if (!/^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/.test(RU)) throw new Error("REDIS_INTEGRATION_URL must be a local Redis");
const SECONDS = Math.max(10, Number(process.argv[2] ?? 600));
const SLOW_MS = 300;

const sql = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
const redis = new Redis(RU, { maxRetriesPerRequest: null });
const log = (o) => console.log(JSON.stringify(o));
const samples = { pg: [], redis: [], eventLoop: [] };

async function probe(name, call) {
  const end = Date.now() + SECONDS * 1000;
  while (Date.now() < end) {
    const at = Date.now();
    const t = performance.now();
    try {
      await call();
    } catch (e) {
      log({ probe: name, at: new Date(at).toISOString(), error: String(e?.message ?? e) });
    }
    const ms = performance.now() - t;
    samples[name].push(ms);
    if (ms > SLOW_MS) log({ probe: name, at: new Date(at).toISOString(), ms: Math.round(ms) });
    await new Promise((r) => setTimeout(r, 50));
  }
}

let last = performance.now();
const lag = setInterval(() => {
  const now = performance.now();
  const ms = now - last - 50;
  last = now;
  samples.eventLoop.push(ms);
  if (ms > SLOW_MS) log({ probe: "eventLoop", at: new Date(Date.now() - ms).toISOString(), ms: Math.round(ms) });
}, 50);

const pct = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Number(s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))].toFixed(1)) : null;
};

log({ start: new Date().toISOString(), seconds: SECONDS });
try {
  await Promise.all([probe("pg", () => sql`SELECT 1`), probe("redis", () => redis.ping())]);
} finally {
  clearInterval(lag);
  for (const [name, xs] of Object.entries(samples)) {
    log({ summary: name, calls: xs.length, p50: pct(xs, 0.5), p99: pct(xs, 0.99), max: pct(xs, 1) });
  }
  log({ end: new Date().toISOString() });
  await sql.end({ timeout: 2 });
  redis.disconnect();
}
