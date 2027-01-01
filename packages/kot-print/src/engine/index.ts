export {
  KOT_SNAPSHOT_VERSION,
  KOT_TICKET_ORDER,
  KotSnapshotError,
  parseKotSnapshot,
  toKitchenTicketInput,
} from "./snapshot";
export type { KitchenTicketInput, KotSnapshotItem, KotSnapshotMoneyLine, KotSnapshotV1, KotTicketKind } from "./snapshot";
export { defaultColumnsForPaper, layoutTicket, renderTicketText, wrapText } from "./document";
export type { KotAlign, KotBlock, KotTicketDocument, TicketRenderOptions } from "./document";
export { buildKitchenTicket } from "./kitchenTicket";
export { buildManagerTicket } from "./managerTicket";
export {
  defaultEscPosCapabilities,
  encodeCut,
  encodeDensity,
  encodeSeparator,
  encodeTicketEscPos,
  qrBitmap,
  toPrinterAscii,
} from "./escpos";
export type { EscPosCapabilities, EscPosResult, MonoBitmap, TextRasterizer } from "./escpos";
export { buildTicketDocuments, copiesOf, renderEscPosBundle, renderTextBundle } from "./bundle";
export type { BundleOptions, TicketCopies, TicketPayload } from "./bundle";
export { renderTicketsHtml } from "./html";
export { PrinterError } from "./adapter";
export type {
  DiscoveredPrinter,
  PrinterAdapter,
  PrinterCapabilityReport,
  PrinterConnectionType,
  PrinterErrorCode,
  PrinterStatus,
} from "./adapter";
export { SimulatedPrinter } from "./simulatedPrinter";
export type { SimulatedFault, SimulatedPrinterOptions } from "./simulatedPrinter";
export {
  KotJobRunner,
  MemoryLedger,
  classifyDispatchFailure,
  finishDispatch,
  pruneLedger,
  recoverInterruptedDispatches,
  safeReport,
} from "./runner";
export { runDocumentJob } from "./documentRunner";
export {
  PRINTER_PROFILE_PRESETS,
  base64ToBytes,
  bytesToBase64,
  cellDots,
  confirmFromStatus,
  defaultPrinterProfile,
  effectivePrinterProfile,
  escPosStatusToPrinterStatus,
  isAllowedPrinterHost,
  isAllowedPrinterPort,
  isEscPosStatusByte,
  mapTransportErrorCode,
  normalisePrinterProfile,
  parseEscPosStatus,
  parseUsbPrinterPortStatus,
  profileToEscPosCaps,
} from "./nativeSupport";
export type { EscPosStatus, EscPosStatusRaw, PrinterProfile, PrinterProfilePreset } from "./nativeSupport";
export {
  COPY_CHOICES,
  CUT_CHOICES,
  DARKNESS_CHOICES,
  DARKNESS_METHOD_CHOICES,
  FEED_CHOICES,
  TEXT_CHOICES,
  TICKET_LABEL,
  describeAttempt,
  printerUsedWithoutDefault,
  ticketNames,
} from "./printerSettings";
export type { Choice, JobAttempt } from "./printerSettings";
export type { DocumentPrintResult, DocumentPrinter, DocumentRunnerDeps } from "./documentRunner";
export type {
  ClaimedJob,
  DeviceReport,
  DispatchLedger,
  DispatchOutcome,
  KotDeviceApi,
  LedgerEntry,
  ReportAck,
  RunResult,
  RunnerDeps,
} from "./runner";
