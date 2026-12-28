import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdminApi } from "@/lib/super-admin-api";
import {
  deleteCelebrationBanner,
  setCelebrationBannerActive,
  updateCelebrationBanner,
  updateCelebrationBannerDetails,
  type CelebrationAudience,
} from "@/lib/db/operations/celebration-banners";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const gate = await requireSuperAdminApi(request);
  if (!gate.ok) return gate.response;
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ success: false, error: "Invalid celebration." }, { status: 400 });
  }
  const body = (await request.json().catch(() => null)) as {
    isActive?: unknown;
    festivalName?: unknown;
    message?: unknown;
    audience?: unknown;
    systemUserIds?: unknown;
    bgColor?: unknown;
    textColor?: unknown;
    showCrackers?: unknown;
    startsAt?: unknown;
    endsAt?: unknown;
  } | null;
  const hasActive = typeof body?.isActive === "boolean";
  const hasMessage = typeof body?.message === "string";
  const hasSchedule = body != null && ("startsAt" in body || "endsAt" in body);
  const hasFullEdit = typeof body?.festivalName === "string";
  if (!hasActive && !hasMessage && !hasSchedule && !hasFullEdit) {
    return NextResponse.json(
      { success: false, error: "Choose show, hide, or an updated celebration." },
      { status: 400 }
    );
  }
  if (hasFullEdit) {
    const festivalName = typeof body?.festivalName === "string" ? body.festivalName.trim() : "";
    const message = typeof body?.message === "string" ? body.message.trim() : "";
    const audience =
      body?.audience === "all" || body?.audience === "selected" || body?.audience === "individual"
        ? (body.audience as CelebrationAudience)
        : null;
    const systemUserIds = Array.isArray(body?.systemUserIds)
      ? body.systemUserIds.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0)
      : [];
    const bgColor = typeof body?.bgColor === "string" ? body.bgColor.trim() : "";
    const textColor = typeof body?.textColor === "string" ? body.textColor.trim() : "";
    const startsAt = typeof body?.startsAt === "string" && body.startsAt.trim() ? body.startsAt.trim() : null;
    const endsAt = typeof body?.endsAt === "string" && body.endsAt.trim() ? body.endsAt.trim() : null;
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
    if (!/^#[0-9A-Fa-f]{6}$/.test(bgColor) || !/^#[0-9A-Fa-f]{6}$/.test(textColor)) {
      return NextResponse.json(
        { success: false, error: "Choose a background color and a text color." },
        { status: 400 }
      );
    }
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
      await updateCelebrationBannerDetails(id, {
        festivalName,
        message,
        audience,
        systemUserIds,
        bgColor,
        textColor,
        showCrackers: body?.showCrackers === true,
        startsAt,
        endsAt,
      });
      if (hasActive && typeof body?.isActive === "boolean") {
        await setCelebrationBannerActive(id, body.isActive);
      }
      return NextResponse.json({ success: true });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Could not update celebration.";
      const status =
        errorMessage === "Celebration not found."
          ? 404
          : /festival name|banner message|background color|who should|Pick |start time|end time|not found/i.test(
                errorMessage
              )
            ? 400
            : 500;
      if (status === 500) console.error("[PATCH /api/super-admin/celebrations]", error);
      return NextResponse.json(
        { success: false, error: status === 500 ? "Could not update celebration." : errorMessage },
        { status }
      );
    }
  }
  if ((hasMessage || hasSchedule) && !hasMessage) {
    return NextResponse.json(
      { success: false, error: "Enter the banner message." },
      { status: 400 }
    );
  }
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (hasMessage && (!message || message.length > 240)) {
    return NextResponse.json(
      { success: false, error: "Enter a banner message up to 240 characters." },
      { status: 400 }
    );
  }
  const startsAt =
    body?.startsAt == null || body.startsAt === ""
      ? null
      : typeof body.startsAt === "string"
        ? body.startsAt.trim()
        : null;
  const endsAt =
    body?.endsAt == null || body.endsAt === ""
      ? null
      : typeof body.endsAt === "string"
        ? body.endsAt.trim()
        : null;
  if (hasSchedule && body?.startsAt != null && body.startsAt !== "" && typeof body.startsAt !== "string") {
    return NextResponse.json({ success: false, error: "Choose a valid start time." }, { status: 400 });
  }
  if (hasSchedule && body?.endsAt != null && body.endsAt !== "" && typeof body.endsAt !== "string") {
    return NextResponse.json({ success: false, error: "Choose a valid end time." }, { status: 400 });
  }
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
    if (hasMessage) {
      await updateCelebrationBanner(id, {
        message,
        startsAt,
        endsAt,
        updateSchedule: hasSchedule,
      });
    }
    if (hasActive && typeof body?.isActive === "boolean") {
      await setCelebrationBannerActive(id, body.isActive);
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Could not update celebration.";
    const status =
      errorMessage === "Celebration not found."
        ? 404
        : /banner message|start time|end time/i.test(errorMessage)
          ? 400
          : 500;
    if (status === 500) console.error("[PATCH /api/super-admin/celebrations]", error);
    return NextResponse.json(
      { success: false, error: status === 500 ? "Could not update celebration." : errorMessage },
      { status }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const gate = await requireSuperAdminApi(request);
  if (!gate.ok) return gate.response;
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ success: false, error: "Invalid celebration." }, { status: 400 });
  }
  try {
    await deleteCelebrationBanner(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not remove celebration.";
    const status = message === "Celebration not found." ? 404 : 500;
    if (status === 500) console.error("[DELETE /api/super-admin/celebrations]", error);
    return NextResponse.json(
      { success: false, error: status === 500 ? "Could not remove celebration." : message },
      { status }
    );
  }
}
