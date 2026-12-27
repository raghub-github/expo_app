export type LimitWindow = {
    key: string;
    ttlSec: number;
    cap: number;
};
export type LimitCheck = {
    cooldownKey: string;
    cooldownSec: number;
    windows: LimitWindow[];
};
/** blockedBy: -1 allowed, 0 cooldown, i ≥ 1 → windows[i-1]. ttlSec is the key's TTL (may be ≤ 0). */
export type LimitResult = {
    allowed: true;
} | {
    allowed: false;
    blockedBy: number;
    ttlSec: number;
};
/**
 * Check and record one attempt. Throws when Redis is unreachable (caller
 * applies its in-process fallback); never returns "allowed" on an error.
 */
export declare function checkAndRecordLimits(check: LimitCheck, family?: string): Promise<LimitResult>;
export declare const __limiterScriptForTests = "\nlocal cd = KEYS[1]\nlocal cdSec = tonumber(ARGV[1])\nif not redis.call('SET', cd, '1', 'EX', cdSec, 'NX') then\n  local t = redis.call('TTL', cd)\n  if t == -1 then\n    redis.call('EXPIRE', cd, cdSec)\n    t = cdSec\n  end\n  return {1, t}\nend\nfor i = 2, #KEYS do\n  local ttl = tonumber(ARGV[(i - 2) * 2 + 2])\n  local cap = tonumber(ARGV[(i - 2) * 2 + 3])\n  local n = redis.call('INCR', KEYS[i])\n  if n == 1 then\n    redis.call('EXPIRE', KEYS[i], ttl)\n  elseif redis.call('TTL', KEYS[i]) == -1 then\n    redis.call('EXPIRE', KEYS[i], ttl)\n  end\n  if n > cap then\n    return {i, redis.call('TTL', KEYS[i])}\n  end\nend\nreturn {0, 0}\n";
//# sourceMappingURL=ratelimit.d.ts.map