/**
 * GET /api/users/avatar?email=&s=
 * Resolves a profile photo for a dashboard user from the email:
 * stored auth profile photo first, then a public photo tied to that email.
 * Returns a 200 initials image when no photo exists, so missing photos are not request errors.
 */
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";
import { authFailureResponse, getAuthenticatedApiUser } from "@/lib/auth/api-session";
import { checkPermission, isSuperAdmin } from "@/lib/permissions/engine";
import { getSql } from "@/lib/db/client";

export const runtime = "nodejs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_HOST_SUFFIXES = ["googleusercontent.com", "gstatic.com", "gravatar.com"];

/** Only our own Supabase project; any *.supabase.co host could be anyone's storage. */
function ownSupabaseHost(): string | null {
  try {
    const raw = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "";
    return raw ? new URL(raw).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

function isAllowedPhotoUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    if (host === ownSupabaseHost()) return true;
    return ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

/**
 * Raster formats only. The photo URL comes from user-editable auth metadata, and an
 * SVG served from this origin could run script when the URL is opened directly.
 */
const RASTER_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

/** Responses from this route are images only: no script, no sniffing. */
const SAFE_IMAGE_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "X-Content-Type-Options": "nosniff",
};

async function imageResponse(upstream: Response): Promise<NextResponse | null> {
  if (!upstream.ok) return null;
  const contentType = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!RASTER_TYPES.has(contentType)) return null;
  const body = await upstream.arrayBuffer();
  if (body.byteLength === 0 || body.byteLength > 2_000_000) return null;
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=3600",
      ...SAFE_IMAGE_HEADERS,
    },
  });
}

function initialsImage(email: string, name: string, size: number): NextResponse {
  const source = (name || email.split("@")[0] || "U").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  const initials = (parts.length >= 2 ? `${parts[0][0]}${parts[parts.length - 1][0]}` : source.slice(0, 2))
    .toUpperCase()
    .replace(/[<>&"']/g, "");
  const fontSize = Math.floor(size * 0.42);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" rx="${size / 2}" fill="#121212"/>` +
    `<text x="50%" y="50%" dy="0.35em" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" ` +
    `font-size="${fontSize}" font-weight="600" fill="#ffffff">${initials || "U"}</text>` +
    `</svg>`;
  return new NextResponse(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "private, max-age=3600",
      "X-Avatar-Fallback": "1",
      ...SAFE_IMAGE_HEADERS,
    },
  });
}

async function storedPhotoUrl(email: string): Promise<string | null> {
  try {
    const sql = getSql();
    const rows = await sql<{ avatar_url: string | null }[]>`
      SELECT NULLIF(TRIM(COALESCE(
        raw_user_meta_data->>'avatar_url',
        raw_user_meta_data->>'picture',
        raw_user_meta_data->>'avatar'
      )), '') AS avatar_url
      FROM auth.users
      WHERE lower(email) = ${email}
      LIMIT 1
    `;
    const url = rows[0]?.avatar_url?.trim() || null;
    return url && isAllowedPhotoUrl(url) ? url : null;
  } catch (err) {
    console.error("[users/avatar] stored photo lookup skipped", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedApiUser(request);
    if (!auth.ok) return authFailureResponse(auth);
    const user = auth.user;

    const hasPermission =
      (await isSuperAdmin(user.id, user.email ?? "")) ||
      (await checkPermission(user.id, user.email ?? "", "USERS", "VIEW"));
    if (!hasPermission) {
      return NextResponse.json({ success: false, error: "Insufficient permissions" }, { status: 403 });
    }

    const email = (request.nextUrl.searchParams.get("email") || "").trim().toLowerCase();
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      return new NextResponse(null, { status: 400 });
    }

    const sizeParam = Number(request.nextUrl.searchParams.get("s") || "80");
    const size = Number.isFinite(sizeParam) ? Math.min(256, Math.max(32, Math.round(sizeParam))) : 80;
    const name = (request.nextUrl.searchParams.get("n") || "").trim().slice(0, 80);

    const stored = await storedPhotoUrl(email);
    if (stored) {
      try {
        const photo = await fetch(stored, {
          signal: AbortSignal.timeout(4000),
          headers: { Accept: "image/*" },
          // A redirect could leave the allowed hosts; treat it as "no photo".
          redirect: "error",
          cache: "force-cache",
        });
        const response = await imageResponse(photo);
        if (response) return response;
      } catch {
        // Unreachable, redirected or not an image: fall back to Gravatar / initials.
      }
    }

    const hash = createHash("md5").update(email).digest("hex");
    const gravatarUrl = `https://www.gravatar.com/avatar/${hash}?s=${size}&d=404&r=pg`;
    const upstream = await fetch(gravatarUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: "image/*" },
      cache: "force-cache",
    });
    const gravatar = await imageResponse(upstream);
    if (gravatar) return gravatar;

    return initialsImage(email, name, size);
  } catch {
    const email = (request.nextUrl.searchParams.get("email") || "").trim().toLowerCase();
    const name = (request.nextUrl.searchParams.get("n") || "").trim().slice(0, 80);
    return initialsImage(email || "user", name, 80);
  }
}
