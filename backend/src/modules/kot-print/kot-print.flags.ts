/**
 * KOT_PRINT_ENGINE=on enables the print API and the sweep. Off by default. While it is off no sweep
 * runs, so the database trigger (migration 0678) records no jobs either: it only records one while
 * kot_print_engine_state shows a sweep in the last 10 minutes. Read per call so tests and a restart
 * pick up changes.
 */
export function isKotPrintEngineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["on", "true", "1", "yes"].includes(String(env.KOT_PRINT_ENGINE ?? "").trim().toLowerCase());
}

/**
 * Which stores the engine serves while it is on (KOT_PRINT_STORES):
 *   "all"             → every store (returns null);
 *   "12,34" / "12 34" → only those merchant_stores ids;
 *   unset, empty or anything invalid → no store at all (returns []), so turning the engine on never
 *   starts platform-wide printing by accident. The sweep writes this into kot_print_engine_state on
 *   every run; the acceptance trigger, the reconcile and the API all obey it.
 */
export function kotPrintStoreIds(env: NodeJS.ProcessEnv = process.env): number[] | null {
  const raw = String(env.KOT_PRINT_STORES ?? "").trim();
  if (raw.toLowerCase() === "all") return null;
  if (!raw) return [];
  const ids: number[] = [];
  for (const token of raw.split(/[\s,]+/).filter(Boolean)) {
    if (!/^[1-9][0-9]{0,15}$/.test(token)) return [];
    const n = Number(token);
    if (!Number.isSafeInteger(n)) return [];
    if (!ids.includes(n)) ids.push(n);
  }
  return ids;
}

/** Engine on and this store in KOT_PRINT_STORES. */
export function isKotPrintEnabledForStore(storeId: number, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isKotPrintEngineEnabled(env)) return false;
  const ids = kotPrintStoreIds(env);
  return ids === null || ids.includes(storeId);
}
