/**
 * Persisted queue of real JS failures (uncaught errors + error-boundary catches)
 * so lib/appHealthReporter.ts can upload them on the next launch.
 *
 * Release builds swallow JS fatals (lib/crashReporting.ts) instead of exiting,
 * but the screen can still be left broken — and those errors never left the
 * device. Pure logic with injectable storage so it runs under node:test.
 */

export type QueuedJsError = {
  timestamp: number;
  source: string;
  message: string;
  stack?: string;
  fatal?: boolean;
};

export type KeyValueStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
};

export const JS_ERROR_QUEUE_KEY = "gm.appHealth.jsErrors.v1";
export const JS_ERROR_QUEUE_MAX = 10;
/** Same source+message again within this window is a loop, not news. */
export const JS_ERROR_REPEAT_WINDOW_MS = 60_000;

const MAX_SOURCE = 80;
const MAX_MESSAGE = 2_000;
const MAX_STACK = 8_000;

function clip(v: unknown, max: number): string {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return s.length > max ? s.slice(0, max) : s;
}

function isEntry(v: unknown): v is QueuedJsError {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.timestamp === "number" &&
    Number.isFinite(e.timestamp) &&
    e.timestamp >= 0 &&
    typeof e.source === "string" &&
    typeof e.message === "string"
  );
}

export function normalizeJsError(e: QueuedJsError): QueuedJsError {
  const out: QueuedJsError = {
    timestamp: Math.max(0, Math.trunc(Number.isFinite(e.timestamp) ? e.timestamp : 0)),
    source: clip(e.source, MAX_SOURCE) || "unknown",
    message: clip(e.message, MAX_MESSAGE) || "(no message)",
  };
  if (e.stack) out.stack = clip(e.stack, MAX_STACK);
  if (e.fatal) out.fatal = true;
  return out;
}

function keyOf(e: QueuedJsError): string {
  return `${e.timestamp}\u0000${e.source}\u0000${e.message}`;
}

export function createJsErrorQueue(storage: KeyValueStorage) {
  // Serialise read-modify-write so two quick errors never drop each other.
  let chain: Promise<unknown> = Promise.resolve();
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };

  const read = async (): Promise<QueuedJsError[]> => {
    try {
      const raw = await storage.getItem(JS_ERROR_QUEUE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
    } catch {
      return [];
    }
  };

  const write = async (list: QueuedJsError[]): Promise<void> => {
    try {
      await storage.setItem(JS_ERROR_QUEUE_KEY, JSON.stringify(list));
    } catch {
      // best-effort
    }
  };

  return {
    /** Never throws. */
    enqueue(entry: QueuedJsError): Promise<void> {
      return run(async () => {
        const e = normalizeJsError(entry);
        const list = await read();
        const last = list[list.length - 1];
        if (
          last &&
          last.source === e.source &&
          last.message === e.message &&
          e.timestamp - last.timestamp < JS_ERROR_REPEAT_WINDOW_MS
        ) {
          return;
        }
        list.push(e);
        await write(list.slice(-JS_ERROR_QUEUE_MAX));
      }).catch(() => undefined);
    },
    /** Current queue (oldest first). */
    snapshot(): Promise<QueuedJsError[]> {
      return run(read).catch(() => []);
    },
    /** Remove exactly the entries that were uploaded; newer ones stay. */
    ack(sent: QueuedJsError[]): Promise<void> {
      return run(async () => {
        if (sent.length === 0) return;
        const keys = new Set(sent.map(keyOf));
        const list = await read();
        await write(list.filter((e) => !keys.has(keyOf(e))));
      }).catch(() => undefined);
    },
  };
}

export type JsErrorQueue = ReturnType<typeof createJsErrorQueue>;
