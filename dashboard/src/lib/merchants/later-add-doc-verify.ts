export type LaterAddVerifyOutcome =
  | { outcome: "verified"; verifiedData?: Record<string, unknown> }
  | { outcome: "digilocker"; url: string }
  | { outcome: "manual"; reason?: string }
  | { outcome: "failed"; error: string };

export function dashboardDigilockerRedirectUrl(): string {
  if (typeof window === "undefined") {
    return "https://control.gatimitra.com/dashboard/digilocker-return";
  }
  try {
    const u = new URL("/dashboard/digilocker-return", window.location.origin);
    u.protocol = "https:";
    u.searchParams.set("return", window.location.href);
    return u.toString();
  } catch {
    return "https://control.gatimitra.com/dashboard/digilocker-return";
  }
}

export async function postDashboardDocVerify(opts: {
  storeInternalId: number;
  docKind: "pan" | "gstin" | "aadhaar";
  pan?: string;
  gstin?: string;
  redirectUrl?: string;
}): Promise<LaterAddVerifyOutcome> {
  const body: Record<string, unknown> = {
    storeInternalId: opts.storeInternalId,
    docKind: opts.docKind,
  };
  if (opts.docKind === "pan") body.pan = opts.pan;
  if (opts.docKind === "gstin") body.gstin = opts.gstin;
  if (opts.docKind === "aadhaar") body.redirectUrl = opts.redirectUrl || dashboardDigilockerRedirectUrl();

  const res = await fetch("/api/onboarding/verify-document", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    return { outcome: "failed", error: "Couldn't verify right now. Wait a moment and try again." };
  }
  const outcome = String(data?.outcome || "");
  if (outcome === "verified") {
    return {
      outcome: "verified",
      verifiedData: (data.verifiedData as Record<string, unknown>) || undefined,
    };
  }
  if (outcome === "digilocker" && data?.url) {
    return { outcome: "digilocker", url: String(data.url) };
  }
  if (outcome === "manual") {
    return { outcome: "manual", reason: typeof data?.reason === "string" ? data.reason : undefined };
  }
  return {
    outcome: "failed",
    error: String(data?.error || data?.reason || "Document could not be verified."),
  };
}

export async function pollDashboardAadhaarStatus(storeId: number | string): Promise<{
  verified: boolean;
  verifiedData: Record<string, unknown> | null;
}> {
  const res = await fetch(
    `/api/onboarding/verify-document/status?storeId=${encodeURIComponent(String(storeId))}&docKind=aadhaar`,
    { credentials: "include" }
  );
  const data = await res.json().catch(() => ({}));
  return {
    verified: !!data?.verified,
    verifiedData: data?.verifiedData && typeof data.verifiedData === "object" ? data.verifiedData : null,
  };
}

export async function fetchMerchantDocumentsRow(
  storeId: number
): Promise<Record<string, unknown> | null> {
  const res = await fetch(`/api/merchant/stores/${storeId}/documents`, { credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) return null;
  return data.row && typeof data.row === "object" ? (data.row as Record<string, unknown>) : null;
}
