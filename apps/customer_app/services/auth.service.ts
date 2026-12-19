/**
 * Auth service — same OTP architecture as merchant / rider apps.
 *
 * Flow (Phone):
 *  1. sendOtp   → POST /v1/auth/otp/request first (store-review number → fixed OTP,
 *                 no SMS; else `useSupabase`) → Supabase signInWithOtp (Send SMS hook → MSG91)
 *  2. verifyOtp → backend /otp/verify for a backend request id, else Supabase verifyOtp
 *                 → exchange-customer
 *
 * Fallback when Supabase is not configured or EXPO_PUBLIC_PHONE_OTP_USE_BACKEND=true:
 *  1. sendOtp   → POST /v1/auth/otp/request + MSG91
 *  2. verifyOtp → POST /v1/auth/otp/verify (appType: customer)
 */

import type { Session } from "@gatimitra/contracts";
import api from "./api";
import { getConfig } from "@/config/env";
import { getSupabaseAuth, getSupabaseOtpEnvDebugInfo } from "@/lib/supabaseClient";
import { getItem, setItem, removeItem } from "@/utils/storage";
import { OTP_REQUEST_TIMEOUT_MS, STORAGE_KEYS } from "@/constants";
import { getAdaptiveTimeouts } from "@/lib/networkQuality";

function otpTimeoutMs(): number {
  return getAdaptiveTimeouts().otpMs || OTP_REQUEST_TIMEOUT_MS;
}
import {
  fastGetString,
  fastRemove,
  fastSetString,
  hydrateFastKvFromAsyncStorage,
} from "@/lib/fastKv";

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Warm session into MMKV/memory ASAP so hydrate can sync-peek on cold start. */
void hydrateFastKvFromAsyncStorage([STORAGE_KEYS.AUTH_SESSION]);

function parseStoredSession(raw: string | null): Session | null {
  if (!raw) return null;
  try {
    const session = JSON.parse(raw) as Session;
    if (!session?.accessToken || !session?.userId) return null;
    if (typeof session.expiresAt === "number" && session.expiresAt * 1000 <= Date.now()) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

const AUTH_PREFIX = "/v1/auth";

export type SendOtpPayload = { phoneE164: string };
export type VerifyOtpPayload = {
  phoneE164: string;
  otp: string;
  deviceId: string;
};

/** Set after successful `POST /v1/auth/otp/request`; cleared on verify or new send. */
let _lastBackendOtpRequestId: string | null = null;

/** Trailing-10-digit match, tolerant of +/spaces — mirrors backend reviewMode. */
function isReviewPhone(phoneE164: string): boolean {
  const { reviewPhone } = getConfig();
  if (!reviewPhone) return false;
  const a = phoneE164.replace(/\D/g, "").slice(-10);
  const b = reviewPhone.replace(/\D/g, "").slice(-10);
  return a.length === 10 && b.length === 10 && a === b;
}

function shouldSendPhoneOtpViaBackend(phoneE164: string): boolean {
  const { phoneOtpUseBackendOnly } = getConfig();
  if (phoneOtpUseBackendOnly) return true;
  // The Google Play review phone must use the backend OTP path so the
  // server-side review-mode short-circuit (fixed OTP) applies. Supabase would
  // otherwise try to send a real SMS and reject the fixed code as invalid.
  if (isReviewPhone(phoneE164)) return true;
  return getSupabaseAuth() == null;
}

function normalizeOtpErrorMessage(message: string): string {
  const msg = String(message || "").trim();
  const lower = msg.toLowerCase();
  if (lower.includes("expired or is invalid")) return "Invalid OTP.";
  if (lower.includes("invalid otp") || (lower.includes("invalid") && lower.includes("token"))) {
    return "Invalid OTP.";
  }
  if (lower.includes("expired")) return "OTP expired. Request a new OTP.";
  return msg || "Invalid OTP.";
}

export const authService = {
  /**
   * Send OTP — production: Supabase signInWithOtp (Send SMS hook → MSG91).
   * LAN __DEV__: backend `/otp/request` (Supabase cannot reach a private API hook).
   */
  async sendOtp(payload: SendOtpPayload): Promise<void> {
    _lastBackendOtpRequestId = null;
    const backendOnly = shouldSendPhoneOtpViaBackend(payload.phoneE164);
    const phoneTail = payload.phoneE164.replace(/\D/g, "").slice(-4);
    const cfg = getConfig();

    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log("[CustomerAuth] sendOtp: start", {
        phoneTail: phoneTail ? `…${phoneTail}` : "(short)",
        channel: backendOnly ? "backend" : "backend-first, then supabase",
        apiBaseUrl: cfg.apiBaseUrl,
        phoneOtpUseBackendOnly: cfg.phoneOtpUseBackendOnly,
        supabase: getSupabaseOtpEnvDebugInfo(),
      });
    }

    // ALWAYS ask the backend first, like the merchant + rider apps. It is the one place
    // that knows the store-review numbers (fixed OTP, never a real SMS — Play Console
    // hands reviewers one number for several apps). For any other number it answers
    // `useSupabase` and this app delivers via Supabase as before.
    try {
      const { data } = await api.post<{
        requestId?: string;
        useSupabase?: boolean;
        message?: string;
        error?: string;
      }>(
        `${AUTH_PREFIX}/otp/request`,
        {
          phoneE164: payload.phoneE164,
          appType: "customer",
          ...(backendOnly ? {} : { supabaseHandoff: true }),
        },
        { timeout: otpTimeoutMs() },
      );
      const rid = typeof data?.requestId === "string" ? data.requestId : "";
      if (rid) {
        // Review number (fixed OTP) or backend-only SMS — verify goes to the backend.
        _lastBackendOtpRequestId = rid;
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.log(
            "[CustomerAuth] sendOtp: backend OTP path.",
            (data as { otp?: string }).otp != null ? { devOtp: (data as { otp?: string }).otp } : {},
          );
        }
        return;
      }
      if (backendOnly || !data?.useSupabase) {
        throw new Error("Server did not return an OTP request id. Check backend /v1/auth/otp/request.");
      }
      // useSupabase → deliver via Supabase below.
    } catch (e: unknown) {
      const ax = e as {
        message?: string;
        response?: { data?: { message?: string; error?: string }; status?: number };
      };
      const status = ax?.response?.status;
      const serverMsg =
        ax?.response?.data?.message ??
        (typeof ax?.response?.data?.error === "string" ? ax.response.data.error : null);
      // Only an unreachable / failing API falls back to Supabase, so a backend outage
      // cannot block real customers. Answers about the number itself (4xx) are final.
      const apiUnavailable = status == null || status >= 500;
      if (backendOnly || !apiUnavailable) {
        if (serverMsg) throw new Error(serverMsg);
        throw e instanceof Error ? e : new Error("Unable to send OTP. Please try again.");
      }
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn("[CustomerAuth] sendOtp: backend unavailable — falling back to Supabase", {
          status,
          message: ax?.message,
        });
      }
    }

    const supabase = getSupabaseAuth();
    if (!supabase) {
      throw new Error(
        "Supabase is not configured for customer OTP. Check EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY.",
      );
    }

    // Normalize phone to strict E.164 — Supabase rejects mixed formats. Match
    // the partnersite implementation that works in production.
    const normalizedPhone = payload.phoneE164.startsWith("+")
      ? payload.phoneE164
      : `+91${payload.phoneE164.replace(/\D/g, "").slice(-10)}`;

    // IMPORTANT: do NOT pass `shouldCreateUser: true` for phone OTP. With the
    // Send SMS Hook configured in the Supabase project, the explicit
    // shouldCreateUser flag triggers a user-creation flow that races the
    // hook and Supabase returns 500 `unexpected_failure` for already-known
    // numbers. Partnersite + merchant (after this fix) both omit it.
    const { error } = await supabase.auth.signInWithOtp({
      phone: normalizedPhone,
      options: { channel: "sms" },
    });

    if (__DEV__) {
      if (error) {
        // eslint-disable-next-line no-console
        console.warn("[CustomerAuth] sendOtp: Supabase error", {
          message: error.message,
          name: error.name,
          status: (error as { status?: number }).status,
          code: (error as { code?: string }).code,
          phoneE164: normalizedPhone,
        });
      } else {
        // eslint-disable-next-line no-console
        console.log(
          "[CustomerAuth] sendOtp: Supabase OK — SMS via Send SMS Hook → MSG91.",
        );
      }
    }

    if (error) {
      const msg = error.message || "Could not send OTP via Supabase.";
      const hint = /provider|sms|phone|hook/i.test(msg)
        ? " Check Supabase Dashboard → Auth → Providers → Phone (enabled) + Auth → Hooks → Send SMS (URL + secret)."
        : "";
      // Supabase rate-limits per phone after a few failed attempts. Surface
      // the common cases clearly.
      if ((error as { status?: number }).status === 429 || /rate.?limit|too many/i.test(msg)) {
        throw new Error("Too many OTP attempts on this number. Wait an hour or use a different number.");
      }
      throw new Error(msg + hint);
    }
  },

  async verifyOtp(payload: VerifyOtpPayload): Promise<Session> {
    const backendRequestId = _lastBackendOtpRequestId;

    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log("[CustomerAuth] verifyOtp: start", {
        channel: backendRequestId ? "backend" : "supabase",
        phoneTail: payload.phoneE164.replace(/\D/g, "").slice(-4),
      });
    }

    if (backendRequestId) {
      const { data } = await api.post<Session>(
        `${AUTH_PREFIX}/otp/verify`,
        {
          requestId: backendRequestId,
          phoneE164: payload.phoneE164,
          otp: payload.otp,
          deviceId: payload.deviceId,
          appType: "customer",
        },
        { timeout: otpTimeoutMs() },
      );
      _lastBackendOtpRequestId = null;
      if (!data?.accessToken || data.role !== "customer") {
        throw new Error("Invalid OTP.");
      }
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.log("[CustomerAuth] verifyOtp: backend OK");
      }
      return data;
    }

    const supabase = getSupabaseAuth();
    if (!supabase) {
      throw new Error('OTP not requested yet. Tap "Send OTP" first and wait for the code.');
    }

    // Same E.164 normalization as sendOtp — mismatched formats cause verify/exchange failures.
    const normalizedPhone = payload.phoneE164.startsWith("+")
      ? payload.phoneE164
      : `+91${payload.phoneE164.replace(/\D/g, "").slice(-10)}`;

    const { data, error } = await withTimeout(
      supabase.auth.verifyOtp({
        phone: normalizedPhone,
        token: payload.otp,
        type: "sms",
      }),
      otpTimeoutMs(),
      "OTP verification timed out. Check your connection and try again.",
    );

    if (error) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn("[CustomerAuth] verifyOtp: Supabase error", { message: error.message });
      }
      throw new Error(normalizeOtpErrorMessage(error.message || "Invalid OTP."));
    }

    const sbToken = data?.session?.access_token;
    if (!sbToken) {
      throw new Error("No session returned from Supabase after OTP verify.");
    }

    const { data: session } = await api.post<Session>(
      `${AUTH_PREFIX}/supabase/exchange-customer`,
      { accessToken: sbToken, phoneE164: normalizedPhone, deviceId: payload.deviceId },
      { timeout: otpTimeoutMs() },
    );

    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log("[CustomerAuth] verifyOtp: Supabase + exchange-customer OK");
    }
    if (!session?.accessToken || session.role !== "customer") {
      throw new Error("Invalid OTP.");
    }
    return session;
  },

  /** Retry exchange when Supabase session is still valid after a failed backend exchange. */
  async exchangeCustomerFromCurrentSupabaseSession(payload: {
    phoneE164: string;
    deviceId: string;
  }): Promise<Session> {
    const supabase = getSupabaseAuth();
    if (!supabase) {
      throw new Error("Supabase is not configured.");
    }
    const { data, error } = await supabase.auth.getSession();
    if (error || !data?.session?.access_token) {
      throw new Error("OTP expired. Request a new OTP.");
    }
    const normalizedPhone = payload.phoneE164.startsWith("+")
      ? payload.phoneE164
      : `+91${payload.phoneE164.replace(/\D/g, "").slice(-10)}`;
    const { data: session } = await api.post<Session>(
      `${AUTH_PREFIX}/supabase/exchange-customer`,
      {
        accessToken: data.session.access_token,
        phoneE164: normalizedPhone,
        deviceId: payload.deviceId,
      },
      { timeout: otpTimeoutMs() },
    );
    return session;
  },

  /**
   * Cold-start durable write: FastKV + AsyncStorage session JSON.
   * Callers awaiting this keep Expo Go / kill-app relaunches signed in without
   * waiting on SecureStore (which can stall several seconds).
   */
  async persistSessionDurable(session: Session): Promise<void> {
    const raw = JSON.stringify(session);
    fastSetString(STORAGE_KEYS.AUTH_SESSION, raw);
    await setItem(STORAGE_KEYS.AUTH_SESSION, raw);
  },

  /** SecureStore bearer token — slow; safe to background after durable session. */
  async persistSessionToken(session: Session): Promise<void> {
    await setItem(STORAGE_KEYS.AUTH_TOKEN, session.accessToken);
  },

  async persistSession(session: Session): Promise<void> {
    await this.persistSessionDurable(session);
    await this.persistSessionToken(session);
  },

  async clearSession(): Promise<void> {
    fastRemove(STORAGE_KEYS.AUTH_SESSION);
    await removeItem(STORAGE_KEYS.AUTH_TOKEN);
    await removeItem(STORAGE_KEYS.AUTH_SESSION);
  },

  async logoutAllDevices(): Promise<void> {
    await api.post("/v1/me/logout-all", {}, { timeout: 10000 });
  },

  /** Sync peek — never touches AsyncStorage/SecureStore. */
  peekStoredSessionSync(): Session | null {
    return parseStoredSession(fastGetString(STORAGE_KEYS.AUTH_SESSION));
  },

  async getStoredSession(): Promise<Session | null> {
    const sync = this.peekStoredSessionSync();
    if (sync) return sync;

    const raw = await getItem(STORAGE_KEYS.AUTH_SESSION);
    const session = parseStoredSession(raw);
    if (!session) {
      if (raw) {
        // Expired / corrupt — clear disk so next launch is cheap.
        await this.clearSession();
      }
      return null;
    }
    fastSetString(STORAGE_KEYS.AUTH_SESSION, raw!);
    return session;
  },

  /**
   * Probe the backend with the stored JWT. Clears local session on 401 so a
   * forged/revoked token cannot keep the user on authenticated screens.
   */
  async validateStoredSession(session: Session): Promise<Session | null> {
    if (!session?.accessToken) return null;
    try {
      await api.get("/v1/me/profile", {
        timeout: 12_000,
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          // Expected when token is stale — don't spam Metro / backend noise as a crash.
          "X-Silent-Error": "1",
        },
      });
      return session;
    } catch (e: unknown) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      if (status === 401 || status === 403) {
        await this.clearSession();
        return null;
      }
      // Network blip — keep local session; APIs will 401 later if truly invalid.
      return session;
    }
  },
};
