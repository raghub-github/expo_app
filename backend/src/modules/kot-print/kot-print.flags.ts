/**
 * KOT_PRINT_ENGINE=on enables the print API and the sweep. Off by default. While it is off no sweep
 * runs, so the database trigger (migration 0678) records no jobs either: it only records one while
 * kot_print_engine_state shows a sweep in the last 10 minutes. Read per call so tests and a restart
 * pick up changes.
 */
export function isKotPrintEngineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["on", "true", "1", "yes"].includes(String(env.KOT_PRINT_ENGINE ?? "").trim().toLowerCase());
}
