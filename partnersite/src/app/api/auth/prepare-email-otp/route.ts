/**
 * POST /api/auth/prepare-email-otp  { email }
 *
 * Called by partner registration right before `signInWithOtp`. It makes sure the
 * email's Supabase account exists and is confirmed, so Supabase mails the 8-digit
 * code (the "Magic Link" template, the one existing users get) instead of the
 * link-only "Confirm signup" mail that new merchants were receiving.
 * See src/lib/auth/ensure-email-otp-account.ts.
 *
 * Always answers `{ ok: true }` on success, so it does not reveal whether the
 * email already had an account.
 */

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { client as sql } from "@/lib/drizzle";
import { createFetchWithTimeout } from "@/lib/auth/fetch-with-timeout";
import {
  createSlidingWindowLimiter,
  ensureEmailOtpAccount,
  maskEmail,
  normalizeRegistrationEmail,
  type EmailAuthAccount,
} from "@/lib/auth/ensure-email-otp-account";

export const dynamic = "force-dynamic";

const ipLimiter = createSlidingWindowLimiter({ max: 12, windowMs: 10 * 60 * 1000 });
const emailLimiter = createSlidingWindowLimiter({ max: 6, windowMs: 10 * 60 * 1000 });

const adminFetch = createFetchWithTimeout(8_000);

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: adminFetch },
  });
}

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

function tooMany(retryAfterSec: number) {
  return NextResponse.json(
    { ok: false, error: "EMAIL_RATE_LIMIT_EXCEEDED", retryAfterSec },
    { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
  );
}

export async function POST(req: NextRequest) {
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const email = normalizeRegistrationEmail((body as { email?: unknown } | null)?.email);
  if (!email) {
    return NextResponse.json({ ok: false, error: "Enter a valid email address." }, { status: 400 });
  }

  const ipGate = ipLimiter.check(clientIp(req));
  if (!ipGate.allowed) return tooMany(ipGate.retryAfterSec);
  const emailGate = emailLimiter.check(email);
  if (!emailGate.allowed) return tooMany(emailGate.retryAfterSec);

  const admin = getSupabaseAdmin();
  if (!admin) {
    console.error("[prepare-email-otp] Supabase admin env missing");
    return NextResponse.json({ ok: false, error: "Service unavailable" }, { status: 503 });
  }

  try {
    const action = await ensureEmailOtpAccount(email, {
      async findByEmail(e): Promise<EmailAuthAccount | null> {
        const rows = await sql<Array<{ id: string; confirmed: boolean }>>`
          SELECT id::text AS id, (email_confirmed_at IS NOT NULL) AS confirmed
          FROM auth.users
          WHERE lower(email) = ${e}
            AND deleted_at IS NULL
            AND COALESCE(is_sso_user, false) = false
          ORDER BY created_at ASC
          LIMIT 1
        `;
        const row = rows[0];
        return row ? { id: row.id, confirmed: row.confirmed === true } : null;
      },
      async createConfirmed(e) {
        const { error } = await admin.auth.admin.createUser({
          email: e,
          email_confirm: true,
          user_metadata: { signup_source: "partnersite_register" },
        });
        if (!error) return { ok: true as const };
        const code = String((error as { code?: string }).code ?? "");
        const message = String(error.message ?? "");
        const alreadyExists =
          code === "email_exists" ||
          code === "user_already_exists" ||
          /already (been )?registered|already exists/i.test(message);
        return { ok: false as const, alreadyExists, message };
      },
      async confirm(id) {
        const { error } = await admin.auth.admin.updateUserById(id, { email_confirm: true });
        if (error) throw new Error(error.message || "Could not confirm account");
      },
    });
    if (action !== "already_confirmed") {
      console.info("[prepare-email-otp]", action, maskEmail(email));
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(
      "[prepare-email-otp] failed for",
      maskEmail(email),
      err instanceof Error ? err.message : err
    );
    return NextResponse.json({ ok: false, error: "Service unavailable" }, { status: 503 });
  }
}
