/**
 * GET /api/area-manager/riders/vehicle-catalog
 * Active onboarding vehicle categories, types, and document labels used by the rider app.
 */

import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { requireAreaManagerApiAuth, requireRiderManager } from "@/lib/area-manager/auth";
import { listRiderOnboardingVehicleCategories } from "@/lib/db/operations/rider-onboarding-vehicle-categories";
import { listRiderOnboardingVehicleTypes } from "@/lib/db/operations/rider-onboarding-vehicle-types";
import { getSql } from "@/lib/db/client";
import { apiErrorResponse } from "@/lib/api-errors";

export const runtime = "nodejs";

function expandNames(label: string, mapsTo: string | null) {
  const raw = label.trim();
  if (raw.includes(" / ")) return raw.split(" / ").map((part) => part.trim()).filter(Boolean);
  if (raw.includes(",")) {
    const parts = raw.split(",").map((part) => part.trim().replace(/\.\.+$/, "").trim()).filter(Boolean);
    if (parts.length > 1) return parts;
  }
  if (raw) return [raw];
  const mapped = mapsTo?.trim();
  if (!mapped) return [];
  return [mapped.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase())];
}

function previewTitle(names: string[]) {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]}, ${names[1]}`;
  return `${names[0]}, ${names[1]}..`;
}

export async function GET() {
  try {
    const supabase = await createServerSupabaseClient();
    const authResult = await requireAreaManagerApiAuth(async () => {
      const { data } = await supabase.auth.getUser();
      return data?.user ?? null;
    });
    if (authResult.error) return authResult.error;
    const denied = requireRiderManager(authResult.resolved);
    if (denied) return denied;

    const [categories, types] = await Promise.all([
      listRiderOnboardingVehicleCategories({ activeOnly: true }),
      listRiderOnboardingVehicleTypes({ activeOnly: true }),
    ]);
    const sql = getSql();
    const documents = await sql<
      Array<{
        code: string;
        label: string;
        captureGroup: string;
        requiresTextField: boolean;
        textFieldLabel: string | null;
        textFieldPlaceholder: string | null;
        minTextLength: number;
        sortOrder: number;
      }>
    >`
      SELECT
        code,
        label,
        capture_group AS "captureGroup",
        requires_text_field AS "requiresTextField",
        text_field_label AS "textFieldLabel",
        text_field_placeholder AS "textFieldPlaceholder",
        min_text_length AS "minTextLength",
        sort_order AS "sortOrder"
      FROM rider_onboarding_document_types
      WHERE is_active = true
      ORDER BY sort_order ASC, id ASC
    `;

    const activeTypes = types.filter((type) => type.isActive && type.categoryCode);
    const codesWithVehicles = new Set(activeTypes.map((type) => type.categoryCode).filter(Boolean));
    const visibleCategories = categories
      .filter((category) => category.isActive && codesWithVehicles.has(category.code))
      .map((category) => {
        const names = activeTypes
          .filter((type) => type.categoryCode === category.code)
          .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
          .flatMap((type) => expandNames(type.label, type.mapsToVehicleType));
        return {
          code: category.code,
          label: category.label,
          hint: previewTitle(names) || category.hint || "",
          icon: category.icon,
          wheelCount: category.wheelCount,
          sortOrder: category.sortOrder,
        };
      });

    return NextResponse.json({
      success: true,
      data: {
        categories: visibleCategories,
        types: activeTypes.map((type) => ({
          code: type.code,
          categoryCode: type.categoryCode,
          label: type.label,
          hint: type.hint,
          icon: type.icon,
          sortOrder: type.sortOrder,
          onboardingFlow: type.onboardingFlow,
          documentRequirements: type.documentRequirements,
          mapsToVehicleType: type.mapsToVehicleType,
          modelNames: expandNames(type.label, type.mapsToVehicleType),
        })),
        documents,
      },
    });
  } catch (error) {
    console.error("[GET /api/area-manager/riders/vehicle-catalog]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}
