/**
 * POST /api/auth/email-otp/send
 * Issues a Supabase email OTP and mails the code.
 * signInWithOtp for a new address sends the Confirm Signup link template,
 * which has no code. The login form needs the digits.
 *
 * Only registered dashboard users (system_users, ACTIVE) get a code — and only they
 * can be created in Supabase Auth from here. Any other address gets the same success
 * response with nothing sent, so the endpoint can neither be used to mail arbitrary
 * inboxes nor to discover which emails are dashboard users. Limited per address and
 * per client IP.
 */

import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { supabaseAdmin } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email/send";
import { getSystemUserByEmailStrict } from "@/lib/auth/user-mapping";

export const runtime = "nodejs";

type Window = { limit: number; windowMs: number; minGapMs: number };

const EMAIL_WINDOW: Window = { limit: 5, windowMs: 60 * 60 * 1000, minGapMs: 20_000 };
const IP_WINDOW: Window = { limit: 20, windowMs: 60 * 60 * 1000, minGapMs: 0 };
/** Bounded so a flood of distinct keys cannot grow memory without limit. */
const MAX_TRACKED_KEYS = 10_000;

const recentSends = new Map<string, number[]>();
const recentIpSends = new Map<string, number[]>();

function allowIn(map: Map<string, number[]>, key: string, rule: Window): boolean {
  const now = Date.now();
  const stamps = (map.get(key) ?? []).filter((t) => now - t < rule.windowMs);
  if (
    stamps.length >= rule.limit ||
    (rule.minGapMs > 0 && stamps.length > 0 && now - stamps[stamps.length - 1] < rule.minGapMs)
  ) {
    map.set(key, stamps);
    return false;
  }
  stamps.push(now);
  map.delete(key);
  map.set(key, stamps);
  if (map.size > MAX_TRACKED_KEYS) {
    // Oldest insertion first: drop the least recently used keys.
    for (const k of map.keys()) {
      map.delete(k);
      if (map.size <= MAX_TRACKED_KEYS) break;
    }
  }
  return true;
}

function allowSend(email: string): boolean {
  return allowIn(recentSends, email, EMAIL_WINDOW);
}

/** Client IP as forwarded by nginx (x-real-ip), else the first x-forwarded-for hop. */
function clientIp(request: NextRequest): string {
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

/** Length of the last real code, so silent responses look like real ones. */
let lastOtpLength = 6;

function isMissingUser(message: string): boolean {
  return /not found|user with this email/i.test(message);
}

type LinkResult = {
  code: string;
  verificationType: "magiclink" | "signup";
};

async function issueOtp(email: string): Promise<LinkResult | { error: string }> {
  if (!supabaseAdmin) return { error: "Auth is not configured" };

  const magic = await supabaseAdmin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  const magicCode = magic.data?.properties?.email_otp?.trim();
  if (magicCode) return { code: magicCode, verificationType: "magiclink" };

  const magicMessage = magic.error?.message ?? "";
  if (magic.error && !isMissingUser(magicMessage)) {
    return { error: magicMessage || "Could not create a verification code" };
  }

  const signup = await supabaseAdmin.auth.admin.generateLink({
    type: "signup",
    email,
    password: `${randomBytes(24).toString("base64url")}aA1!`,
  });
  const signupCode = signup.data?.properties?.email_otp?.trim();
  if (signupCode) return { code: signupCode, verificationType: "signup" };

  return { error: signup.error?.message || magicMessage || "Could not create a verification code" };
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
      return NextResponse.json({ success: false, error: "Enter a valid email address" }, { status: 400 });
    }
    if (!allowIn(recentIpSends, clientIp(request), IP_WINDOW) || !allowSend(email)) {
      return NextResponse.json(
        { success: false, error: "EMAIL_RATE_LIMIT_EXCEEDED" },
        { status: 429 }
      );
    }

    let systemUser: Awaited<ReturnType<typeof getSystemUserByEmailStrict>>;
    try {
      systemUser = await getSystemUserByEmailStrict(email);
    } catch (lookupError) {
      console.error("[POST /api/auth/email-otp/send] account lookup failed", lookupError);
      return NextResponse.json(
        { success: false, error: "Could not send the verification email. Try again in a moment." },
        { status: 503 }
      );
    }
    if (!systemUser || String(systemUser.status ?? "").toUpperCase() !== "ACTIVE") {
      // Same shape as a real send; nothing is created or mailed.
      return NextResponse.json({
        success: true,
        data: { otpLength: lastOtpLength, verificationType: "magiclink" },
      });
    }

    const issued = await issueOtp(email);
    if ("error" in issued) {
      return NextResponse.json({ success: false, error: issued.error }, { status: 400 });
    }
    if (!/^\d{4,10}$/.test(issued.code)) {
      return NextResponse.json(
        { success: false, error: "Could not create a verification code" },
        { status: 400 }
      );
    }

    const sent = await sendEmail({
      to: email,
      subject: "Your GatiMitra verification code",
      text: `Your GatiMitra verification code is ${issued.code}. It expires shortly. If you did not try to sign in, ignore this email.`,
      html: `<p>Your GatiMitra verification code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${issued.code}</p><p>It expires shortly. If you did not try to sign in, ignore this email.</p>`,
    });
    if (!sent.ok) {
      return NextResponse.json(
        { success: false, error: "Could not send the verification email. Try again in a moment." },
        { status: 502 }
      );
    }

    lastOtpLength = issued.code.length;
    return NextResponse.json({
      success: true,
      data: { otpLength: issued.code.length, verificationType: issued.verificationType },
    });
  } catch (error) {
    console.error("[POST /api/auth/email-otp/send]", error);
    return NextResponse.json(
      { success: false, error: "Could not send the verification email" },
      { status: 500 }
    );
  }
}
