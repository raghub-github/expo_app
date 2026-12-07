import { getSql, isCustomersDbConfigured } from '@/lib/db'

export type GeoServiceAvailabilityPayload = {
  ok: true
  found: boolean
  food: boolean
  parcel: boolean
  ride: boolean
  pincode: string | null
  stateName: string | null
  resolvedLevel: string | null
}

type RpcPayload = {
  found?: boolean
  available?: boolean
}

type ServiceFlagRow = {
  is_food_enabled: boolean
  is_parcel_enabled: boolean
  is_ride_enabled: boolean
}

async function resolveFromPincodeRpc(args: {
  pincode: string
  lat?: number | null
  lng?: number | null
}): Promise<GeoServiceAvailabilityPayload | null> {
  const sql = getSql()
  if (!sql) return null

  const services = ['food', 'parcel', 'ride'] as const
  const results = await Promise.all(
    services.map(async (service) => {
      const rows = await sql<{ geo_resolve_pincode: RpcPayload | string }[]>`
        SELECT geo_resolve_pincode(
          ${args.pincode.trim()},
          ${service},
          ${args.lat ?? null},
          ${args.lng ?? null}
        ) AS geo_resolve_pincode
      `
      const raw = rows[0]?.geo_resolve_pincode
      if (raw == null) return { found: false } as RpcPayload
      if (typeof raw === 'string') {
        try {
          return JSON.parse(raw) as RpcPayload
        } catch {
          return { found: false } as RpcPayload
        }
      }
      return raw
    })
  )

  if (!results.some((r) => r.found === true)) return null

  return {
    ok: true,
    found: true,
    food: results[0]?.available === true,
    parcel: results[1]?.available === true,
    ride: results[2]?.available === true,
    pincode: args.pincode.trim(),
    stateName: null,
    resolvedLevel: 'pincode',
  }
}

/**
 * Nearest post office carries the Geo & coverage toggle after it cascades
 * (state → region → district → division → office). A state-only read hides
 * a city/district where Parcel was switched on.
 *
 * Not the single nearest office: India Post coordinates are noisy, and on prod
 * data nearest-one put Mumbai and Gurugram in MADHYA PRADESH and Hyderabad in
 * state "NA". Take the 15 nearest, keep the state most of them belong to (same
 * vote as resolveStateNameFromCoords), then use the nearest office in that state.
 */
async function resolveFromNearestPostOffice(
  lat: number,
  lng: number
): Promise<GeoServiceAvailabilityPayload | null> {
  const sql = getSql()
  if (!sql) return null
  try {
    const rows = await sql<(ServiceFlagRow & { state_name: string; pincode: string | null })[]>`
      WITH near AS (
        SELECT
          po.id,
          po.is_food_enabled,
          po.is_parcel_enabled,
          po.is_ride_enabled,
          s.id AS state_id,
          s.name AS state_name,
          row_number() OVER (
            ORDER BY ((po.latitude::float8 - ${lat}) * (po.latitude::float8 - ${lat})
                    + (po.longitude::float8 - ${lng}) * (po.longitude::float8 - ${lng}))
          ) AS rn
        FROM post_offices po
        JOIN divisions dv ON dv.id = po.division_id
        JOIN districts d ON d.id = dv.district_id
        JOIN regions r ON r.id = d.region_id
        JOIN states s ON s.id = r.state_id
        WHERE po.latitude BETWEEN ${lat - 0.5} AND ${lat + 0.5}
          AND po.longitude BETWEEN ${lng - 0.5} AND ${lng + 0.5}
        ORDER BY rn
        LIMIT 15
      ),
      top_state AS (
        SELECT state_id
        FROM near
        GROUP BY state_id
        ORDER BY count(*) DESC, min(rn)
        LIMIT 1
      )
      SELECT
        n.is_food_enabled,
        n.is_parcel_enabled,
        n.is_ride_enabled,
        n.state_name,
        (
          SELECT pc.pincode
          FROM pincode_post_offices ppo
          JOIN pincodes pc ON pc.id = ppo.pincode_id AND pc.is_active
          WHERE ppo.post_office_id = n.id
          ORDER BY pc.pincode
          LIMIT 1
        ) AS pincode
      FROM near n
      JOIN top_state ts ON ts.state_id = n.state_id
      ORDER BY n.rn
      LIMIT 1
    `
    const row = rows[0]
    if (!row) return null
    return {
      ok: true,
      found: true,
      food: row.is_food_enabled === true,
      parcel: row.is_parcel_enabled === true,
      ride: row.is_ride_enabled === true,
      pincode: row.pincode?.trim() || null,
      stateName: row.state_name?.trim() || null,
      resolvedLevel: 'post_office',
    }
  } catch (err) {
    console.warn('[resolveGeoServiceAvailability] nearest post office failed:', err)
    return null
  }
}

async function resolveFromStateName(stateName: string): Promise<GeoServiceAvailabilityPayload | null> {
  const sql = getSql()
  if (!sql) return null

  const rows = await sql<ServiceFlagRow[]>`
    SELECT is_food_enabled, is_parcel_enabled, is_ride_enabled
    FROM states
    WHERE LOWER(TRIM(name)) = LOWER(TRIM(${stateName}))
    LIMIT 1
  `
  const row = rows[0]
  if (!row) return null

  return {
    ok: true,
    found: true,
    food: row.is_food_enabled,
    parcel: row.is_parcel_enabled,
    ride: row.is_ride_enabled,
    pincode: null,
    stateName: stateName.trim(),
    resolvedLevel: 'state',
  }
}

async function resolveStateNameFromCoords(
  lat: number,
  lng: number
): Promise<string | null> {
  const sql = getSql()
  if (!sql) return null
  try {
    // Coordinates live on post_offices (pincodes has NO latitude/longitude —
    // the old query failed on every call with "column p.latitude does not
    // exist"). Walk post_office → division → district → region → state.
    //
    // Majority vote over the 15 nearest offices, not the single nearest: India
    // Post coordinates are noisy, and nearest-one put Mumbai in MADHYA PRADESH.
    // Verified on prod data: Panipat, Kolkata, Mumbai, Thane, Pune, Bengaluru,
    // Delhi, Gurugram, Noida, Hyderabad, Chennai all resolve correctly. The
    // ±0.5° box keeps the scan cheap (no coordinate index on post_offices).
    const rows = await sql<{ state_name: string }[]>`
      SELECT state_name
      FROM (
        SELECT
          s.name AS state_name,
          row_number() OVER (
            ORDER BY ((po.latitude::float8 - ${lat}) * (po.latitude::float8 - ${lat})
                    + (po.longitude::float8 - ${lng}) * (po.longitude::float8 - ${lng}))
          ) AS rn
        FROM post_offices po
        JOIN divisions dv ON dv.id = po.division_id
        JOIN districts d ON d.id = dv.district_id
        JOIN regions r ON r.id = d.region_id
        JOIN states s ON s.id = r.state_id
        WHERE po.latitude BETWEEN ${lat - 0.5} AND ${lat + 0.5}
          AND po.longitude BETWEEN ${lng - 0.5} AND ${lng + 0.5}
        ORDER BY rn
        LIMIT 15
      ) near
      GROUP BY state_name
      ORDER BY count(*) DESC, min(rn)
      LIMIT 1
    `
    return rows[0]?.state_name?.trim() || null
  } catch (err) {
    console.warn('[resolveGeoServiceAvailability] coords→state failed:', err)
    return null
  }
}

/** Resolve FOOD / RIDE / PARCEL from Postgres (same RPC as backend). */
export async function resolveGeoServiceAvailabilityFromDb(args: {
  pincode?: string | null
  state?: string | null
  lat?: number | null
  lng?: number | null
}): Promise<GeoServiceAvailabilityPayload | null> {
  if (!isCustomersDbConfigured()) return null

  const pincode = args.pincode?.trim() || ''
  const state = args.state?.trim() || ''
  const lat = args.lat != null && Number.isFinite(args.lat) ? args.lat : null
  const lng = args.lng != null && Number.isFinite(args.lng) ? args.lng : null

  let base: GeoServiceAvailabilityPayload | null = null

  // Coords win over a loose pincode/state name: the nearest office row is the
  // Geo & coverage toggle for this pin (including a district that was switched on).
  if (lat != null && lng != null) {
    const fromOffice = await resolveFromNearestPostOffice(lat, lng)
    if (fromOffice) base = fromOffice
  }

  if (!base && pincode) {
    const fromPincode = await resolveFromPincodeRpc({
      pincode,
      lat,
      lng,
    })
    if (fromPincode) base = fromPincode
  }

  if (!base && state) {
    const fromState = await resolveFromStateName(state)
    if (fromState) base = fromState
  }

  // Truncated display names (e.g. "Hisua Nawada Bi...") may miss the state token —
  // fall back to nearest pincode → state when coords are present.
  if (!base && lat != null && lng != null) {
    const inferred = await resolveStateNameFromCoords(lat, lng)
    if (inferred) {
      const fromCoords = await resolveFromStateName(inferred)
      if (fromCoords) base = fromCoords
    }
  }

  if (!base) return null

  try {
    const { applyPreventToGeoFlags } = await import('./preventServices')
    const merged = await applyPreventToGeoFlags({
      food: base.food,
      parcel: base.parcel,
      ride: base.ride,
      lat,
      lng,
    })
    return { ...base, ...merged }
  } catch {
    return base
  }
}

export const GEO_SERVICES_OPEN_FALLBACK: GeoServiceAvailabilityPayload = {
  ok: true,
  found: false,
  food: true,
  ride: true,
  parcel: false,
  pincode: null,
  stateName: null,
  resolvedLevel: null,
}
