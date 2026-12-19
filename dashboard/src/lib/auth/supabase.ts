import { supabase } from "../supabase/client";
import {
  clearStaleClientAuthStorage,
  readClientSessionFromStorage,
  readUsableClientSessionFromStorage,
} from "./client-session-storage";
import { isInvalidRefreshToken, signOutIfSessionDead } from "./session-errors";

export interface LoginCredentials {
  email?: string;
  phone?: string;
  password?: string;
  otp?: string;
}

export interface AuthResponse {
  success: boolean;
  error?: string;
  data?: any;
}

/**
 * Login with email and password
 */
export async function loginWithEmail(
  email: string,
  password: string
): Promise<AuthResponse> {
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, data };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Request an email OTP. The server mails the digits.
 * signInWithOtp for a new address sends Confirm Signup (a link, no code).
 */
export async function requestEmailOTP(email: string): Promise<AuthResponse> {
  try {
    const res = await fetch("/api/auth/email-otp/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim().toLowerCase() }),
    });
    const json = (await res.json().catch(() => null)) as
      | { success?: boolean; error?: string; data?: { otpLength?: number; verificationType?: string } }
      | null;
    if (!res.ok || !json?.success) {
      return { success: false, error: json?.error || "Could not send verification email" };
    }
    return { success: true, data: json.data };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    if (/rate limit|rate_limit|too many|exceeded/i.test(msg)) {
      return { success: false, error: "EMAIL_RATE_LIMIT_EXCEEDED" };
    }
    return { success: false, error: msg };
  }
}

/**
 * Request OTP via phone
 */
export async function requestPhoneOTP(phone: string): Promise<AuthResponse> {
  try {
    const { data, error } = await supabase.auth.signInWithOtp({
      phone,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, data };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Verify OTP
 */
export async function verifyOTP(
  emailOrPhone: string,
  token: string,
  type: "email" | "phone" = "email",
  verificationType?: "email" | "magiclink" | "signup"
): Promise<AuthResponse> {
  try {
    if (type === "phone") {
      const { data, error } = await supabase.auth.verifyOtp({
        phone: emailOrPhone,
        token,
        type: "sms",
      });
      if (error) return { success: false, error: error.message };
      return { success: true, data };
    }

    const email = emailOrPhone.trim().toLowerCase();
    const preferred = verificationType ?? "email";
    const types = [preferred, "email", "magiclink", "signup"].filter(
      (item, index, all) => all.indexOf(item) === index
    ) as Array<"email" | "magiclink" | "signup">;

    let lastMessage = "Invalid verification code";
    for (const otpType of types) {
      const { data, error } = await supabase.auth.verifyOtp({
        email,
        token,
        type: otpType,
      });
      if (!error) return { success: true, data };
      lastMessage = error.message || lastMessage;
      if (!/invalid|expired|otp|token/i.test(lastMessage)) break;
    }
    return { success: false, error: lastMessage };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Logout current user
 */
export async function logout(): Promise<AuthResponse> {
  try {
    // "local": logging out here must not revoke this admin's sessions on other
    // devices and on the other GatiMitra sites that share this Supabase project.
    const { error } = await supabase.auth.signOut({ scope: "local" });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Get current session from localStorage only — never triggers Supabase refresh.
 */
export async function getSession() {
  const session = readUsableClientSessionFromStorage();
  if (session) return session;

  const stale = readClientSessionFromStorage();
  if (stale && !stale.access_token) {
    clearStaleClientAuthStorage();
  }
  return null;
}

/**
 * Get current user.
 * On invalid/expired refresh token, signs out and returns null so the app can redirect to login.
 */
export async function getCurrentUser() {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error && isInvalidRefreshToken(error)) {
    await signOutIfSessionDead(supabase, error);
    return null;
  }
  if (error) {
    throw error;
  }

  return user;
}

/**
 * Sign in with Google OAuth
 * This will redirect to Google's OAuth page
 */
export async function signInWithGoogle(
  redirectTo?: string
): Promise<AuthResponse> {
  // #region agent log - DISABLED: Agent log service not available
  // Agent log calls disabled to prevent JSON parsing errors
  // #endregion
  try {
    if (typeof window === "undefined") {
      // #region agent log - DISABLED: Agent log service not available
      // Agent log calls disabled to prevent JSON parsing errors
      // #endregion
      return { success: false, error: "This function must be called from the client" };
    }

    // Use the browser's current origin so localhost dev doesn't get
    // punted to prod after Google OAuth. The env-var-based baseUrl only
    // works when NEXT_PUBLIC_APP_URL is actually set for the current
    // deploy — locally it isn't, so we'd fall through to production and
    // the callback would land on control.gatimitra.com/auth/callback
    // instead of localhost:3000/auth/callback.
    //
    // For this to work, add http://localhost:3000/** (and any other
    // dev origins) to Supabase Auth → URL Configuration → Redirect URLs.
    const baseUrl = window.location.origin;
    const redirectUrl = redirectTo || `${baseUrl}/auth/callback`;

    // Store the destination in sessionStorage before redirect
    if (typeof window !== "undefined") {
      sessionStorage.setItem("auth_redirect", "/dashboard");
    }

    // #region agent log - DISABLED: Agent log service not available
    // Agent log calls disabled to prevent JSON parsing errors
    // #endregion

    console.log("[signInWithGoogle] Initiating OAuth");

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: redirectUrl,
      },
    });

    // #region agent log - DISABLED: Agent log service not available
    // Agent log calls disabled to prevent JSON parsing errors
    // #endregion

    if (error) {
      console.error("[signInWithGoogle] OAuth error:", error);
      return { success: false, error: error.message };
    }

    if (data?.url) {
      console.log("[signInWithGoogle] Redirecting to Google");
      // #region agent log - DISABLED: Agent log service not available
      // Agent log calls disabled to prevent JSON parsing errors
      // #endregion
      // The redirect happens automatically via window.location
    }

    // OAuth redirects automatically, so we return success
    // #region agent log - DISABLED: Agent log service not available
    // Agent log calls disabled to prevent JSON parsing errors
    // #endregion
    return { success: true, data };
  } catch (error) {
    console.error("[signInWithGoogle] Exception:", error);
    // #region agent log - DISABLED: Agent log service not available
    // Agent log calls disabled to prevent JSON parsing errors
    // #endregion
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}
