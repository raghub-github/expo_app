/**
 * Area manager scoped queries: riders list, metrics, availability, activity logs.
 */

import { getDb, getSql } from "@/lib/db/client";
import { createHash } from "node:crypto";
import { riders, activityLogs, stores, areaManagers, systemUsers, dutyLogs, riderDocuments, riderWorkingLocationHistory, riderPaymentMethods } from "@/lib/db/schema";
import {
  eq,
  and,
  lt,
  isNull,
  isNotNull,
  or,
  ilike,
  desc,
  asc,
  sql,
  type SQL,
  type InferInsertModel,
} from "drizzle-orm";
import { queryRiderGeoDirectory } from "@gatimitra/rider-availability";
import { resolveSelectedWorkLocation } from "@/lib/area-manager/work-location";
import { getRiderSelfieViewUrl, resolveRiderSelfieFromStored } from "@/lib/rider-selfie-url";
import { encryptRiderAccountNumber, maskRiderAccountNumber } from "@/lib/rider-bank-account-crypto";

export type RiderScopedUpdate = Partial<
  Pick<InferInsertModel<typeof riders>, "status" | "availabilityStatus" | "localityCode" | "updatedBy">
>;

export interface AreaManagerListRow {
  id: number;
  userId: number;
  managerType: string;
  areaCode: string | null;
  localityCode: string | null;
  city: string | null;
  status: string;
  fullName: string | null;
  /** Formatted system_users.system_user_id (e.g. GMSU…) */
  systemUserId: string | null;
  email: string | null;
  mobile: string | null;
  /** system_users.primary_role — used to surface Super Admins in assign lists */
  primaryRole: string | null;
}

/**
 * Ensure every active Super Admin has an area_managers row so they can be
 * assigned to stores (parent_area_managers.area_manager_id FK).
 */
export async function ensureSuperAdminsAsMerchantAreaManagers(): Promise<void> {
  const sqlClient = getSql();
  await sqlClient`
    INSERT INTO area_managers (user_id, manager_type, status)
    SELECT su.id, 'MERCHANT'::area_manager_type, 'ACTIVE'::area_manager_status
    FROM system_users su
    WHERE su.primary_role = 'SUPER_ADMIN'
      AND su.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM area_managers am WHERE am.user_id = su.id
      )
  `;
}

/**
 * Get overall count of area managers per type (MERCHANT, RIDER). For super admin only.
 */
export async function countAreaManagersByType(): Promise<{ merchant: number; rider: number }> {
  const db = getDb();
  const rows = await db
    .select({
      managerType: areaManagers.managerType,
      count: sql<number>`count(*)::int`,
    })
    .from(areaManagers)
    .groupBy(areaManagers.managerType);

  let merchant = 0;
  let rider = 0;
  for (const r of rows) {
    if (r.managerType === "MERCHANT") merchant = Number(r.count ?? 0);
    if (r.managerType === "RIDER") rider = Number(r.count ?? 0);
  }
  return { merchant, rider };
}

/**
 * List all area managers by manager_type (MERCHANT | RIDER). For super admin only.
 */
export async function listAreaManagersByType(params: {
  managerType: "MERCHANT" | "RIDER";
  limit?: number;
  cursor?: string;
  /** Also include super admins. They stay in their own group in the UI. */
  includeSuperAdmins?: boolean;
}): Promise<{ items: AreaManagerListRow[]; nextCursor: string | null }> {
  const db = getDb();
  const limit = Math.min(params.limit ?? 50, 100);
  const limitVal = limit + 1;

  if (params.includeSuperAdmins) {
    await ensureSuperAdminsAsMerchantAreaManagers();
  }

  const cursorId = params.cursor ? parseInt(params.cursor, 10) : undefined;
  const typeOrSuperAdmin = params.includeSuperAdmins
    ? or(eq(areaManagers.managerType, params.managerType), eq(systemUsers.primaryRole, "SUPER_ADMIN"))
    : eq(areaManagers.managerType, params.managerType);
  const whereConditions =
    cursorId != null && !isNaN(cursorId)
      ? and(typeOrSuperAdmin, lt(areaManagers.id, cursorId))
      : typeOrSuperAdmin;

  const rows = await db
    .select({
      id: areaManagers.id,
      userId: areaManagers.userId,
      managerType: areaManagers.managerType,
      areaCode: areaManagers.areaCode,
      localityCode: areaManagers.localityCode,
      city: areaManagers.city,
      status: areaManagers.status,
      fullName: systemUsers.fullName,
      systemUserId: systemUsers.systemUserId,
      email: systemUsers.email,
      mobile: systemUsers.mobile,
      primaryRole: systemUsers.primaryRole,
    })
    .from(areaManagers)
    .innerJoin(systemUsers, eq(areaManagers.userId, systemUsers.id))
    .where(whereConditions)
    .orderBy(desc(areaManagers.id))
    .limit(limitVal);

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const nextCursor = hasMore && last ? String(last.id) : null;
  return {
    items: items.map((r) => ({
      id: r.id,
      userId: r.userId,
      managerType: r.managerType,
      areaCode: r.areaCode,
      localityCode: r.localityCode,
      city: r.city,
      status: r.status,
      fullName: r.fullName ?? null,
      systemUserId: r.systemUserId ?? null,
      email: r.email ?? null,
      mobile: r.mobile ?? null,
      primaryRole: r.primaryRole ?? null,
    })),
    nextCursor,
  };
}

const RIDER_STATUS_ACTIVE = "ACTIVE";
const RIDER_STATUS_INACTIVE = "INACTIVE";
const RIDER_STATUS_BLOCKED = "BLOCKED";

export interface ListRidersParams {
  areaManagerId: number | null;
  status?: "ACTIVE" | "INACTIVE" | "BLOCKED";
  localityCode?: string | null;
  search?: string;
  pendingOnboarding?: boolean;
  limit: number;
  cursor?: string;
}

export interface RiderAssignmentRow {
  id: number;
  name: string | null;
  mobile: string;
  city: string | null;
  status: string;
  areaManagerId: number | null;
  areaManagerName: string | null;
  areaManagerCode: string | null;
  areaManagerRole: string | null;
  areaManagerMobile: string | null;
  areaManagerEmail: string | null;
  areaManagerType: string | null;
  areaManagerCity: string | null;
}

/**
 * Riders plus the area manager currently stored on riders.area_manager_id.
 * Super-admin assignment screen. areaManagerId null = no scope (all riders).
 */
export async function listRidersForAreaManagerAssignment(params: {
  search?: string;
  assignment?: "all" | "assigned" | "unassigned";
  limit?: number;
}): Promise<{ items: RiderAssignmentRow[]; assignedCount: number; totalCount: number }> {
  const db = getDb();
  const limit = Math.min(params.limit ?? 40, 100);
  const conditions: SQL[] = [isNull(riders.deletedAt)];
  if (params.assignment === "assigned") {
    conditions.push(isNotNull(riders.areaManagerId));
  } else if (params.assignment === "unassigned") {
    conditions.push(isNull(riders.areaManagerId));
  }
  if (params.search?.trim()) {
    const term = `%${params.search.trim()}%`;
    conditions.push(
      or(
        ilike(riders.name, term),
        ilike(riders.mobile, term),
        ilike(riders.city, term),
        sql`${riders.id}::text LIKE ${term}`
      )!
    );
  }

  const [counts] = await db
    .select({
      totalCount: sql<number>`count(*)::int`,
      assignedCount: sql<number>`count(*) FILTER (WHERE ${riders.areaManagerId} IS NOT NULL)::int`,
    })
    .from(riders)
    .where(isNull(riders.deletedAt));

  const rows = await db
    .select({
      id: riders.id,
      name: riders.name,
      mobile: riders.mobile,
      city: riders.city,
      status: riders.status,
      areaManagerId: riders.areaManagerId,
      areaManagerName: systemUsers.fullName,
      areaManagerCode: systemUsers.systemUserId,
      areaManagerRole: systemUsers.primaryRole,
      areaManagerMobile: systemUsers.mobile,
      areaManagerEmail: systemUsers.email,
      areaManagerType: areaManagers.managerType,
      areaManagerCity: areaManagers.city,
    })
    .from(riders)
    .leftJoin(areaManagers, eq(riders.areaManagerId, areaManagers.id))
    .leftJoin(systemUsers, eq(areaManagers.userId, systemUsers.id))
    .where(and(...conditions))
    .orderBy(desc(riders.id))
    .limit(limit);

  return {
    items: rows.map((r) => ({
      id: r.id,
      name: r.name ?? null,
      mobile: r.mobile,
      city: r.city ?? null,
      status: r.status,
      areaManagerId: r.areaManagerId ?? null,
      areaManagerName: r.areaManagerName ?? null,
      areaManagerCode: r.areaManagerCode ?? null,
      areaManagerRole: r.areaManagerRole ?? null,
      areaManagerMobile: r.areaManagerMobile ?? null,
      areaManagerEmail: r.areaManagerEmail ?? null,
      areaManagerType: r.areaManagerType ?? null,
      areaManagerCity: r.areaManagerCity ?? null,
    })),
    assignedCount: Number(counts?.assignedCount ?? 0),
    totalCount: Number(counts?.totalCount ?? 0),
  };
}

/** Active area managers a super admin can assign as a rider's team leader. Includes super admins. */
export async function listAssignableAreaManagers(): Promise<AreaManagerListRow[]> {
  await ensureSuperAdminsAsMerchantAreaManagers();
  const db = getDb();
  const rows = await db
    .select({
      id: areaManagers.id,
      userId: areaManagers.userId,
      managerType: areaManagers.managerType,
      areaCode: areaManagers.areaCode,
      localityCode: areaManagers.localityCode,
      city: areaManagers.city,
      status: areaManagers.status,
      fullName: systemUsers.fullName,
      systemUserId: systemUsers.systemUserId,
      email: systemUsers.email,
      mobile: systemUsers.mobile,
      primaryRole: systemUsers.primaryRole,
    })
    .from(areaManagers)
    .innerJoin(systemUsers, eq(areaManagers.userId, systemUsers.id))
    .where(
      and(
        eq(areaManagers.status, "ACTIVE"),
        eq(systemUsers.status, "ACTIVE"),
        isNull(systemUsers.deletedAt),
        or(eq(areaManagers.managerType, "RIDER"), eq(systemUsers.primaryRole, "SUPER_ADMIN"))
      )
    )
    .orderBy(
      sql`CASE WHEN ${systemUsers.primaryRole} = 'SUPER_ADMIN' THEN 0 WHEN ${areaManagers.managerType} = 'RIDER' THEN 1 ELSE 2 END`,
      asc(systemUsers.fullName)
    )
    .limit(200);

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    managerType: r.managerType,
    areaCode: r.areaCode,
    localityCode: r.localityCode,
    city: r.city,
    status: r.status,
    fullName: r.fullName ?? null,
    systemUserId: r.systemUserId ?? null,
    email: r.email ?? null,
    mobile: r.mobile ?? null,
    primaryRole: r.primaryRole ?? null,
  }));
}

/** Point a rider at an area manager (or clear the assignment). Super admin only. */
export async function setRiderAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  updatedBy: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  if (params.areaManagerId != null) {
    const [am] = await db
      .select({ id: areaManagers.id })
      .from(areaManagers)
      .innerJoin(systemUsers, eq(areaManagers.userId, systemUsers.id))
      .where(
        and(
          eq(areaManagers.id, params.areaManagerId),
          eq(areaManagers.status, "ACTIVE"),
          eq(systemUsers.status, "ACTIVE"),
          isNull(systemUsers.deletedAt)
        )
      )
      .limit(1);
    if (!am) return { ok: false, error: "Area manager not found or inactive" };
  }

  const [row] = await db
    .update(riders)
    .set({
      areaManagerId: params.areaManagerId,
      updatedBy: params.updatedBy,
      updatedAt: new Date(),
    })
    .where(and(eq(riders.id, params.riderId), isNull(riders.deletedAt)))
    .returning({ id: riders.id });

  if (!row) return { ok: false, error: "Rider not found" };
  return { ok: true };
}

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/** Last 10 digits of an Indian mobile, or null when it is not a valid mobile. */
export function normalizeIndianMobile(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  const ten = digits.length > 10 ? digits.slice(-10) : digits;
  return INDIAN_MOBILE.test(ten) ? ten : null;
}

/**
 * Create one rider and attach them to an area manager.
 * One insert. Mobile is stored as +91XXXXXXXXXX, matching existing rider rows.
 */
export async function findRiderIdByMobile(mobile: string): Promise<number | null> {
  const mobile10 = normalizeIndianMobile(mobile);
  if (!mobile10) return null;
  const db = getDb();
  const [row] = await db
    .select({ id: riders.id })
    .from(riders)
    .where(
      and(
        isNull(riders.deletedAt),
        sql`right(regexp_replace(${riders.mobile}, '[^0-9]', '', 'g'), 10) = ${mobile10}`
      )
    )
    .limit(1);
  return row?.id ?? null;
}

/** Same first write as rider-app OTP: one riders row, pending onboarding. */
export async function registerRiderForAreaManager(params: {
  mobile: string;
  areaManagerId: number | null;
  createdBy: number;
}): Promise<{ ok: true; riderId: number } | { ok: false; error: string }> {
  const mobile10 = normalizeIndianMobile(params.mobile);
  if (!mobile10) return { ok: false, error: "Enter a valid 10-digit mobile number" };
  const storedMobile = `+91${mobile10}`;
  const db = getDb();

  let areaManagerId: number | null = null;
  if (params.areaManagerId !== null) {
    const [am] = await db
      .select({ id: areaManagers.id })
      .from(areaManagers)
      .innerJoin(systemUsers, eq(areaManagers.userId, systemUsers.id))
      .where(
        and(
          eq(areaManagers.id, params.areaManagerId),
          eq(areaManagers.status, "ACTIVE"),
          eq(systemUsers.status, "ACTIVE"),
          isNull(systemUsers.deletedAt)
        )
      )
      .limit(1);
    if (!am) return { ok: false, error: "Area manager not found or inactive" };
    areaManagerId = Number(am.id);
  }

  const existing = await db
    .select({ id: riders.id })
    .from(riders)
    .where(
      and(
        isNull(riders.deletedAt),
        sql`right(regexp_replace(${riders.mobile}, '[^0-9]', '', 'g'), 10) = ${mobile10}`
      )
    )
    .limit(1);
  if (existing.length > 0) {
    return { ok: false, error: "A rider with this mobile number already exists" };
  }

  try {
    const [created] = await db
      .insert(riders)
      .values({
        mobile: storedMobile,
        countryCode: "+91",
        defaultLanguage: "en",
        onboardingStage: "MOBILE_VERIFIED",
        kycStatus: "PENDING",
        status: "INACTIVE",
        areaManagerId,
        createdBy: params.createdBy,
        updatedBy: params.createdBy,
      })
      .returning({ id: riders.id });
    if (!created) return { ok: false, error: "Could not create rider" };
    return { ok: true, riderId: created.id };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "23505") {
      return { ok: false, error: "A rider with this mobile number already exists" };
    }
    throw error;
  }
}

async function riderOwnedByManager(riderId: number, areaManagerId: number | null) {
  const rider = await getRiderByIdScoped(riderId, areaManagerId);
  return rider;
}

export async function saveRiderWorkLocationForAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
  stateId: string;
  districtId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const rider = await riderOwnedByManager(params.riderId, params.areaManagerId);
  if (!rider) return { ok: false, error: "Rider not found" };
  const location = await resolveSelectedWorkLocation(params.stateId, params.districtId);
  if (!location) return { ok: false, error: "Select a state and district" };
  if (!location.state.hiringAllowed || !location.district.hiringAllowed) {
    return { ok: false, error: "Service not available at this location" };
  }
  const city = (rider.city?.trim() || location.district.name).slice(0, 80);
  const address = [location.district.name, location.district.regionName, location.state.name]
    .filter(Boolean)
    .join(", ");
  const db = getDb();
  await db
    .update(riders)
    .set({
      city,
      state: location.state.name,
      district: location.district.name,
      region: location.district.regionName,
      address,
      stateId: location.state.id,
      regionId: location.district.regionId,
      districtId: location.district.id,
      locationSource: "manual_select",
      registeredCity: rider.registeredCity || city,
      registeredState: rider.registeredState || location.state.name,
      registeredRegion: rider.registeredRegion || location.district.regionName,
      registeredDistrict: rider.registeredDistrict || location.district.name,
      registeredAddress: rider.registeredAddress || address,
      registeredStateId: rider.registeredStateId || location.state.id,
      registeredRegionId: rider.registeredRegionId || location.district.regionId,
      registeredDistrictId: rider.registeredDistrictId || location.district.id,
      updatedAt: new Date(),
      updatedBy: params.createdBy,
    })
    .where(eq(riders.id, params.riderId));

  const [history] = await db
    .select({ id: riderWorkingLocationHistory.id })
    .from(riderWorkingLocationHistory)
    .where(
      and(
        eq(riderWorkingLocationHistory.riderId, params.riderId),
        eq(riderWorkingLocationHistory.isCurrent, true),
        eq(riderWorkingLocationHistory.districtId, location.district.id)
      )
    )
    .limit(1);
  if (!history) {
    await db
      .update(riderWorkingLocationHistory)
      .set({ isCurrent: false })
      .where(eq(riderWorkingLocationHistory.riderId, params.riderId));
    await db.insert(riderWorkingLocationHistory).values({
      riderId: params.riderId,
      state: location.state.name,
      region: location.district.regionName,
      district: location.district.name,
      city,
      address,
      stateId: location.state.id,
      regionId: location.district.regionId,
      districtId: location.district.id,
      source: "manual_select",
      isCurrent: true,
    });
  }

  const [doc] = await db
    .select({ id: riderDocuments.id })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, params.riderId), eq(riderDocuments.docType, "onboarding_work_location")))
    .limit(1);
  const metadata = {
    locationSource: "manual_select",
    state: location.state.name,
    region: location.district.regionName,
    district: location.district.name,
    stateId: location.state.id,
    regionId: location.district.regionId,
    districtId: location.district.id,
    confirmedAt: new Date().toISOString(),
  };
  if (doc) {
    await db.update(riderDocuments).set({ metadata, updatedBy: params.createdBy, updatedAt: new Date() }).where(eq(riderDocuments.id, doc.id));
  } else {
    await db.insert(riderDocuments).values({
      riderId: params.riderId,
      docType: "onboarding_work_location",
      fileUrl: "n/a",
      metadata,
      createdBy: params.createdBy,
      updatedBy: params.createdBy,
    });
  }
  return { ok: true };
}

export async function saveRiderAadhaarForAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
  aadhaarNumber: string;
  fullName?: string | null;
  dob?: string | null;
  verified?: boolean;
  details?: Array<{ label: string; value: string }> | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const rider = await riderOwnedByManager(params.riderId, params.areaManagerId);
  if (!rider) return { ok: false, error: "Rider not found" };
  const digits = params.aadhaarNumber.replace(/\D/g, "");
  if (!/^\d{12}$/.test(digits)) {
    return { ok: false, error: "Enter a valid 12-digit Aadhaar number" };
  }
  const sqlClient = getSql();
  const taken = await sqlClient`
    SELECT id FROM riders
    WHERE deleted_at IS NULL
      AND id <> ${params.riderId}
      AND regexp_replace(coalesce(aadhaar_number, ''), '\D', '', 'g') = ${digits}
    LIMIT 1
  `;
  if (taken.length > 0) {
    return { ok: false, error: "Aadhar Already Registered , Please try with Diff one ." };
  }
  const takenDoc = await sqlClient`
    SELECT rd.id
    FROM rider_documents rd
    INNER JOIN riders r ON r.id = rd.rider_id
    WHERE r.deleted_at IS NULL
      AND rd.rider_id <> ${params.riderId}
      AND rd.doc_type = 'aadhaar'
      AND regexp_replace(coalesce(rd.doc_number, rd.metadata->>'aadhaarNumber', ''), '\D', '', 'g') = ${digits}
    LIMIT 1
  `;
  if (takenDoc.length > 0) {
    return { ok: false, error: "Aadhar Already Registered , Please try with Diff one ." };
  }
  const masked = `XXXX-XXXX-${digits.slice(-4)}`;
  // Same as the rider app: full 12 digits on riders.aadhaar_number, masked number on the document.
  const dob = /^\d{4}-\d{2}-\d{2}$/.test(params.dob?.trim() ?? "") ? params.dob!.trim() : null;
  const fullName = params.fullName?.trim().replace(/\s+/g, " ") || null;
  const verified = params.verified === true;
  const db = getDb();
  await db
    .update(riders)
    .set({
      aadhaarNumber: digits,
      ...(fullName && !rider.name ? { name: fullName } : {}),
      ...(dob ? { dob } : {}),
      onboardingStage: "KYC",
      updatedAt: new Date(),
      updatedBy: params.createdBy,
    })
    .where(eq(riders.id, params.riderId));

  const [existing] = await db
    .select({ id: riderDocuments.id })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, params.riderId), eq(riderDocuments.docType, "aadhaar")))
    .limit(1);
  const metadata = {
    aadhaarMasked: masked,
    aadhaarNumber: digits,
    aadhaar_number_full: digits,
    fullName,
    dob,
    digilockerVerified: verified || undefined,
    verificationMethod: verified ? "cashfree_digilocker" : undefined,
    aadhaarDetails: params.details?.length ? params.details : undefined,
  };
  const verifiedFields = verified
    ? {
        verified: true,
        verificationStatus: "auto_verified" as const,
        verificationMethod: "APP_VERIFIED" as const,
        verifiedAt: new Date(),
        requiresManualReview: false,
        fileUrl: "digilocker_verified",
      }
    : { fileUrl: "pending" };
  if (existing) {
    await db
      .update(riderDocuments)
      .set({
        docNumber: masked,
        extractedName: fullName,
        extractedDob: dob,
        metadata,
        updatedBy: params.createdBy,
        updatedAt: new Date(),
        ...verifiedFields,
      })
      .where(eq(riderDocuments.id, existing.id));
  } else {
    await db.insert(riderDocuments).values({
      riderId: params.riderId,
      docType: "aadhaar",
      docNumber: masked,
      extractedName: fullName,
      extractedDob: dob,
      metadata,
      createdBy: params.createdBy,
      updatedBy: params.createdBy,
      ...verifiedFields,
    });
  }
  return { ok: true };
}

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Same live duplicate check the rider app runs while the number is typed. */
export async function isRiderDocumentTaken(params: {
  kind: "aadhaar" | "pan" | "dl" | "rc";
  value: string;
  excludeRiderId?: number | null;
}): Promise<boolean> {
  const sqlClient = getSql();
  const exclude = params.excludeRiderId && params.excludeRiderId > 0 ? params.excludeRiderId : null;
  if (params.kind === "dl" || params.kind === "rc") {
    const number = params.value.replace(/[^A-Z0-9]/gi, "").toUpperCase();
    if (number.length < 4) return false;
    const docType = params.kind === "dl" ? "dl" : "rc";
    const docsHit = await sqlClient`
      SELECT rd.id
      FROM rider_documents rd
      INNER JOIN riders r ON r.id = rd.rider_id
      WHERE r.deleted_at IS NULL
        AND rd.doc_type = ${docType}
        AND upper(regexp_replace(coalesce(rd.doc_number, ''), '[^A-Za-z0-9]', '', 'g')) = ${number}
        AND (${exclude}::int IS NULL OR rd.rider_id <> ${exclude})
      LIMIT 1
    `;
    return docsHit.length > 0;
  }
  if (params.kind === "aadhaar") {
    const digits = params.value.replace(/\D/g, "");
    if (!/^\d{12}$/.test(digits)) return false;
    const ridersHit = await sqlClient`
      SELECT id FROM riders
      WHERE deleted_at IS NULL
        AND regexp_replace(coalesce(aadhaar_number, ''), '\D', '', 'g') = ${digits}
        AND (${exclude}::int IS NULL OR id <> ${exclude})
      LIMIT 1
    `;
    if (ridersHit.length > 0) return true;
    const docsHit = await sqlClient`
      SELECT rd.id
      FROM rider_documents rd
      INNER JOIN riders r ON r.id = rd.rider_id
      WHERE r.deleted_at IS NULL
        AND rd.doc_type = 'aadhaar'
        AND (
          regexp_replace(coalesce(rd.doc_number, ''), '\D', '', 'g') = ${digits}
          OR regexp_replace(coalesce(rd.metadata->>'aadhaarNumber', ''), '\D', '', 'g') = ${digits}
        )
        AND (${exclude}::int IS NULL OR rd.rider_id <> ${exclude})
      LIMIT 1
    `;
    return docsHit.length > 0;
  }
  const pan = params.value.replace(/[^A-Z0-9]/gi, "").toUpperCase();
  if (!PAN_RE.test(pan)) return false;
  const ridersHit = await sqlClient`
    SELECT id FROM riders
    WHERE deleted_at IS NULL
      AND upper(regexp_replace(coalesce(pan_number, ''), '[^A-Za-z0-9]', '', 'g')) = ${pan}
      AND (${exclude}::int IS NULL OR id <> ${exclude})
    LIMIT 1
  `;
  if (ridersHit.length > 0) return true;
  const docsHit = await sqlClient`
    SELECT rd.id
    FROM rider_documents rd
    INNER JOIN riders r ON r.id = rd.rider_id
    WHERE r.deleted_at IS NULL
      AND rd.doc_type = 'pan'
      AND (
        upper(regexp_replace(coalesce(rd.doc_number, ''), '[^A-Za-z0-9]', '', 'g')) = ${pan}
        OR upper(regexp_replace(coalesce(rd.metadata->>'panNumber', ''), '[^A-Za-z0-9]', '', 'g')) = ${pan}
      )
      AND (${exclude}::int IS NULL OR rd.rider_id <> ${exclude})
    LIMIT 1
  `;
  return docsHit.length > 0;
}

function personNamesMatch(left: string, right: string) {
  const normalize = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ");
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return true;
  if (a === b) return true;
  const tokens = (value: string) => value.split(" ").filter((part) => part.length > 1);
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length === 0 || tb.length === 0 || ta.length !== tb.length) return false;
  const setB = new Set(tb);
  return ta.every((part) => setB.has(part));
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function storedDocVerifiedData(doc: { metadata?: unknown; extractedDataSummary?: unknown } | undefined): Record<string, unknown> | null {
  if (!doc) return null;
  const meta = asObject(doc.metadata);
  for (const key of ["cashfreeVerifiedData", "verifiedDetails", "verifiedData", "verified_data"]) {
    const raw = asObject(meta?.[key]);
    if (raw && Object.keys(raw).length > 0) return withUnmaskedRcOwner(raw, meta);
  }
  const summary = asObject(doc.extractedDataSummary);
  const fromSummary = asObject(summary?.verifiedData) ?? asObject(summary?.cashfreeVerifiedData);
  if (fromSummary && Object.keys(fromSummary).length > 0) return withUnmaskedRcOwner(fromSummary, meta);
  return null;
}

function withUnmaskedRcOwner(
  data: Record<string, unknown>,
  meta: Record<string, unknown> | null
): Record<string, unknown> {
  const verified = asObject(meta?.verifiedDetails);
  const next = { ...data };
  const owner = String(data.owner ?? data.owner_name ?? "").trim();
  const plainOwner = [verified?.owner, verified?.owner_name, meta?.rcOwnerName]
    .map((value) => String(value ?? "").trim())
    .find((value) => value && !value.includes("*"));
  if (plainOwner && (!owner || owner.includes("*"))) next.owner = plainOwner;
  const holder = String(data.name ?? data.holder_name ?? "").trim();
  const plainHolder = [verified?.name, verified?.holder_name, verified?.full_name, meta?.fullName]
    .map((value) => String(value ?? "").trim())
    .find((value) => value && !value.includes("*"));
  if (plainHolder && (!holder || holder.includes("*"))) next.name = plainHolder;
  return next;
}

const VEHICLE_DOC_ROWS: Record<"dl" | "rc", Array<[string, string[]]>> = {
  dl: [
    ["DL Number", ["dl_number"]],
    ["Date of Birth", ["dob", "date_of_birth"]],
    ["Full Name", ["name", "holder_name", "registered_name"]],
    ["Father's / Husband's Name", ["father_or_husband_name", "care_of"]],
    ["Permanent Address", ["permanent_address", "address", "present_address"]],
    ["Class of Vehicle", ["class_of_vehicle"]],
    ["Date of Issue", ["date_of_issue"]],
    ["DL Validity", ["dl_validity_summary", "dl_validity"]],
  ],
  rc: [
    ["Permanent Address", ["permanent_address", "address", "present_address"]],
    ["Registration number", ["reg_no", "registration_number", "vehicle_number"]],
    ["Owner", ["owner", "owner_name"]],
    ["RC status", ["rc_status"]],
    ["Vehicle class", ["vehicle_class", "class"]],
    ["Maker / model", ["maker_model", "model", "vehicle_manufacturer_name"]],
    ["Colour", ["vehicle_colour", "color"]],
    ["Fuel type", ["fuel_type", "type"]],
    ["Registered", ["reg_date", "registration_date"]],
    ["Insurance valid till", ["vehicle_insurance_upto", "insurance_upto"]],
    ["Fitness valid till", ["fitness_upto"]],
  ],
};

function vehicleDocCell(key: string, raw: unknown): string | null {
  if (raw == null) return null;
  if (key === "class_of_vehicle" || key === "cov_details") {
    if (typeof raw === "string" && raw.trim()) return raw.trim();
    if (Array.isArray(raw)) {
      const parts = raw
        .map((item) => {
          if (typeof item === "string") return item.trim();
          if (item && typeof item === "object") {
            const row = item as Record<string, unknown>;
            return String(row.cov ?? row.class_of_vehicle ?? "").trim();
          }
          return "";
        })
        .filter(Boolean);
      return parts.length ? parts.join(", ") : null;
    }
  }
  if (key === "dl_validity" || key === "dl_validity_summary") {
    if (typeof raw === "string" && raw.trim() && !raw.trim().startsWith("{")) return raw.trim();
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const validity = raw as Record<string, unknown>;
      const lines: string[] = [];
      for (const [label, block] of [
        ["Non-transport", validity.non_transport],
        ["Transport", validity.transport],
      ] as const) {
        if (!block || typeof block !== "object" || Array.isArray(block)) continue;
        const from = String((block as Record<string, unknown>).from ?? "").trim();
        const to = String((block as Record<string, unknown>).to ?? "").trim();
        if (from && to) lines.push(`${label}: ${from} → ${to}`);
        else if (to) lines.push(`${label}: valid till ${to}`);
      }
      return lines.length ? lines.join(" · ") : null;
    }
  }
  if (typeof raw === "object") return null;
  const value = String(raw).trim();
  return value || null;
}

export function vehicleDocDisplayRows(
  kind: "dl" | "rc",
  data: Record<string, unknown> | null | undefined
): Array<{ label: string; value: string }> {
  if (!data) return [];
  const rows: Array<{ label: string; value: string }> = [];
  for (const [label, keys] of VEHICLE_DOC_ROWS[kind]) {
    for (const key of keys) {
      const value = vehicleDocCell(key, data[key]) ?? (key === "class_of_vehicle" ? vehicleDocCell("cov_details", data.cov_details) : null);
      if (!value) continue;
      rows.push({ label, value });
      break;
    }
  }
  return rows;
}

export async function loadLatestVehicleVerifiedData(
  riderId: number,
  kind: "dl" | "rc"
): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const [doc] = await db
    .select({
      metadata: riderDocuments.metadata,
      extractedDataSummary: riderDocuments.extractedDataSummary,
    })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, riderId), eq(riderDocuments.docType, kind)))
    .limit(1);
  const stored = storedDocVerifiedData(doc);
  if (stored) return stored;
  if (kind !== "rc") return null;
  const sqlClient = getSql();
  const vehicles = await sqlClient`
    SELECT cashfree_rc_payload
    FROM rider_vehicles
    WHERE rider_id = ${riderId}
    ORDER BY id DESC
    LIMIT 1
  `;
  const payload = asObject(vehicles[0]?.cashfree_rc_payload);
  return payload && Object.keys(payload).length > 0 ? payload : null;
}

export async function saveRiderIdentityDocForAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
  docType: "dl" | "rc";
  docNumber: string;
  verified?: boolean;
  verifiedData?: Record<string, unknown> | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const rider = await riderOwnedByManager(params.riderId, params.areaManagerId);
  if (!rider) return { ok: false, error: "Rider not found" };
  const number = params.docNumber.replace(/[^A-Z0-9]/gi, "").toUpperCase();
  if (number.length < 4) return { ok: false, error: params.docType === "dl" ? "Enter a valid driving licence number" : "Enter a valid vehicle number" };
  const taken = await isRiderDocumentTaken({ kind: params.docType, value: number, excludeRiderId: params.riderId });
  if (taken) {
    return {
      ok: false,
      error: params.docType === "dl" ? "Driving licence already registered" : "Registration certificate already registered",
    };
  }
  const verified = params.verified === true;
  const db = getDb();
  const [existing] = await db
    .select({ id: riderDocuments.id, metadata: riderDocuments.metadata })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, params.riderId), eq(riderDocuments.docType, params.docType)))
    .limit(1);
  const verifiedFields = verified
    ? {
        verified: true,
        verificationStatus: "auto_verified" as const,
        verificationMethod: "APP_VERIFIED" as const,
        verifiedAt: new Date(),
        requiresManualReview: false,
        fileUrl: "electronic_verified",
      }
    : { fileUrl: "pending" };
  const verifiedData = params.verifiedData && Object.keys(params.verifiedData).length > 0 ? params.verifiedData : null;
  const metadata = verifiedData
    ? {
        ...((existing?.metadata && typeof existing.metadata === "object" ? existing.metadata : {}) as Record<string, unknown>),
        ...(params.docType === "dl" ? { dlNumber: number } : { rcNumber: number }),
        cashfreeVerifiedData: verifiedData,
        verifiedDetails: verifiedData,
        cashfreeProvider: "cashfree",
        ...(params.docType === "rc" ? { rcVerificationState: "AUTO_VERIFIED", vehicleVerificationOnly: true } : { identityDocument: true }),
      }
    : undefined;
  if (existing) {
    await db
      .update(riderDocuments)
      .set({
        docNumber: number,
        updatedBy: params.createdBy,
        updatedAt: new Date(),
        ...verifiedFields,
        ...(metadata ? { metadata } : {}),
      })
      .where(eq(riderDocuments.id, existing.id));
  } else {
    await db.insert(riderDocuments).values({
      riderId: params.riderId,
      docType: params.docType,
      docNumber: number,
      createdBy: params.createdBy,
      updatedBy: params.createdBy,
      ...verifiedFields,
      ...(metadata ? { metadata } : {}),
    });
  }
  return { ok: true };
}

export async function saveRiderPanForAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
  panNumber: string;
  holderName?: string | null;
  verified?: boolean;
  details?: Array<{ label: string; value: string }> | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const rider = await riderOwnedByManager(params.riderId, params.areaManagerId);
  if (!rider) return { ok: false, error: "Rider not found" };
  const pan = params.panNumber.trim().toUpperCase();
  if (!PAN_RE.test(pan)) return { ok: false, error: "Enter a valid PAN number" };
  const sqlClient = getSql();
  const taken = await sqlClient`
    SELECT id FROM riders
    WHERE deleted_at IS NULL
      AND id <> ${params.riderId}
      AND upper(regexp_replace(coalesce(pan_number, ''), '\\s', '', 'g')) = ${pan}
    LIMIT 1
  `;
  if (taken.length > 0) return { ok: false, error: "This PAN is already registered" };
  const holderName = params.holderName?.trim().replace(/\s+/g, " ") || null;
  if (holderName && rider.name && !personNamesMatch(holderName, rider.name)) {
    return { ok: false, error: "PAN name does not match the Aadhaar name. Upload the PAN photo." };
  }
  const verified = params.verified === true;
  const db = getDb();
  await db
    .update(riders)
    .set({ panNumber: pan, updatedAt: new Date(), updatedBy: params.createdBy })
    .where(eq(riders.id, params.riderId));
  const [existing] = await db
    .select({ id: riderDocuments.id })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, params.riderId), eq(riderDocuments.docType, "pan")))
    .limit(1);
  const metadata = {
    panNumber: pan,
    fullName: holderName,
    verificationMethod: verified ? "cashfree_pan" : undefined,
    panDetails: params.details?.length ? params.details : undefined,
  };
  const verifiedFields = verified
    ? {
        verified: true,
        verificationStatus: "auto_verified" as const,
        verificationMethod: "APP_VERIFIED" as const,
        verifiedAt: new Date(),
        requiresManualReview: false,
        fileUrl: "electronic_verified",
      }
    : { fileUrl: "pending" };
  if (existing) {
    await db
      .update(riderDocuments)
      .set({
        docNumber: pan,
        extractedName: holderName,
        metadata,
        updatedBy: params.createdBy,
        updatedAt: new Date(),
        ...verifiedFields,
      })
      .where(eq(riderDocuments.id, existing.id));
  } else {
    await db.insert(riderDocuments).values({
      riderId: params.riderId,
      docType: "pan",
      docNumber: pan,
      extractedName: holderName,
      metadata,
      createdBy: params.createdBy,
      updatedBy: params.createdBy,
      ...verifiedFields,
    });
  }
  return { ok: true };
}

export async function saveRiderProfileForAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
  name: string;
  city?: string | null;
  language?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const rider = await riderOwnedByManager(params.riderId, params.areaManagerId);
  if (!rider) return { ok: false, error: "Rider not found" };
  const name = params.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 80) {
    return { ok: false, error: "Name must be between 2 and 80 characters" };
  }
  const city = (params.city?.trim() || rider.city || "").slice(0, 80) || null;
  const language = ["en", "hi", "mr", "ta", "te", "kn", "gu", "bn", "ml", "pa"].includes(
    (params.language || "en").trim()
  )
    ? (params.language || "en").trim()
    : "en";
  const db = getDb();
  await db
    .update(riders)
    .set({
      name,
      city,
      defaultLanguage: language,
      updatedAt: new Date(),
      updatedBy: params.createdBy,
    })
    .where(eq(riders.id, params.riderId));
  return { ok: true };
}

export async function assignRegisteredRiderManager(params: {
  riderId: number;
  areaManagerId: number;
  createdBy: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  const [am] = await db
    .select({ id: areaManagers.id })
    .from(areaManagers)
    .innerJoin(systemUsers, eq(areaManagers.userId, systemUsers.id))
    .where(
      and(
        eq(areaManagers.id, params.areaManagerId),
        eq(areaManagers.status, "ACTIVE"),
        eq(systemUsers.status, "ACTIVE"),
        isNull(systemUsers.deletedAt)
      )
    )
    .limit(1);
  if (!am) return { ok: false, error: "Area manager not found or inactive" };
  const [updated] = await db
    .update(riders)
    .set({ areaManagerId: Number(am.id), updatedAt: new Date(), updatedBy: params.createdBy })
    .where(and(eq(riders.id, params.riderId), isNull(riders.deletedAt)))
    .returning({ id: riders.id });
  if (!updated) return { ok: false, error: "Rider not found" };
  return { ok: true };
}

export interface RiderListRow {
  id: number;
  mobile: string;
  name: string | null;
  status: string;
  city: string | null;
  localityCode: string | null;
  availabilityStatus: string;
  onboardingStage: string;
  kycStatus: string;
  selfieUrl: string | null;
  dutyOffReason: string | null;
  dutyOffNote: string | null;
  createdAt: Date;
}

/**
 * List riders scoped by area_manager_id (and optional locality_code)
 */
export async function listRidersByAreaManager(
  params: ListRidersParams
): Promise<{ items: RiderListRow[]; nextCursor: string | null }> {
  const db = getDb();
  const limit = Math.min(params.limit || 20, 100);
  const conditions: SQL[] = [isNull(riders.deletedAt)];

  if (params.areaManagerId !== null) {
    conditions.push(eq(riders.areaManagerId, params.areaManagerId));
  }
  if (params.pendingOnboarding) {
    conditions.push(sql`${riders.status} <> 'ACTIVE'`);
    conditions.push(sql`${riders.status} NOT IN ('BLOCKED', 'BANNED')`);
  } else if (params.status) {
    conditions.push(eq(riders.status, params.status));
  }
  if (params.localityCode?.trim()) {
    conditions.push(eq(riders.localityCode, params.localityCode.trim()));
  }
  if (params.search?.trim()) {
    const term = `%${params.search.trim()}%`;
    conditions.push(
      or(
        ilike(riders.name, term),
        ilike(riders.mobile, term),
        sql`${riders.id}::text LIKE ${term}`
      )!
    );
  }

  const baseWhere = and(...conditions);
  let whereClause: SQL | undefined = baseWhere;
  if (params.cursor) {
    const cursorId = parseInt(params.cursor, 10);
    if (!isNaN(cursorId)) {
      whereClause = and(baseWhere, sql`${riders.id} < ${cursorId}`);
    }
  }

  const items = await db
    .select({
      id: riders.id,
      mobile: riders.mobile,
      name: riders.name,
      status: riders.status,
      onboardingStage: riders.onboardingStage,
      kycStatus: riders.kycStatus,
      city: riders.city,
      district: riders.district,
      region: riders.region,
      state: riders.state,
      localityCode: riders.localityCode,
      createdAt: riders.createdAt,
    })
    .from(riders)
    .where(whereClause)
    .orderBy(desc(riders.id))
    .limit(limit + 1);

  const hasMore = items.length > limit;
  const result = hasMore ? items.slice(0, limit) : items;
  const last = result[result.length - 1];
  const nextCursor = hasMore && last ? String(last.id) : null;
  const dutyById = await loadTreasuryDutyAndSelfie(result.map((row) => row.id));

  return {
    items: result.map((row) => {
      const area = workingAreaLabel({
        localityCode: row.localityCode,
        city: row.city,
        district: row.district,
        region: row.region,
        state: row.state,
      });
      const duty = dutyById.get(row.id);
      return {
        id: row.id,
        mobile: row.mobile,
        name: row.name ?? null,
        status: row.status,
        onboardingStage: row.onboardingStage,
        kycStatus: row.kycStatus,
        city: row.city ?? null,
        localityCode: area === "—" ? null : area,
        availabilityStatus: duty?.availability ?? "OFFLINE",
        selfieUrl: duty?.selfieUrl ?? null,
        dutyOffReason: duty?.availability === "OFFLINE" ? duty.dutyOffReason : null,
        dutyOffNote: duty?.availability === "OFFLINE" ? duty.dutyOffNote : null,
        createdAt: row.createdAt,
      };
    }),
    nextCursor,
  };
}

async function loadTreasuryDutyAndSelfie(ids: number[]) {
  const out = new Map<
    number,
    {
      availability: "ONLINE" | "BUSY" | "OFFLINE";
      selfieUrl: string | null;
      dutyOffReason: string | null;
      dutyOffNote: string | null;
    }
  >();
  if (ids.length === 0) return out;
  const sql = getSql();
  const rows = await sql<
    {
      id: number;
      duty_status: string | null;
      active_orders: number;
      selfie_url: string | null;
      selfie_doc_key: string | null;
      selfie_doc_url: string | null;
      duty_reason: string | null;
      duty_note: string | null;
    }[]
  >`
    SELECT
      r.id,
      ld.duty_status,
      COALESCE(ao.active_orders, 0)::int AS active_orders,
      r.selfie_url,
      sd.r2_key AS selfie_doc_key,
      sd.file_url AS selfie_doc_url,
      ld.duty_reason,
      ld.duty_note
    FROM riders r
    LEFT JOIN LATERAL (
      SELECT
        dl.status::text AS duty_status,
        dl.metadata->>'reason' AS duty_reason,
        dl.metadata->>'note' AS duty_note
      FROM duty_logs dl
      WHERE dl.rider_id = r.id
      ORDER BY dl.timestamp DESC, dl.id DESC
      LIMIT 1
    ) ld ON TRUE
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS active_orders
      FROM orders_core o
      WHERE o.rider_id = r.id
        AND o.status::text NOT IN ('delivered', 'cancelled', 'failed')
        AND o.cancelled_at IS NULL
    ) ao ON TRUE
    LEFT JOIN LATERAL (
      SELECT d.r2_key, d.file_url
      FROM rider_documents d
      WHERE d.rider_id = r.id
        AND d.doc_type::text IN ('selfie', 'profile_photo')
      ORDER BY d.verified DESC, d.updated_at DESC NULLS LAST, d.id DESC
      LIMIT 1
    ) sd ON TRUE
    WHERE r.id IN ${sql(ids)}
  `;
  for (const row of rows) {
    const onDuty = String(row.duty_status ?? "").toUpperCase() === "ON";
    const availability = onDuty ? (Number(row.active_orders) > 0 ? "BUSY" : "ONLINE") : "OFFLINE";
    const selfieUrl =
      resolveRiderSelfieFromStored(row.selfie_url) ||
      resolveRiderSelfieFromStored(row.selfie_doc_key) ||
      resolveRiderSelfieFromStored(row.selfie_doc_url);
    const dutyOffReason = row.duty_reason?.trim() || null;
    const dutyOffNote = row.duty_note?.trim() || null;
    out.set(Number(row.id), { availability, selfieUrl, dutyOffReason, dutyOffNote });
  }
  return out;
}

function dedupeAreaLabel(value: string | null) {
  if (!value?.trim()) return null;
  const [localityCode, city, district, region, state] = value.split(",").map((part) => part.trim());
  const label = workingAreaLabel({ localityCode, city, district, region, state });
  return label === "—" ? null : label;
}

function workingAreaLabel(parts: {
  localityCode?: string | null;
  city?: string | null;
  district?: string | null;
  region?: string | null;
  state?: string | null;
}) {
  const bits = [parts.localityCode, parts.city, parts.district, parts.region, parts.state]
    .map((part) => (part ?? "").trim())
    .filter(Boolean);
  const unique: string[] = [];
  for (const bit of bits) {
    if (!unique.some((item) => item.toLowerCase() === bit.toLowerCase())) unique.push(bit);
  }
  return unique.length ? unique.join(", ") : "—";
}

/**
 * Rider counts by status for area manager
 */
export async function countRidersByStatus(
  areaManagerId: number | null
): Promise<{
  total: number;
  active: number;
  inactive: number;
  blocked: number;
}> {
  const db = getDb();
  const baseWhere = isNull(riders.deletedAt);
  const scopeWhere =
    areaManagerId !== null
      ? and(baseWhere, eq(riders.areaManagerId, areaManagerId))
      : baseWhere;

  const [total] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(riders)
    .where(scopeWhere);

  const [active] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(riders)
    .where(and(scopeWhere, eq(riders.status, RIDER_STATUS_ACTIVE)));

  const [inactive] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(riders)
    .where(and(scopeWhere, eq(riders.status, RIDER_STATUS_INACTIVE)));

  const [blocked] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(riders)
    .where(and(scopeWhere, eq(riders.status, RIDER_STATUS_BLOCKED)));

  return {
    total: total?.count ?? 0,
    active: active?.count ?? 0,
    inactive: inactive?.count ?? 0,
    blocked: blocked?.count ?? 0,
  };
}

/**
 * Availability counts: online, busy, offline (for riders in scope)
 */
export async function countRidersByAvailability(
  areaManagerId: number | null,
  localityCode?: string | null
): Promise<{ online: number; busy: number; offline: number }> {
  const db = getDb();
  const baseWhere = isNull(riders.deletedAt);
  let scopeWhere: SQL = baseWhere;
  if (areaManagerId !== null) {
    scopeWhere = and(scopeWhere, eq(riders.areaManagerId, areaManagerId))!;
  }
  if (localityCode?.trim()) {
    scopeWhere = and(scopeWhere, eq(riders.localityCode, localityCode.trim()))!;  }

  const dutyOn = sql`UPPER(COALESCE((
    SELECT dl.status::text FROM duty_logs dl
    WHERE dl.rider_id = ${riders.id}
    ORDER BY dl.timestamp DESC, dl.id DESC
    LIMIT 1
  ), '')) = 'ON'`;
  const hasActiveOrder = sql`EXISTS (
    SELECT 1 FROM orders_core o
    WHERE o.rider_id = ${riders.id}
      AND o.status::text NOT IN ('delivered', 'cancelled', 'failed')
      AND o.cancelled_at IS NULL
  )`;

  const [row] = await db
    .select({
      online: sql<number>`count(*) filter (where ${dutyOn})::int`,
      busy: sql<number>`count(*) filter (where ${dutyOn} and ${hasActiveOrder})::int`,
      offline: sql<number>`count(*) filter (where not (${dutyOn}))::int`,
    })
    .from(riders)
    .where(scopeWhere);

  return {
    online: Number(row?.online ?? 0),
    busy: Number(row?.busy ?? 0),
    offline: Number(row?.offline ?? 0),
  };
}

/**
 * Localities with rider counts and availability (for shortage/zero coverage)
 */
export async function getLocalitiesWithRiderCounts(
  areaManagerId: number | null,
  fallbackLocality?: string | null
): Promise<
  Array<{
    localityCode: string | null;
    totalRiders: number;
    activeRiders: number;
    online: number;
    busy: number;
    offline: number;
  }>
> {
  const db = getDb();
  const fallback = fallbackLocality?.trim() || "";
  const result = await db.execute(sql`
    WITH scoped AS (
      SELECT
        coalesce(
          nullif(concat_ws(', ',
            nullif(btrim(r.locality_code), ''),
            nullif(btrim(r.city), ''),
            nullif(btrim(r.district), ''),
            nullif(btrim(r.region), ''),
            nullif(btrim(r.state), '')
          ), ''),
          nullif(${fallback}, '')
        ) AS locality,
        r.status::text AS status,
        UPPER(COALESCE(ld.duty_status, '')) = 'ON' AS on_duty,
        COALESCE(ao.active_orders, 0) > 0 AS has_active
      FROM riders r
      LEFT JOIN LATERAL (
        SELECT dl.status::text AS duty_status
        FROM duty_logs dl
        WHERE dl.rider_id = r.id
        ORDER BY dl.timestamp DESC, dl.id DESC
        LIMIT 1
      ) ld ON TRUE
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS active_orders
        FROM orders_core o
        WHERE o.rider_id = r.id
          AND o.status::text NOT IN ('delivered', 'cancelled', 'failed')
          AND o.cancelled_at IS NULL
      ) ao ON TRUE
      WHERE r.deleted_at IS NULL
        AND (${areaManagerId}::int IS NULL OR r.area_manager_id = ${areaManagerId})
    )
    SELECT
      locality,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
      COUNT(*) FILTER (WHERE on_duty AND NOT has_active)::int AS online,
      COUNT(*) FILTER (WHERE on_duty AND has_active)::int AS busy,
      COUNT(*) FILTER (WHERE NOT on_duty)::int AS offline
    FROM scoped
    GROUP BY locality
  `);
  const rows = (Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows ?? []) as Array<{
    locality: string | null;
    total: number;
    active: number;
    online: number;
    busy: number;
    offline: number;
  }>;

  return rows.map((r) => ({
    localityCode: dedupeAreaLabel(r.locality),
    totalRiders: Number(r.total ?? 0),
    activeRiders: Number(r.active ?? 0),
    online: Number(r.online ?? 0),
    busy: Number(r.busy ?? 0),
    offline: Number(r.offline ?? 0),
  }));
}

/**
 * Activity logs for area manager (actor_id = system user or entity in their scope)
 */
export interface ListActivityLogsParams {
  areaManagerId: number | null;
  systemUserId: number;
  entityType?: string;
  limit: number;
  cursor?: string;
}

export async function listActivityLogs(
  params: ListActivityLogsParams
): Promise<{ items: Array<{ id: number; actorId: number | null; action: string; entityType: string; entityId: number; createdAt: Date }>; nextCursor: string | null }> {
  const db = getDb();
  const limit = Math.min(params.limit || 20, 100);
  const conditions = [eq(activityLogs.actorId, params.systemUserId)];
  if (params.entityType?.trim()) {
    conditions.push(eq(activityLogs.entityType, params.entityType.trim()));
  }

  const baseWhere = and(...conditions);
  let whereClause: SQL | undefined = baseWhere;
  if (params.cursor) {
    const cursorId = parseInt(params.cursor, 10);
    if (!isNaN(cursorId)) {
      whereClause = and(baseWhere, sql`${activityLogs.id} < ${cursorId}`);
    }
  }

  const items = await db
    .select({
      id: activityLogs.id,
      actorId: activityLogs.actorId,
      action: activityLogs.action,
      entityType: activityLogs.entityType,
      entityId: activityLogs.entityId,
      createdAt: activityLogs.createdAt,
    })
    .from(activityLogs)
    .where(whereClause)
    .orderBy(desc(activityLogs.id))
    .limit(limit + 1);

  const hasMore = items.length > limit;
  const result = hasMore ? items.slice(0, limit) : items;
  const last = result[result.length - 1];
  const nextCursor = hasMore && last ? String(last.id) : null;

  return {
    items: result.map((r) => ({ ...r, entityId: Number(r.entityId) })),
    nextCursor,
  };
}

/**
 * Get single rider by id scoped by area_manager_id (null = no scope)
 */
export async function getRiderByIdScoped(
  riderId: number,
  areaManagerId: number | null
) {
  const db = getDb();
  const conditions = [eq(riders.id, riderId), isNull(riders.deletedAt)];
  if (areaManagerId !== null) {
    conditions.push(eq(riders.areaManagerId, areaManagerId));
  }
  const [row] = await db
    .select()
    .from(riders)
    .where(and(...conditions))
    .limit(1);
  return row ?? null;
}

function aadhaarMethodsFromMode(mode: string) {
  const value = mode.toLowerCase();
  if (value === "disabled") {
    return { digilocker: false, aadhaarMasking: false, manualUpload: false, mode: "disabled" as const };
  }
  if (value === "auto") {
    return { digilocker: true, aadhaarMasking: true, manualUpload: false, mode: "auto" as const };
  }
  if (value === "hybrid") {
    return { digilocker: true, aadhaarMasking: true, manualUpload: true, mode: "hybrid" as const };
  }
  return { digilocker: false, aadhaarMasking: false, manualUpload: true, mode: "manual" as const };
}

/** Same Policy Center + geo identity flags the rider app uses for Aadhaar. */
export async function loadRiderAadhaarOptions(riderId: number, areaManagerId: number | null) {
  const rider = await getRiderByIdScoped(riderId, areaManagerId);
  if (!rider) return null;
  const sqlClient = getSql();
  const switches = await sqlClient<{ state: string }[]>`
    SELECT state::text AS state
    FROM verification_switches
    WHERE restored_at IS NULL
      AND (document_kind IS NULL OR document_kind::text = 'aadhaar_digilocker')
  `;
  let mode = "manual";
  const forcedManual = switches.some((row) => row.state === "disabled" || row.state === "force_manual");
  if (!forcedManual) {
    const policies = await sqlClient<{ mode: string }[]>`
      SELECT mode::text AS mode
      FROM verification_policies
      WHERE subject_type::text = 'rider'
        AND document_kind::text = 'aadhaar_digilocker'
        AND effective_to IS NULL
      LIMIT 1
    `;
    mode = policies[0]?.mode || "manual";
    if (switches.some((row) => row.state === "force_hybrid") && mode !== "disabled") mode = "hybrid";
  }
  const global = aadhaarMethodsFromMode(mode);
  const anchor = rider.districtId
    ? { level: "district", refId: rider.districtId }
    : rider.regionId
      ? { level: "region", refId: rider.regionId }
      : rider.stateId
        ? { level: "state", refId: rider.stateId }
        : null;
  if (!anchor) return global;
  try {
    const chain = await sqlClient<{ step_level: string; step_id: string }[]>`
      SELECT step_level::text AS step_level, step_id::text AS step_id
      FROM geo_pricing_chain_steps(${anchor.level}::geo_pricing_level, ${anchor.refId}::uuid)
      ORDER BY step_ord ASC
    `;
    for (const step of chain) {
      const rows = await sqlClient<{
        digilocker_enabled: boolean;
        aadhaar_masking_enabled: boolean;
        manual_upload_enabled: boolean;
      }[]>`
        SELECT digilocker_enabled, aadhaar_masking_enabled, manual_upload_enabled
        FROM rider_geo_identity_methods
        WHERE geo_level = ${step.step_level}::geo_pricing_level
          AND geo_ref_id = ${step.step_id}::uuid
          AND is_active = TRUE AND deleted_at IS NULL
        ORDER BY priority DESC, id ASC
        LIMIT 1
      `;
      const row = rows[0];
      if (!row) continue;
      return {
        digilocker: global.digilocker && row.digilocker_enabled !== false,
        aadhaarMasking: global.aadhaarMasking && row.aadhaar_masking_enabled !== false,
        manualUpload: global.manualUpload && row.manual_upload_enabled !== false,
        mode: global.mode,
      };
    }
  } catch {
    return global;
  }
  return global;
}

/** Same Policy Center mode the rider app uses for PAN. */
export async function loadRiderPanOptions(
  riderId: number,
  areaManagerId: number | null,
  documentKind = "pan"
) {
  const rider = await getRiderByIdScoped(riderId, areaManagerId);
  if (!rider) return null;
  const sqlClient = getSql();
  let mode: "manual" | "auto" | "hybrid" | "disabled" = "manual";
  try {
    const switches = await sqlClient<{ state: string }[]>`
      SELECT state::text AS state
      FROM verification_switches
      WHERE restored_at IS NULL
        AND (document_kind IS NULL OR document_kind::text = ${documentKind})
    `;
    const forcedManual = switches.some((row) => row.state === "disabled" || row.state === "force_manual");
    if (!forcedManual) {
      const policies = await sqlClient<{ mode: string }[]>`
        SELECT mode::text AS mode
        FROM verification_policies
        WHERE subject_type::text = 'rider'
          AND document_kind::text = ${documentKind}
          AND effective_to IS NULL
        LIMIT 1
      `;
      const value = String(policies[0]?.mode || "manual").toLowerCase();
      mode = value === "auto" || value === "hybrid" || value === "disabled" ? value : "manual";
      if (switches.some((row) => row.state === "force_hybrid") && mode !== "disabled") mode = "hybrid";
    }
  } catch {
    return { mode: "manual" as const };
  }
  return { mode };
}

export function aadhaarDisplayRows(data: Record<string, unknown> | null | undefined) {
  const source = data ?? {};
  const nested = [source.verifiedData, source.document, source.aadhaar, source.data].find(
    (value) => value && typeof value === "object" && !Array.isArray(value)
  ) as Record<string, unknown> | undefined;
  const d = { ...source, ...(nested ?? {}) };
  const text = (...keys: string[]) => {
    for (const key of keys) {
      const value = d[key];
      if (typeof value === "string" && value.trim()) return value.trim();
      if (typeof value === "number") return String(value);
    }
    return "";
  };
  const name = text("name", "full_name", "aadhaar_name", "holder_name", "registered_name");
  const dob = text("dob", "date_of_birth").slice(0, 10);
  const year = text("year_of_birth");
  const genderRaw = text("gender").toUpperCase();
  const gender =
    genderRaw === "M" ? "Male" : genderRaw === "F" ? "Female" : genderRaw === "T" ? "Transgender" : text("gender");
  const careOf = text("care_of", "careof", "co");
  const uid = text("masked_aadhaar", "uid", "aadhaar_number");
  const masked = /^\d{12}$/.test(uid.replace(/\D/g, "")) ? `XXXX-XXXX-${uid.replace(/\D/g, "").slice(-4)}` : uid;
  let address = text("address");
  const split = d.split_address ?? d.address;
  if (!address && split && typeof split === "object" && !Array.isArray(split)) {
    const a = split as Record<string, unknown>;
    address = ["house", "street", "landmark", "locality", "vtc", "city", "district", "dist", "state", "pincode", "pin"]
      .map((key) => String(a[key] ?? "").trim())
      .filter(Boolean)
      .join(", ");
  }
  const rows = [
    name ? { label: "Name", value: name } : null,
    dob ? { label: "Date of birth", value: dob } : year ? { label: "Year of birth", value: year } : null,
    gender ? { label: "Gender", value: gender } : null,
    careOf ? { label: "Care of", value: careOf } : null,
    masked ? { label: "Aadhaar", value: masked } : null,
    address ? { label: "Address", value: address } : null,
  ].filter((row): row is { label: string; value: string } => Boolean(row));
  return { rows, name, dob: /^\d{4}-\d{2}-\d{2}$/.test(dob) ? dob : null };
}

function fullAadhaarDigits(value: unknown) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return /^\d{12}$/.test(digits) ? digits : "";
}

async function loadDigilockerAadhaarDetails(riderId: number) {
  const empty = { rows: [] as Array<{ label: string; value: string }>, name: "", dob: null as string | null, fullDigits: "", verified: false };
  try {
    const sqlClient = getSql();
    const events = await sqlClient<{ details: unknown; status: string }[]>`
      SELECT ve.details, vr.status::text AS status
      FROM verification_requests vr
      LEFT JOIN verification_events ve ON ve.request_id = vr.id
      WHERE vr.subject_type::text = 'rider'
        AND vr.subject_id = ${riderId}
        AND vr.document_kind::text IN ('aadhaar_digilocker', 'aadhaar')
        AND vr.status::text = 'verified'
      ORDER BY ve.created_at DESC NULLS LAST
      LIMIT 8
    `;
    let fullDigits = "";
    for (const event of events) {
      const details = event.details as { verifiedData?: Record<string, unknown> } | null;
      const source = details?.verifiedData;
      if (!fullDigits && source) {
        fullDigits = fullAadhaarDigits(source.aadhaar_number_full) || fullAadhaarDigits(source.aadhaar_number) || fullAadhaarDigits(source.uid);
      }
      const parsed = aadhaarDisplayRows(source);
      if (parsed.rows.length > 0) return { ...parsed, fullDigits, verified: true };
    }
    if (events.length > 0) return { ...empty, fullDigits, verified: true };
  } catch {
    return empty;
  }
  return empty;
}

export async function loadRiderOnboardingDraft(riderId: number, areaManagerId: number | null) {
  const rider = await getRiderByIdScoped(riderId, areaManagerId);
  if (!rider) return null;
  const db = getDb();
  const [aadhaarDoc] = await db
    .select({
      verified: riderDocuments.verified,
      metadata: riderDocuments.metadata,
      docNumber: riderDocuments.docNumber,
      fileUrl: riderDocuments.fileUrl,
      extractedName: riderDocuments.extractedName,
      extractedDob: riderDocuments.extractedDob,
    })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, riderId), eq(riderDocuments.docType, "aadhaar")))
    .limit(1);
  const meta = (aadhaarDoc?.metadata ?? {}) as Record<string, unknown>;
  const storedNumber =
    fullAadhaarDigits(rider.aadhaarNumber) ||
    fullAadhaarDigits(meta.aadhaarNumber) ||
    fullAadhaarDigits(meta.aadhaar_number_full) ||
    fullAadhaarDigits(aadhaarDoc?.docNumber) ||
    rider.aadhaarNumber ||
    aadhaarDoc?.docNumber ||
    null;
  const verificationMethod = String(meta.verificationMethod ?? "");
  const fileUrl = String(aadhaarDoc?.fileUrl ?? "");
  const electronic =
    meta.digilockerVerified === true ||
    verificationMethod === "cashfree_digilocker" ||
    verificationMethod === "cashfree_aadhaar_masking" ||
    fileUrl.includes("digilocker") ||
    fileUrl.includes("aadhaar_masking");
  const storedDetails = Array.isArray(meta.aadhaarDetails)
    ? (meta.aadhaarDetails as Array<{ label?: unknown; value?: unknown }>)
        .filter((row) => typeof row?.label === "string" && typeof row?.value === "string")
        .map((row) => ({ label: row.label as string, value: row.value as string }))
    : [];
  const fetched =
    storedDetails.length > 0 && fullAadhaarDigits(storedNumber)
      ? null
      : await loadDigilockerAadhaarDetails(riderId);
  const storedDigits = fullAadhaarDigits(storedNumber) || fetched?.fullDigits || "";
  const aadhaarVerified =
    aadhaarDoc?.verified === true || (electronic && Boolean(aadhaarDoc)) || fetched?.verified === true;
  const detailRows = storedDetails.length > 0 ? storedDetails : fetched?.rows ?? [];
  const fallbackRows =
    detailRows.length > 0
      ? detailRows
      : aadhaarVerified
        ? [
            aadhaarDoc?.extractedName || rider.name ? { label: "Name", value: String(aadhaarDoc?.extractedName || rider.name) } : null,
            aadhaarDoc?.extractedDob || rider.dob
              ? { label: "Date of birth", value: String(aadhaarDoc?.extractedDob || rider.dob).slice(0, 10) }
              : null,
            storedDigits ? { label: "Aadhaar", value: `XXXX-XXXX-${storedDigits.slice(-4)}` } : null,
          ].filter((row): row is { label: string; value: string } => Boolean(row))
        : [];
  return {
    mobile: rider.mobile,
    name: rider.name,
    onboardingStage: rider.onboardingStage,
    city: rider.city,
    language: rider.defaultLanguage,
    stateId: rider.stateId ?? rider.registeredStateId,
    districtId: rider.districtId ?? rider.registeredDistrictId,
    stateName: rider.state ?? rider.registeredState,
    districtName: rider.district ?? rider.registeredDistrict,
    aadhaarNumber: storedDigits.length === 12 ? storedDigits : null,
    aadhaarVerified: aadhaarVerified && (storedDigits.length === 12 || fallbackRows.length > 0 || aadhaarDoc?.verified === true),
    aadhaarDetails: fallbackRows,
    aadhaarName: String(aadhaarDoc?.extractedName || fallbackRows.find((row) => row.label === "Name")?.value || rider.name || "").trim() || null,
    dob: rider.dob,
    aadhaarOptions: await loadRiderAadhaarOptions(riderId, areaManagerId),
    ...(await loadRiderPanDraft(riderId, areaManagerId)),
    ...(await loadRiderPaymentStep(riderId)),
  };
}

async function loadRiderPaymentStep(riderId: number) {
  const sqlClient = getSql();
  const paid = await sqlClient<{ id: number }[]>`
    SELECT id
    FROM onboarding_payments
    WHERE rider_id = ${riderId}
      AND status::text = 'completed'
    LIMIT 1
  `;
  const config = await sqlClient<{
    standard_onboarding_fee: string;
    discounted_onboarding_fee: string;
    discount_percent: string;
    gst_percent: string;
    fee_label: string;
    subtitle: string;
    info_message: string;
    footer_note: string;
    pay_button_text: string | null;
  }[]>`
    SELECT standard_onboarding_fee, discounted_onboarding_fee, discount_percent, gst_percent,
           fee_label, subtitle, info_message, footer_note, pay_button_text
    FROM rider_onboarding_commission_config
    WHERE id = 1
    LIMIT 1
  `;
  const row = config[0];
  const discounted = Number(row?.discounted_onboarding_fee ?? 49);
  const standard = Number(row?.standard_onboarding_fee ?? 99);
  const gstPercent = Number(row?.gst_percent ?? 18);
  const subtotalPaise = Math.round((Number.isFinite(discounted) ? discounted : 49) * 100);
  const gstAmountPaise = Math.round((subtotalPaise * (Number.isFinite(gstPercent) ? gstPercent : 18)) / 100);
  return {
    paymentCompleted: paid.length > 0,
    paymentFee: {
      standardOnboardingFee: String(row?.standard_onboarding_fee ?? standard),
      discountedOnboardingFee: String(row?.discounted_onboarding_fee ?? discounted),
      discountPercent: String(row?.discount_percent ?? "0"),
      gstPercent: String(row?.gst_percent ?? gstPercent),
      feeLabel: row?.fee_label || "One-time onboarding fee",
      subtitle: row?.subtitle || "Pay once to activate your rider account and start on services you’re eligible for.",
      infoMessage: row?.info_message || "Covers document verification and account setup",
      footerNote: row?.footer_note || "Non-refundable once verification begins. Locked services can be unlocked later from Profile.",
      payButtonText: row?.pay_button_text ?? null,
      subtotalPaise,
      gstAmountPaise,
      totalPaise: subtotalPaise + gstAmountPaise,
      standardPaise: Math.round((Number.isFinite(standard) ? standard : 99) * 100),
    },
  };
}

async function loadRiderPanDraft(riderId: number, areaManagerId: number | null) {
  const rider = await getRiderByIdScoped(riderId, areaManagerId);
  const db = getDb();
  const docs = await db
    .select({
      docType: riderDocuments.docType,
      verified: riderDocuments.verified,
      metadata: riderDocuments.metadata,
      docNumber: riderDocuments.docNumber,
      fileUrl: riderDocuments.fileUrl,
      extractedName: riderDocuments.extractedName,
      extractedDataSummary: riderDocuments.extractedDataSummary,
    })
    .from(riderDocuments)
    .where(
      and(
        eq(riderDocuments.riderId, riderId),
        or(
          eq(riderDocuments.docType, "pan"),
          eq(riderDocuments.docType, "selfie"),
          eq(riderDocuments.docType, "dl"),
          eq(riderDocuments.docType, "rc"),
          eq(riderDocuments.docType, "rental_proof"),
          eq(riderDocuments.docType, "ev_proof"),
          eq(riderDocuments.docType, "ev_ownership_proof"),
          eq(riderDocuments.docType, "onboarding_vehicle_selection")
        )
      )
    );
  const panDoc = docs.find((doc) => doc.docType === "pan");
  const selfieDoc = docs.find((doc) => doc.docType === "selfie");
  const meta = (panDoc?.metadata ?? {}) as Record<string, unknown>;
  const panNumber = String(rider?.panNumber || meta.panNumber || panDoc?.docNumber || "")
    .trim()
    .toUpperCase();
  const storedDetails = Array.isArray(meta.panDetails)
    ? (meta.panDetails as Array<{ label?: unknown; value?: unknown }>)
        .filter((row) => typeof row?.label === "string" && typeof row?.value === "string")
        .map((row) => ({ label: row.label as string, value: row.value as string }))
    : [];
  const usable = (url: string | null | undefined) => {
    const value = String(url ?? "").trim();
    return Boolean(value) && value !== "pending" && value !== "n/a";
  };
  const bestIdentityDoc = (kind: "dl" | "rc") =>
    docs
      .filter((doc) => doc.docType === kind)
      .sort(
        (a, b) =>
          Number(Boolean(storedDocVerifiedData(b))) - Number(Boolean(storedDocVerifiedData(a))) ||
          Number(b.verified) - Number(a.verified) ||
          Number(Boolean(b.docNumber)) - Number(Boolean(a.docNumber))
      )[0];
  const dlDoc = bestIdentityDoc("dl");
  const rcDoc = bestIdentityDoc("rc");
  const dlVerifiedData =
    storedDocVerifiedData(dlDoc) ?? (dlDoc?.verified === true ? await loadLatestVehicleVerifiedData(riderId, "dl") : null);
  const rcVerifiedData =
    storedDocVerifiedData(rcDoc) ?? (await loadLatestVehicleVerifiedData(riderId, "rc"));
  const rcPlate = String(
    rcDoc?.docNumber ||
      asObject(rcDoc?.metadata)?.rcNumber ||
      rcVerifiedData?.reg_no ||
      rcVerifiedData?.registration_number ||
      rcVerifiedData?.vehicle_number ||
      ""
  )
    .replace(/[^A-Z0-9]/gi, "")
    .toUpperCase();
  const selection = docs.find((doc) => doc.docType === "onboarding_vehicle_selection");
  const selectionMeta = (selection?.metadata ?? {}) as Record<string, unknown>;
  const savedProofs = docs
    .filter((doc) => doc.docType !== "pan" && doc.docType !== "selfie" && doc.docType !== "dl" && doc.docType !== "rc" && doc.docType !== "onboarding_vehicle_selection")
    .filter((doc) => usable(doc.fileUrl) || doc.verified === true)
    .map((doc) => doc.docType);
  return {
    vehicleCategoryCode: typeof selectionMeta.vehicleCategoryCode === "string" ? selectionMeta.vehicleCategoryCode : null,
    vehicleChoice: typeof selectionMeta.vehicleChoice === "string" ? selectionMeta.vehicleChoice : null,
    vehicleModelLabel: typeof selectionMeta.vehicleModelLabel === "string" ? selectionMeta.vehicleModelLabel : null,
    vehicleDocsStarted: selectionMeta.vehicleDocsStarted === true,
    skippedOnboardingDocs: Array.isArray(selectionMeta.skippedOnboardingDocs)
      ? selectionMeta.skippedOnboardingDocs.map((code) => String(code || "").trim()).filter(Boolean)
      : [],
    areaManagerSkips:
      selectionMeta.areaManagerSkips && typeof selectionMeta.areaManagerSkips === "object"
        ? selectionMeta.areaManagerSkips
        : {},
    savedProofs,
    panNumber: PAN_RE.test(panNumber) ? panNumber : null,
    panVerified: panDoc?.verified === true,
    panSaved: panDoc?.verified === true || usable(panDoc?.fileUrl),
    panDetails: storedDetails,
    panHolderName: panDoc?.extractedName || (typeof meta.fullName === "string" ? meta.fullName : null),
    selfieSaved: selfieDoc?.verified === true || usable(selfieDoc?.fileUrl),
    selfieUrl: usable(selfieDoc?.fileUrl) ? await getRiderSelfieViewUrl(riderId) : null,
    panOptions: await loadRiderPanOptions(riderId, areaManagerId, "pan"),
    dlNumber: dlDoc?.docNumber ?? null,
    dlVerified: dlDoc?.verified === true || Boolean(dlVerifiedData),
    dlSaved: usable(dlDoc?.fileUrl) || dlDoc?.verified === true || Boolean(dlVerifiedData),
    rcNumber: rcPlate || null,
    rcVerified: rcDoc?.verified === true || Boolean(rcVerifiedData && rcPlate),
    rcSaved: usable(rcDoc?.fileUrl) || rcDoc?.verified === true || Boolean(rcVerifiedData && rcPlate),
    dlDetails: vehicleDocDisplayRows("dl", dlVerifiedData),
    rcDetails: vehicleDocDisplayRows("rc", rcVerifiedData),
    dlOptions: await loadRiderPanOptions(riderId, areaManagerId, "driving_licence"),
    rcOptions: await loadRiderPanOptions(riderId, areaManagerId, "vehicle_rc"),
    ...(await loadRiderBankDraft(riderId, areaManagerId, selectionMeta)),
  };
}

const BANK_IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const BANK_ACCOUNT_RE = /^\d{9,18}$/;

function bankFingerprint(accountNumber: string) {
  return createHash("sha256").update(`rider-bank-acct:${accountNumber.replace(/\D/g, "")}`).digest("hex");
}

async function loadRiderBankDraft(
  riderId: number,
  areaManagerId: number | null,
  selectionMeta: Record<string, unknown>
) {
  const db = getDb();
  const skippedList = Array.isArray(selectionMeta.skippedOnboardingDocs)
    ? selectionMeta.skippedOnboardingDocs.map((code) => String(code || "").trim().toLowerCase())
    : [];
  const [existing] = await db
    .select({
      bankName: riderPaymentMethods.bankName,
      ifsc: riderPaymentMethods.ifsc,
      status: riderPaymentMethods.verificationStatus,
      holder: riderPaymentMethods.accountHolderName,
    })
    .from(riderPaymentMethods)
    .where(
      and(
        eq(riderPaymentMethods.riderId, riderId),
        eq(riderPaymentMethods.methodType, "bank"),
        isNull(riderPaymentMethods.deletedAt),
        eq(riderPaymentMethods.isActive, true)
      )
    )
    .orderBy(desc(riderPaymentMethods.createdAt))
    .limit(1);
  const linked = Boolean(existing && (existing.status === "verified" || existing.status === "pending"));
  return {
    bankSkipped: selectionMeta.bankAccountOnboardingSkipped === true || skippedList.includes("bank_account"),
    bankLinked: linked,
    bankName: existing?.bankName ?? null,
    bankIfsc: existing?.ifsc ?? null,
    bankHolder: existing?.holder ?? null,
    bankStatus: existing?.status ?? null,
    bankOptions: await loadRiderPanOptions(riderId, areaManagerId, "bank_account"),
  };
}

export async function saveRiderBankSkipForAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const owned = await getRiderByIdScoped(params.riderId, params.areaManagerId);
  if (!owned) return { ok: false, error: "Rider not found" };
  const db = getDb();
  const [existing] = await db
    .select({ id: riderDocuments.id, metadata: riderDocuments.metadata })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, params.riderId), eq(riderDocuments.docType, "onboarding_vehicle_selection")))
    .limit(1);
  const prev = (existing?.metadata ?? {}) as Record<string, unknown>;
  const prevSkipped = Array.isArray(prev.skippedOnboardingDocs)
    ? prev.skippedOnboardingDocs.map((code) => String(code || "").trim()).filter(Boolean)
    : [];
  const prevSkips =
    prev.areaManagerSkips && typeof prev.areaManagerSkips === "object"
      ? (prev.areaManagerSkips as Record<string, unknown>)
      : {};
  const metadata = {
    ...prev,
    bankAccountOnboardingSkipped: true,
    bankAccountOnboardingSkippedAt: new Date().toISOString(),
    skippedOnboardingDocs: Array.from(new Set([...prevSkipped, "bank_account", "bank_proof"])),
    areaManagerSkips: {
      ...prevSkips,
      bank_account: { by: "area_manager", at: new Date().toISOString(), actorSystemUserId: params.createdBy },
    },
  };
  if (existing) {
    await db.update(riderDocuments).set({ metadata, updatedBy: params.createdBy, updatedAt: new Date() }).where(eq(riderDocuments.id, existing.id));
  } else {
    await db.insert(riderDocuments).values({
      riderId: params.riderId,
      docType: "onboarding_vehicle_selection",
      fileUrl: "n/a",
      metadata,
      createdBy: params.createdBy,
      updatedBy: params.createdBy,
    });
  }
  return { ok: true };
}

export async function saveRiderBankForAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
  accountNumber: string;
  ifsc: string;
  accountHolderName: string;
  bankName: string;
  branch?: string | null;
  providerVerified?: boolean;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const rider = await riderOwnedByManager(params.riderId, params.areaManagerId);
  if (!rider) return { ok: false, error: "Rider not found" };
  const accountNumber = params.accountNumber.replace(/\D/g, "");
  const ifsc = params.ifsc.trim().toUpperCase();
  const holder = params.accountHolderName.trim().replace(/\s+/g, " ");
  const bankName = params.bankName.trim() || "Bank";
  if (!BANK_ACCOUNT_RE.test(accountNumber)) return { ok: false, error: "Enter a valid account number" };
  if (!BANK_IFSC_RE.test(ifsc)) return { ok: false, error: "Enter a valid IFSC code" };
  if (holder.length < 2) return { ok: false, error: "Account holder name is required" };
  const fingerprint = bankFingerprint(accountNumber);
  const db = getDb();
  const taken = await db
    .select({ riderId: riderPaymentMethods.riderId, status: riderPaymentMethods.verificationStatus })
    .from(riderPaymentMethods)
    .where(and(eq(riderPaymentMethods.accountNumberFingerprint, fingerprint), isNull(riderPaymentMethods.deletedAt)))
    .limit(5);
  if (taken.some((row) => row.riderId !== params.riderId)) {
    return { ok: false, error: "This account number is already linked. Use a different account number." };
  }
  const verified = params.providerVerified === true && (!rider.name || personNamesMatch(holder, rider.name));
  const [existing] = await db
    .select({ id: riderPaymentMethods.id })
    .from(riderPaymentMethods)
    .where(
      and(
        eq(riderPaymentMethods.riderId, params.riderId),
        eq(riderPaymentMethods.methodType, "bank"),
        isNull(riderPaymentMethods.deletedAt),
        eq(riderPaymentMethods.isActive, true)
      )
    )
    .orderBy(desc(riderPaymentMethods.createdAt))
    .limit(1);
  const values = {
    accountHolderName: holder,
    bankName,
    ifsc,
    branch: params.branch?.trim() || null,
    accountNumberEncrypted: encryptRiderAccountNumber(accountNumber),
    accountNumberFingerprint: fingerprint,
    verificationStatus: verified ? ("verified" as const) : ("pending" as const),
    verifiedAt: verified ? new Date() : null,
    isActive: true,
    isPrimary: true,
    updatedAt: new Date(),
  };
  if (existing) {
    await db.update(riderPaymentMethods).set(values).where(eq(riderPaymentMethods.id, existing.id));
  } else {
    await db.insert(riderPaymentMethods).values({
      riderId: params.riderId,
      methodType: "bank",
      ...values,
    });
  }
  return { ok: true };
}

export function bankVerifyRows(
  data: Record<string, unknown> | null | undefined,
  accountNumber: string
): Array<{ label: string; value: string }> {
  if (!data) return [];
  const rows: Array<{ label: string; value: string }> = [];
  const push = (label: string, key: string) => {
    const raw = data[key];
    if (raw == null || typeof raw === "object") return;
    const value = String(raw).trim();
    if (!value) return;
    rows.push({ label, value });
  };
  push("Name at bank", "name_at_bank");
  push("Bank", "bank_name");
  push("Branch", "branch_name");
  push("IFSC", "ifsc");
  if (accountNumber) rows.push({ label: "Account", value: maskRiderAccountNumber(accountNumber) });
  push("Status", "account_status");
  return rows.slice(0, 8);
}

export async function saveRegisteredRiderVehicle(params: {
  riderId: number;
  areaManagerId: number | null;
  createdBy: number;
  vehicleCategoryCode: string;
  vehicleChoice?: string | null;
  vehicleModelLabel?: string | null;
  onboardingFlow?: string | null;
  vehicleDocsStarted?: boolean;
  skippedOnboardingDocs?: string[];
  skippedByAreaManager?: string | null;
  clearVehicleChoice?: boolean;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const owned = await getRiderByIdScoped(params.riderId, params.areaManagerId);
  if (!owned) return { ok: false, error: "Rider not found" };
  const category = params.vehicleCategoryCode.trim();
  if (!category) return { ok: false, error: "Select a vehicle category" };
  const db = getDb();
  const [existing] = await db
    .select({ id: riderDocuments.id, metadata: riderDocuments.metadata })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, params.riderId), eq(riderDocuments.docType, "onboarding_vehicle_selection")))
    .limit(1);
  const prev = (existing?.metadata ?? {}) as Record<string, unknown>;
  const prevCategory = typeof prev.vehicleCategoryCode === "string" ? prev.vehicleCategoryCode : "";
  const categoryChanged = Boolean(prevCategory && prevCategory !== category);
  const clearChoice = params.clearVehicleChoice === true || categoryChanged;
  const nextChoice = clearChoice ? "" : String(params.vehicleChoice ?? prev.vehicleChoice ?? "").trim();
  const metadata: Record<string, unknown> = {
    ...prev,
    vehicleCategoryCode: category,
    vehicleDocsStarted: params.vehicleDocsStarted === true,
  };
  if (nextChoice) metadata.vehicleChoice = nextChoice;
  else {
    delete metadata.vehicleChoice;
    delete metadata.vehicleModelLabel;
    delete metadata.onboardingFlow;
    metadata.vehicleDocsStarted = false;
  }
  if (!clearChoice && params.vehicleModelLabel !== undefined) {
    const model = String(params.vehicleModelLabel ?? "").trim();
    if (model) metadata.vehicleModelLabel = model;
    else delete metadata.vehicleModelLabel;
  }
  if (!clearChoice && params.onboardingFlow) metadata.onboardingFlow = params.onboardingFlow;
  if (Array.isArray(params.skippedOnboardingDocs)) {
    metadata.skippedOnboardingDocs = params.skippedOnboardingDocs.map((code) => String(code || "").trim()).filter(Boolean);
  } else if (categoryChanged || clearChoice) {
    metadata.skippedOnboardingDocs = [];
  }
  const skipCode = String(params.skippedByAreaManager ?? "").trim();
  if (skipCode) {
    const prevSkips =
      prev.areaManagerSkips && typeof prev.areaManagerSkips === "object"
        ? (prev.areaManagerSkips as Record<string, unknown>)
        : {};
    metadata.areaManagerSkips = {
      ...prevSkips,
      [skipCode]: { by: "area_manager", at: new Date().toISOString(), actorSystemUserId: params.createdBy },
    };
  } else if (categoryChanged || clearChoice) {
    metadata.areaManagerSkips = {};
  }
  if (existing) {
    await db
      .update(riderDocuments)
      .set({ metadata, updatedBy: params.createdBy, updatedAt: new Date() })
      .where(eq(riderDocuments.id, existing.id));
  } else {
    await db.insert(riderDocuments).values({
      riderId: params.riderId,
      docType: "onboarding_vehicle_selection",
      fileUrl: "n/a",
      metadata,
      createdBy: params.createdBy,
      updatedBy: params.createdBy,
    });
  }
  return { ok: true };
}

export async function removeRegisteredRiderSelfie(
  riderId: number,
  areaManagerId: number | null
): Promise<{ ok: true } | { ok: false; error: string }> {
  const owned = await getRiderByIdScoped(riderId, areaManagerId);
  if (!owned) return { ok: false, error: "Rider not found" };
  const db = getDb();
  const [doc] = await db
    .select({ id: riderDocuments.id })
    .from(riderDocuments)
    .where(and(eq(riderDocuments.riderId, riderId), eq(riderDocuments.docType, "selfie")))
    .limit(1);
  if (!doc) return { ok: true };
  const { removeRiderDocumentImage } = await import("@/lib/rider-document-admin");
  await removeRiderDocumentImage({
    riderId,
    documentId: doc.id,
    displayDocType: "selfie",
  });
  return { ok: true };
}

export const DUTY_OFF_REASONS = [
  "not_responding",
  "vehicle_issue",
  "documents_pending",
  "misconduct",
  "shift_ended",
  "other",
] as const;

export type DutyOffReason = (typeof DUTY_OFF_REASONS)[number];

/** One duty_logs row when an area manager turns a rider off. No write if they are already off. */
export async function markRiderDutyOffByAreaManager(params: {
  riderId: number;
  areaManagerId: number | null;
  actorId: number;
  reason: DutyOffReason;
  note?: string | null;
}): Promise<{ ok: true; alreadyOff: boolean } | { ok: false; error: string }> {
  const rider = await getRiderByIdScoped(params.riderId, params.areaManagerId);
  if (!rider) return { ok: false, error: "Rider not found" };

  const db = getDb();
  const result = await db.execute(sql`
    SELECT status::text AS status
    FROM duty_logs
    WHERE rider_id = ${params.riderId}
    ORDER BY timestamp DESC, id DESC
    LIMIT 1
  `);
  const rows = (Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows ?? []) as Array<{
    status?: string;
  }>;
  const latest = String(rows[0]?.status ?? "").toUpperCase();
  if (latest !== "ON") return { ok: true, alreadyOff: true };

  await db.insert(dutyLogs).values({
    riderId: params.riderId,
    status: "OFF",
    serviceTypes: [],
    deviceId: "area-manager",
    metadata: {
      source: "area_manager",
      actorSystemUserId: params.actorId,
      reason: params.reason,
      note: params.note?.trim() || null,
    },
  });
  await db
    .update(riders)
    .set({
      availabilityStatus: "OFFLINE",
      updatedAt: new Date(),
      updatedBy: params.actorId,
    })
    .where(eq(riders.id, params.riderId));

  return { ok: true, alreadyOff: false };
}

/**
 * Update rider (e.g. status) scoped by area_manager_id
 */
export async function updateRiderScoped(
  riderId: number,
  areaManagerId: number | null,
  data: RiderScopedUpdate
) {
  const db = getDb();
  const conditions = [eq(riders.id, riderId), isNull(riders.deletedAt)];
  if (areaManagerId !== null) {
    conditions.push(eq(riders.areaManagerId, areaManagerId));
  }
  const [row] = await db
    .update(riders)
    .set({ ...data, updatedAt: new Date() } as Partial<typeof riders.$inferInsert>)
    .where(and(...conditions))
    .returning();
  return row ?? null;
}

export const GEO_AVAILABILITY_RADIUS_KM = [1, 2, 3, 5, 10] as const;
export type GeoAvailabilityRadiusKm = (typeof GEO_AVAILABILITY_RADIUS_KM)[number];

export interface GeoRiderNearPoint {
  id: number;
  mobile: string;
  name: string | null;
  lat: number;
  lng: number;
  distanceKm: number;
  /** ONLINE | BUSY | STALE | OFFLINE. STALE = duty ON but GPS ping older than the
   *  freshness threshold — same threshold the customer-facing serviceability check
   *  enforces, so a STALE rider here is exactly a rider the customer app would NOT
   *  count as available (this is what previously showed as ONLINE unconditionally). */
  status: string;
  localityCode: string | null;
  storeName: string | null;
  lastUpdatedAt: string | null;
  /** Whether lastUpdatedAt is within the dispatch freshness window right now. */
  locationFresh: boolean;
  /** Active duty services from latest duty_logs (food / parcel / person_ride). */
  activeServices: string[];
  currentAssignedOrderId: string | null;
  totalDeliveredOrders: number;
  totalCancelledOrders: number;
  city: string | null;
}

export interface GeoRiderSearchResult {
  center: { lat: number; lng: number };
  radiusKm: number;
  kpis: {
    total: number;
    available: number;
    busy: number;
    /** Duty ON but GPS stale — not counted in `available`, shown separately so an
     *  admin can tell "no rider exists" apart from "rider exists but invisible". */
    stale: number;
    offline: number;
    coveragePct: number;
  };
  riders: GeoRiderNearPoint[];
  insights: {
    nearest: GeoRiderNearPoint | null;
    farthest: GeoRiderNearPoint | null;
    avgDistanceKm: number | null;
    recommendedRadiusKm: number;
  };
}

function isAllowedRadiusKm(n: number): n is GeoAvailabilityRadiusKm {
  return (GEO_AVAILABILITY_RADIUS_KM as readonly number[]).includes(n);
}

/**
 * Search riders currently located within radiusKm of (lat, lng).
 *
 * Thin wrapper around `@gatimitra/rider-availability`'s `queryRiderGeoDirectory` —
 * the SAME shared package the backend's customer-serviceability check uses, so
 * this page can no longer disagree with it on what counts as available. Status
 * derivation (ONLINE/BUSY/STALE/OFFLINE) lives in that package's
 * `deriveOnlineStatus`, not here.
 */
export async function searchRidersNearPoint(params: {
  lat: number;
  lng: number;
  radiusKm: number;
  areaManagerId: number | null;
}): Promise<GeoRiderSearchResult> {
  const { getSql } = await import("@/lib/db/client");
  const sql = getSql();
  const lat = params.lat;
  const lng = params.lng;
  const radiusKm = isAllowedRadiusKm(params.radiusKm) ? params.radiusKm : 3;
  const maxRadius = GEO_AVAILABILITY_RADIUS_KM[GEO_AVAILABILITY_RADIUS_KM.length - 1]!;

  const entries = await queryRiderGeoDirectory(sql, {
    lat,
    lng,
    radiusMeters: maxRadius * 1000,
    areaManagerId: params.areaManagerId,
    limit: 1000,
  });

  const allWithinMax: GeoRiderNearPoint[] = entries.map((entry) => ({
    id: entry.riderId,
    mobile: entry.mobile,
    name: entry.name,
    lat: entry.lat,
    lng: entry.lng,
    distanceKm: Math.round((entry.distanceMeters / 1000) * 1000) / 1000,
    status: entry.status,
    locationFresh: entry.locationFresh,
    localityCode: entry.localityCode,
    storeName: entry.storeName,
    lastUpdatedAt: entry.locationUpdatedAt ? entry.locationUpdatedAt.toISOString() : null,
    activeServices: entry.dutyServiceTypes,
    currentAssignedOrderId: entry.currentAssignedOrderDisplayId,
    totalDeliveredOrders: entry.totalDeliveredOrders,
    totalCancelledOrders: entry.totalCancelledOrders,
    city: entry.city,
  }));

  const riders = allWithinMax.filter((r) => r.distanceKm <= radiusKm);

  let available = 0;
  let busy = 0;
  let stale = 0;
  let offline = 0;
  for (const r of riders) {
    if (r.status === "ONLINE") available += 1;
    else if (r.status === "BUSY") busy += 1;
    else if (r.status === "STALE") stale += 1;
    else offline += 1;
  }
  const total = riders.length;
  const coveragePct = total > 0 ? Math.round((available / total) * 1000) / 10 : 0;

  const nearest = riders[0] ?? null;
  const farthest = riders.length > 0 ? riders[riders.length - 1]! : null;
  const avgDistanceKm =
    total > 0
      ? Math.round((riders.reduce((s, r) => s + r.distanceKm, 0) / total) * 1000) / 1000
      : null;

  let recommendedRadiusKm = radiusKm;
  let foundRecommend = false;
  for (const rk of GEO_AVAILABILITY_RADIUS_KM) {
    const onlineN = allWithinMax.filter((r) => r.distanceKm <= rk && r.status === "ONLINE").length;
    if (onlineN >= 3) {
      recommendedRadiusKm = rk;
      foundRecommend = true;
      break;
    }
  }
  if (!foundRecommend) {
    const idx = GEO_AVAILABILITY_RADIUS_KM.indexOf(radiusKm as GeoAvailabilityRadiusKm);
    recommendedRadiusKm =
      idx >= 0 && idx < GEO_AVAILABILITY_RADIUS_KM.length - 1
        ? GEO_AVAILABILITY_RADIUS_KM[idx + 1]!
        : radiusKm;
  }

  return {
    center: { lat, lng },
    radiusKm,
    kpis: { total, available, busy, stale, offline, coveragePct },
    riders,
    insights: {
      nearest,
      farthest,
      avgDistanceKm,
      recommendedRadiusKm,
    },
  };
}


