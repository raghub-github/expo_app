/**
 * Document printer for the operating system's print service (expo-print): Android print framework
 * / iOS AirPrint. It needs a person to confirm the dialog, and the OS does not report whether
 * paper came out, so a hand-over is reported as "sent, not confirmed".
 *
 * Outcome mapping (see @gatimitra/kot-print documentRunner):
 *   - rendering the PDF failed → { sent: false } (nothing left the device) → FAILED, safe to retry;
 *   - printAsync resolved → { sent: true } → TRANSPORT_WRITE_COMPLETED (staff confirm the paper);
 *   - printAsync rejected → thrown → OUTCOME_UNKNOWN. expo-print does not tell a cancelled dialog
 *     apart from a print-service error on every platform, so this is never guessed as "nothing
 *     printed". NOT VERIFIED on physical devices.
 */
import type { DocumentPrinter, DocumentPrintResult } from "@gatimitra/kot-print";

const PT_PER_MM = 72 / 25.4;
const PAGE_HEIGHT_PT = Math.round(297 * PT_PER_MM);

let inFlight = false;

export const systemDialogPrinter: DocumentPrinter = {
  async printDocument(doc): Promise<DocumentPrintResult> {
    if (inFlight) return { sent: false, reason: "PRINT_SERVICE_BUSY" };
    inFlight = true;
    try {
      const Print = await import("expo-print");
      let uri: string;
      try {
        // Render first (keeps the WebView alive for QR receipts; see lib/printHtml.ts).
        const file = await Print.printToFileAsync({ html: doc.html, width: Math.round(doc.paperWidthMm * PT_PER_MM), height: PAGE_HEIGHT_PT });
        uri = file.uri;
      } catch {
        return { sent: false, reason: "RENDER_FAILED" };
      }
      await Print.printAsync({ uri });
      return { sent: true };
    } finally {
      inFlight = false;
    }
  },
};
