/**
 * Browser helper for GET /api/riders/lookup (server-side, staff-only rider search).
 * Returns `{ data, error }` like a Supabase query so screens keep their handling.
 */
export type RiderLookupMode = "simple" | "dashboard";
export type RiderLookupFields = "basic" | "summary" | "full";

/** fields=basic */
export type RiderLookupBasicRow = { id: number; name: string | null; mobile: string };
/** fields=summary */
export type RiderLookupSummaryRow = RiderLookupBasicRow & {
  city: string | null;
  state: string | null;
  status: string;
  onboarding_stage: string;
  kyc_status: string;
};

export async function lookupRiders<T = Record<string, unknown>>(
  value: string,
  opts: { mode: RiderLookupMode; fields: RiderLookupFields; limit?: number }
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const params = new URLSearchParams({
    q: value,
    mode: opts.mode,
    fields: opts.fields,
    limit: String(opts.limit ?? 1),
  });
  try {
    const res = await fetch(`/api/riders/lookup?${params.toString()}`, {
      credentials: "include",
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as
      | { success?: boolean; data?: T[]; error?: string }
      | null;
    if (!res.ok || !json?.success) {
      return { data: null, error: { message: json?.error || `Rider search failed (${res.status})` } };
    }
    return { data: Array.isArray(json.data) ? json.data : [], error: null };
  } catch (e) {
    return { data: null, error: { message: e instanceof Error ? e.message : "Rider search failed" } };
  }
}
