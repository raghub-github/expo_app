/**
 * Dispatch ledger on disk (documentDirectory), so a print that was in progress when the app was
 * killed is reported as OUTCOME_UNKNOWN on the next start instead of being printed again.
 * One small JSON file; every write replaces it. Holds job ids and ticket names only.
 */
import * as FileSystem from "expo-file-system/legacy";
import type { DispatchLedger, LedgerEntry } from "@gatimitra/kot-print";

const FILE = "gm_kot_dispatch_ledger_v1.json";

export class FileLedger implements DispatchLedger {
  private cache: Record<string, LedgerEntry> | null = null;
  private writing: Promise<void> = Promise.resolve();

  private uri(): string | null {
    const base = FileSystem.documentDirectory;
    return base ? `${base}${FILE}` : null;
  }

  private async load(): Promise<Record<string, LedgerEntry>> {
    if (this.cache) return this.cache;
    const uri = this.uri();
    let data: Record<string, LedgerEntry> = {};
    if (uri) {
      try {
        const info = await FileSystem.getInfoAsync(uri);
        if (info.exists) data = JSON.parse(await FileSystem.readAsStringAsync(uri)) as Record<string, LedgerEntry>;
      } catch {
        data = {};
      }
    }
    this.cache = data && typeof data === "object" ? data : {};
    return this.cache;
  }

  private async persist(): Promise<void> {
    const uri = this.uri();
    if (!uri || !this.cache) return;
    const body = JSON.stringify(this.cache);
    // Serialise writes; each one must land before the caller goes on (crash safety).
    this.writing = this.writing.then(() => FileSystem.writeAsStringAsync(uri, body)).catch(() => undefined);
    await this.writing;
  }

  async get(jobId: string): Promise<LedgerEntry | null> {
    return (await this.load())[jobId] ?? null;
  }

  async set(jobId: string, entry: LedgerEntry): Promise<void> {
    (await this.load())[jobId] = JSON.parse(JSON.stringify(entry)) as LedgerEntry;
    await this.persist();
  }

  async entries(): Promise<Array<[string, LedgerEntry]>> {
    return Object.entries(await this.load());
  }

  async remove(jobId: string): Promise<void> {
    const d = await this.load();
    if (!(jobId in d)) return;
    delete d[jobId];
    await this.persist();
  }
}

export const kotDispatchLedger = new FileLedger();
