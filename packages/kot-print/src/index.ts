export type {
  KotPrintPayload,
  KotLineItem,
  KotCustomizationLine,
  KotCustomizationKind,
  ThermalPrinterWidthMm,
  KotPrintSpec,
} from "./types";
export { resolveKotPrintSpec } from "./types";
export { buildKotHtml, buildKotTicketsHtml, deriveCrnFromOrderId, isKotSelfPickupOrderType, toKitchenKotPayload } from "./buildKotHtml";
export type { KotHtmlTicket } from "./buildKotHtml";
export { pickupTokenToQrDataUri, pickupTokenToQrMatrix, pickupTokenToQrTableHtml } from "./qr";
export { formatKotRestaurantAddress, normalizeThermalPrinterWidthMm } from "./format";
export type { KotAddressInput } from "./format";
export { getUtensilsCustomerLabel } from "./orderUtensilsLabel";

// Print engine: immutable ticket snapshot, MANAGER + KITCHEN tickets, ESC/POS, device job runner.
export * from "./engine";
