import type { MerchantDocRequirement } from '@/lib/merchant-onboarding-docs';
import { fallbackDocsForStoreType } from '@/lib/merchant-onboarding-docs';
import type { MerchantDocumentPrefix } from '@/lib/merchantLicenseExpiry';

export const PARTNER_ADDABLE_DOC_PREFIXES: MerchantDocumentPrefix[] = [
  'pan',
  'gst',
  'aadhaar',
  'fssai',
  'drug_license',
  'trade_license',
  'shop_establishment',
  'udyam',
  'pharmacist_certificate',
  'pharmacy_council_registration',
  'other',
];

export const PARTNER_ADDABLE_DOC_LABELS: Record<MerchantDocumentPrefix, string> = {
  pan: 'PAN',
  gst: 'GST',
  aadhaar: 'Aadhaar',
  fssai: 'FSSAI',
  drug_license: 'Drug license',
  trade_license: 'Trade license',
  shop_establishment: 'Shop establishment',
  udyam: 'Udyam',
  pharmacist_certificate: 'Pharmacist certificate',
  pharmacy_council_registration: 'Pharmacy council registration',
  other: 'Other document',
};

const CATALOG_CODE_TO_PREFIX: Record<string, MerchantDocumentPrefix> = {
  PAN: 'pan',
  GST: 'gst',
  AADHAAR: 'aadhaar',
  AADHAR: 'aadhaar',
  FSSAI: 'fssai',
  TRADE_LICENSE: 'trade_license',
  SHOP_ACT: 'shop_establishment',
  SHOP_ESTABLISHMENT: 'shop_establishment',
  UDYAM: 'udyam',
  RETAIL_DRUG_LICENSE: 'drug_license',
  WHOLESALE_DRUG_LICENSE: 'drug_license',
  DRUG_LICENSE: 'drug_license',
  PHARMACIST_CERTIFICATE: 'pharmacist_certificate',
  STATE_PHARMACY_COUNCIL_PROOF: 'pharmacy_council_registration',
  PHARMACY_COUNCIL_REGISTRATION: 'pharmacy_council_registration',
  OTHER: 'other',
  OTHERS: 'other',
};

const EXPIRY_REQUIRED = new Set<MerchantDocumentPrefix>([
  'fssai',
  'trade_license',
  'shop_establishment',
  'drug_license',
  'pharmacist_certificate',
  'pharmacy_council_registration',
  'other',
]);

export function catalogCodeToPartnerDocPrefix(code: string): MerchantDocumentPrefix | null {
  const key = String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return CATALOG_CODE_TO_PREFIX[key] ?? null;
}

export function partnerDocRequiresExpiry(prefix: MerchantDocumentPrefix): boolean {
  return EXPIRY_REQUIRED.has(prefix);
}

function readTrimmed(doc: Record<string, unknown> | null | undefined, key: string): string {
  if (!doc) return '';
  const v = doc[key];
  return v == null ? '' : String(v).trim();
}

export function partnerDocHasData(
  doc: Record<string, unknown> | null | undefined,
  prefix: MerchantDocumentPrefix
): boolean {
  return !!(
    readTrimmed(doc, `${prefix}_document_number`) || readTrimmed(doc, `${prefix}_document_url`)
  );
}

export function applicablePartnerDocPrefixes(
  catalog: MerchantDocRequirement[] | null | undefined,
  storeType?: string | null
): MerchantDocumentPrefix[] {
  const source =
    catalog && catalog.length > 0 ? catalog : fallbackDocsForStoreType(storeType || 'RESTAURANT');
  const out: MerchantDocumentPrefix[] = [];
  const seen = new Set<MerchantDocumentPrefix>();
  for (const row of source) {
    const prefix = catalogCodeToPartnerDocPrefix(row.code);
    if (!prefix || seen.has(prefix)) continue;
    seen.add(prefix);
    out.push(prefix);
  }
  return out;
}

export function listMissingPartnerLegalDocs(opts: {
  documents: Record<string, unknown> | null | undefined;
  catalog?: MerchantDocRequirement[] | null;
  storeType?: string | null;
}): { prefix: MerchantDocumentPrefix; label: string; optional: boolean }[] {
  const catalog =
    opts.catalog && opts.catalog.length > 0
      ? opts.catalog
      : fallbackDocsForStoreType(opts.storeType || 'RESTAURANT');
  const mandatory = new Set<MerchantDocumentPrefix>();
  for (const row of catalog) {
    const prefix = catalogCodeToPartnerDocPrefix(row.code);
    if (prefix && row.isMandatory) mandatory.add(prefix);
  }
  return applicablePartnerDocPrefixes(catalog, opts.storeType)
    .filter((prefix) => !partnerDocHasData(opts.documents, prefix))
    .map((prefix) => ({
      prefix,
      label: PARTNER_ADDABLE_DOC_LABELS[prefix],
      optional: !mandatory.has(prefix),
    }));
}
