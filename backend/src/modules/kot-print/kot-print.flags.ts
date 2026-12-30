/**
 * KOT_PRINT_ENGINE=on enables the print API and the sweep. Off by default: the database trigger
 * (migration 0678) still records one job per acceptance, but nothing routes or prints until the
 * owner turns the engine on. Read per call so tests and a restart pick up changes.
 */
export function isKotPrintEngineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["on", "true", "1", "yes"].includes(String(env.KOT_PRINT_ENGINE ?? "").trim().toLowerCase());
}
