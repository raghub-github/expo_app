/**
 * Rider display name comes from a verified Aadhaar document when the profile
 * name was never copied onto riders.name.
 */

export type AadhaarNameDoc = {
  docType?: string | null;
  verified?: boolean | null;
  verificationStatus?: string | null;
  extractedName?: string | null;
  metadata?: unknown;
  extractedDataSummary?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function cleanName(value: unknown): string {
  const name = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length < 2) return "";
  if (/^\d+$/.test(name)) return "";
  return name;
}

export function isAadhaarDocType(docType: string | null | undefined): boolean {
  const type = String(docType || "")
    .trim()
    .toLowerCase();
  return type === "aadhaar" || type.startsWith("aadhaar");
}

export function isAadhaarDocumentVerified(doc: AadhaarNameDoc): boolean {
  if (doc.verified === true) return true;
  const status = String(doc.verificationStatus || "")
    .trim()
    .toLowerCase();
  return status === "approved" || status === "auto_verified";
}

export function readAadhaarDocumentName(doc: AadhaarNameDoc | null | undefined): string {
  if (!doc) return "";
  const meta = asRecord(doc.metadata);
  const details = asRecord(meta.verifiedDetails);
  const cashfree = asRecord(meta.cashfreeVerifiedData);
  const summary = asRecord(doc.extractedDataSummary);
  const summaryData = asRecord(summary.verifiedData);
  const userDetails = asRecord(meta.user_details ?? summaryData.user_details);

  return (
    cleanName(doc.extractedName) ||
    cleanName(meta.fullName) ||
    cleanName(meta.name) ||
    cleanName(details.name) ||
    cleanName(details.full_name) ||
    cleanName(details.holder_name) ||
    cleanName(cashfree.name) ||
    cleanName(cashfree.full_name) ||
    cleanName(summaryData.name) ||
    cleanName(summaryData.full_name) ||
    cleanName(summaryData.holder_name) ||
    cleanName(userDetails.name) ||
    cleanName(userDetails.full_name) ||
    ""
  );
}

export function resolveRiderNameFromVerifiedAadhaar(args: {
  profileName?: string | null;
  documents?: AadhaarNameDoc[] | null;
}): string | null {
  const profile = cleanName(args.profileName);
  if (profile) return profile;

  for (const doc of args.documents ?? []) {
    if (!isAadhaarDocType(doc.docType)) continue;
    if (!isAadhaarDocumentVerified(doc)) continue;
    const name = readAadhaarDocumentName(doc);
    if (name) return name;
  }
  return null;
}
