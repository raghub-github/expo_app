/**
 * Money formatting. Imported ONLY by the manager ticket (managerTicket.ts) and the manager HTML.
 * A test asserts the kitchen ticket modules never import this file.
 *
 * "Rs" rather than the rupee sign: ESC/POS text mode prints from single-byte code pages, none of
 * which reliably contain U+20B9 across printer models.
 */
export function formatPaise(paise: number): string {
  const p = Math.round(Number.isFinite(paise) ? paise : 0);
  const neg = p < 0;
  const abs = Math.abs(p);
  const rupees = Math.floor(abs / 100);
  const rest = abs % 100;
  const body = rest === 0 ? String(rupees) : `${rupees}.${String(rest).padStart(2, "0")}`;
  return `${neg ? "-" : ""}Rs ${body}`;
}

export function paymentLine(method: string | null, status: string | null): string {
  const m = String(method ?? "").trim().toLowerCase();
  const s = String(status ?? "").trim().toLowerCase();
  const methodLabel =
    m === "cod" || m === "cash" ? "Cash on delivery" : m === "online" || m === "upi" || m === "card" || m === "prepaid" ? "Online" : m ? m.replace(/_/g, " ") : "";
  const paid = s === "completed" || s === "paid" || s === "captured" || s === "success";
  if (!methodLabel) return paid ? "Paid" : "";
  if (methodLabel === "Cash on delivery") return "Cash on delivery - collect";
  return paid ? `${methodLabel} - paid` : `${methodLabel} - ${s || "pending"}`;
}
