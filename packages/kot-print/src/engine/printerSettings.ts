/**
 * Printer settings as people see them: the choices offered, which printer prints when none is
 * chosen, and the audit line of one print attempt. Shared by the Partner Site and the Merchant
 * App so both say the same. Pure functions, no platform code.
 */
import type { PrinterProfile } from "./nativeSupport";

export type Choice<T> = { value: T; label: string };

export const DARKNESS_CHOICES: readonly Choice<number>[] = [
  { value: -2, label: "Lightest" },
  { value: -1, label: "Light" },
  { value: 0, label: "Printer's own" },
  { value: 1, label: "Dark" },
  { value: 2, label: "Darker" },
  { value: 3, label: "Darkest" },
];
/** Printers understand one of two darkness commands; the wrong one is ignored by the printer. */
export const DARKNESS_METHOD_CHOICES: readonly Choice<PrinterProfile["densityCommand"]>[] = [
  { value: "GS_K", label: "Method A" },
  { value: "ESC_7", label: "Method B" },
];
export const FEED_CHOICES: readonly Choice<number | null>[] = [
  { value: null, label: "Automatic" },
  { value: 0, label: "None" },
  { value: 2, label: "2 lines" },
  { value: 4, label: "4 lines" },
  { value: 6, label: "6 lines" },
  { value: 8, label: "8 lines" },
];
export const CUT_CHOICES: readonly Choice<PrinterProfile["cut"]>[] = [
  { value: "full", label: "Full cut" },
  { value: "partial", label: "Partial cut" },
  { value: "none", label: "No cutter" },
];
export const TEXT_CHOICES: readonly Choice<boolean>[] = [
  { value: true, label: "All languages (Indian languages as images)" },
  { value: false, label: "English letters only (faster)" },
];
export const COPY_CHOICES: readonly Choice<number>[] = [1, 2, 3].map((n) => ({ value: n, label: String(n) }));

export const TICKET_LABEL: Record<string, string> = { MANAGER: "Merchant ticket", KITCHEN: "Kitchen ticket" };
export const ticketNames = (tickets: readonly string[]): string => tickets.map((t) => TICKET_LABEL[t] ?? t).join(", ");

type PickablePrinter = { id: number; hostDeviceId: number; connectionType: string; status: string; hostOnline: boolean; lastConnectedAt?: string | null };

/**
 * With no default printer chosen, tickets go to the printer that connected most recently and is
 * connected now; a printer whose device may print every order, and a direct printer, come before
 * one that needs approval or a print dialog. Same rule as pickConnectedPrinter() on the server,
 * for display only.
 */
export function printerUsedWithoutDefault<P extends PickablePrinter>(
  printers: readonly P[],
  devices: readonly { id: number; remotePrintAllowed: boolean }[] = [],
): P | null {
  const allowed = new Set(devices.filter((d) => d.remotePrintAllowed).map((d) => d.id));
  const rank = (p: P) => (allowed.has(p.hostDeviceId) ? 2 : 0) + (p.connectionType === "SYSTEM_DIALOG" || p.connectionType === "BROWSER" ? 0 : 1);
  const at = (p: P) => (p.lastConnectedAt ? Date.parse(p.lastConnectedAt) || 0 : 0);
  return (
    printers
      .filter((p) => p.hostOnline && p.status === "CONNECTED" && p.connectionType !== "SIMULATED")
      .sort((a, b) => rank(b) - rank(a) || at(b) - at(a) || a.id - b.id)[0] ?? null
  );
}

export type JobAttempt = {
  attemptNo: number;
  deviceId: number | null;
  deviceName: string | null;
  printerId: number | null;
  printerName: string | null;
  transport: string | null;
  ticketsRequested: string[];
  ticketsDone: string[];
  state: string;
  errorCode: string | null;
  errorMessage: string | null;
  claimedAt: string | null;
  sendStartedAt: string | null;
  finishedAt: string | null;
};

/** One attempt in a line: who tried, on which printer, when, and what came of it. */
export function describeAttempt(a: JobAttempt, time: (iso: string) => string): string {
  const done = a.ticketsDone.length ? `printed: ${ticketNames(a.ticketsDone)}` : "nothing confirmed printed";
  return [
    `Attempt ${a.attemptNo}`,
    `${a.deviceName ?? "Device"}${a.deviceId != null ? ` #${a.deviceId}` : ""}`,
    `${a.printerName ?? "Printer"}${a.printerId != null ? ` #${a.printerId}` : ""}${a.transport ? ` (${a.transport.toLowerCase().replace(/_/g, " ")})` : ""}`,
    a.claimedAt ? `taken ${time(a.claimedAt)}` : null,
    a.sendStartedAt ? `sending ${time(a.sendStartedAt)}` : null,
    a.finishedAt ? `finished ${time(a.finishedAt)}` : "not finished",
    done,
    a.errorCode ? `problem: ${a.errorMessage ?? a.errorCode}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
