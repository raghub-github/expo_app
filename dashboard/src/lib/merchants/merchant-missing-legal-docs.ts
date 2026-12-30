import type { MerchantDocRequirement } from "@/lib/merchant-onboarding-docs";
import { fallbackDocsForStoreType } from "@/lib/merchant-onboarding-docs";

export const MERCHANT_LEGAL_DOC_PREFIXES = [
  "pan",
  "gst",
  "aadhaar",
  "fssai",
  "drug_license",
  "trade_license",
  "shop_establishment",
  "udyam",
  "pharmacist_certificate",
  "pharmacy_council_registration",
  "other",
] as const;

export type MerchantLegalDocPrefix = (typeof MERCHANT_LEGAL_DOC_PREFIXES)[number];

export const MERCHANT_LEGAL_DOC_LABELS: Record<MerchantLegalDocPrefix, string> = {
  pan: "PAN",
  gst: "GST",
  aadhaar: "Aadhaar",
  fssai: "FSSAI",
  drug_license: "Drug license",
  trade_license: "Trade license",
  shop_establishment: "Shop establishment",
  udyam: "Udyam",
  pharmacist_certificate: "Pharmacist certificate",
  pharmacy_council_registration: "Pharmacy council registration",
  other: "Other document",
};

const CATALOG_CODE_TO_PREFIX: Record<string, MerchantLegalDocPrefix> = {
  PAN: "pan",
  GST: "gst",
  AADHAAR: "aadhaar",
  AADHAR: "aadhaar",
  FSSAI: "fssai",
  TRADE_LICENSE: "trade_license",
  SHOP_ACT: "shop_establishment",
  SHOP_ESTABLISHMENT: "shop_establishment",
  UDYAM: "udyam",
  RETAIL_DRUG_LICENSE: "drug_license",
  WHOLESALE_DRUG_LICENSE: "drug_license",
  DRUG_LICENSE: "drug_license",
  PHARMACIST_CERTIFICATE: "pharmacist_certificate",
  STATE_PHARMACY_COUNCIL_PROOF: "pharmacy_council_registration",
  PHARMACY_COUNCIL_REGISTRATION: "pharmacy_council_registration",
  OTHER: "other",
  OTHERS: "other",
};

const EXPIRY_REQUIRED_PREFIXES = new Set<MerchantLegalDocPrefix>([
  "fssai",
  "trade_license",
  "shop_establishment",
  "drug_license",
  "pharmacist_certificate",
  "pharmacy_council_registration",
  "other",
]);

export function isMerchantLegalDocPrefix(value: string): value is MerchantLegalDocPrefix {
  return (MERCHANT_LEGAL_DOC_PREFIXES as readonly string[]).includes(value);
}

export function catalogCodeToLegalDocPrefix(code: string): MerchantLegalDocPrefix | null {
  const key = String(code || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  return CATALOG_CODE_TO_PREFIX[key] ?? null;
}

export function merchantDocRequiresExpiry(prefix: MerchantLegalDocPrefix): boolean {
  return EXPIRY_REQUIRED_PREFIXES.has(prefix);
}

export function legalDocNumberKey(prefix: MerchantLegalDocPrefix): string {
  return `${prefix}_document_number`;
}

export function legalDocUrlKey(prefix: MerchantLegalDocPrefix): string {
  return `${prefix}_document_url`;
}

export function legalDocExpiryKey(prefix: MerchantLegalDocPrefix): string {
  return `${prefix}_expiry_date`;
}

function readTrimmed(doc: Record<string, unknown> | null | undefined, key: string): string {
  if (!doc) return "";
  const v = doc[key];
  return v == null ? "" : String(v).trim();
}

export function legalDocHasData(
  doc: Record<string, unknown> | null | undefined,
  prefix: MerchantLegalDocPrefix
): boolean {
  return !!(readTrimmed(doc, legalDocNumberKey(prefix)) || readTrimmed(doc, legalDocUrlKey(prefix)));
}

export function applicableLegalDocPrefixes(
  catalog: MerchantDocRequirement[] | null | undefined,
  storeType?: string | null
): MerchantLegalDocPrefix[] {
  const source =
    catalog && catalog.length > 0 ? catalog : fallbackDocsForStoreType(storeType || "RESTAURANT");
  const out: MerchantLegalDocPrefix[] = [];
  const seen = new Set<MerchantLegalDocPrefix>();
  for (const row of source) {
    const prefix = catalogCodeToLegalDocPrefix(row.code);
    if (!prefix || seen.has(prefix)) continue;
    seen.add(prefix);
    out.push(prefix);
  }
  return out;
}

export type MissingLegalDoc = {
  prefix: MerchantLegalDocPrefix;
  label: string;
  optional: boolean;
};

export function listMissingLegalDocs(opts: {
  documents: Record<string, unknown> | null | undefined;
  catalog?: MerchantDocRequirement[] | null;
  storeType?: string | null;
}): MissingLegalDoc[] {
  const catalog =
    opts.catalog && opts.catalog.length > 0
      ? opts.catalog
      : fallbackDocsForStoreType(opts.storeType || "RESTAURANT");
  const mandatory = new Set<MerchantLegalDocPrefix>();
  for (const row of catalog) {
    const prefix = catalogCodeToLegalDocPrefix(row.code);
    if (prefix && row.isMandatory) mandatory.add(prefix);
  }
  return applicableLegalDocPrefixes(catalog, opts.storeType)
    .filter((prefix) => !legalDocHasData(opts.documents, prefix))
    .map((prefix) => ({
      prefix,
      label: MERCHANT_LEGAL_DOC_LABELS[prefix],
      optional: !mandatory.has(prefix),
    }));
}
