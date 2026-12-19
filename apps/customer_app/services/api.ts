/**
 * Central API client - Axios instance with base URL, auth header, and error handling.
 * Token is attached via interceptor; refresh can be wired in response interceptor.
 */

import axios, { type AxiosError, type InternalAxiosRequestConfig } from "axios";
import { getConfig } from "@/config/env";
import { STORAGE_KEYS, API_TIMEOUT_MS } from "@/constants";
import { getItem } from "@/utils/storage";
import { enterStartupApiGate, leaveStartupApiGate, shouldBypassStartupGate } from "@/lib/startup-api-gate";
import { getAdaptiveMaxRetries, getAdaptiveTimeouts } from "@/lib/networkQuality";
import { isNetworkError } from "@/utils/networkError";

/**
 * Transport-level retry budget. This layer owns retrying network failures and
 * 503s, because it sits closest to the failure and can back off per request.
 * React Query deliberately does NOT retry those on top (see lib/queryClient.ts)
 * — when both layers retried, one logical fetch could become 16 requests on a
 * flaky connection, which on top of the tracking polls was a self-inflicted
 * traffic storm.
 *
 * Max retries scale with network tier (see getAdaptiveMaxRetries) — 2G gets one
 * extra attempt; timeouts still never retry (budget already spent).
 */
const RETRYABLE_METHODS = new Set(["get", "head", "options"]);

type RetryConfig = InternalAxiosRequestConfig & {
  __retryCount?: number;
  __startupGate?: boolean;
};

function isRetryableRequest(err: AxiosError): boolean {
  const config = err.config as RetryConfig | undefined;
  if (!config) return false;
  const method = (config.method ?? "get").toLowerCase();
  if (RETRYABLE_METHODS.has(method)) return true;
  // Permission sync PATCH is idempotent.
  if (method === "patch" && typeof config.url === "string" && config.url.includes("/me/profile")) {
    return true;
  }
  // Delivery quote is a read; retry network drops so checkout/home don't stall.
  if (method === "post" && typeof config.url === "string" && config.url.includes("/distance/store-quote")) {
    return true;
  }
  // Do NOT axios-retry /billing/calculate here. Under load it already takes
  // 15–20s; stacked transport retries × React Query retries leave checkout
  // stuck past the stall UI. RQ owns a short retry budget for this POST.
  if (method === "post" && typeof config.url === "string" && config.url.includes("/v1/rides/quote-batch")) {
    return true;
  }
  if (method === "post" && typeof config.url === "string" && config.url.includes("/v1/parcel/quote-batch")) {
    return true;
  }
  if (method === "post" && typeof config.url === "string" && config.url.includes("/v1/rides/quote")) {
    return true;
  }
  if (method === "post" && typeof config.url === "string" && config.url.includes("/me/active-location/reconcile")) {
    return true;
  }
  return false;
}

function shouldRetry(err: AxiosError): boolean {
  if (!isRetryableRequest(err)) return false;
  const config = err.config as RetryConfig | undefined;
  if (config?.headers?.["X-No-Retry"] === "1" || config?.headers?.["x-no-retry"] === "1") {
    return false;
  }
  // Timeouts already waited the full budget — retrying multiplies hangs (25s×3).
  if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") return false;
  const status = err.response?.status;
  if (status === 503) return true;
  return isNetworkError(err);
}

let onSessionRevoked: (() => void) | null = null;
let sessionRevokeInFlight = false;
export function setOnSessionRevoked(cb: () => void) {
  onSessionRevoked = cb;
}

function triggerSessionRevoked() {
  if (sessionRevokeInFlight) return;
  sessionRevokeInFlight = true;
  try {
    onSessionRevoked?.();
  } finally {
    setTimeout(() => {
      sessionRevokeInFlight = false;
    }, 1500);
  }
}

export const api = axios.create({
  timeout: API_TIMEOUT_MS,
  headers: { "Content-Type": "application/json" },
});

/** In-memory session first — SecureStore getItem after OTP can stall the spinner. */
function peekAuthTokenSync(): string | null {
  try {
    const { useAuthStore } = require("@/store/authStore") as typeof import("@/store/authStore");
    return useAuthStore.getState().session?.accessToken ?? null;
  } catch {
    return null;
  }
}

/** Attach Bearer token from memory (preferred) or SecureStore */
api.interceptors.request.use(
  async (config) => {
    const cfg = config as RetryConfig;
    config.baseURL = getConfig().apiBaseUrl;
    // Only rewrite the default client timeout — long-running billing/order budgets stay.
    const configured = typeof config.timeout === "number" ? config.timeout : API_TIMEOUT_MS;
    if (configured === API_TIMEOUT_MS) {
      config.timeout = getAdaptiveTimeouts().apiMs;
    }
    const token = peekAuthTokenSync() ?? (await getItem(STORAGE_KEYS.AUTH_TOKEN));
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    } else if (
      typeof config.url === "string" &&
      (config.url.includes("/v1/me/") ||
        config.url.includes("/v1/orders") ||
        config.url.includes("/v1/veg-mode"))
    ) {
      // Skip the round-trip — backend would log ERROR "Authentication required".
      // IMPORTANT: do NOT use Axios/RQ CancelledError here. TanStack Query treats
      // cancellations as "never settled", which leaves screens like My Orders stuck
      // on isPending forever ("Loading orders...") with no error UI / retry.
      const authErr = new Error("Not signed in") as Error & {
        status?: number;
        code?: string;
      };
      authErr.status = 401;
      authErr.code = "ERR_NO_AUTH_TOKEN";
      // throw, don't Promise.reject: Hermes reports that as an uncaught rejection
      // even when the caller handles the request.
      throw authErr;
    }
    if (!shouldBypassStartupGate(config.url)) {
      cfg.__startupGate = await enterStartupApiGate(config.url);
    }
    return config;
  },
  (err) => Promise.reject(err)
);

/** Global error handling; 401 can trigger logout / refresh; retry transient failures */
api.interceptors.response.use(
  (res) => {
    const cfg = res.config as RetryConfig;
    if (cfg.__startupGate) leaveStartupApiGate(cfg.url);
    return res;
  },
  async (err: AxiosError<{ message?: string; error?: string }>) => {
    const config = err.config as RetryConfig | undefined;
    if (config?.__startupGate) leaveStartupApiGate(config.url);
    const signalAborted = config?.signal?.aborted === true;
    const isCanceled =
      signalAborted ||
      err.code === "ERR_CANCELED" ||
      err.name === "CanceledError" ||
      (typeof err.message === "string" &&
        (err.message.toLowerCase() === "canceled" ||
          err.message.toLowerCase() === "request aborted"));
    if (isCanceled) {
      // Normalize XHR abort → CanceledError so React Query does not mark isError.
      if (signalAborted && err.code !== "ERR_CANCELED") {
        const canceled = new axios.CanceledError("canceled");
        (canceled as AxiosError).config = config;
        return Promise.reject(canceled);
      }
      return Promise.reject(err);
    }

    if (config && shouldRetry(err)) {
      const count = config.__retryCount ?? 0;
      const maxRetries = getAdaptiveMaxRetries();
      if (count < maxRetries) {
        config.__retryCount = count + 1;
        const delayMs = Math.min(1200 * 2 ** count, 8000);
        await new Promise((r) => setTimeout(r, delayMs));
        return api.request(config);
      }
    }

    const status = err.response?.status;
    const message = err.response?.data?.message ?? err.response?.data?.error ?? err.message ?? "Network Error";
    if (__DEV__) {
      const method = err.config?.method?.toUpperCase() ?? "GET";
      const url = err.config?.url ?? "?";
      const silent =
        err.config?.headers?.["X-Silent-Error"] === "1" ||
        (typeof url === "string" && url.includes("/v1/weather/")) ||
        (status === 404 &&
          typeof url === "string" &&
          (/\/v1\/orders\//.test(url) || /\/v1\/eta\/orders\//.test(url)));
      if (!silent) {
        // Include method + url so you can tell *which* call failed instead of
        // just "Network Error" with no context. Weather uses getForLocationSafe
        // and is intentionally quiet when the backend is unreachable.
        console.warn("[API]", status ?? "network", method, url, "—", message, "→", getConfig().apiBaseUrl);
      }
    }
    if (status === 401) {
      const errorCode = err.response?.data?.error;
      const authHeader = config?.headers?.Authorization;
      const hadBearer =
        typeof authHeader === "string"
          ? authHeader.startsWith("Bearer ") && authHeader.length > 10
          : false;
      // Only force logout when a token was sent and rejected.
      // missing_authorization (no token) must NOT bounce a just-logged-in user
      // back to login — racey calls like /v1/veg-mode used to do that.
      if (
        hadBearer &&
        (errorCode === "session_revoked" ||
          errorCode === "user_deleted" ||
          errorCode === "invalid_token" ||
          errorCode === "invalid_authorization")
      ) {
        triggerSessionRevoked();
      }
    }
    const apiError = new Error(message) as Error & {
      response?: typeof err.response;
      status?: number;
      isAxiosError?: boolean;
    };
    apiError.response = err.response;
    apiError.status = status;
    apiError.isAxiosError = true;
    throw apiError;
  }
);

export default api;
