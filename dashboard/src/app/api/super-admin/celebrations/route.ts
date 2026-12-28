import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdminApi } from "@/lib/super-admin-api";
import { getAuthenticatedApiUser } from "@/lib/auth/api-session";
import {
  createCelebrationBanner,
  listCelebrationBanners,
  type CelebrationAudience,
} from "@/lib/db/operations/celebration-banners";

export const runtime = "nodejs";

function parseAudience(value: unknown): CelebrationAudience | null {
  if (value === "all" || value === "selected" || value === "individual") return value;
  return null;
}

export async function GET(request: NextRequest) {
  const gate = await requireSuperAdminApi(request);
  if (!gate.ok) return gate.response;
  try {
    const banners = await listCelebrationBanners();
    return NextResponse.json({ success: true, banners });
  } catch (error) {
    console.error("[GET /api/super-admin/celebrations]", error);
    return NextResponse.json(
      { success: false, error: "Could not load celebrations." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const gate = await requireSuperAdminApi(request);
  if (!gate.ok) return gate.response;

  const body = (await request.json().catch(() => null)) as
    | {
        festivalName?: unknown;
        message?: unknown;
        audience?: unknown;
        systemUserIds?: unknown;
        bgColor?: unknown;
        textColor?: unknown;
        showCrackers?: unknown;
        startsAt?: unknown;
        endsAt?: unknown;
      }
    | null;

  const festivalName = typeof body?.festivalName === "string" ? body.festivalName.trim() : "";
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  const audience = parseAudience(body?.audience);
  const systemUserIds = Array.isArray(body?.systemUserIds)
    ? body.systemUserIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
    : [];

  if (!festivalName || festivalName.length > 80) {
    return NextResponse.json({ success: false, error: "Enter a festival name." }, { status: 400 });
  }
  if (!message || message.length > 240) {
    return NextResponse.json(
      { success: false, error: "Enter a banner message up to 240 characters." },
      { status: 400 }
    );
  }
  if (!audience) {
    return NextResponse.json({ success: false, error: "Choose who should see this banner." }, { status: 400 });
  }
  const bgColor = typeof body?.bgColor === "string" ? body.bgColor.trim() : "";
  const textColor = typeof body?.textColor === "string" ? body.textColor.trim() : "";
  if (!/^#[0-9A-Fa-f]{6}$/.test(bgColor) || !/^#[0-9A-Fa-f]{6}$/.test(textColor)) {
    return NextResponse.json(
      { success: false, error: "Choose a background color and a text color." },
      { status: 400 }
    );
  }
  const showCrackers = body?.showCrackers === true;
  const startsAt = typeof body?.startsAt === "string" && body.startsAt.trim() ? body.startsAt.trim() : null;
  const endsAt = typeof body?.endsAt === "string" && body.endsAt.trim() ? body.endsAt.trim() : null;
  if (startsAt && Number.isNaN(Date.parse(startsAt))) {
    return NextResponse.json({ success: false, error: "Choose a valid start time." }, { status: 400 });
  }
  if (endsAt && Number.isNaN(Date.parse(endsAt))) {
    return NextResponse.json({ success: false, error: "Choose a valid end time." }, { status: 400 });
  }
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    return NextResponse.json({ success: false, error: "End time must be after start time." }, { status: 400 });
  }

  try {
    const auth = await getAuthenticatedApiUser(request);
    const createdBy = auth.ok ? auth.user.email ?? auth.user.id : null;
    const banner = await createCelebrationBanner({
      festivalName,
      message,
      audience,
      systemUserIds,
      createdBy,
      bgColor: bgColor.toUpperCase(),
      textColor: textColor.toUpperCase(),
      showCrackers,
      startsAt,
      endsAt,
    });
    return NextResponse.json({ success: true, banner });
  } catch (error) {
    const messageText = error instanceof Error ? error.message : "Could not save celebration.";
    const status = /Pick |not found/i.test(messageText) ? 400 : 500;
    if (status === 500) console.error("[POST /api/super-admin/celebrations]", error);
    // Only validation messages reach the browser; a server error never shows its raw text.
    return NextResponse.json(
      { success: false, error: status === 500 ? "Could not save celebration." : messageText },
      { status }
    );
  }
}
