/**
 * Pure payload building for lib/appHealthReporter.ts (no React Native imports,
 * so it runs under node:test). Clips every field to the backend's zod limits
 * (backend/src/modules/me/app-health-reports.ts): one oversized field would
 * otherwise 400 the whole report on every launch.
 */

export type NativeExitReason = {
  timestamp?: number;
  reason?: number;
  reasonName?: string;
  status?: number;
  importance?: number;
  pssKb?: number;
  rssKb?: number;
  description?: string;
  processName?: string;
  trace?: string;
};

export type NativePendingReports = {
  javaCrash?: string | null;
  exitReasons?: NativeExitReason[] | null;
  sdkInt?: number;
  manufacturer?: string;
  model?: string;
};

export type AppHealthJavaCrash = {
  timestamp: number;
  thread?: string;
  exception?: string;
  message?: string;
  rootException?: string;
  rootMessage?: string;
  stack?: string;
  sdkInt?: number;
};

export type AppHealthExitReason = {
  timestamp: number;
  reason: number;
  reasonName: string;
  status?: number;
  importance?: number;
  pssKb?: number;
  rssKb?: number;
  description?: string;
  processName?: string;
  trace?: string;
};

export type AppHealthJsError = {
  timestamp: number;
  source: string;
  message: string;
  stack?: string;
  fatal?: boolean;
};

export type AppHealthBody = {
  app: "customer";
  appVersion?: string;
  buildVersion?: string;
  osVersion?: string;
  device?: string;
  javaCrash: AppHealthJavaCrash | null;
  exitReasons: AppHealthExitReason[];
  jsErrors: AppHealthJsError[];
};

const MAX_EXIT_REASONS = 10;
const MAX_JS_ERRORS = 10;

function clip(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  return v.length > max ? v.slice(0, max) : v;
}

function finiteNonNeg(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function int(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : undefined;
}

function finite(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function parseJavaCrash(raw: unknown): AppHealthJavaCrash | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  let obj: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const timestamp = finiteNonNeg(obj.timestamp);
  if (timestamp == null) return null;
  return {
    timestamp,
    thread: clip(obj.thread, 200),
    exception: clip(obj.exception, 300),
    message: clip(obj.message, 4_000),
    rootException: clip(obj.rootException, 300),
    rootMessage: clip(obj.rootMessage, 4_000),
    stack: clip(obj.stack, 20_000),
    sdkInt: int(obj.sdkInt),
  };
}

export function normalizeExitReason(raw: NativeExitReason | null | undefined): AppHealthExitReason | null {
  if (!raw || typeof raw !== "object") return null;
  const timestamp = finiteNonNeg(raw.timestamp);
  const reason = int(raw.reason);
  if (timestamp == null || reason == null) return null;
  return {
    timestamp,
    reason,
    reasonName: clip(raw.reasonName, 40) || "UNKNOWN",
    status: int(raw.status),
    importance: int(raw.importance),
    pssKb: finite(raw.pssKb),
    rssKb: finite(raw.rssKb),
    description: clip(raw.description, 4_000),
    processName: clip(raw.processName, 200),
    trace: clip(raw.trace, 20_000),
  };
}

export function normalizeJsErrorForUpload(raw: unknown): AppHealthJsError | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const timestamp = finiteNonNeg(r.timestamp);
  if (timestamp == null) return null;
  const out: AppHealthJsError = {
    timestamp,
    source: clip(r.source, 80) || "unknown",
    message: clip(r.message, 2_000) || "(no message)",
  };
  const stack = clip(r.stack, 8_000);
  if (stack) out.stack = stack;
  if (r.fatal === true) out.fatal = true;
  return out;
}

/**
 * Returns null when there is nothing to send. `maxExitTs` is the newest exit
 * timestamp included, so the caller only asks for newer ones next launch.
 */
export function buildAppHealthPayload(
  pending: NativePendingReports | null | undefined,
  meta: { appVersion?: string; buildVersion?: string; osVersion?: string },
  rawJsErrors: unknown[] = []
): { body: AppHealthBody; maxExitTs: number } | null {
  const native: NativePendingReports = pending && typeof pending === "object" ? pending : {};
  const javaCrash = parseJavaCrash(native.javaCrash);
  const jsErrors = (Array.isArray(rawJsErrors) ? rawJsErrors : [])
    .map(normalizeJsErrorForUpload)
    .filter((e): e is AppHealthJsError => e != null)
    .slice(-MAX_JS_ERRORS);
  const exitReasons = (Array.isArray(native.exitReasons) ? native.exitReasons : [])
    .map(normalizeExitReason)
    .filter((e): e is AppHealthExitReason => e != null)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_EXIT_REASONS);
  if (!javaCrash && exitReasons.length === 0 && jsErrors.length === 0) return null;

  const device = [native.manufacturer, native.model]
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .join(" ")
    .trim();
  const maxExitTs = exitReasons.reduce((m, e) => Math.max(m, e.timestamp), 0);
  return {
    body: {
      app: "customer",
      appVersion: clip(meta.appVersion, 40),
      buildVersion: clip(meta.buildVersion, 40),
      osVersion: clip(meta.osVersion, 40),
      device: clip(device, 160) || undefined,
      javaCrash,
      exitReasons,
      jsErrors,
    },
    maxExitTs,
  };
}
