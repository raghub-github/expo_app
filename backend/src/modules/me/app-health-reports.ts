/**
 * Customer-app process-death reports (GmAppHealth native module).
 *
 * The app uploads, on its next launch, why the previous process died: Android
 * exit reasons (CRASH / CRASH_NATIVE / ANR / LOW_MEMORY / ...) and the last Java
 * crash stack, plus recent JS errors (release builds contain JS fatals instead of
 * exiting, but they can still leave a broken screen). Pure row building lives
 * here so it is testable without a DB.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

const MAX_DETAIL = 16_000;
const MAX_SUMMARY = 2_000;

/** Exit reasons that are NOT the app failing (user / installer actions). */
const IGNORED_EXIT_REASONS = new Set(["USER_REQUESTED", "USER_STOPPED", "PACKAGE_UPDATED", "PACKAGE_STATE_CHANGE"]);

export const appHealthExitReasonSchema = z.object({
  timestamp: z.number().finite().nonnegative(),
  reason: z.number().int(),
  reasonName: z.string().max(40),
  status: z.number().int().optional(),
  importance: z.number().int().optional(),
  pssKb: z.number().finite().optional(),
  rssKb: z.number().finite().optional(),
  description: z.string().max(4_000).optional(),
  processName: z.string().max(200).optional(),
  trace: z.string().max(20_000).optional(),
});

export const appHealthJavaCrashSchema = z.object({
  timestamp: z.number().finite().nonnegative(),
  thread: z.string().max(200).optional(),
  exception: z.string().max(300).optional(),
  message: z.string().max(4_000).optional(),
  rootException: z.string().max(300).optional(),
  rootMessage: z.string().max(4_000).optional(),
  stack: z.string().max(20_000).optional(),
  sdkInt: z.number().int().optional(),
});

export const appHealthJsErrorSchema = z.object({
  timestamp: z.number().finite().nonnegative(),
  source: z.string().max(80),
  message: z.string().max(2_000),
  stack: z.string().max(8_000).optional(),
  fatal: z.boolean().optional(),
});

export const appHealthReportBodySchema = z.object({
  app: z.enum(["customer"]).default("customer"),
  appVersion: z.string().max(40).optional(),
  buildVersion: z.string().max(40).optional(),
  osVersion: z.string().max(40).optional(),
  device: z.string().max(160).optional(),
  javaCrash: appHealthJavaCrashSchema.nullable().optional(),
  exitReasons: z.array(appHealthExitReasonSchema).max(10).default([]),
  jsErrors: z.array(appHealthJsErrorSchema).max(10).default([]),
});

export type AppHealthReportBody = z.infer<typeof appHealthReportBodySchema>;

export type AppHealthRow = {
  app: string;
  userId: string | null;
  kind: "java_crash" | "exit_reason" | "js_error";
  reason: string;
  importance: number | null;
  occurredAt: string;
  appVersion: string | null;
  buildVersion: string | null;
  osVersion: string | null;
  device: string | null;
  summary: string;
  detail: string;
  pssKb: number | null;
  rssKb: number | null;
  dedupeKey: string;
};

function clip(s: string | undefined | null, max: number): string {
  const v = String(s ?? "");
  return v.length > max ? v.slice(0, max) : v;
}

function isoFromMs(ms: number): string {
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date(0).toISOString();
}

export function buildAppHealthRows(userId: string | null, body: AppHealthReportBody): AppHealthRow[] {
  const base = {
    app: body.app ?? "customer",
    userId,
    appVersion: body.appVersion ?? null,
    buildVersion: body.buildVersion ?? null,
    osVersion: body.osVersion ?? null,
    device: body.device ?? null,
  };
  const who = userId ?? "anon";
  const rows: AppHealthRow[] = [];

  const crash = body.javaCrash;
  if (crash) {
    const exception = crash.rootException || crash.exception || "UnknownException";
    const message = crash.rootMessage || crash.message || "";
    rows.push({
      ...base,
      kind: "java_crash",
      reason: "CRASH",
      importance: null,
      occurredAt: isoFromMs(crash.timestamp),
      summary: clip(message ? `${exception}: ${message}` : exception, MAX_SUMMARY),
      detail: clip(crash.stack, MAX_DETAIL),
      pssKb: null,
      rssKb: null,
      dedupeKey: `${base.app}:${who}:java_crash:${Math.trunc(crash.timestamp)}`,
    });
  }

  for (const e of body.exitReasons ?? []) {
    if (IGNORED_EXIT_REASONS.has(e.reasonName)) continue;
    rows.push({
      ...base,
      kind: "exit_reason",
      reason: e.reasonName || `REASON_${e.reason}`,
      importance: e.importance ?? null,
      occurredAt: isoFromMs(e.timestamp),
      summary: clip(e.description, MAX_SUMMARY),
      detail: clip(e.trace, MAX_DETAIL),
      pssKb: e.pssKb != null ? Math.trunc(e.pssKb) : null,
      rssKb: e.rssKb != null ? Math.trunc(e.rssKb) : null,
      dedupeKey: `${base.app}:${who}:exit:${Math.trunc(e.timestamp)}:${e.reason}`,
    });
  }

  for (const j of body.jsErrors ?? []) {
    const fingerprint = createHash("sha1").update(`${j.source}\n${j.message}`).digest("hex").slice(0, 12);
    rows.push({
      ...base,
      kind: "js_error",
      reason: j.fatal ? "JS_FATAL" : "JS_ERROR",
      importance: null,
      occurredAt: isoFromMs(j.timestamp),
      summary: clip(`${j.source}: ${j.message}`, MAX_SUMMARY),
      detail: clip(j.stack, MAX_DETAIL),
      pssKb: null,
      rssKb: null,
      dedupeKey: `${base.app}:${who}:js:${Math.trunc(j.timestamp)}:${fingerprint}`,
    });
  }
  return rows;
}
