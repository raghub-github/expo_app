/**
 * Real-Redis integration harness (not shipped; excluded from the build).
 *
 * Safety rules, enforced here rather than trusted:
 *   - every URL must point at a local host (localhost / 127.x / ::1 / a docker
 *     service name); a remote URL aborts the run before any command is sent;
 *   - every key this run writes lives under `it:<runId>:` and cleanup deletes
 *     only that prefix (SCAN, never KEYS/FLUSH*);
 *   - destructive faults (pause, stop, restart, maxmemory) run only against a
 *     disposable container this harness started itself, and that container is
 *     removed afterwards by name.
 */
import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RUN_ID = randomBytes(4).toString("hex");
export const PREFIX = `it:${RUN_ID}:`;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|redis|redis-it|host\.docker\.internal)$/i;

export function assertLocalRedisUrl(url: string): void {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    host = "";
  }
  if (!LOCAL.test(host)) {
    throw new Error("integration harness: refusing a non-local Redis URL (tests never run against shared/production Redis)");
  }
}

/** The non-destructive target (dev Redis, a dedicated logical DB). Empty → suite skipped. */
export function integrationUrl(): string {
  const url = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
  if (url) assertLocalRedisUrl(url);
  return url;
}

/** Env for the package under test, in this process or a child. */
export function packageEnv(url: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("REDIS_") || k === "DATABASE_URL") delete env[k];
  }
  return {
    ...env,
    NODE_ENV: "test",
    REDIS_URL: url,
    REDIS_KEY_PREFIX: PREFIX,
    REDIS_OPTIONAL: "false", // production semantics: no silent local lock fallback
    REDIS_CACHE_ENABLED: "true",
    ...extra,
  };
}

/** Apply packageEnv() to this process (for in-process tests). */
export function usePackageEnv(url: string, extra: Record<string, string> = {}): void {
  const next = packageEnv(url, extra);
  for (const k of Object.keys(process.env)) if (!(k in next)) delete process.env[k];
  Object.assign(process.env, next);
}

export function adminClient(url: string): Redis {
  assertLocalRedisUrl(url);
  const c = new Redis(url, { maxRetriesPerRequest: 1, connectTimeout: 2_000, lazyConnect: false });
  c.on("error", () => undefined); // faults are intentional in these suites
  return c;
}

/** Delete only this run's keys. */
export async function cleanupRunKeys(admin: Redis): Promise<number> {
  let cursor = "0";
  let deleted = 0;
  do {
    const [next, keys] = await admin.scan(cursor, "MATCH", `${PREFIX}*`, "COUNT", 500);
    cursor = next;
    if (keys.length) deleted += await admin.del(...keys);
  } while (cursor !== "0");
  return deleted;
}

export async function waitFor(cond: () => Promise<boolean> | boolean, timeoutMs: number, stepMs = 10): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await cond()) return Date.now() - started;
    await sleep(stepMs);
  }
  throw new Error(`waitFor: condition not met within ${timeoutMs} ms`);
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

/* ─── child processes running the real package ─────────────────────────── */

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class Child {
  private seq = 0;
  private pending = new Map<number, Pending>();
  private constructor(readonly proc: ChildProcess, readonly name: string) {
    proc.on("message", (m: { id?: number; ok?: boolean; result?: unknown; error?: string }) => {
      if (typeof m?.id !== "number") return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(`${this.name}: ${m.error}`));
    });
    proc.on("exit", () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`${this.name} exited`));
      }
      this.pending.clear();
    });
  }

  static start(name: string, env: NodeJS.ProcessEnv): Promise<Child> {
    const proc = fork(path.join(HERE, "child.ts"), [], {
      execArgv: ["--import", "tsx"],
      env,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${name}: did not start`)), 20_000);
      proc.once("message", (m: { ready?: boolean }) => {
        if (m?.ready) {
          clearTimeout(timer);
          resolve(new Child(proc, name));
        }
      });
      proc.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`${name}: exited during start (code ${code})`));
      });
    });
  }

  call<T = unknown>(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name}: ${op} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.proc.send({ id, op, args });
    });
  }

  async stop(): Promise<void> {
    if (this.proc.exitCode !== null) return;
    try {
      await this.call("exit", {}, 3_000);
    } catch {
      /* fall through to kill */
    }
    await sleep(50);
    if (this.proc.exitCode === null) this.proc.kill("SIGKILL");
  }
}

export async function startChildren(n: number, env: NodeJS.ProcessEnv): Promise<Child[]> {
  return Promise.all(Array.from({ length: n }, (_, i) => Child.start(`child${i + 1}`, env)));
}

/* ─── disposable Redis container for destructive faults ────────────────── */

export type Disposable = {
  name: string;
  url: string;
  docker: (...args: string[]) => string;
  remove: () => void;
};

/** Docker binary for destructive tests; empty → destructive suite skipped. */
export function dockerBin(): string {
  return (process.env.REDIS_IT_DOCKER ?? "").trim();
}

export async function startDisposableRedis(image = process.env.REDIS_IT_IMAGE?.trim() || "redis:8-alpine"): Promise<Disposable> {
  const bin = dockerBin();
  if (!bin) throw new Error("REDIS_IT_DOCKER not set");
  const docker = (...args: string[]) => execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const name = `gm-redis-it-${RUN_ID}`;
  const port = 16_400 + Math.floor(Math.random() * 500);
  docker(
    "run", "-d", "--name", name, "-p", `127.0.0.1:${port}:6379`,
    image, "redis-server", "--save", "", "--appendonly", "no", "--maxmemory-policy", "noeviction",
  );
  const url = `redis://127.0.0.1:${port}`;
  const probe = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  await waitFor(async () => {
    try {
      if (probe.status !== "ready") await probe.connect();
      return (await probe.ping()) === "PONG";
    } catch {
      probe.disconnect();
      return false;
    }
  }, 30_000, 200);
  probe.disconnect();
  return {
    name,
    url,
    docker,
    remove: () => {
      try {
        docker("rm", "-f", name);
      } catch {
        /* already gone */
      }
    },
  };
}
