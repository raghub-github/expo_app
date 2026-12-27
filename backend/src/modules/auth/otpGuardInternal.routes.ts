/**
 * Central OTP send limiter for the web apps (U-11).
 *
 *   POST /v1/auth/internal/otp-send-guard
 *   header  x-gm-otp-guard-secret: <OTP_GUARD_INTERNAL_SECRET>
 *   body    { "phone": "+91…", "app": "cxsite" | "partnersite" | "dashboard" | … }
 *   200     { "allowed": true } | { "allowed": false, "reason": …, "retryAfterSec": n }
 *
 * The web apps' servers (cxsite /api/auth/otp, partnersite Send-SMS hook and
 * staff action OTP, dashboard OTP routes) call this before spending an SMS, so
 * a phone has ONE budget across every app: the same checkAndRecordOtpSend the
 * backend's own OTP paths use (atomic Redis limiter, HMAC-keyed identifiers;
 * when Redis is down, the database ledger if OTP_GUARD_DB_LEDGER is on, else or
 * if that fails too the in-process limiter — never unlimited, never refuse-all).
 *
 * Server-to-server only: the secret lives in server env (never NEXT_PUBLIC_ /
 * EXPO_PUBLIC_), is compared in constant time, and must be at least 32
 * characters. Without it the endpoint answers 503 and the web apps use their
 * own in-process limiter. The phone number is never logged or echoed.
 */
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { checkAndRecordOtpSend, phoneKey } from "./otpSendGuard.js";

export const OTP_GUARD_SECRET_HEADER = "x-gm-otp-guard-secret";
const MIN_SECRET_LENGTH = 32;
const APPS = new Set(["cxsite", "partnersite", "dashboard", "coredash", "rider-web", "backend"]);

export function otpGuardSecretConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.OTP_GUARD_INTERNAL_SECRET ?? "").trim().length >= MIN_SECRET_LENGTH;
}

/** Constant-time comparison; false when the secret is unset or too short. */
export function otpGuardSecretMatches(given: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!otpGuardSecretConfigured(env)) return false;
  const want = Buffer.from(String(env.OTP_GUARD_INTERNAL_SECRET).trim(), "utf8");
  const got = Buffer.from(typeof given === "string" ? given : "", "utf8");
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function otpGuardInternalRoutes(app: FastifyInstance): Promise<void> {
  app.post("/internal/otp-send-guard", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!otpGuardSecretConfigured()) {
      return reply.code(503).send({ error: "otp_guard_not_configured" });
    }
    if (!otpGuardSecretMatches(request.headers[OTP_GUARD_SECRET_HEADER])) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const body = (request.body ?? {}) as { phone?: unknown; app?: unknown };
    const phone = typeof body.phone === "string" ? body.phone : "";
    const caller = typeof body.app === "string" && APPS.has(body.app) ? body.app : "unknown";
    if (!phoneKey(phone) || phoneKey(phone).length < 10) {
      return reply.code(400).send({ error: "invalid_phone" });
    }
    const decision = await checkAndRecordOtpSend(phone);
    request.log.info(
      { otpGuard: { app: caller, allowed: decision.allowed, reason: decision.allowed ? null : decision.reason } },
      "[otp-guard] web send check",
    );
    return reply.code(200).send(decision);
  });
}
