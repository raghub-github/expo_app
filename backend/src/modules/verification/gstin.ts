const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOOKALIKE: Record<string, string> = { I: "1", "1": "I", O: "0", "0": "O" };

export function gstinChecksumValid(raw: string): boolean {
  const gstin = String(raw || "").trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(gstin)) return false;
  let factor = 2;
  let sum = 0;
  for (let i = gstin.length - 2; i >= 0; i -= 1) {
    const codePoint = GSTIN_CHARS.indexOf(gstin[i]!);
    if (codePoint < 0) return false;
    let digit = factor * codePoint;
    factor = factor === 2 ? 1 : 2;
    digit = Math.floor(digit / 36) + (digit % 36);
    sum += digit;
  }
  const check = (36 - (sum % 36)) % 36;
  return GSTIN_CHARS[check] === gstin[14];
}

/** Checksum-valid GSTINs that differ from `raw` only by I/1 or O/0. */
export function gstinChecksumLookalikes(raw: string): string[] {
  const gstin = String(raw || "").trim().toUpperCase();
  const found = new Set<string>();
  const walk = (index: number, current: string) => {
    if (index === current.length) {
      if (current !== gstin && gstinChecksumValid(current)) found.add(current);
      return;
    }
    walk(index + 1, current);
    const alt = LOOKALIKE[current[index] ?? ""];
    if (!alt) return;
    walk(index + 1, current.slice(0, index) + alt + current.slice(index + 1));
  };
  if (gstin.length === 15) walk(0, gstin);
  return [...found];
}

export function cashfreeGstinMissing(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const rec = body as Record<string, unknown>;
  const message = String(rec.message ?? "").toLowerCase();
  if (message.includes("doesn't exist") || message.includes("does not exist")) return true;
  return rec.valid === false && !String(rec.legal_name_of_business ?? "").trim();
}
