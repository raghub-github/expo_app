/**
 * Atomic "cooldown + fixed windows" limiter in ONE round trip (Lua).
 *
 * Semantics (identical to the step-by-step version it replaces):
 *   1. SET cooldown NX EX cooldownSec. If the key exists → blocked "cooldown",
 *      retry after its TTL.
 *   2. For each window in order: INCR; when the count is 1 set its TTL; when
 *      the count exceeds the cap → blocked by that window, retry after its TTL.
 *      Later windows are not counted once an earlier one blocks.
 *   3. Otherwise allowed.
 *
 * Self-heal: a counter that somehow has no TTL (a crash between INCR and EXPIRE
 * in the old multi-command version) gets its window TTL again instead of
 * blocking that identity forever.
 *
 * All keys of one check should share a hash tag (`{…}`) if Redis Cluster is ever
 * used; on a standalone server any keys work.
 */
import { createHash } from "node:crypto";
import type { Redis as RedisInstance } from "ioredis";
import { runCommand } from "./client.js";

const SCRIPT = `
local cd = KEYS[1]
local cdSec = tonumber(ARGV[1])
if not redis.call('SET', cd, '1', 'EX', cdSec, 'NX') then
  local t = redis.call('TTL', cd)
  if t == -1 then
    redis.call('EXPIRE', cd, cdSec)
    t = cdSec
  end
  return {1, t}
end
for i = 2, #KEYS do
  local ttl = tonumber(ARGV[(i - 2) * 2 + 2])
  local cap = tonumber(ARGV[(i - 2) * 2 + 3])
  local n = redis.call('INCR', KEYS[i])
  if n == 1 then
    redis.call('EXPIRE', KEYS[i], ttl)
  elseif redis.call('TTL', KEYS[i]) == -1 then
    redis.call('EXPIRE', KEYS[i], ttl)
  end
  if n > cap then
    return {i, redis.call('TTL', KEYS[i])}
  end
end
return {0, 0}
`;

const SCRIPT_SHA = createHash("sha1").update(SCRIPT).digest("hex");

export type LimitWindow = { key: string; ttlSec: number; cap: number };

export type LimitCheck = {
  cooldownKey: string;
  cooldownSec: number;
  windows: LimitWindow[];
};

/** blockedBy: -1 allowed, 0 cooldown, i ≥ 1 → windows[i-1]. ttlSec is the key's TTL (may be ≤ 0). */
export type LimitResult = { allowed: true } | { allowed: false; blockedBy: number; ttlSec: number };

function isNoScript(err: unknown): boolean {
  return String((err as { message?: string } | null)?.message ?? "").includes("NOSCRIPT");
}

async function evalLimiter(r: RedisInstance, keys: string[], args: Array<string | number>): Promise<unknown> {
  try {
    return await r.evalsha(SCRIPT_SHA, keys.length, ...keys, ...args);
  } catch (err) {
    if (!isNoScript(err)) throw err;
    return await r.eval(SCRIPT, keys.length, ...keys, ...args);
  }
}

/**
 * Check and record one attempt. Throws when Redis is unreachable (caller
 * applies its in-process fallback); never returns "allowed" on an error.
 */
export async function checkAndRecordLimits(check: LimitCheck, family = "rl"): Promise<LimitResult> {
  const cooldownSec = Math.max(1, Math.floor(check.cooldownSec));
  const keys = [check.cooldownKey, ...check.windows.map((w) => w.key)];
  const args: Array<string | number> = [cooldownSec];
  for (const w of check.windows) {
    args.push(Math.max(1, Math.floor(w.ttlSec)), Math.max(0, Math.floor(w.cap)));
  }
  const raw = await runCommand("ratelimit", family, (r) => evalLimiter(r, keys, args));
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error("@gatimitra/redis: unexpected limiter reply");
  }
  const code = Number(raw[0]);
  const ttl = Number(raw[1]);
  if (!Number.isInteger(code) || code < 0 || code > check.windows.length + 1) {
    throw new Error("@gatimitra/redis: unexpected limiter reply");
  }
  if (code === 0) return { allowed: true };
  // Lua code 1 = cooldown; 2..n+1 = windows[0..n-1]
  return { allowed: false, blockedBy: code - 1, ttlSec: Number.isFinite(ttl) ? ttl : -2 };
}

export const __limiterScriptForTests = SCRIPT;
