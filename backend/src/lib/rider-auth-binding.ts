/**
 * True only when the caller is a rider acting on their own record (`sub` = `usr_<riderId>`).
 * Customer (`GM…`) and merchant (parent id) tokens never qualify — a numeric merchant subject
 * must not be read as a rider id.
 */
export function isOwnRiderRequest(auth: { role?: string; sub?: string } | undefined, riderId: number): boolean {
  if (!auth || auth.role !== "rider") return false;
  if (!Number.isSafeInteger(riderId) || riderId <= 0) return false;
  const sub = String(auth.sub ?? "").trim();
  const m = /^usr_(\d+)$/i.exec(sub);
  const fromSub = m?.[1] ? Number(m[1]) : /^\d+$/.test(sub) ? Number(sub) : NaN;
  return fromSub === riderId;
}
