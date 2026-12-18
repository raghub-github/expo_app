import api from "./api";
import type { ParcelVehicleCategoryCode } from "@/features/parcel/parcelGuidelinesConfig";

const PARCEL_PREFIX = "/v1/parcel";

export type ParcelFareQuote = {
  eligible: boolean;
  baseFare: number;
  distanceFare: number;
  finalFare: number;
  pricingGeoLevel: string | null;
  pricingGeoRefId: string | null;
};

export type ParcelFareQuoteBatchResult =
  | { ok: true; quotes: Record<string, ParcelFareQuote> }
  | { ok: false; error: string; code?: string };

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; name?: string; message?: string };
  return (
    e.code === "ERR_CANCELED" ||
    e.name === "CanceledError" ||
    e.name === "AbortError" ||
    String(e.message ?? "").toLowerCase().includes("canceled")
  );
}

/** One round-trip for parcel fares across vehicle categories (geo slabs). */
export async function getParcelFareQuoteBatch(params: {
  pickupLat: number;
  pickupLng: number;
  /** Drop point — lets the server route the exact trip it will charge. */
  dropLat?: number;
  dropLng?: number;
  /** The app's own route km — a hint; the server prices its own route when drop is sent. */
  tripKm: number;
  vehicleTypes: ParcelVehicleCategoryCode[];
  pickupPincode?: string;
  pickupState?: string;
  /** Applied to PARCEL billing charge rules (cash / online). */
  paymentMode?: "cash" | "cod" | "online" | null;
  signal?: AbortSignal;
}): Promise<ParcelFareQuoteBatchResult> {
  try {
    const { signal: _signal, ...body } = params;
    const { data } = await api.post<{
      ok: true;
      quotes: Record<
        string,
        | {
            ok: true;
            eligible: boolean;
            baseFare: number;
            distanceFare: number;
            finalFare: number;
            pricingGeoLevel: string | null;
            pricingGeoRefId: string | null;
          }
        | { ok: false; code: string; message: string }
      >;
    // Match ride quote-batch — long hangs left the book card stuck on "—" under DB load.
    }>(`${PARCEL_PREFIX}/quote-batch`, body, { signal: params.signal, timeout: 12_000 });

    if (!data?.ok || !data.quotes) return { ok: false, error: "Quote batch unavailable" };

    const quotes: Record<string, ParcelFareQuote> = {};
    for (const [code, raw] of Object.entries(data.quotes)) {
      if (!raw || typeof raw !== "object") continue;
      if ((raw as { ok?: boolean }).ok === false) continue;
      const q = raw as {
        eligible: boolean;
        baseFare: number;
        distanceFare: number;
        finalFare: number;
        pricingGeoLevel: string | null;
        pricingGeoRefId: string | null;
      };
      if (!q.eligible || !(q.finalFare > 0)) continue;
      quotes[code] = {
        eligible: q.eligible,
        baseFare: q.baseFare,
        distanceFare: q.distanceFare,
        finalFare: q.finalFare,
        pricingGeoLevel: q.pricingGeoLevel ?? null,
        pricingGeoRefId: q.pricingGeoRefId ?? null,
      };
    }

    return { ok: true, quotes };
  } catch (err: unknown) {
    if (isAbortError(err)) return { ok: false, error: "aborted", code: "ABORTED" };
    const axiosErr = err as {
      code?: string;
      message?: string;
      response?: { data?: { error?: string; code?: string }; status?: number };
    };
    const message =
      axiosErr.response?.data?.error ??
      (axiosErr.code === "ECONNABORTED" || /timeout/i.test(String(axiosErr.message ?? ""))
        ? "Quote timed out"
        : /network/i.test(String(axiosErr.message ?? ""))
          ? "Network Error"
          : "Could not fetch parcel fare");
    const code =
      axiosErr.response?.data?.code ??
      (axiosErr.code === "ECONNABORTED" ? "ECONNABORTED" : undefined);
    return { ok: false, error: message, code };
  }
}
