/**
 * Same State → District lists the rider app loads from /v1/onboarding/geo.
 * Queried here because those routes require a rider session.
 */

import { getSql } from "@/lib/db/client";

export type WorkLocationNode = {
  id: string;
  name: string;
  hiringAllowed: boolean;
  regionId?: string | null;
  regionName?: string | null;
};

function hiringAllowedFromChain(flags: Array<boolean | null>) {
  for (const flag of flags) {
    if (flag == null) continue;
    return flag === true;
  }
  return true;
}

export async function listWorkLocationStates(): Promise<WorkLocationNode[]> {
  const sql = getSql();
  const rows = await sql<{ id: string; name: string }[]>`
    SELECT id::text AS id, name
    FROM states
    ORDER BY name ASC
    LIMIT 200
  `;
  const hiring = new Map<string, boolean>();
  try {
    const ids = rows.map((row) => row.id);
    if (ids.length > 0) {
      const flags = await sql<{ geo_ref_id: string; hiring_enabled: boolean }[]>`
        SELECT geo_ref_id::text AS geo_ref_id, hiring_enabled
        FROM rider_geo_hiring
        WHERE geo_level = 'state'::geo_pricing_level
          AND geo_ref_id IN ${sql(ids)}
          AND is_active = TRUE AND deleted_at IS NULL
      `;
      for (const flag of flags) {
        hiring.set(String(flag.geo_ref_id).toLowerCase(), flag.hiring_enabled !== false);
      }
    }
  } catch {
    /* missing hiring table defaults to allowed */
  }
  const mapped = rows.map((row) => ({
    id: row.id,
    name: row.name,
    hiringAllowed: hiring.has(row.id.toLowerCase()) ? hiring.get(row.id.toLowerCase())! : true,
  }));
  const unique = new Map<string, WorkLocationNode>();
  for (const state of mapped) {
    const key = state.name.trim().toLowerCase();
    const current = unique.get(key);
    if (!current || (!current.hiringAllowed && state.hiringAllowed)) unique.set(key, state);
  }
  return [...unique.values()];
}

export async function listWorkLocationDistricts(stateId: string): Promise<WorkLocationNode[]> {
  const sql = getSql();
  const rows = await sql<
    { id: string; name: string; region_id: string | null; region_name: string | null }[]
  >`
    SELECT d.id::text AS id, d.name,
           d.region_id::text AS region_id,
           r.name AS region_name
    FROM districts d
    JOIN regions r ON r.id = d.region_id
    WHERE r.state_id = ${stateId}::uuid
    ORDER BY d.name ASC
    LIMIT 2000
  `;
  const hiring = new Map<string, boolean>();
  try {
    const regionIds = [...new Set(rows.map((row) => row.region_id).filter((id): id is string => Boolean(id)))];
    const districtIds = rows.map((row) => row.id);
    const load = async (level: "state" | "region" | "district", ids: string[]) => {
      if (ids.length === 0) return;
      const flags = await sql<{ geo_ref_id: string; hiring_enabled: boolean }[]>`
        SELECT geo_ref_id::text AS geo_ref_id, hiring_enabled
        FROM rider_geo_hiring
        WHERE geo_level = ${level}::geo_pricing_level
          AND geo_ref_id IN ${sql(ids)}
          AND is_active = TRUE AND deleted_at IS NULL
      `;
      for (const flag of flags) {
        hiring.set(`${level}:${String(flag.geo_ref_id).toLowerCase()}`, flag.hiring_enabled !== false);
      }
    };
    await Promise.all([
      load("state", [stateId]),
      load("region", regionIds),
      load("district", districtIds),
    ]);
  } catch {
    /* missing hiring table defaults to allowed */
  }
  const flag = (level: string, id: string | null | undefined) => {
    if (!id) return null;
    const key = `${level}:${id.toLowerCase()}`;
    return hiring.has(key) ? hiring.get(key)! : null;
  };
  const mapped = rows.map((row) => ({
    id: row.id,
    name: row.name,
    regionId: row.region_id,
    regionName: row.region_name,
    hiringAllowed: hiringAllowedFromChain([
      flag("district", row.id),
      flag("region", row.region_id),
      flag("state", stateId),
    ]),
  }));
  const unique = new Map<string, WorkLocationNode>();
  for (const district of mapped) {
    const key = district.name.trim().toLowerCase();
    const current = unique.get(key);
    if (!current || (!current.hiringAllowed && district.hiringAllowed)) {
      unique.set(key, district);
    }
  }
  return [...unique.values()];
}

export async function resolveSelectedWorkLocation(stateId: string, districtId: string) {
  const districts = await listWorkLocationDistricts(stateId);
  const district = districts.find((item) => item.id === districtId);
  if (!district) return null;
  const states = await listWorkLocationStates();
  const state = states.find((item) => item.id === stateId);
  if (!state) return null;
  return { state, district };
}
