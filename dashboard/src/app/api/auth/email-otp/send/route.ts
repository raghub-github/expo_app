/**
 * POST /api/auth/email-otp/send
 * Issues a Supabase email OTP and mails the code.
 * signInWithOtp for a new address sends the Confirm Signup link template,
 * which has no code. The login form needs the digits.
 */

import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { supabaseAdmin } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email/send";

export const runtime = "nodejs";

const recentSends = new Map<string, number[]>();

function allowSend(email: string): boolean {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const stamps = (recentSends.get(email) ?? []).filter((t) => now - t < windowMs);
  if (stamps.length >= 5 || (stamps.length > 0 && now - stamps[stamps.length - 1] < 20_000)) {
    recentSends.set(email, stamps);
    return false;
  }
  stamps.push(now);
  recentSends.set(email, stamps);
  return true;
}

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
    if (!allowSend(email)) {
      return NextResponse.json(
        { success: false, error: "EMAIL_RATE_LIMIT_EXCEEDED" },
        { status: 429 }
      );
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
