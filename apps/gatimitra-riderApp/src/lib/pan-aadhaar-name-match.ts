/**
 * PAN ↔ Aadhaar name match (mirrors backend panAadhaarNamesMatch).
 * Exact normalized equality or identical token sets — extra/missing names fail.
 */

export function normalizePersonName(name: string | null | undefined): string {
  if (name == null || typeof name !== "string") return "";
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ");
}

function tokenize(name: string): string[] {
  return normalizePersonName(name)
    .split(" ")
    .filter((t) => t.length > 1);
}

export function panAadhaarNamesMatch(
  panName: string | null | undefined,
  aadhaarName: string | null | undefined,
): boolean {
  const na = normalizePersonName(panName);
  const nb = normalizePersonName(aadhaarName);
  if (!na || !nb) return false;
  if (na === nb) return true;

  const ta = tokenize(na);
  const tb = tokenize(nb);
  if (ta.length === 0 || tb.length === 0) return false;
  if (ta.length !== tb.length) return false;

  const setB = new Set(tb);
  for (const t of ta) {
    if (!setB.has(t)) return false;
  }
  return true;
}

export function pickPanHolderName(details: Record<string, unknown> | null | undefined): string {
  if (!details) return "";
  return String(
    details.registered_name ??
      details.pan_name ??
      details.pan_holder_name ??
      details.name ??
      details.full_name ??
      details.holder_name ??
      "",
  ).trim();
}

/**
 * Soft person-name match for RC owner ↔ Aadhaar (allows containment / token overlap).
 */
function maskedPersonNameFits(masked: string, full: string): boolean {
  if (!masked.includes("*")) return false;
  const left = masked.trim().toUpperCase().replace(/\s+/g, " ").split(" ");
  const right = full.trim().toUpperCase().replace(/\s+/g, " ").split(" ");
  if (left.length !== right.length) return false;
  return left.every((part, index) => {
    const target = right[index] ?? "";
    if (part.length !== target.length) return false;
    for (let i = 0; i < part.length; i += 1) {
      if (part[i] !== "*" && part[i] !== target[i]) return false;
    }
    return true;
  });
}

function sameLetters(a: string, b: string): boolean {
  const left = a.toLowerCase().replace(/[^a-z]/g, "");
  const right = b.toLowerCase().replace(/[^a-z]/g, "");
  return left.length >= 3 && left === right;
}

export function softPersonNamesMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const rawA = String(a || "").trim();
  const rawB = String(b || "").trim();
  if (sameLetters(rawA, rawB)) return true;
  if (rawA && rawB && (maskedPersonNameFits(rawA, rawB) || maskedPersonNameFits(rawB, rawA))) return true;
  const na = normalizePersonName(a);
  const nb = normalizePersonName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  const ta = new Set(tokenize(na));
  const tb = new Set(tokenize(nb));
  if (ta.size === 0 || tb.size === 0) return false;
  let overlap = 0;
  for (const t of ta) {
    if (tb.has(t)) overlap += 1;
  }
  const denom = Math.max(ta.size, tb.size);
  return overlap / denom >= 0.7;
}

export function pickDlHolderName(details: Record<string, unknown> | null | undefined): string {
  if (!details) return "";
  const candidates = [
    details.name,
    details.holder_name,
    details.registered_name,
    details.full_name,
    details.dl_name,
  ].map((value) => String(value ?? "").trim());
  return candidates.find((value) => value && !value.includes("*")) || candidates.find(Boolean) || "";
}

export function pickRcOwnerName(details: Record<string, unknown> | null | undefined): string {
  if (!details) return "";
  const nested =
    details.verifiedDetails && typeof details.verifiedDetails === "object"
      ? (details.verifiedDetails as Record<string, unknown>)
      : {};
  const candidates = [
    nested.owner,
    nested.owner_name,
    nested.name,
    details.owner,
    details.owner_name,
    details.registered_name,
    details.name,
  ].map((value) => String(value ?? "").trim());
  return candidates.find((value) => value && !value.includes("*")) || candidates.find(Boolean) || "";
}
