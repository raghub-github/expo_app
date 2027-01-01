import { jwtVerify } from "jose";
import { createSecretKey } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ulid } from "ulid";
import { Webhook, WebhookVerificationError } from "standardwebhooks";
import {
  OtpRequestSchema,
  OtpRequestResponseSchema,
  OtpVerifySchema,
  FirebaseSessionExchangeSchema,
  SessionSchema,
  type FirebaseSessionExchange,
  type OtpVerify,
} from "@gatimitra/contracts";
import { getEnv } from "../../config/env.js";
import { deliverSupabaseOtpViaMsg91 } from "../../services/otp/msg91DeliverSupabaseOtp.js";
import { checkAndRecordOtpSend } from "./otpSendGuard.js";
import { isAutomatedTestClientIp, isUndeliverableDummyPhone, otpClientIp } from "./otpAutomatedClient.js";
import {
  fingerprintIp,
  logOtpAudit,
  maskPhoneForAudit,
  newOtpCorrelationId,
} from "./otpAuditLog.js";
import { issueSupabaseCompatibleJwt } from "./jwt.js";
import {
  merchantAccountExistsForEmail,
  merchantAccountExistsForPhone,
  permissionsForRole,
  resolveMerchantAccountByPhone,
} from "./merchant-account-resolve.js";
import {
  createReviewBypasses,
  resolveReviewBypass,
  otpsEqual,
  isReviewOtpOnForeignPhone,
  maskReviewPhone,
  __test as reviewModeTest,
} from "./reviewMode.js";
import { verifyFirebaseIdToken } from "./firebaseAdmin.js";
import { getDb, getSql } from "../../db/client.js";
import { riders, userProfiles, customers } from "../../db/schema.js";
import { eq } from "drizzle-orm";
import { auth } from "../../plugins/auth.js";
import { applyRiderDeviceLoginPolicy, RiderDeviceChangeLimitError } from "../../lib/rider-device-change-policy.js";
import {
  findConflictingRiderSession,
  buildRiderSessionConflictBody,
  type RiderSessionConflictBody,
} from "../../lib/rider-session-conflict.js";
import {
  issueRiderTakeoverToken,
  verifyRiderTakeoverToken,
} from "../../lib/rider-takeover-token.js";
import { performRiderDeviceTakeover } from "../../lib/rider-session-takeover.js";
import { MERCHANT_SESSION_TTL_SEC, RIDER_SESSION_TTL_SEC } from "./session-ttl.js";
import { markDeviceSessionActive } from "../../lib/device-session-cache.js";
import { otpGuardInternalRoutes } from "./otpGuardInternal.routes.js";
import { resolveRiderLoginGeoForSession, type RiderLoginGeo } from "../../lib/login-geo.js";
import {
  phonesMatch,
  verifySupabaseAccessToken,
} from "./verify-supabase-access-token.js";

const RiderLoginGeoSchema = z
  .object({
    state: z.string().max(128).optional(),
    district: z.string().max(128).optional(),
    town: z.string().max(128).optional(),
    village: z.string().max(128).optional(),
  })
  .optional();

/**
 * Backward-compat gate: only clients that understand the SESSION_CONFLICT flow (the new
 * rider app, which sends this header) get the confirmation behavior. Older apps in the
 * field don't handle 409, so they fall through to the existing silent auto-takeover and
 * keep working during the rollout window. Header presence is enough (value ignored).
 */
function riderClientIsConflictAware(req: { headers: Record<string, unknown> }): boolean {
  const h = req.headers["x-gm-rider-conflict-aware"];
  const v = Array.isArray(h) ? h[0] : h;
  return typeof v === "string" && v.trim().length > 0;
}

/**
 * Single-device gate (§5, §36): when the rider already has an active session on ANOTHER
 * device, return the 409 SESSION_CONFLICT body (carrying a short-lived pending-takeover
 * token) instead of logging in. Returns null when this device may log in directly — a
 * client that predates this flow, the review-bypass phone, the same device, or no non-stale
 * other device. Never revokes anything here; takeover is explicit via /rider/session/takeover.
 */
async function riderLoginConflictOrNull(
  sql: ReturnType<typeof getSql>,
  args: {
    userId: string;
    riderId: number;
    deviceId: string;
    phoneE164: string;
    bypass: boolean;
    clientAware: boolean;
  },
): Promise<RiderSessionConflictBody | null> {
  if (args.bypass || !args.clientAware) return null;
  const conflict = await findConflictingRiderSession(sql, {
    userId: args.userId,
    deviceId: args.deviceId,
  });
  if (!conflict) return null;
  const takeoverToken = await issueRiderTakeoverToken({
    userId: args.userId,
    riderId: args.riderId,
    deviceId: args.deviceId,
    phoneE164: args.phoneE164,
  });
  return buildRiderSessionConflictBody(conflict, takeoverToken);
}

async function riderSessionLoginGeo(
  req: { headers: Record<string, unknown>; ip?: string },
  clientGeo?: RiderLoginGeo | null,
) {
  const ip = riderLoginIp(req);
  return resolveRiderLoginGeoForSession({
    ip,
    headers: req.headers,
    clientGeo,
  });
}

const RiderLoginDeviceMetaSchema = z
  .object({
    deviceType: z.string().max(64).optional(),
    deviceModel: z.string().max(128).optional(),
    os: z.string().max(32).optional(),
    osVersion: z.string().max(64).optional(),
    appVersion: z.string().max(32).optional(),
  })
  .optional();

/** 409 body returned by every rider login path when another device is active (§21). */
const SessionConflictResponseSchema = z.object({
  code: z.literal("SESSION_CONFLICT"),
  error: z.string(),
  message: z.string(),
  existingSession: z.object({
    sessionId: z.string(),
    deviceLabel: z.string(),
    platform: z.string(),
    lastActiveAt: z.string().nullable(),
  }),
  takeoverToken: z.string(),
});

function riderLoginIp(req: { headers: Record<string, unknown>; ip?: string }): string | null {
  return (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? req.ip ?? null;
}

function riderLoginLocation(req: { headers: Record<string, unknown> }): string | null {
  const city = (req.headers["x-vercel-ip-city"] as string) ?? null;
  const country = (req.headers["x-vercel-ip-country"] as string) ?? null;
  return city && country ? `${city}, ${country}` : city ?? country ?? null;
}

const RIDER_REFRESH_CLOCK_TOLERANCE_SEC = 60 * 60 * 24 * 30; // allow refresh up to 30d after JWT exp
const MERCHANT_REFRESH_CLOCK_TOLERANCE_SEC = 60 * 60 * 24 * 30;

async function verifyRiderJwtForRefresh(token: string): Promise<{
  sub: string;
  role: string;
  phoneE164: string;
  deviceId: string;
}> {
  const env = getEnv();
  const currentKey = createSecretKey(Buffer.from(env.SUPABASE_JWT_SECRET, "utf-8"));
  const previousKey = env.SUPABASE_JWT_SECRET_PREVIOUS
    ? createSecretKey(Buffer.from(env.SUPABASE_JWT_SECRET_PREVIOUS, "utf-8"))
    : null;
  const opts = { clockTolerance: RIDER_REFRESH_CLOCK_TOLERANCE_SEC };

  let payload;
  try {
    ({ payload } = await jwtVerify(token, currentKey, opts));
  } catch (e) {
    if (!previousKey) throw e;
    ({ payload } = await jwtVerify(token, previousKey, opts));
  }

  const role = String((payload as { role?: string }).role ?? "");
  const sub = String(payload.sub ?? "");
  const phoneE164 =
    typeof (payload as { phone?: string }).phone === "string"
      ? (payload as { phone: string }).phone
      : "";
  const deviceId =
    typeof (payload as { device_id?: string }).device_id === "string"
      ? (payload as { device_id: string }).device_id
      : "";

  if (!sub || role !== "rider" || !phoneE164 || !deviceId) {
    throw Object.assign(new Error("invalid_token"), { statusCode: 401 });
  }

  return { sub, role, phoneE164, deviceId };
}

async function verifyMerchantJwtForRefresh(token: string): Promise<{
  sub: string;
  role: string;
  phoneE164: string;
  deviceId: string;
  merchantAccessRole?: "OWNER" | "MANAGER" | "STAFF";
  merchantStaffId?: number | null;
  merchantStoreId?: number | null;
}> {
  const env = getEnv();
  const currentKey = createSecretKey(Buffer.from(env.SUPABASE_JWT_SECRET, "utf-8"));
  const previousKey = env.SUPABASE_JWT_SECRET_PREVIOUS
    ? createSecretKey(Buffer.from(env.SUPABASE_JWT_SECRET_PREVIOUS, "utf-8"))
    : null;
  const opts = { clockTolerance: MERCHANT_REFRESH_CLOCK_TOLERANCE_SEC };

  let payload;
  try {
    ({ payload } = await jwtVerify(token, currentKey, opts));
  } catch (e) {
    if (!previousKey) throw e;
    ({ payload } = await jwtVerify(token, previousKey, opts));
  }

  const role = String((payload as { role?: string }).role ?? "");
  const sub = String(payload.sub ?? "");
  const phoneE164 =
    typeof (payload as { phone?: string }).phone === "string"
      ? (payload as { phone: string }).phone
      : "";
  const deviceId =
    typeof (payload as { device_id?: string }).device_id === "string"
      ? (payload as { device_id: string }).device_id
      : "";

  if (!sub || role !== "merchant" || !deviceId) {
    throw Object.assign(new Error("invalid_token"), { statusCode: 401 });
  }

  const rawAccess = (payload as { merchant_access_role?: unknown }).merchant_access_role;
  const merchantAccessRole =
    rawAccess === "OWNER" || rawAccess === "MANAGER" || rawAccess === "STAFF"
      ? rawAccess
      : undefined;
  const staffRaw = (payload as { merchant_staff_id?: unknown }).merchant_staff_id;
  const storeRaw = (payload as { merchant_store_id?: unknown }).merchant_store_id;
  const merchantStaffId =
    typeof staffRaw === "number" && Number.isFinite(staffRaw) ? staffRaw : null;
  const merchantStoreId =
    typeof storeRaw === "number" && Number.isFinite(storeRaw) ? storeRaw : null;

  return {
    sub,
    role,
    phoneE164,
    deviceId,
    merchantAccessRole,
    merchantStaffId,
    merchantStoreId,
  };
}

function headersToRecord(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    out[k] = Array.isArray(v) ? v.join(", ") : String(v);
  }
  return out;
}

type MerchantDeviceCapture = {
  deviceName?: string | null;
  deviceOs?: string | null;
  deviceType?: string | null;
  appSource?: string | null;
  userAgent?: string | null;
};

function deviceCaptureFromUa(ua: string | null | undefined): MerchantDeviceCapture {
  const s = String(ua ?? "").trim();
  if (!s) return { deviceName: "Web browser", deviceOs: "Web", deviceType: "web", appSource: "partnersite", userAgent: null };
  const browser =
    /Edg\//i.test(s) ? "Edge"
    : /Chrome\//i.test(s) && !/Edg\//i.test(s) ? "Chrome"
    : /Firefox\//i.test(s) ? "Firefox"
    : /Safari\//i.test(s) && !/Chrome/i.test(s) ? "Safari"
    : "Browser";
  const os =
    /Windows NT/i.test(s) ? "Windows"
    : /Android/i.test(s) ? "Android"
    : /iPhone|iPad|iPod/i.test(s) ? "iOS"
    : /Mac OS X/i.test(s) ? "macOS"
    : /Linux/i.test(s) ? "Linux"
    : "Web";
  return {
    deviceName: `${browser} on ${os}`,
    deviceOs: os,
    deviceType: "web",
    appSource: "partnersite",
    userAgent: s.slice(0, 255),
  };
}

function readMerchantDeviceCapture(
  body: Record<string, unknown> | null | undefined,
  headers: Record<string, unknown>
): MerchantDeviceCapture {
  const uaHeader = headers["user-agent"];
  const ua =
    typeof uaHeader === "string"
      ? uaHeader
      : Array.isArray(uaHeader)
        ? String(uaHeader[0] ?? "")
        : "";
  const fromBody: MerchantDeviceCapture = {
    deviceName: typeof body?.deviceName === "string" ? body.deviceName : null,
    deviceOs: typeof body?.deviceOs === "string" ? body.deviceOs : null,
    deviceType: typeof body?.deviceType === "string" ? body.deviceType : null,
    appSource: typeof body?.appSource === "string" ? body.appSource : "merchant_app",
    userAgent: ua || null,
  };
  if (fromBody.deviceName && String(fromBody.deviceName).trim()) return fromBody;
  if (ua) {
    const fromUa = deviceCaptureFromUa(ua);
    return {
      ...fromUa,
      appSource: fromBody.appSource || "merchant_app",
    };
  }
  return fromBody;
}

function sanitizeDeviceCapture(raw: MerchantDeviceCapture | null | undefined): {
  deviceName: string;
  deviceOs: string;
  deviceType: string;
  appSource: string;
  userAgent: string | null;
} {
  const deviceName = String(raw?.deviceName ?? "")
    .trim()
    .slice(0, 120);
  const deviceOs = String(raw?.deviceOs ?? "")
    .trim()
    .slice(0, 64);
  const deviceTypeRaw = String(raw?.deviceType ?? "")
    .trim()
    .toLowerCase();
  const deviceType =
    deviceTypeRaw === "web" || deviceTypeRaw === "tablet" || deviceTypeRaw === "mobile"
      ? deviceTypeRaw
      : "mobile";
  const appSource = String(raw?.appSource ?? "merchant_app")
    .trim()
    .slice(0, 32) || "merchant_app";
  const userAgent = (() => {
    const ua = String(raw?.userAgent ?? "").trim().slice(0, 255);
    return ua || null;
  })();
  return {
    deviceName: deviceName || "Mobile device",
    deviceOs: deviceOs || "Android",
    deviceType,
    appSource,
    userAgent,
  };
}

/** Ensures JWT device_id always has a matching active row (reactivates if user logs in again). */
async function persistMerchantDeviceSessionForMerchant(
  sql: ReturnType<typeof getSql>,
  args: {
    userId: string;
    parentStoreId: number;
    childStoreId: number | null;
    deviceId: string;
    /** `phone` | `google` | `staff:<id>` (staff invites share owner user_id). */
    loginMethod: string;
    ip: string | null;
    location: string | null;
    device?: MerchantDeviceCapture | null;
  }
): Promise<void> {
  const { userId, parentStoreId, childStoreId, deviceId, loginMethod, ip, location } = args;
  const cap = sanitizeDeviceCapture(args.device);
  // Prefer rich capture; never store raw device_id as the display name.
  let touched = 0;
  try {
    const updated = await sql`
      UPDATE user_device_sessions
      SET
        is_active = TRUE,
        last_active = now(),
        parent_store_id = ${parentStoreId},
        child_store_id = ${childStoreId},
        device_type = ${cap.deviceType},
        device_name = ${cap.deviceName},
        os = ${cap.deviceOs},
        ip_address = ${ip},
        location = ${location},
        login_method = ${loginMethod},
        app_source = ${cap.appSource},
        user_agent = ${cap.userAgent}
      WHERE user_id = ${userId} AND device_id = ${deviceId}
      RETURNING id
    `;
    touched = Array.isArray(updated) ? updated.length : 0;
  } catch {
    const updated = await sql`
      UPDATE user_device_sessions
      SET
        is_active = TRUE,
        last_active = now(),
        parent_store_id = ${parentStoreId},
        child_store_id = ${childStoreId},
        device_type = ${cap.deviceType},
        device_name = ${cap.deviceName},
        os = ${cap.deviceOs},
        ip_address = ${ip},
        location = ${location},
        login_method = ${loginMethod}
      WHERE user_id = ${userId} AND device_id = ${deviceId}
      RETURNING id
    `;
    touched = Array.isArray(updated) ? updated.length : 0;
  }
  if (touched > 0) {
    markDeviceSessionActive(userId, deviceId);
    return;
  }

  try {
    await sql`
      INSERT INTO user_device_sessions (
        user_id,
        parent_store_id,
        child_store_id,
        device_type,
        device_name,
        os,
        ip_address,
        location,
        login_method,
        device_id,
        app_source,
        user_agent
      )
      VALUES (
        ${userId},
        ${parentStoreId},
        ${childStoreId},
        ${cap.deviceType},
        ${cap.deviceName},
        ${cap.deviceOs},
        ${ip},
        ${location},
        ${loginMethod},
        ${deviceId},
        ${cap.appSource},
        ${cap.userAgent}
      )
    `;
  } catch {
    // Pre-0650 DBs without app_source/user_agent — fall back without those columns.
    await sql`
      INSERT INTO user_device_sessions (
        user_id,
        parent_store_id,
        child_store_id,
        device_type,
        device_name,
        os,
        ip_address,
        location,
        login_method,
        device_id
      )
      VALUES (
        ${userId},
        ${parentStoreId},
        ${childStoreId},
        ${cap.deviceType},
        ${cap.deviceName},
        ${cap.deviceOs},
        ${ip},
        ${location},
        ${loginMethod},
        ${deviceId}
      )
    `;
  }
  markDeviceSessionActive(userId, deviceId);
}

/**
 * Auth boundary rules:
 * - Mobile app calls backend for OTP and session.
 * - Mobile app NEVER calls MSG91 directly.
 * - Backend issues a Supabase-compatible JWT (for RLS + Realtime) without exposing signing secrets.
 *
 * NOTE: OTP provider is stubbed here; integrate MSG91 in `otp.provider.ts`.
 */
export async function authRoutes(app: FastifyInstance) {
  const env = getEnv();
  // Web apps' servers check their OTP sends here (one budget per phone, U-11).
  await app.register(otpGuardInternalRoutes);
  // Resolve bypasses from live env on each OTP call so a process.env refresh
  // (or late-loaded RIDER_REVIEW_* / REVIEW_LOGIN_*) cannot leave a stale closure
  // that silently skips the review path and falls through to useSupabase / SMS.
  const getReviewBypasses = () => createReviewBypasses(getEnv());
  const reviewBypassesAtBoot = getReviewBypasses();
  const merchantReview = reviewBypassesAtBoot.find((s) => s.app === "partner");
  const riderReview = reviewBypassesAtBoot.find((s) => s.app === "rider");
  if (merchantReview?.isArmed()) {
    app.log.info(
      {
        event: "REVIEW_LOGIN_BYPASS_ARMED",
        surface: "partner",
        environment: env.NODE_ENV,
        phone: maskReviewPhone(env.REVIEW_LOGIN_PHONE),
      },
      "[ReviewMode] merchant review login bypass is armed",
    );
  } else {
    app.log.info(
      { event: "REVIEW_LOGIN_BYPASS_OFF", surface: "partner", environment: env.NODE_ENV },
      "[ReviewMode] merchant review login bypass is off",
    );
  }
  if (riderReview?.isArmed()) {
    app.log.info(
      {
        event: "REVIEW_LOGIN_BYPASS_ARMED",
        surface: "rider",
        environment: env.NODE_ENV,
        phone: maskReviewPhone(env.RIDER_REVIEW_LOGIN_PHONE),
      },
      "[ReviewMode] rider review login bypass is armed",
    );
  } else {
    app.log.info(
      { event: "REVIEW_LOGIN_BYPASS_OFF", surface: "rider", environment: env.NODE_ENV },
      "[ReviewMode] rider review login bypass is off",
    );
  }

  // In-memory OTP store. Production should prefer Redis; semantics are the same.
  // `isReview` marks entries seeded by a review bypass — verify re-checks phone
  // binding so a review OTP can never unlock a foreign number.
  const otpStore = new Map<
    string,
    {
      phoneE164: string;
      otp: string;
      expiresAtMs: number;
      attempts: number;
      isReview?: boolean;
      reviewApp?: string;
      /** Bound at request time when provided — verify must match for customer. */
      appType?: string;
    }
  >();

  /**
   * Supabase Auth "Send SMS" hook — same contract as partnersite `/api/auth/send-sms`.
   * Point Supabase Dashboard → Auth → Hooks → Send SMS to:
   * `https://<your-public-api-host>/v1/auth/supabase-send-sms` (use ngrok in local dev).
   * Requires `MSG91_*` and optional `SUPABASE_SEND_SMS_HOOK_SECRET` (must match Supabase).
   */
  app.post(
    "/supabase-send-sms",
    {
      config: { rawBody: true },
    },
    async (request, reply) => {
      try {
        const rawBody = (request as { rawBody?: string }).rawBody;
        const raw = typeof rawBody === "string" ? rawBody : "";
        if (!raw) {
          return reply.code(400).send({ error: "empty_body" });
        }

        if (!env.MSG91_AUTH_KEY) {
          request.log.error("[supabase-send-sms] MSG91_AUTH_KEY not configured");
          return reply.code(503).send({ error: "SMS not configured" });
        }

        let body: Record<string, unknown>;
        const hasWebhookHeaders = Boolean(
          request.headers["webhook-id"] &&
            request.headers["webhook-signature"] &&
            request.headers["webhook-timestamp"]
        );
        const headerMap = headersToRecord(request.headers as Record<string, unknown>);

        // Signature verification is mandatory — this route spends money. An
        // unverified request would let anyone send an MSG91 SMS to any number
        // with any code: billable SMS bombing, and a phishing OTP that appears
        // to come from us. It used to fall through to `JSON.parse(raw)` when the
        // secret was unset, so the protection silently depended on an env var
        // declared `.optional()` in config/env.ts. A missing secret is now a
        // misconfiguration to fix, not a bypass.
        if (!env.SUPABASE_SEND_SMS_HOOK_SECRET) {
          request.log.error(
            "[supabase-send-sms] SUPABASE_SEND_SMS_HOOK_SECRET is not set — refusing to send unverified OTP SMS."
          );
          return reply.code(500).send({ error: "SMS hook not configured" });
        }
        if (!hasWebhookHeaders) {
          return reply.code(401).send({ error: "Hook requires Standard Webhooks headers" });
        }
        try {
          const secret = env.SUPABASE_SEND_SMS_HOOK_SECRET.trim().replace(/^v1,/i, "");
          const wh = new Webhook(secret);
          body = wh.verify(raw, headerMap) as Record<string, unknown>;
        } catch (err) {
          if (err instanceof WebhookVerificationError) {
            request.log.warn({ err: err.message }, "[supabase-send-sms] webhook verify failed");
            return reply.code(401).send({ error: "Unauthorized" });
          }
          throw err;
        }

        const phone =
          (body.user as { phone?: string } | undefined)?.phone ??
          (body.phone as string | undefined) ??
          "";
        const otp =
          (body.sms as { otp?: string } | undefined)?.otp ??
          (body.otp as string | undefined) ??
          (body.token as string | undefined) ??
          "";

        const phoneTrimmed = String(phone).trim();
        const otpTrimmed = String(otp).trim();
        if (!phoneTrimmed || !otpTrimmed) {
          return reply.code(400).send({ error: "Missing phone or otp" });
        }

        // While a review bypass is ON its number never gets real SMS (store robots retry
        // logins with it); it logs in with the fixed OTP via /otp/request. With the
        // bypass off it is a normal number and falls through to the real SMS below.
        if (resolveReviewBypass(getReviewBypasses(), phoneTrimmed, null)) {
          request.log.warn(
            { phone: maskReviewPhone(phoneTrimmed) },
            "[supabase-send-sms] store-review number — SMS NOT sent",
          );
          return reply.send({ success: true });
        }

        // Extra safeguard: SMS_BLOCKED_PHONES (comma-separated), same contract as partnersite.
        {
          const blocked = new Set(
            String(env.SMS_BLOCKED_PHONES ?? "")
              .split(",")
              .map((p) => reviewModeTest.canonicalSubscriberDigits(p.trim()) ?? "")
              .filter(Boolean),
          );
          const key = reviewModeTest.canonicalSubscriberDigits(phoneTrimmed);
          if (key && blocked.has(key)) {
            request.log.warn(
              { phone: maskReviewPhone(phoneTrimmed) },
              "[supabase-send-sms] SMS_BLOCKED_PHONES — SMS NOT sent",
            );
            return reply.send({ success: true });
          }
        }

        // Per-phone SEND guard (cooldown + window/daily caps) — the universal stop for
        // SMS-bombing / billing runaway. This is the path EVERY app hits via
        // supabase.signInWithOtp, so a client retry loop or auto-resend can never spend
        // repeated real SMS on a number.
        const correlationId = newOtpCorrelationId();
        const sendGuard = await checkAndRecordOtpSend(phoneTrimmed);
        if (!sendGuard.allowed) {
          logOtpAudit(request.log, {
            correlationId,
            timestamp: new Date().toISOString(),
            maskedPhone: maskPhoneForAudit(phoneTrimmed),
            endpoint: "/v1/auth/supabase-send-sms",
            triggerSource: "supabase_send_sms_hook",
            ipFingerprint: fingerprintIp(request.ip),
            result: "blocked",
            rateLimitDecision: sendGuard.reason,
          });
          return reply.code(429).send({ error: "otp_rate_limited", reason: sendGuard.reason });
        }

        const delivered = await deliverSupabaseOtpViaMsg91(env, phoneTrimmed, otpTrimmed);
        if (!delivered.ok) {
          logOtpAudit(request.log, {
            correlationId,
            timestamp: new Date().toISOString(),
            maskedPhone: maskPhoneForAudit(phoneTrimmed),
            endpoint: "/v1/auth/supabase-send-sms",
            triggerSource: "supabase_send_sms_hook",
            ipFingerprint: fingerprintIp(request.ip),
            result: "failed",
            msg91Status: delivered.error,
            rateLimitDecision: "allowed",
          });
          return reply.code(502).send({ error: "sms_delivery_failed", message: delivered.error });
        }

        logOtpAudit(request.log, {
          correlationId,
          timestamp: new Date().toISOString(),
          maskedPhone: maskPhoneForAudit(phoneTrimmed),
          endpoint: "/v1/auth/supabase-send-sms",
          triggerSource: "supabase_send_sms_hook",
          ipFingerprint: fingerprintIp(request.ip),
          result: "sent",
          msg91Status: delivered.channel,
          rateLimitDecision: "allowed",
        });
        return reply.send({ success: true });
      } catch (e) {
        request.log.error({ err: e }, "[supabase-send-sms] internal error");
        return reply.code(500).send({ error: "Internal error" });
      }
    },
  );

  /**
   * Merchant partner Google sign-in: verify Google id_token, lookup by owner_email, return JWT + partner.
   */
  app.post(
    "/google",
    {
      schema: {
        body: z.object({ idToken: z.string().min(10), deviceId: z.string().min(6) }),
        response: {
          200: z.object({
            accessToken: z.string(),
            expiresAt: z.number(),
            role: z.string(),
            userId: z.string(),
            partner: z.object({
              parent: z.any(),
              childStores: z.array(z.any()),
              accessRole: z.enum(["OWNER", "MANAGER", "STAFF"]).optional(),
              staffId: z.number().nullable().optional(),
              permissions: z.array(z.string()).optional(),
            }),
          }),
          400: z.object({ error: z.string(), message: z.string().optional() }),
          404: z.object({ error: z.string(), message: z.string().optional() }),
          500: z.object({ error: z.string(), message: z.string() }),
          503: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const { idToken, deviceId } = z.object({ idToken: z.string(), deviceId: z.string() }).parse(req.body);
      try {
        const tokenRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
        );
        if (!tokenRes.ok) {
          const errText = await tokenRes.text();
          req.log?.info?.({ status: tokenRes.status, err: errText }, "Google tokeninfo failed");
          return reply.code(400).send({ error: "invalid_google_token", message: "Google sign-in failed. Try again." });
        }
        const tokenData = (await tokenRes.json()) as { email?: string; sub?: string };
        const email = tokenData?.email?.trim();
        if (!email) {
          return reply.code(400).send({ error: "no_email", message: "Google account email not found." });
        }

        const sql = getSql();
        const tableCheck = await sql`
          SELECT EXISTS (
            SELECT FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'merchant_parents'
          );
        `;
        if (!tableCheck[0]?.exists) {
          return reply.code(400).send({ error: "partner_not_found", message: "Partner registration is not available." });
        }

        const parentRows = await sql`
          SELECT id, parent_merchant_id, parent_name, owner_name, owner_email, brand_name, registered_phone
          FROM merchant_parents
          WHERE LOWER(TRIM(owner_email)) = LOWER(TRIM(${email}))
          LIMIT 1
        `;
        const parentRow = parentRows[0];
        if (!parentRow) {
          return reply.code(404).send({
            error: "partner_not_found",
            message: "No partner account found for this Google email. Sign up at partner.gatimitra.com",
          });
        }

        const parentId = Number(parentRow.id);
        const parentMerchantId = String(parentRow.parent_merchant_id);

        const storeRows = await sql`
          SELECT ms.id, ms.store_id, ms.store_name, ms.full_address, ms.approval_status,
                 ms.banner_url,
                 msrp.current_step, msrp.total_steps, msrp.registration_status
          FROM merchant_stores ms
          LEFT JOIN merchant_store_registration_progress msrp ON msrp.store_id = ms.id AND msrp.parent_id = ${parentId}
          WHERE ms.parent_id = ${parentId}
          ORDER BY ms.created_at ASC
        `;

        let subscriptionRows: Array<{ store_id: number; payment_status: string; subscription_status: string }> = [];
        try {
          subscriptionRows = (await sql`
            SELECT store_id, payment_status, subscription_status
            FROM merchant_subscriptions
            WHERE merchant_id = ${parentId}
          `) as any;
        } catch {
          // table may not exist
        }

        const subByStore = new Map<number, { payment_status: string; subscription_status: string }>();
        for (const row of Array.isArray(subscriptionRows) ? subscriptionRows : []) {
          const sid = row?.store_id != null ? Number(row.store_id) : null;
          if (sid != null) subByStore.set(sid, { payment_status: String(row?.payment_status ?? "PENDING"), subscription_status: String(row?.subscription_status ?? "INACTIVE") });
        }

        const childStores = (storeRows as any[]).map((s) => {
          const step = s?.current_step != null ? Number(s.current_step) : 1;
          const total = s?.total_steps != null ? Number(s.total_steps) : 9;
          const sub = s?.id != null ? subByStore.get(Number(s.id)) : null;
          const paymentStatus = sub?.payment_status === "PAID" ? "Completed" : "Pending";
          return {
            id: s?.id != null ? Number(s.id) : s?.id,
            store_id: s?.store_id,
            store_name: s?.store_name,
            full_address: s?.full_address,
            banner_url: s?.banner_url ?? null,
            approval_status: s?.approval_status ?? "DRAFT",
            current_step: step,
            total_steps: total,
            registration_status: s?.registration_status,
            payment_status: paymentStatus,
          };
        });

        const ip =
          (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? (req.ip ?? null);
        const city = (req.headers["x-vercel-ip-city"] as string) ?? null;
        const country = (req.headers["x-vercel-ip-country"] as string) ?? null;
        const location =
          city && country ? `${city}, ${country}` : city ?? country ?? null;
        const firstStore = (storeRows as any[])[0];
        const parentStoreId = firstStore ? Number(firstStore.parent_id ?? parentId) : parentId;
        const childStoreId = firstStore ? Number(firstStore.id) : null;

        try {
          await persistMerchantDeviceSessionForMerchant(sql, {
            userId: parentMerchantId,
            parentStoreId,
            childStoreId,
            deviceId,
            loginMethod: "google",
            ip,
            location,
            device: readMerchantDeviceCapture(req.body as Record<string, unknown>, req.headers as Record<string, unknown>),
          });
        } catch (sessErr: any) {
          req.log?.error?.({ err: sessErr }, "Merchant Google login: device session persist failed");
          return reply.code(503).send({
            error: "device_session_unavailable",
            message: "Could not start your session on this device. Please try again.",
          });
        }

        const expiresInSec = MERCHANT_SESSION_TTL_SEC;
        const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
        const accessToken = await issueSupabaseCompatibleJwt({
          jwtSecret: env.SUPABASE_JWT_SECRET,
          sub: parentMerchantId,
          role: "merchant",
          phoneE164: "", // not used for Google
          deviceId,
          exp: expiresAt,
          merchantAccessRole: "OWNER",
        });

        const parent = {
          id: parentId,
          parent_merchant_id: parentMerchantId,
          parent_name: parentRow.parent_name,
          owner_name: parentRow.owner_name,
          owner_email: parentRow.owner_email ?? undefined,
          brand_name: parentRow.brand_name ?? undefined,
          registered_phone: parentRow.registered_phone,
        };

        req.log?.info?.({ parentMerchantId, email }, "Merchant partner signed in with Google");
        return reply.send({
          accessToken,
          expiresAt,
          role: "merchant",
          userId: parentMerchantId,
          partner: {
            parent,
            childStores,
            accessRole: "OWNER" as const,
            staffId: null,
            permissions: permissionsForRole("OWNER"),
          },
        });
      } catch (err: any) {
        req.log?.error?.({ err }, "Google auth failed");
        return reply.code(500).send({ error: "google_auth_failed", message: err?.message ?? "Google sign-in failed." });
      }
    }
  );

  /**
   * Dev-only auth flow: exchange Firebase ID token (from Firebase Phone Auth)
   * for a backend-issued Supabase-compatible session JWT.
   * Hard-blocked in production — customer/merchant/rider must use OTP verify.
   */
  app.post(
    "/firebase/session",
    {
      schema: {
        body: FirebaseSessionExchangeSchema,
        response: {
          200: SessionSchema,
          403: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      if (env.NODE_ENV === "production") {
        return reply.code(403).send({
          error: "forbidden",
          message: "Firebase session exchange is disabled in production.",
        });
      }
      const { idToken, deviceId } = FirebaseSessionExchangeSchema.parse(req.body) as FirebaseSessionExchange;
      const decoded = await verifyFirebaseIdToken(env, idToken);

      const phoneE164 = decoded.phone_number;
      if (!phoneE164) {
        throw new Error("Firebase token missing phone_number claim");
      }

      // In production, derive from DB and map Firebase uid -> userId.
      const userId = `usr_${ulid()}`;

      const expiresInSec = RIDER_SESSION_TTL_SEC;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;

      const accessToken = await issueSupabaseCompatibleJwt({
        jwtSecret: env.SUPABASE_JWT_SECRET,
        sub: userId,
        role: "rider",
        phoneE164,
        deviceId,
        exp: expiresAt,
      });

      return {
        accessToken,
        expiresAt,
        role: "rider",
        userId,
      };
    },
  );

  app.post(
    "/otp/request",
    {
      schema: {
        body: OtpRequestSchema,
        response: { 200: OtpRequestResponseSchema },
      },
    },
    async (req, reply) => {
      const { phoneE164, appType, supabaseHandoff } = OtpRequestSchema.parse(req.body);
      const requestId = ulid();
      const expiresInSec = env.MSG91_OTP_EXPIRY_SEC;
      const phoneTail = phoneE164.replace(/\D/g, "").slice(-4);
      const reviewBypasses = getReviewBypasses();

      req.log?.info?.({ phoneE164, phoneTail, requestId, appType }, "[OTP] Requested");

      // Google Play Review Mode — only this single phone is short-circuited,
      // and only when the env flag is on. Everything else runs the real
      // SMS path. The OTP is stored in the SAME otpStore with the SAME shape
      // so /otp/verify sees no difference. Checked BEFORE the merchant-existence
      // gate below so the review number never needs a registered account.
      // A review number logs in with its own bypass in whichever app the store robot
      // opened (Play Console hands one number to several apps).
      const requestBypass = resolveReviewBypass(reviewBypasses, phoneE164, appType);
      if (requestBypass) {
        const otp = requestBypass.getReviewOtp();
        otpStore.set(requestId, {
          phoneE164,
          otp,
          expiresAtMs: Date.now() + expiresInSec * 1000,
          attempts: 0,
          isReview: true,
          reviewApp: requestBypass.app,
          appType: typeof appType === "string" ? appType : undefined,
        });
        requestBypass.logReviewLogin(req.log, {
          phone: phoneE164,
          ip: req.ip ?? null,
          stage: "request",
          ok: true,
          appType: typeof appType === "string" ? appType : undefined,
        });
        return {
          requestId,
          expiresInSec,
          smsSent: true,
        };
      }

      // Numbers no operator issues (99999 99999, 12345 67890, …). MSG91 rejects them
      // but still bills each attempt; a 4xx is final in every app (no Supabase fallback).
      if (isUndeliverableDummyPhone(phoneE164)) {
        req.log?.warn?.({ phoneTail, appType }, "[OTP] undeliverable dummy number — SMS NOT sent");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (reply as any).code(400).send({
          error: "invalid_phone",
          message: "Enter a valid 10-digit mobile number.",
        });
      }

      // Google Play automated testers (pre-launch report / review robots) retry logins
      // with the Play Console numbers for hours and cannot read an SMS. Answer exactly
      // like a backend-delivered OTP (requestId, no useSupabase → the app stays on the
      // backend verify path and never calls Supabase), but send nothing. The stored
      // code is random and never delivered, so verify simply fails for the robot.
      const otpClient = otpClientIp(req.headers as Record<string, string | string[] | undefined>, req.ip);
      if (isAutomatedTestClientIp(otpClient)) {
        otpStore.set(requestId, {
          phoneE164,
          otp: Math.floor(100000 + Math.random() * 900000).toString(),
          expiresAtMs: Date.now() + expiresInSec * 1000,
          attempts: 0,
          isReview: false,
          appType: typeof appType === "string" ? appType : undefined,
        });
        req.log?.warn?.(
          { phoneTail, appType, requestId, clientIp: otpClient },
          "[OTP] automated test client (Google Play) — SMS suppressed",
        );
        return {
          requestId,
          expiresInSec,
          smsSent: true,
        };
      }

      // Customer app (builds that ask the backend first): non-review numbers are
      // delivered via Supabase by the app, exactly like merchant + rider below.
      if (appType === "customer" && supabaseHandoff === true) {
        return {
          requestId: "",
          expiresInSec,
          smsSent: false,
          useSupabase: true,
        };
      }

      // Rider app: riders self-register on first login, so there is no existence
      // gate. Deliver via Supabase — exactly like a registered merchant — because
      // the backend MSG91 OTP channels return HTTP 200 "success" but do NOT
      // deliver on this account. The app calls supabase.signInWithOtp next and
      // verifies through Supabase (/supabase/exchange-rider auto-creates the
      // rider). The review number never reaches here (handled by the bypass
      // above and keeps the backend fixed-OTP path).
      if (appType === "rider") {
        req.log?.info?.({ phoneTail }, "[OTP] rider — delivering via Supabase");
        return {
          requestId: "",
          expiresInSec,
          smsSent: false,
          useSupabase: true,
        };
      }

      // Merchant app: do NOT spend an SMS on a number that has no partner
      // account. Verify was already rejecting these AFTER the OTP was sent —
      // check existence up front instead and tell the user to register. The
      // review number never reaches here (handled above), so it needs no
      // account. Customer / rider requests skip this gate entirely.
      if (appType === "merchant") {
        let accountExists = false;
        try {
          const sql = getSql();
          accountExists = await merchantAccountExistsForPhone(sql as any, phoneE164);
        } catch (lookupErr) {
          // If the lookup itself fails (e.g. table missing), fail open to the
          // SMS path rather than block a legitimate login — verify still guards.
          req.log?.error?.({ err: lookupErr, phoneTail }, "[OTP] merchant existence check failed");
          accountExists = true;
        }
        if (!accountExists) {
          req.log?.info?.({ phoneTail, requestId }, "[OTP] merchant not registered — OTP not sent");
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return (reply as any).code(404).send({
            error: "not_registered",
            message:
              "This number isn't registered as a GatiMitra partner or invited staff yet. Ask the owner to invite you, or register at partner.gatimitra.com.",
          });
        }

        // Registered merchant / staff → deliver the OTP via Supabase, not the backend.
        // The backend MSG91 OTP channels (v5 / sendotp.php) return HTTP 200
        // "success" but do NOT deliver on this account, so real numbers got no
        // SMS. Supabase's phone auth (same path the customer app uses) does
        // deliver. The app calls supabase.signInWithOtp next and verifies
        // through Supabase. Review numbers never reach here (handled above and
        // still use the backend fixed-OTP path).
        req.log?.info?.({ phoneTail }, "[OTP] merchant registered — delivering via Supabase");
        return {
          requestId: "",
          expiresInSec,
          smsSent: false,
          useSupabase: true,
        };
      }

      // 6-digit OTP (SMS standard; MSG91 and partnersite use 6).
      // Never collide with an armed review fixed OTP for a non-review phone.
      let otp = Math.floor(100000 + Math.random() * 900000).toString();
      if (isReviewOtpOnForeignPhone(getReviewBypasses(), phoneE164, otp)) {
        otp = Math.floor(100000 + Math.random() * 900000).toString();
      }
      otpStore.set(requestId, {
        phoneE164,
        otp,
        expiresAtMs: Date.now() + expiresInSec * 1000,
        attempts: 0,
        isReview: false,
        appType: typeof appType === "string" ? appType : undefined,
      });

      req.log?.info?.({ requestId, expiresInSec }, "[OTP] Generated");

      // Per-phone SEND guard (cooldown + window/daily caps) — same universal limit as the
      // Supabase hook, so this direct path also cannot be looped into an SMS/billing storm.
      const correlationId = newOtpCorrelationId();
      const sendGuard = await checkAndRecordOtpSend(phoneE164);
      if (!sendGuard.allowed) {
        otpStore.delete(requestId);
        logOtpAudit(req.log, {
          correlationId,
          timestamp: new Date().toISOString(),
          maskedPhone: maskPhoneForAudit(phoneE164),
          endpoint: "/v1/auth/otp/request",
          triggerSource: "direct_otp_request",
          ipFingerprint: fingerprintIp(req.ip),
          result: "blocked",
          rateLimitDecision: sendGuard.reason,
          detail: `requestId=${requestId}`,
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (reply as any).code(429).send({
          error: "otp_rate_limited",
          reason: sendGuard.reason,
          retryAfterSec: sendGuard.retryAfterSec,
          message: "Too many OTP requests for this number. Please wait a bit and try again.",
        });
      }

      // Send SMS via MSG91 using the SAME channel order as the Supabase Send SMS
      // hook (v5/otp first) — the path the customer app uses and that actually
      // delivers. The old `preferLegacyOtpApi:true` here skipped v5 and fell to
      // sendotp.php, which returns HTTP 200 "success" but never delivers on this
      // MSG91 account, so real numbers silently got no OTP.
      const delivered = await deliverSupabaseOtpViaMsg91(env, phoneE164, otp);
      const smsSent = delivered.ok;
      if (!smsSent) {
        otpStore.delete(requestId);
        logOtpAudit(req.log, {
          correlationId,
          timestamp: new Date().toISOString(),
          maskedPhone: maskPhoneForAudit(phoneE164),
          endpoint: "/v1/auth/otp/request",
          triggerSource: "direct_otp_request",
          ipFingerprint: fingerprintIp(req.ip),
          result: "failed",
          msg91Status: delivered.error,
          rateLimitDecision: "allowed",
          detail: `requestId=${requestId}`,
        });
        if (env.NODE_ENV !== "production") {
          // eslint-disable-next-line no-console
          console.warn("\n  [OTP] SMS NOT sent:", delivered.error, "\n");
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (reply as any).code(503).send({
          error: "sms_delivery_failed",
          message:
            "Could not send OTP by SMS. Check MSG91_AUTH_KEY, template/flow IDs, and sender ID on the API server.",
        });
      }

      logOtpAudit(req.log, {
        correlationId,
        timestamp: new Date().toISOString(),
        maskedPhone: maskPhoneForAudit(phoneE164),
        endpoint: "/v1/auth/otp/request",
        triggerSource: "direct_otp_request",
        ipFingerprint: fingerprintIp(req.ip),
        result: "sent",
        msg91Status: delivered.channel,
        rateLimitDecision: "allowed",
        detail: `requestId=${requestId}`,
      });
      if (env.NODE_ENV !== "production") {
        // eslint-disable-next-line no-console
        console.log(
          "\n  [OTP] Phone:",
          phoneE164,
          "| OTP:",
          otp,
          "| RequestId:",
          requestId,
          `| SMS: sent (${delivered.channel})`,
          "\n",
        );
      }

      return {
        requestId,
        expiresInSec,
        smsSent: true,
      };
    },
  );

  /**
   * Merchant email OTP gate: confirm owner_email is registered, then client
   * delivers via Supabase signInWithOtp({ email }) (same exchange path as Google).
   */
  app.post("/merchant/email-otp/request", async (req, reply) => {
    const body = z
      .object({
        email: z.string().email().max(200),
      })
      .parse(req.body ?? {});
    const email = body.email.trim().toLowerCase();
    const sql = getSql();
    let accountExists = false;
    try {
      accountExists = await merchantAccountExistsForEmail(sql as any, email);
    } catch (lookupErr) {
      req.log?.error?.({ err: lookupErr, email }, "[OTP] merchant email existence check failed");
      accountExists = true;
    }
    if (!accountExists) {
      return reply.code(404).send({
        error: "not_registered",
        message:
          "This email isn't registered as a GatiMitra partner yet. Sign up at partner.gatimitra.com, or use your registered phone number.",
      });
    }
    return reply.send({
      ok: true,
      useSupabase: true,
      expiresInSec: env.MSG91_OTP_EXPIRY_SEC,
    });
  });

  app.post(
    "/otp/verify",
    {
      schema: {
        body: OtpVerifySchema,
        response: {
          // The merchant branch returns `partner: { parent, childStores }` on top
          // of the base session. Fastify serialises the 200 through this schema and
          // STRIPS anything not declared here — without `partner` the merchant app
          // received a 200 with no partner and threw "Merchant session response
          // missing partner information", making a successful login look failed.
          // `z.any()` for the inner values so nested fields are not stripped either.
          200: SessionSchema.extend({
            partner: z
              .object({
                parent: z.any(),
                childStores: z.array(z.any()),
                accessRole: z.enum(["OWNER", "MANAGER", "STAFF"]).optional(),
                staffId: z.number().nullable().optional(),
                permissions: z.array(z.string()).optional(),
              })
              .optional(),
          }),
          400: z.object({ error: z.string() }),
          403: z.object({ error: z.string(), message: z.string() }),
          404: z.object({ error: z.string(), message: z.string() }).optional(),
          // Base shape used by the OTP-attempt limit (too_many_attempts); rider device-change
          // rejections add the optional fields below — Fastify strips anything undeclared here.
          409: SessionConflictResponseSchema,
          429: z.object({
            error: z.string(),
            message: z.string().optional(),
            limitType: z.enum(["24h", "30d"]).optional(),
            currentCount: z.number().optional(),
            limit: z.number().optional(),
            retryAt: z.string().optional(),
            retryAfterSec: z.number().optional(),
          }),
          500: z.object({ error: z.string(), message: z.string().optional() }).optional(),
          503: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const body = OtpVerifySchema.parse(req.body) as OtpVerify & { appType?: string };
      const { requestId, phoneE164, deviceId, otp } = body;
      const appType = body.appType ?? "unknown";
      const phoneTail = phoneE164.replace(/\D/g, "").slice(-4);
      const reviewBypasses = getReviewBypasses();

      req.log?.info?.({ requestId, appType, phoneTail }, "[OTP] Verify attempted");

      const entry = otpStore.get(requestId);
      if (!entry) {
        req.log?.warn?.({ requestId, appType }, "[OTP] Verify failed — invalid request id");
        return reply.code(400).send({ error: "invalid_request_id" });
      }
      // Phone must match the number the OTP was issued for (exact or trailing-10).
      if (
        entry.phoneE164 !== phoneE164 &&
        !reviewModeTest.phonesEqual(entry.phoneE164, phoneE164)
      ) {
        req.log?.warn?.({ requestId, appType }, "[OTP] Verify failed — phone mismatch");
        return reply.code(400).send({ error: "phone_mismatch" });
      }
      if (Date.now() > entry.expiresAtMs) {
        otpStore.delete(requestId);
        req.log?.warn?.({ requestId, appType }, "[OTP] Expired");
        return reply.code(400).send({ error: "otp_expired" });
      }

      entry.attempts += 1;
      if (entry.attempts > 5) {
        otpStore.delete(requestId);
        req.log?.warn?.({ requestId, appType }, "[OTP] Verify failed — too many attempts");
        return reply.code(429).send({ error: "too_many_attempts" });
      }

      // Defense: this app's review OTP must never unlock a non-review phone.
      // Scoped by appType so a shared digit string (customer + merchant both
      // 123456) cannot reject the merchant review number as "foreign".
      if (isReviewOtpOnForeignPhone(reviewBypasses, phoneE164, otp, appType)) {
        req.log?.warn?.(
          { requestId, appType, phoneTail },
          "[OTP] Verify rejected — review OTP used on non-review phone",
        );
        return reply.code(400).send({ error: "invalid_otp" });
      }

      // Review-seeded entries must still bind to an armed review phone.
      const verifyBypass = resolveReviewBypass(reviewBypasses, phoneE164, appType);
      if (entry.isReview) {
        if (!verifyBypass) {
          otpStore.delete(requestId);
          req.log?.warn?.(
            { requestId, appType, phoneTail },
            "[OTP] Verify rejected — review entry without matching review phone",
          );
          return reply.code(400).send({ error: "invalid_otp" });
        }
        if (!otpsEqual(otp, verifyBypass.getReviewOtp()) || !otpsEqual(entry.otp, verifyBypass.getReviewOtp())) {
          req.log?.warn?.({ requestId, appType, attempt: entry.attempts }, "[OTP] Verify failed — invalid review code");
          verifyBypass.logReviewLogin(req.log, {
            phone: phoneE164,
            ip: req.ip ?? null,
            stage: "verify",
            ok: false,
            appType,
          });
          return reply.code(400).send({ error: "invalid_otp" });
        }
      } else if (!otpsEqual(entry.otp, otp)) {
        req.log?.warn?.({ requestId, appType, attempt: entry.attempts }, "[OTP] Verify failed — invalid code");
        return reply.code(400).send({ error: "invalid_otp" });
      }

      // Consume OTP before issuing any session (replay protection).
      otpStore.delete(requestId);

      req.log?.info?.({ requestId, appType, phoneTail }, "[OTP] Verified");
      if (verifyBypass) {
        verifyBypass.logReviewLogin(req.log, {
          phone: phoneE164,
          ip: req.ip ?? null,
          stage: "verify",
          ok: true,
          appType,
        });
      }

      const db = getDb();
      const sql = getSql();

      // Merchant partner app: look up merchant_parents by phone, return JWT + parent + child stores
      if (body.appType === "merchant") {
        try {
          const tableCheck = await sql`
            SELECT EXISTS (
              SELECT FROM information_schema.tables
              WHERE table_schema = 'public' AND table_name = 'merchant_parents'
            );
          `;
          if (!tableCheck[0]?.exists) {
            return reply.code(400).send({ error: "partner_not_found", message: "Partner registration is not available." });
          }

          const account = await resolveMerchantAccountByPhone(sql as any, phoneE164);
          if (!account) {
            return reply.code(404).send({
              error: "partner_not_found",
              message:
                "No partner or staff account found for this phone. Ask the owner to invite you, or sign up at partner.gatimitra.com",
            });
          }

          const parentId = account.parentId;
          const parentMerchantId = account.parentMerchantId;

          const storeRows = await sql`
            SELECT ms.id, ms.store_id, ms.store_name, ms.full_address, ms.approval_status,
                   ms.banner_url,
                   msrp.current_step, msrp.total_steps, msrp.registration_status
            FROM merchant_stores ms
            LEFT JOIN merchant_store_registration_progress msrp ON msrp.store_id = ms.id AND msrp.parent_id = ${parentId}
            WHERE ms.parent_id = ${parentId}
            ORDER BY ms.created_at ASC
          `;

          let subscriptionRows: Array<{ store_id: number; payment_status: string; subscription_status: string }> = [];
          try {
            subscriptionRows = await sql`
              SELECT store_id, payment_status, subscription_status
              FROM merchant_subscriptions
              WHERE merchant_id = ${parentId}
            ` as any;
          } catch {
            // merchant_subscriptions may not exist
          }

          const subByStore = new Map<number, { payment_status: string; subscription_status: string }>();
          for (const row of Array.isArray(subscriptionRows) ? subscriptionRows : []) {
            const sid = row?.store_id != null ? Number(row.store_id) : null;
            if (sid != null) subByStore.set(sid, { payment_status: String(row?.payment_status ?? "PENDING"), subscription_status: String(row?.subscription_status ?? "INACTIVE") });
          }

          let childStores = (storeRows as any[]).map((s) => {
            const step = s?.current_step != null ? Number(s.current_step) : 1;
            const total = s?.total_steps != null ? Number(s.total_steps) : 9;
            const sub = s?.id != null ? subByStore.get(Number(s.id)) : null;
            const paymentStatus = sub?.payment_status === "PAID" ? "Completed" : "Pending";
            return {
              id: s?.id != null ? Number(s.id) : s?.id,
              store_id: s?.store_id,
              store_name: s?.store_name,
              full_address: s?.full_address,
            banner_url: s?.banner_url ?? null,
              approval_status: s?.approval_status ?? "DRAFT",
              operational_status: s?.operational_status,
              current_step: step,
              total_steps: total,
              registration_status: s?.registration_status,
              payment_status: paymentStatus,
            };
          });
          if (account.kind === "staff" && account.storeId != null) {
            childStores = childStores.filter((s) => Number(s.id) === Number(account.storeId));
          }

          const ip =
            (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? (req.ip ?? null);
          const city = (req.headers["x-vercel-ip-city"] as string) ?? null;
          const country = (req.headers["x-vercel-ip-country"] as string) ?? null;
          const location =
            city && country ? `${city}, ${country}` : city ?? country ?? null;
          const firstStore = childStores[0] ?? (storeRows as any[])[0];
          const parentStoreId = parentId;
          const childStoreId = firstStore ? Number(firstStore.id) : null;

          try {
            const { staffLoginMethodTag } = await import("../../lib/merchant-staff-session.js");
            await persistMerchantDeviceSessionForMerchant(sql, {
              userId: parentMerchantId,
              parentStoreId,
              childStoreId,
              deviceId,
              loginMethod:
                account.staffId != null ? staffLoginMethodTag(account.staffId) : "phone",
              ip,
              location,
              device: readMerchantDeviceCapture(req.body as Record<string, unknown>, req.headers as Record<string, unknown>),
            });
          } catch (sessErr: any) {
            req.log?.error?.({ err: sessErr }, "Merchant OTP login: device session persist failed");
            return reply.code(503).send({
              error: "device_session_unavailable",
              message: "Could not start your session on this device. Please try again.",
            });
          }

          const expiresInSec = MERCHANT_SESSION_TTL_SEC;
          const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
          const accessToken = await issueSupabaseCompatibleJwt({
            jwtSecret: env.SUPABASE_JWT_SECRET,
            sub: parentMerchantId,
            role: "merchant",
            phoneE164,
            deviceId,
            exp: expiresAt,
            merchantAccessRole: account.accessRole,
            merchantStaffId: account.staffId,
            merchantStoreId: account.storeId,
          });

          const parent = {
            id: parentId,
            parent_merchant_id: parentMerchantId,
            parent_name: account.parentName,
            owner_name: account.ownerName,
            owner_email: account.ownerEmail ?? undefined,
            brand_name: account.brandName ?? undefined,
            registered_phone: account.registeredPhone,
          };

          req.log?.info?.(
            { parentMerchantId, phoneE164, accessRole: account.accessRole, staffId: account.staffId },
            "Merchant partner signed in successfully"
          );
          return reply.send({
            accessToken,
            expiresAt,
            role: "merchant",
            userId: parentMerchantId,
            partner: {
              parent,
              childStores,
              accessRole: account.accessRole,
              staffId: account.staffId,
              permissions: permissionsForRole(account.accessRole),
            },
          });
        } catch (merchantErr: any) {
          req.log?.error?.({ err: merchantErr }, "Merchant OTP verify failed");
          if (merchantErr?.statusCode) throw merchantErr;
          return reply.code(500).send({ error: "partner_lookup_failed", message: merchantErr?.message ?? "Could not load partner account." });
        }
      }

      // Customer app: find or create in customers table and return JWT with customer_id (GM100001, ...)
      if (body.appType === "customer") {
        try {
          const tableCheck = await sql`
            SELECT EXISTS (
              SELECT FROM information_schema.tables
              WHERE table_schema = 'public' AND table_name = 'customers'
            );
          `;
          if (!tableCheck[0]?.exists) {
            throw new Error("Database table 'customers' does not exist. Run migration: backend/drizzle/0066_customers_table_full_ddl.sql");
          }

          const existing = await db
            .select()
            .from(customers)
            .where(eq(customers.primaryMobile, phoneE164))
            .limit(1);

          let customerUserId: string;
          if (existing.length > 0) {
            // Closed/deactivated accounts cannot be revived by logging back in.
            // Deletion is request → review → deactivate, and it is permanent.
            const existingCustomer = existing[0]!;
            const isClosed =
              existingCustomer.deletedAt != null ||
              existingCustomer.accountStatus === "DEACTIVATED" ||
              existingCustomer.accountStatus === "BLOCKED";
            if (isClosed) {
              req.log?.warn?.(
                { customerId: existingCustomer.customerId, accountStatus: existingCustomer.accountStatus },
                "[auth] login refused — customer account closed/deactivated",
              );
              return reply.code(403).send({
                error: "account_closed",
                message:
                  "This account has been closed and cannot be reopened. If you think this is a mistake, contact grievance@gatimitra.com.",
              });
            }
            customerUserId = existingCustomer.customerId;
          } else {
            const normalizedMobile = phoneE164.replace(/\D/g, "");
            const placeholderId = `GM_PENDING_${normalizedMobile}`;
            const [inserted] = await db
              .insert(customers)
              .values({
                customerId: placeholderId,
                fullName: "Pending",
                primaryMobile: phoneE164,
                primaryMobileNormalized: normalizedMobile,
                trustScore: "5",
              })
              .returning({ id: customers.id });
            if (!inserted) throw new Error("Failed to create customer");
            const id = inserted.id;
            customerUserId = `GM${100000 + id}`;
            await db
              .update(customers)
              .set({
                customerId: customerUserId,
                primaryMobileNormalized: normalizedMobile,
                updatedAt: new Date(),
              })
              .where(eq(customers.id, id));
          }

          const normalizedMobile = phoneE164.replace(/\D/g, "");
          await db
            .update(customers)
            .set({
              lastLoginAt: new Date(),
              lastActivityAt: new Date(),
              updatedAt: new Date(),
              primaryMobileNormalized: normalizedMobile,
            })
            .where(eq(customers.customerId, customerUserId));

          // CUSTOMER_SIGNUP fires when profile_completed becomes true (me.routes),
          // after the user has a name — not at OTP when no push token exists yet.

          const expiresInSec = 60 * 60 * 24 * 365; // 1 year
          const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
          const accessToken = await issueSupabaseCompatibleJwt({
            jwtSecret: env.SUPABASE_JWT_SECRET,
            sub: customerUserId,
            role: "customer",
            phoneE164,
            deviceId,
            exp: expiresAt,
          });
          // Background — do not hold the OTP verify response on device upsert.
          void import("../../lib/customer-device-sessions.js")
            .then(({ persistCustomerDeviceSession }) =>
              persistCustomerDeviceSession(sql, {
                userId: customerUserId,
                deviceId,
                loginMethod: "otp",
                ip: riderLoginIp(req),
                geo: { location: riderLoginLocation(req) },
                device: {
                  deviceType: "mobile",
                  deviceName: "Mobile device",
                  os: "Android",
                },
              })
            )
            .catch((sessErr) => {
              req.log?.warn?.({ err: sessErr }, "Customer OTP: device session persist failed");
            });
          req.log?.info?.(
            { userId: customerUserId, phoneE164 },
            "Customer signed in successfully; profile saved in customers"
          );
          return {
            accessToken,
            expiresAt,
            role: "customer",
            userId: customerUserId,
          };
        } catch (customerError: any) {
          req.log?.error?.({ err: customerError }, "Customer OTP verify failed");
          throw customerError;
        }
      }

      // Rider flow
      try {
        const tableCheck = await sql`
          SELECT EXISTS (
            SELECT FROM information_schema.tables 
            WHERE table_schema = 'public' 
            AND table_name = 'riders'
          );
        `;
        
        if (!tableCheck[0]?.exists) {
          throw new Error("Database table 'riders' does not exist. Please run the database migration: backend/drizzle/0002_enterprise_rider_schema.sql");
        }
      } catch (checkError: any) {
        if (checkError?.message?.includes("does not exist")) {
          throw checkError;
        }
        console.warn("Could not verify table existence:", checkError?.message);
      }

      let userId: string;
      let riderId: number;
      
      try {
        const existingRider = await db.select().from(riders).where(eq(riders.mobile, phoneE164)).limit(1);

        if (existingRider.length > 0) {
          riderId = existingRider[0]!.id;
          userId = `usr_${riderId}`;
        } else {
          const newRider = await db.insert(riders).values({
            mobile: phoneE164,
            countryCode: "+91",
            defaultLanguage: "en",
            onboardingStage: "MOBILE_VERIFIED",
            kycStatus: "PENDING",
            status: "INACTIVE",
          }).returning({ id: riders.id });
          
          riderId = newRider[0]!.id;
          userId = `usr_${riderId}`;
        }
      } catch (dbError: any) {
        // Log the actual database error for debugging
        // postgres-js errors might have nested error objects
        const actualError = dbError?.cause || dbError?.error || dbError;
        const errorDetails = {
          message: actualError?.message || dbError?.message,
          code: actualError?.code || dbError?.code,
          detail: actualError?.detail || dbError?.detail,
          hint: actualError?.hint || dbError?.hint,
          severity: actualError?.severity || dbError?.severity,
          fullError: dbError,
        };
        console.error("Database error during OTP verify:", errorDetails);
        
        const errorCode = actualError?.code || dbError?.code;
        const errorMessage = actualError?.message || dbError?.message || "Unknown database error";
        
        // Check for common PostgreSQL error codes
        // postgres-js wraps errors, so check both the message and code
        const isTableMissing = errorCode === "42P01" || 
          errorMessage?.toLowerCase().includes("relation") && errorMessage?.toLowerCase().includes("riders") ||
          errorMessage?.toLowerCase().includes("does not exist") && errorMessage?.toLowerCase().includes("riders");
        
        const isColumnMissing = errorCode === "42703" || 
          (errorMessage?.toLowerCase().includes("column") && errorMessage?.toLowerCase().includes("does not exist"));
        
        const isTypeMissing = errorCode === "42804" || 
          (errorMessage?.toLowerCase().includes("type") && errorMessage?.toLowerCase().includes("does not exist")) ||
          (errorMessage?.toLowerCase().includes("enum") && errorMessage?.toLowerCase().includes("does not exist"));
        
        if (isTableMissing) {
          // Table does not exist
          throw new Error("Database table 'riders' does not exist. Please run the database migration. See: backend/drizzle/0002_enterprise_rider_schema.sql");
        } else if (isColumnMissing) {
          // Column does not exist
          throw new Error(`Database column error: ${actualError?.detail || errorMessage}. Please verify the database schema matches the migration.`);
        } else if (isTypeMissing) {
          // Type/enum does not exist
          throw new Error(`Database type/enum error: ${actualError?.detail || errorMessage}. Please ensure all enums are created. Run the migration: backend/drizzle/0002_enterprise_rider_schema.sql`);
        } else {
          // Generic error - check if it's likely a missing table issue
          if (errorMessage?.toLowerCase().includes("failed query") && errorMessage?.toLowerCase().includes("riders")) {
            throw new Error("Database query failed. The 'riders' table may not exist. Please run the database migration: backend/drizzle/0002_enterprise_rider_schema.sql");
          }
          // Generic error - provide detailed message
          throw new Error(`Database error: ${errorMessage}. Error code: ${errorCode || "N/A"}. Please check if the database migration has been run.`);
        }
      }

      const ip = riderLoginIp(req);
      // Geo is best-effort audit data only. Its internal HTTP calls are already
      // timeout-bounded, but an outer cap guarantees login never stalls behind a
      // slow/hung geo lookup (DNS stall, service degradation) — it degrades to
      // no-geo rather than pushing the request toward the client's 15s timeout.
      const loginGeo = await Promise.race([
        riderSessionLoginGeo(req),
        new Promise<RiderLoginGeo>((resolve) => setTimeout(() => resolve({}), 2500)),
      ]).catch(() => ({} as RiderLoginGeo));

      // Single-device gate (§1, §5, §36): OTP already succeeded above. If another device
      // is active, do NOT create a session or revoke anything — return SESSION_CONFLICT so
      // the app can show the "Another Device Is Logged In" sheet and let the rider confirm.
      const deviceConflict = await riderLoginConflictOrNull(sql, {
        userId,
        riderId,
        deviceId,
        phoneE164,
        bypass: Boolean(verifyBypass),
        clientAware: riderClientIsConflictAware(req),
      });
      if (deviceConflict) return reply.code(409).send(deviceConflict);

      try {
        await applyRiderDeviceLoginPolicy(sql, {
          userId,
          riderId,
          deviceId,
          loginMethod: "phone",
          ip,
          loginGeo,
          bypassPolicy: Boolean(verifyBypass),
        });
      } catch (sessErr: unknown) {
        if (sessErr instanceof RiderDeviceChangeLimitError) {
          const retryAtIso = sessErr.retryAt.toISOString();
          const retryAfterSec = Math.max(0, Math.round((sessErr.retryAt.getTime() - Date.now()) / 1000));
          const windowLabel = sessErr.limitType === "24h" ? "24 hours" : "30 days";
          return reply.code(429).send({
            error: "device_change_limit_exceeded",
            message: `You've changed devices ${sessErr.currentCount} times in the last ${windowLabel}. Try again after ${sessErr.retryAt.toLocaleString("en-IN")}.`,
            limitType: sessErr.limitType,
            currentCount: sessErr.currentCount,
            limit: sessErr.limit,
            retryAt: retryAtIso,
            retryAfterSec,
          });
        }
        req.log?.error?.({ err: sessErr }, "Rider OTP login: device session persist failed");
        return reply.code(503).send({
          error: "device_session_unavailable",
          message: "Could not start your session on this device. Please try again.",
        });
      }

      const expiresInSec = RIDER_SESSION_TTL_SEC;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;

      const accessToken = await issueSupabaseCompatibleJwt({
        jwtSecret: env.SUPABASE_JWT_SECRET,
        sub: userId,
        role: "rider",
        phoneE164,
        deviceId,
        exp: expiresAt,
      });

      return {
        accessToken,
        expiresAt,
        role: "rider",
        userId,
        riderId: riderId.toString(),
      };
    },
  );

  /**
   * Exchange a Supabase access token (from Supabase Auth phone OTP) for a backend rider session.
   * Same production pattern as customer/merchant: Supabase OTP → Send SMS hook → MSG91 → exchange.
   */
  app.post(
    "/supabase/exchange-rider",
    {
      schema: {
        body: z.object({
          accessToken: z.string().min(10),
          phoneE164: z.string().min(10),
          deviceId: z.string().min(1),
          device: RiderLoginDeviceMetaSchema,
          loginGeo: RiderLoginGeoSchema,
        }),
        response: {
          200: SessionSchema,
          400: z.object({ error: z.string() }),
          401: z.object({ error: z.string() }),
          409: SessionConflictResponseSchema,
          429: z.object({
            error: z.string(),
            message: z.string().optional(),
            limitType: z.enum(["24h", "30d"]).optional(),
            currentCount: z.number().optional(),
            limit: z.number().optional(),
            retryAt: z.string().optional(),
            retryAfterSec: z.number().optional(),
          }),
          503: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const { accessToken, phoneE164, deviceId, device: deviceMeta, loginGeo: clientLoginGeo } = req.body as {
        accessToken: string;
        phoneE164: string;
        deviceId: string;
        device?: z.infer<typeof RiderLoginDeviceMetaSchema>;
        loginGeo?: RiderLoginGeo;
      };

      const verified = await verifySupabaseAccessToken(accessToken);
      if (!verified.ok) {
        if (verified.kind === "unreachable") {
          req.log?.error?.({}, "exchange-rider: supabase auth unreachable");
          return reply.code(503).send({
            error: "supabase_unreachable",
            message: verified.message,
          });
        }
        req.log?.warn?.(
          { errMsg: verified.message },
          "exchange-rider: supabase token rejected"
        );
        return reply.code(401).send({ error: "Invalid or expired Supabase token" });
      }

      const sbPhone = verified.user.phone ?? "";
      if (!phonesMatch(sbPhone, phoneE164)) {
        return reply.code(400).send({ error: "Phone mismatch between Supabase user and request" });
      }

      const db = getDb();
      const sql = getSql();

      let userId: string;
      let riderId: number;

      const existingRider = await db.select().from(riders).where(eq(riders.mobile, phoneE164)).limit(1);
      if (existingRider.length > 0) {
        riderId = existingRider[0]!.id;
        userId = `usr_${riderId}`;
      } else {
        const newRider = await db
          .insert(riders)
          .values({
            mobile: phoneE164,
            countryCode: "+91",
            defaultLanguage: "en",
            onboardingStage: "MOBILE_VERIFIED",
            kycStatus: "PENDING",
            status: "INACTIVE",
          })
          .returning({ id: riders.id });
        riderId = newRider[0]!.id;
        userId = `usr_${riderId}`;
      }

      const ip = riderLoginIp(req);
      const loginGeo = await riderSessionLoginGeo(req, clientLoginGeo);

      // Single-device gate (§5, §36) — see /otp/verify. Supabase OTP already verified above.
      const exchangeConflict = await riderLoginConflictOrNull(sql, {
        userId,
        riderId,
        deviceId,
        phoneE164,
        bypass: false,
        clientAware: riderClientIsConflictAware(req),
      });
      if (exchangeConflict) return reply.code(409).send(exchangeConflict);

      try {
        await applyRiderDeviceLoginPolicy(sql, {
          userId,
          riderId,
          deviceId,
          loginMethod: "phone",
          ip,
          loginGeo,
          device: deviceMeta ?? undefined,
          bypassPolicy: false,
        });
      } catch (sessErr: unknown) {
        if (sessErr instanceof RiderDeviceChangeLimitError) {
          const windowLabel = sessErr.limitType === "24h" ? "24 hours" : "30 days";
          return reply.code(429).send({
            error: "device_change_limit_exceeded",
            message: `You've changed devices ${sessErr.currentCount} times in the last ${windowLabel}. Try again after ${sessErr.retryAt.toLocaleString("en-IN")}.`,
            limitType: sessErr.limitType,
            currentCount: sessErr.currentCount,
            limit: sessErr.limit,
            retryAt: sessErr.retryAt.toISOString(),
            retryAfterSec: Math.max(0, Math.round((sessErr.retryAt.getTime() - Date.now()) / 1000)),
          });
        }
        req.log?.error?.({ err: sessErr }, "Rider Supabase exchange: device session persist failed");
        return reply.code(503).send({
          error: "device_session_unavailable",
          message: "Could not start your session on this device. Please try again.",
        });
      }

      const expiresInSec = RIDER_SESSION_TTL_SEC;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
      const jwtToken = await issueSupabaseCompatibleJwt({
        jwtSecret: env.SUPABASE_JWT_SECRET,
        sub: userId,
        role: "rider",
        phoneE164,
        deviceId,
        exp: expiresAt,
      });

      req.log?.info?.({ userId, phoneE164 }, "Rider signed in via Supabase OTP exchange");
      return {
        accessToken: jwtToken,
        expiresAt,
        role: "rider",
        userId,
        riderId: riderId.toString(),
      };
    },
  );

  /**
   * Confirmed single-device takeover (§8, §22). Called after the rider taps "Mark Logout"
   * on the SESSION_CONFLICT sheet. Verifies the short-lived pending-takeover token (which
   * proves OTP was completed on THIS device — §30), atomically revokes the other device(s)
   * and creates this device's session (§10, reusing applyRiderDeviceLoginPolicy), emits
   * SESSION_REVOKED to the old device (§27), and returns the real rider session. Idempotent
   * for repeat taps — a second call from the now-active device is a same-device no-op (§20).
   */
  app.post(
    "/rider/session/takeover",
    {
      schema: {
        body: z.object({
          takeoverToken: z.string().min(10),
          deviceId: z.string().min(6),
          device: RiderLoginDeviceMetaSchema,
          loginGeo: RiderLoginGeoSchema,
        }),
        response: {
          200: SessionSchema,
          401: z.object({ error: z.string(), message: z.string().optional() }),
          429: z
            .object({ error: z.string(), message: z.string().optional() })
            .passthrough(),
          503: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        takeoverToken: string;
        deviceId: string;
        device?: {
          deviceType?: string;
          deviceModel?: string;
          os?: string;
          osVersion?: string;
          appVersion?: string;
        };
        loginGeo?: RiderLoginGeo;
      };

      let claims: Awaited<ReturnType<typeof verifyRiderTakeoverToken>>;
      try {
        claims = await verifyRiderTakeoverToken(body.takeoverToken);
      } catch {
        return reply.code(401).send({
          error: "invalid_takeover_token",
          message: "Your confirmation expired. Please verify OTP again.",
        });
      }
      // §23/§30: the token binds the exact rider + device that passed OTP — a client can
      // never take over on behalf of a different device than the one it verified on.
      if (claims.deviceId !== body.deviceId) {
        return reply.code(401).send({
          error: "device_mismatch",
          message: "Device mismatch. Please verify OTP again.",
        });
      }

      const sql = getSql();
      const ip = riderLoginIp(req);
      const loginGeo =
        body.loginGeo ?? (await riderSessionLoginGeo(req).catch(() => ({} as RiderLoginGeo)));

      try {
        await performRiderDeviceTakeover(sql, {
          userId: claims.userId,
          riderId: claims.riderId,
          deviceId: claims.deviceId,
          ip,
          loginGeo,
          device: body.device ?? undefined,
        });
      } catch (err: unknown) {
        if (err instanceof RiderDeviceChangeLimitError) {
          const windowLabel = err.limitType === "24h" ? "24 hours" : "30 days";
          return reply.code(429).send({
            error: "device_change_limit_exceeded",
            message: `You've changed devices ${err.currentCount} times in the last ${windowLabel}. Try again after ${err.retryAt.toLocaleString("en-IN")}.`,
            limitType: err.limitType,
            currentCount: err.currentCount,
            limit: err.limit,
            retryAt: err.retryAt.toISOString(),
            retryAfterSec: Math.max(0, Math.round((err.retryAt.getTime() - Date.now()) / 1000)),
          });
        }
        req.log?.error?.({ err }, "Rider device takeover failed");
        return reply.code(503).send({
          error: "device_session_unavailable",
          message: "Could not switch devices. Please try again.",
        });
      }

      const expiresInSec = RIDER_SESSION_TTL_SEC;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
      const accessToken = await issueSupabaseCompatibleJwt({
        jwtSecret: env.SUPABASE_JWT_SECRET,
        sub: claims.userId,
        role: "rider",
        phoneE164: claims.phoneE164,
        deviceId: claims.deviceId,
        exp: expiresAt,
      });

      req.log?.info?.(
        { userId: claims.userId, deviceId: claims.deviceId },
        "Rider device takeover: session switched",
      );
      return {
        accessToken,
        expiresAt,
        role: "rider",
        userId: claims.userId,
        riderId: claims.riderId.toString(),
      };
    },
  );

  /**
   * Refresh rider session — re-issue JWT when near expiry while device session is still active.
   * Accepts slightly expired tokens (grace window) so riders stay signed in without re-OTP.
   */
  app.post(
    "/rider/refresh-session",
    {
      schema: {
        body: z.object({
          deviceId: z.string().min(1),
        }),
        response: {
          200: SessionSchema,
          401: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const header = req.headers.authorization;
      const m = header ? /^Bearer\s+(.+)$/.exec(header) : null;
      const token = m?.[1]?.trim();
      if (!token) {
        return reply.code(401).send({ error: "missing_authorization" });
      }

      const { deviceId: bodyDeviceId } = req.body as { deviceId: string };
      let claims: Awaited<ReturnType<typeof verifyRiderJwtForRefresh>>;
      try {
        claims = await verifyRiderJwtForRefresh(token);
      } catch {
        return reply.code(401).send({ error: "invalid_token" });
      }

      if (claims.deviceId !== bodyDeviceId.trim()) {
        return reply.code(401).send({ error: "invalid_token", message: "Device mismatch." });
      }

      const sql = getSql();
      const rows = await sql`
        SELECT id
        FROM user_device_sessions
        WHERE user_id = ${claims.sub}
          AND device_id = ${claims.deviceId}
          AND is_active = TRUE
        LIMIT 1
      `;
      if (!rows[0]) {
        return reply.code(401).send({
          error: "session_revoked",
          message: "Signed out from this device.",
        });
      }

      await sql`
        UPDATE user_device_sessions
        SET last_active = now()
        WHERE user_id = ${claims.sub} AND device_id = ${claims.deviceId} AND is_active = TRUE
      `;

      const env = getEnv();
      const expiresInSec = RIDER_SESSION_TTL_SEC;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
      const accessToken = await issueSupabaseCompatibleJwt({
        jwtSecret: env.SUPABASE_JWT_SECRET,
        sub: claims.sub,
        role: "rider",
        phoneE164: claims.phoneE164,
        deviceId: claims.deviceId,
        exp: expiresAt,
      });

      const db = getDb();
      const riderPkFromSub = /^usr_(\d+)$/.exec(claims.sub.trim())?.[1];
      const riderId =
        riderPkFromSub ??
        (
          await db
            .select({ id: riders.id })
            .from(riders)
            .where(eq(riders.mobile, claims.phoneE164))
            .limit(1)
        )[0]?.id?.toString();

      return {
        accessToken,
        expiresAt,
        role: "rider" as const,
        userId: claims.sub,
        ...(riderId ? { riderId } : {}),
      };
    },
  );

  /**
   * Refresh merchant session — re-issue JWT while device session is still active.
   * Accepts slightly expired tokens so merchants stay signed in until they log out.
   */
  app.post(
    "/merchant/refresh-session",
    {
      schema: {
        body: z.object({
          deviceId: z.string().min(1),
        }),
        response: {
          200: SessionSchema,
          401: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const header = req.headers.authorization;
      const m = header ? /^Bearer\s+(.+)$/.exec(header) : null;
      const token = m?.[1]?.trim();
      if (!token) {
        return reply.code(401).send({ error: "missing_authorization" });
      }

      const { deviceId: bodyDeviceId } = req.body as { deviceId: string };
      let claims: Awaited<ReturnType<typeof verifyMerchantJwtForRefresh>>;
      try {
        claims = await verifyMerchantJwtForRefresh(token);
      } catch {
        return reply.code(401).send({ error: "invalid_token" });
      }

      if (claims.deviceId !== bodyDeviceId.trim()) {
        return reply.code(401).send({ error: "invalid_token", message: "Device mismatch." });
      }

      const sql = getSql();
      const rows = await sql`
        SELECT id
        FROM user_device_sessions
        WHERE user_id = ${claims.sub}
          AND device_id = ${claims.deviceId}
          AND is_active = TRUE
        LIMIT 1
      `;
      if (!rows[0]) {
        return reply.code(401).send({
          error: "session_revoked",
          message: "Signed out from this device.",
        });
      }

      await sql`
        UPDATE user_device_sessions
        SET last_active = now()
        WHERE user_id = ${claims.sub} AND device_id = ${claims.deviceId} AND is_active = TRUE
      `;

      const env = getEnv();
      const expiresAt = Math.floor(Date.now() / 1000) + MERCHANT_SESSION_TTL_SEC;
      const accessToken = await issueSupabaseCompatibleJwt({
        jwtSecret: env.SUPABASE_JWT_SECRET,
        sub: claims.sub,
        role: "merchant",
        phoneE164: claims.phoneE164,
        deviceId: claims.deviceId,
        exp: expiresAt,
        merchantAccessRole: claims.merchantAccessRole,
        merchantStaffId: claims.merchantStaffId,
        merchantStoreId: claims.merchantStoreId,
      });

      return {
        accessToken,
        expiresAt,
        role: "merchant" as const,
        userId: claims.sub,
      };
    },
  );

  /**
   * Exchange a Supabase access token (from Supabase Auth phone OTP) for a backend customer session.
   * This lets the customer app use Supabase Send SMS hook for OTP delivery
   * while backend remains the session authority.
   */
  app.post(
    "/supabase/exchange-customer",
    {
      schema: {
        body: z.object({
          accessToken: z.string().min(10),
          phoneE164: z.string().min(10),
          deviceId: z.string().min(1),
        }),
        response: {
          200: SessionSchema,
          400: z.object({ error: z.string() }),
          401: z.object({ error: z.string() }),
          403: z.object({ error: z.string(), message: z.string() }),
          503: z.object({ error: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const { accessToken, phoneE164, deviceId } = req.body as {
        accessToken: string;
        phoneE164: string;
        deviceId: string;
      };

      // Validate Supabase Auth JWT locally (fallback to getUser if needed).
      // Avoids false "invalid token" when Auth API connect-times-out.
      const verified = await verifySupabaseAccessToken(accessToken);
      if (!verified.ok) {
        if (verified.kind === "unreachable") {
          // `error` is a code the client branches on; the sentence belongs in
          // `message`. Sending the sentence as `error` is what put "Supabase Auth
          // temporarily unreachable" on the customer OTP screen.
          req.log?.error?.({}, "exchange-customer: supabase auth unreachable");
          return reply
            .code(503)
            .send({ error: "supabase_unreachable", message: verified.message });
        }
        req.log?.warn?.(
          { errMsg: verified.message },
          "exchange-customer: supabase token rejected"
        );
        return reply.code(401).send({ error: "Invalid or expired Supabase token" });
      }

      const sbPhone = verified.user.phone ?? "";
      if (!phonesMatch(sbPhone, phoneE164)) {
        return reply.code(400).send({ error: "Phone mismatch between Supabase user and request" });
      }

      const db = getDb();
      const sql = getSql();

      const tableCheck = await sql`
        SELECT EXISTS (
          SELECT FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'customers'
        );
      `;
      if (!tableCheck[0]?.exists) {
        throw new Error("Database table 'customers' does not exist.");
      }

      const existing = await db
        .select()
        .from(customers)
        .where(eq(customers.primaryMobile, phoneE164))
        .limit(1);

      let customerUserId: string;
      if (existing.length > 0) {
        // Closed/deactivated accounts cannot be revived by logging back in.
        // Same guard as /otp/verify — Supabase exchange must not bypass it.
        const existingCustomer = existing[0]!;
        const isClosed =
          existingCustomer.deletedAt != null ||
          existingCustomer.accountStatus === "DEACTIVATED" ||
          existingCustomer.accountStatus === "BLOCKED";
        if (isClosed) {
          req.log?.warn?.(
            { customerId: existingCustomer.customerId, accountStatus: existingCustomer.accountStatus },
            "[auth] exchange-customer refused — customer account closed/deactivated",
          );
          return reply.code(403).send({
            error: "account_closed",
            message:
              "This account has been closed and cannot be reopened. If you think this is a mistake, contact grievance@gatimitra.com.",
          });
        }
        customerUserId = existingCustomer.customerId;
      } else {
        const normalizedMobile = phoneE164.replace(/\D/g, "");
        const placeholderId = `GM_PENDING_${normalizedMobile}`;
        const [inserted] = await db
          .insert(customers)
          .values({
            customerId: placeholderId,
            fullName: "Pending",
            primaryMobile: phoneE164,
            primaryMobileNormalized: normalizedMobile,
            trustScore: "5",
          })
          .returning({ id: customers.id });
        if (!inserted) throw new Error("Failed to create customer");
        const id = inserted.id;
        customerUserId = `GM${100000 + id}`;
        await db
          .update(customers)
          .set({ customerId: customerUserId, primaryMobileNormalized: normalizedMobile, updatedAt: new Date() })
          .where(eq(customers.id, id));
        // CUSTOMER_SIGNUP deferred until profile_completed (see me.routes).
      }

      const normalizedMobile = phoneE164.replace(/\D/g, "");
      await db
        .update(customers)
        .set({
          lastLoginAt: new Date(),
          lastActivityAt: new Date(),
          updatedAt: new Date(),
          primaryMobileNormalized: normalizedMobile,
        })
        .where(eq(customers.customerId, customerUserId));

      const expiresInSec = 60 * 60 * 24 * 365;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
      const jwtToken = await issueSupabaseCompatibleJwt({
        jwtSecret: env.SUPABASE_JWT_SECRET,
        sub: customerUserId,
        role: "customer",
        phoneE164,
        deviceId,
        exp: expiresAt,
      });

      // Do not await device-session upsert on the OTP critical path — client
      // spinner ends when the JWT returns; session list can catch up shortly after.
      void import("../../lib/customer-device-sessions.js")
        .then(({ persistCustomerDeviceSession }) =>
          persistCustomerDeviceSession(sql, {
            userId: customerUserId,
            deviceId,
            loginMethod: "supabase_otp",
            ip: riderLoginIp(req),
            geo: { location: riderLoginLocation(req) },
            device: {
              deviceType: "mobile",
              deviceName: "Mobile device",
              os: "Android",
            },
          })
        )
        .catch((sessErr) => {
          req.log?.warn?.({ err: sessErr }, "exchange-customer: device session persist failed");
        });

      req.log?.info?.({ userId: customerUserId, phoneE164 }, "Customer signed in via Supabase OTP exchange");
      return {
        accessToken: jwtToken,
        expiresAt,
        role: "customer",
        userId: customerUserId,
      };
    },
  );

  /**
   * Exchange a Supabase access token (from Supabase Auth phone OTP) for a backend merchant partner session.
   * This lets the merchant app use Supabase Send SMS hook for OTP delivery while backend issues the session
   * and attaches parent + child store information.
   */
  app.post(
    "/supabase/exchange-merchant",
    {
      schema: {
        body: z.object({
          accessToken: z.string().min(10),
          phoneE164: z.string().min(10).optional(),
          deviceId: z.string().min(1),
          deviceName: z.string().max(120).optional(),
          deviceOs: z.string().max(64).optional(),
          deviceType: z.enum(["mobile", "tablet", "web"]).optional(),
          appSource: z.string().max(32).optional(),
        }),
        response: {
          200: z.object({
            accessToken: z.string(),
            expiresAt: z.number(),
            role: z.string(),
            userId: z.string(),
            supabaseUserId: z.string(),
            partner: z.object({
              parent: z.any(),
              childStores: z.array(z.any()),
              accessRole: z.enum(["OWNER", "MANAGER", "STAFF"]).optional(),
              staffId: z.number().nullable().optional(),
              permissions: z.array(z.string()).optional(),
            }),
          }),
          400: z.object({ error: z.string(), message: z.string().optional() }),
          401: z.object({ error: z.string(), message: z.string().optional() }),
          404: z.object({ error: z.string(), message: z.string().optional() }),
          503: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const { accessToken, phoneE164, deviceId } = req.body as {
        accessToken: string;
        phoneE164?: string;
        deviceId: string;
      };

      // Validate Supabase Auth JWT locally (fallback to getUser if needed).
      const verified = await verifySupabaseAccessToken(accessToken);
      if (!verified.ok) {
        if (verified.kind === "unreachable") {
          req.log?.error?.({}, "exchange-merchant: supabase auth unreachable");
          return reply
            .code(503)
            .send({ error: "supabase_unreachable", message: verified.message });
        }
        req.log?.warn?.(
          { errMsg: verified.message },
          "exchange-merchant: supabase token rejected"
        );
        return reply
          .code(401)
          .send({ error: "invalid_supabase_token", message: "Invalid or expired Supabase token" });
      }

      const sql = getSql();

      try {
        const tableCheck = await sql`
          SELECT EXISTS (
            SELECT FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'merchant_parents'
          );
        `;
        if (!tableCheck[0]?.exists) {
          return reply.code(400).send({ error: "partner_not_found", message: "Partner registration is not available." });
        }

        type ExchangeAccount = Awaited<ReturnType<typeof resolveMerchantAccountByPhone>>;
        let account: ExchangeAccount = null;

        if (phoneE164 && phoneE164.length >= 10) {
          const sbPhone = verified.user.phone ?? "";
          if (!phonesMatch(sbPhone, phoneE164)) {
            return reply.code(400).send({ error: "phone_mismatch", message: "Phone mismatch between Supabase user and request" });
          }
          account = await resolveMerchantAccountByPhone(sql as any, phoneE164);
        } else {
          const email = (verified.user.email ?? "").trim().toLowerCase();
          if (!email) {
            return reply.code(400).send({ error: "no_email", message: "Google sign-in did not return an email. Use Phone Login or try another account." });
          }
          const parentRows = await sql`
            SELECT id, parent_merchant_id, parent_name, owner_name, owner_email, brand_name, registered_phone
            FROM merchant_parents
            WHERE LOWER(TRIM(owner_email)) = ${email}
            LIMIT 1
          `;
          const parentRow = parentRows[0];
          if (parentRow) {
            account = {
              kind: "owner",
              parentId: Number(parentRow.id),
              parentMerchantId: String(parentRow.parent_merchant_id),
              parentName: String(parentRow.parent_name ?? ""),
              ownerName: String(parentRow.owner_name ?? ""),
              ownerEmail: parentRow.owner_email != null ? String(parentRow.owner_email) : null,
              brandName: parentRow.brand_name != null ? String(parentRow.brand_name) : null,
              registeredPhone: String(parentRow.registered_phone ?? ""),
              accessRole: "OWNER",
              staffId: null,
              storeId: null,
            };
          }
        }

        if (!account) {
          return reply.code(404).send({
            error: "partner_not_found",
            message:
              "No partner or staff account found for this account. Ask the owner to invite you, or sign up at partner.gatimitra.com",
          });
        }

        const parentId = account.parentId;
        const parentMerchantId = account.parentMerchantId;

        const storeRows = await sql`
          SELECT ms.id, ms.store_id, ms.store_name, ms.full_address, ms.approval_status,
                 ms.banner_url,
                 msrp.current_step, msrp.total_steps, msrp.registration_status
          FROM merchant_stores ms
          LEFT JOIN merchant_store_registration_progress msrp ON msrp.store_id = ms.id AND msrp.parent_id = ${parentId}
          WHERE ms.parent_id = ${parentId}
          ORDER BY ms.created_at ASC
        `;

        let subscriptionRows: Array<{ store_id: number; payment_status: string; subscription_status: string }> = [];
        try {
          subscriptionRows = (await sql`
            SELECT store_id, payment_status, subscription_status
            FROM merchant_subscriptions
            WHERE merchant_id = ${parentId}
          `) as any;
        } catch {
          // merchant_subscriptions may not exist
        }

        const subByStore = new Map<number, { payment_status: string; subscription_status: string }>();
        for (const row of Array.isArray(subscriptionRows) ? subscriptionRows : []) {
          const sid = row?.store_id != null ? Number(row.store_id) : null;
          if (sid != null) {
            subByStore.set(sid, {
              payment_status: String(row?.payment_status ?? "PENDING"),
              subscription_status: String(row?.subscription_status ?? "INACTIVE"),
            });
          }
        }

        let childStores = (storeRows as any[]).map((s) => {
          const step = s?.current_step != null ? Number(s.current_step) : 1;
          const total = s?.total_steps != null ? Number(s.total_steps) : 9;
          const sub = s?.id != null ? subByStore.get(Number(s.id)) : null;
          const paymentStatus = sub?.payment_status === "PAID" ? "Completed" : "Pending";
          return {
            id: s?.id != null ? Number(s.id) : s?.id,
            store_id: s?.store_id,
            store_name: s?.store_name,
            full_address: s?.full_address,
            banner_url: s?.banner_url ?? null,
            approval_status: s?.approval_status ?? "DRAFT",
            operational_status: s?.operational_status,
            current_step: step,
            total_steps: total,
            registration_status: s?.registration_status,
            payment_status: paymentStatus,
          };
        });
        if (account.kind === "staff" && account.storeId != null) {
          childStores = childStores.filter((s) => Number(s.id) === Number(account.storeId));
        }

        const expiresInSec = MERCHANT_SESSION_TTL_SEC;
        const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;
        const jwtToken = await issueSupabaseCompatibleJwt({
          jwtSecret: env.SUPABASE_JWT_SECRET,
          sub: parentMerchantId,
          role: "merchant",
          phoneE164:
            phoneE164 ??
            (account.kind === "staff" ? account.staffPhone : account.registeredPhone) ??
            "",
          deviceId,
          exp: expiresAt,
          merchantAccessRole: account.accessRole,
          merchantStaffId: account.staffId,
          merchantStoreId: account.storeId,
        });

        // Same upsert + cache reactivation as phone OTP login. A raw INSERT left
        // inactive rows inactive and never called markDeviceSessionActive — so after
        // logout the in-memory "signed out" cache (45s) made every /me call 401 and
        // the app logged the merchant out a few seconds after a successful OTP.
        try {
          const ip =
            (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ??
            (req.ip ?? null);
          const city = (req.headers["x-vercel-ip-city"] as string) ?? null;
          const country = (req.headers["x-vercel-ip-country"] as string) ?? null;
          const location =
            city && country ? `${city}, ${country}` : city ?? country ?? null;

          const firstStore = childStores[0] ?? (storeRows as any[])[0];
          const parentStoreId = parentId;
          const childStoreId = firstStore ? Number(firstStore.id) : null;
          const { staffLoginMethodTag } = await import("../../lib/merchant-staff-session.js");
          await persistMerchantDeviceSessionForMerchant(sql, {
            userId: parentMerchantId,
            parentStoreId,
            childStoreId,
            deviceId,
            loginMethod:
              account.staffId != null ? staffLoginMethodTag(account.staffId) : "phone",
            ip,
            location,
            device: readMerchantDeviceCapture(req.body as Record<string, unknown>, req.headers as Record<string, unknown>),
          });
        } catch (sessErr: any) {
          req.log?.error?.({ err: sessErr }, "Merchant Supabase exchange: device session persist failed");
          return reply.code(503).send({
            error: "device_session_unavailable",
            message: "Could not start your session on this device. Please try again.",
          });
        }

        const parent = {
          id: parentId,
          parent_merchant_id: parentMerchantId,
          parent_name: account.parentName,
          owner_name: account.ownerName,
          owner_email: account.ownerEmail ?? undefined,
          brand_name: account.brandName ?? undefined,
          registered_phone: account.registeredPhone,
        };

        req.log?.info?.(
          {
            parentMerchantId,
            phoneE164,
            email: verified.user.email,
            accessRole: account.accessRole,
            staffId: account.staffId,
          },
          "Merchant partner signed in via Supabase exchange"
        );
        return reply.send({
          accessToken: jwtToken,
          expiresAt,
          role: "merchant",
          userId: parentMerchantId,
          supabaseUserId: verified.user.id,
          partner: {
            parent,
            childStores,
            accessRole: account.accessRole,
            staffId: account.staffId,
            permissions: permissionsForRole(account.accessRole),
          },
        });
      } catch (err: any) {
        req.log?.error?.({ err }, "Merchant Supabase OTP exchange failed");
        if (err?.statusCode) throw err;
        return reply.code(500 as any).send({ error: "partner_lookup_failed", message: err?.message ?? "Could not load partner account." } as any);
      }
    },
  );

  /**
   * Verify MSG91 access token and issue session
   * This endpoint is called after client-side OTP verification using MSG91 SDK
   */
  app.post(
    "/msg91/verify-token",
    {
      schema: {
        body: z.object({
          authToken: z.string().min(10),
          phoneE164: z.string(),
          deviceId: z.string(),
        }),
        response: {
          200: SessionSchema,
          400: z.object({ error: z.string() }),
          409: SessionConflictResponseSchema,
          429: z.object({
            error: z.string(),
            message: z.string().optional(),
            limitType: z.enum(["24h", "30d"]).optional(),
            currentCount: z.number().optional(),
            limit: z.number().optional(),
            retryAt: z.string().optional(),
            retryAfterSec: z.number().optional(),
          }),
          500: z.object({ error: z.string() }).optional(),
          503: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const { authToken, phoneE164, deviceId } = req.body as {
        authToken: string;
        phoneE164: string;
        deviceId: string;
      };

      try {
        // Verify MSG91 access token using MSG91 Widget API
        // MSG91 Widget OTP verification endpoint
        const verifyUrl = "https://control.msg91.com/api/v5/otp/verify-token";
        
        if (!env.MSG91_AUTH_KEY) {
          console.error("MSG91_AUTH_KEY not configured");
          return reply.code(500).send({ error: "OTP service not configured" });
        }

        const verifyResponse = await fetch(verifyUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authkey": env.MSG91_AUTH_KEY,
          },
          body: JSON.stringify({
            authkey: env.MSG91_AUTH_KEY,
            token: authToken,
          }),
        });

        if (!verifyResponse.ok) {
          const errorData = await verifyResponse.json().catch(() => ({}));
          console.error("MSG91 token verification failed:", errorData);
          return reply.code(400).send({ error: "invalid_token" });
        }

        const verifyData = await verifyResponse.json();
        
        // Check if token is valid
        // MSG91 response format may vary, check for success indicators
        if (verifyData.type !== "success" && verifyData.status !== "success") {
          return reply.code(400).send({ error: "invalid_token" });
        }

        // Extract phone number from MSG91 response if available
        // For widget OTP, phone verification might be implicit in the token
        // We'll trust the phoneE164 from the client since the token was verified
        const verifiedPhone = verifyData.phone || verifyData.mobile;
        
        // If phone is returned, verify it matches
        if (verifiedPhone) {
          const normalizePhone = (phone: string) => phone.replace(/[\s+]/g, "");
          if (normalizePhone(verifiedPhone) !== normalizePhone(phoneE164)) {
            return reply.code(400).send({ error: "phone_mismatch" });
          }
        }

        // Token is valid - proceed with session creation
        const db = getDb();
        const sql = getSql();

        // Find or create rider by mobile number
        let userId: string;
        let riderId: number;

        try {
          const existingRider = await db
            .select()
            .from(riders)
            .where(eq(riders.mobile, phoneE164))
            .limit(1);

          if (existingRider.length > 0) {
            riderId = existingRider[0]!.id;
            userId = `usr_${riderId}`;
          } else {
            // Create new rider
            const newRider = await db
              .insert(riders)
              .values({
                mobile: phoneE164,
                countryCode: "+91",
                defaultLanguage: "en",
                onboardingStage: "MOBILE_VERIFIED",
                kycStatus: "PENDING",
                status: "INACTIVE",
              })
              .returning({ id: riders.id });

            riderId = newRider[0]!.id;
            userId = `usr_${riderId}`;
          }
        } catch (dbError: any) {
          console.error("Database error during MSG91 token verify:", dbError);
          const errorMessage = dbError?.message || "Database error";
          return reply.code(500).send({ error: errorMessage });
        }

        const ip = riderLoginIp(req);
        const loginGeo = await riderSessionLoginGeo(req);

        // Single-device gate (§5, §36) — see /otp/verify. MSG91 token already verified above.
        const msg91Conflict = await riderLoginConflictOrNull(sql, {
          userId,
          riderId,
          deviceId,
          phoneE164,
          bypass: false,
          clientAware: riderClientIsConflictAware(req),
        });
        if (msg91Conflict) return reply.code(409).send(msg91Conflict);

        try {
          await applyRiderDeviceLoginPolicy(sql, {
            userId,
            riderId,
            deviceId,
            loginMethod: "phone",
            ip,
            loginGeo,
            bypassPolicy: false,
          });
        } catch (sessErr: unknown) {
          if (sessErr instanceof RiderDeviceChangeLimitError) {
            const windowLabel = sessErr.limitType === "24h" ? "24 hours" : "30 days";
            return reply.code(429).send({
              error: "device_change_limit_exceeded",
              message: `You've changed devices ${sessErr.currentCount} times in the last ${windowLabel}. Try again after ${sessErr.retryAt.toLocaleString("en-IN")}.`,
              limitType: sessErr.limitType,
              currentCount: sessErr.currentCount,
              limit: sessErr.limit,
              retryAt: sessErr.retryAt.toISOString(),
              retryAfterSec: Math.max(0, Math.round((sessErr.retryAt.getTime() - Date.now()) / 1000)),
            });
          }
          req.log?.error?.({ err: sessErr }, "Rider MSG91 login: device session persist failed");
          return reply.code(503).send({
            error: "device_session_unavailable",
            message: "Could not start your session on this device. Please try again.",
          });
        }

        const expiresInSec = RIDER_SESSION_TTL_SEC;
        const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;

        const accessToken = await issueSupabaseCompatibleJwt({
          jwtSecret: env.SUPABASE_JWT_SECRET,
          sub: userId,
          role: "rider",
          phoneE164,
          deviceId,
          exp: expiresAt,
        });

        return {
          accessToken,
          expiresAt,
          role: "rider",
          userId,
          riderId: riderId.toString(),
        };
      } catch (error: any) {
        console.error("MSG91 token verification error:", error);
        return reply.code(500).send({
          error: error?.message || "Failed to verify token",
        });
      }
    },
  );

  // Protected routes (require rider session)
  await app.register(async (protectedApp) => {
    await protectedApp.register(auth, { required: true });

    // Check if mobile number exists and get rider status (backward compatible)
    protectedApp.post(
      "/check-mobile",
      {
        schema: {
          body: z.object({ phoneE164: z.string() }),
          response: {
            200: z.object({
              exists: z.boolean(),
              riderId: z.string().optional(),
              onboardingStatus: z
                .enum(["not_started", "in_progress", "pending_approval", "approved", "rejected"])
                .optional(),
            }),
          },
        },
      },
      async (req) => {
        const { phoneE164 } = z.object({ phoneE164: z.string() }).parse(req.body);
        const db = getDb();

        const riderRows = await db.select().from(riders).where(eq(riders.mobile, phoneE164)).limit(1);
        if (riderRows.length === 0) return { exists: false };

        const rider = riderRows[0]!;

        const { resolveRiderOnboardingStatusForApp } = await import(
          "../../lib/rider-onboarding-status.js"
        );
        const resolved = await resolveRiderOnboardingStatusForApp(rider.id);
        if (!resolved) return { exists: false };

        return {
          exists: true,
          riderId: rider.id.toString(),
          onboardingStatus: resolved.onboardingStatus,
        };
      },
    );

    // Get current rider status (new endpoint)
    protectedApp.get(
      "/rider-status",
      {
        schema: {
          response: {
            200: z.object({
              exists: z.boolean(),
              riderId: z.string().optional(),
              userId: z.string(),
              onboardingStatus: z
                .enum(["not_started", "in_progress", "pending_approval", "approved", "rejected"])
                .optional(),
              approvalStatus: z.string().optional(),
              paymentCompleted: z.boolean().optional(),
            }),
          },
        },
      },
      async (req) => {
        const userId = req.auth!.sub;
        const db = getDb();

        // Extract rider ID from userId (format: usr_<riderId>)
        const riderIdMatch = userId.match(/usr_(\d+)/);
        if (!riderIdMatch) return { exists: false, userId };
        
        const riderId = parseInt(riderIdMatch[1]!);
        const riderRows = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
        if (riderRows.length === 0) return { exists: false, userId };

        const rider = riderRows[0]!;

        const { resolveRiderOnboardingStatusForApp } = await import(
          "../../lib/rider-onboarding-status.js"
        );
        const resolved = await resolveRiderOnboardingStatusForApp(rider.id);
        if (!resolved) return { exists: false, userId };

        return {
          exists: true,
          riderId: rider.id.toString(),
          userId,
          onboardingStatus: resolved.onboardingStatus,
          approvalStatus: resolved.approvalStatus,
          paymentCompleted: resolved.paymentCompleted,
        };
      },
    );
  });

  /**
   * Merchant app → partnersite SSO handoff.
   * Requires an active merchant JWT. Returns a short-lived token the app opens at
   * `{partnerSite}/auth/app-handoff?t=...` so register-store does not ask for login again.
   */
  app.post(
    "/merchant/partner-handoff",
    {
      schema: {
        body: z.object({
          redirectPath: z
            .string()
            .min(1)
            .max(500)
            .refine((p) => p.startsWith("/auth/") || p.startsWith("/partners/"), {
              message: "redirectPath must be an auth or partners path",
            }),
          // App may send stale/non-UUID values from older sessions — coerce to omitted.
          supabaseUserId: z.preprocess((v) => {
            if (v == null || v === "") return undefined;
            if (typeof v !== "string") return undefined;
            const s = v.trim();
            return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              s
            )
              ? s
              : undefined;
          }, z.string().uuid().optional()),
        }),
        response: {
          200: z.object({
            handoffToken: z.string(),
            accessToken: z.string(),
            refreshToken: z.string(),
            redirectPath: z.string(),
            expiresInSec: z.number(),
          }),
          400: z.object({ error: z.string(), message: z.string().optional() }),
          401: z.object({ error: z.string(), message: z.string().optional() }),
          404: z.object({ error: z.string(), message: z.string().optional() }),
          503: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const header = req.headers.authorization;
      const m = header ? /^Bearer\s+(.+)$/.exec(header) : null;
      const token = m?.[1]?.trim();
      if (!token) {
        return reply.code(401).send({ error: "missing_authorization" });
      }

      let claims: Awaited<ReturnType<typeof verifyMerchantJwtForRefresh>>;
      try {
        claims = await verifyMerchantJwtForRefresh(token);
      } catch {
        return reply.code(401).send({ error: "invalid_token", message: "Please log in again." });
      }

      const sql = getSql();
      const sessions = await sql`
        SELECT id
        FROM user_device_sessions
        WHERE user_id = ${claims.sub}
          AND device_id = ${claims.deviceId}
          AND is_active = TRUE
        LIMIT 1
      `;
      if (!sessions[0]) {
        return reply.code(401).send({
          error: "session_revoked",
          message: "Please log in again.",
        });
      }

      const { redirectPath, supabaseUserId } = req.body as {
        redirectPath: string;
        supabaseUserId?: string | null;
      };

      const parentRows = await sql`
        SELECT id, parent_merchant_id, owner_email, registered_phone, supabase_user_id
        FROM merchant_parents
        WHERE parent_merchant_id = ${claims.sub}
        LIMIT 1
      `;
      const parentRow = parentRows[0] as
        | {
            id: number;
            parent_merchant_id: string;
            owner_email: string | null;
            registered_phone: string | null;
            supabase_user_id: string | null;
          }
        | undefined;
      if (!parentRow) {
        return reply.code(404).send({
          error: "partner_not_found",
          message: "No partner account found for this login.",
        });
      }

      try {
        const {
          mintPartnerSiteSessionTokens,
          signPartnerHandoffToken,
        } = await import("./partner-site-handoff.js");
        const minted = await mintPartnerSiteSessionTokens({
          parent: {
            id: Number(parentRow.id),
            parent_merchant_id: String(parentRow.parent_merchant_id),
            owner_email: parentRow.owner_email,
            registered_phone: parentRow.registered_phone,
            supabase_user_id: parentRow.supabase_user_id
              ? String(parentRow.supabase_user_id)
              : null,
          },
          preferredSupabaseUserId: supabaseUserId ?? null,
        });
        const handoffToken = await signPartnerHandoffToken({
          accessToken: minted.accessToken,
          refreshToken: minted.refreshToken,
          next: redirectPath,
          parentMerchantId: String(parentRow.parent_merchant_id),
        });
        return reply.send({
          handoffToken,
          accessToken: minted.accessToken,
          refreshToken: minted.refreshToken,
          redirectPath,
          expiresInSec: 120,
        });
      } catch (err: any) {
        const statusRaw = Number(err?.statusCode) || 503;
        const status = ([400, 401, 404, 503] as const).includes(statusRaw as 400 | 401 | 404 | 503)
          ? (statusRaw as 400 | 401 | 404 | 503)
          : 503;
        const code = typeof err?.code === "string" ? err.code : "handoff_failed";
        req.log?.error?.({ err }, "Merchant partner-handoff failed");
        return reply.code(status).send({
          error: code,
          message: err?.message || "Could not open partner portal. Please try again.",
        });
      }
    },
  );

  /**
   * Partnersite redeems a one-time handoff JWT issued by /merchant/partner-handoff.
   * Auth: X-Internal-Secret == BACKEND_SCHEDULE_TICK_SECRET
   */
  app.post(
    "/internal/merchant/partner-handoff/redeem",
    {
      schema: {
        body: z.object({
          handoffToken: z.string().min(20),
        }),
        response: {
          200: z.object({
            access_token: z.string(),
            refresh_token: z.string(),
            next: z.string(),
            parent_merchant_id: z.string(),
          }),
          400: z.object({ error: z.string(), message: z.string().optional() }),
          401: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      const secret = env.BACKEND_SCHEDULE_TICK_SECRET;
      const provided = String(req.headers["x-internal-secret"] ?? "").trim();
      if (!secret || !provided || provided !== secret) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      const { handoffToken } = req.body as { handoffToken: string };
      try {
        const { redeemPartnerHandoffToken } = await import("./partner-site-handoff.js");
        const claims = await redeemPartnerHandoffToken(handoffToken);
        return reply.send({
          access_token: claims.at,
          refresh_token: claims.rt,
          next: claims.next,
          parent_merchant_id: claims.pid,
        });
      } catch (err: any) {
        return reply.code(400).send({
          error: typeof err?.message === "string" ? err.message : "invalid_handoff_token",
          message: "Handoff link expired or already used. Please try again from the app.",
        });
      }
    },
  );
}


