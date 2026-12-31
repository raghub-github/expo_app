/**
 * Rider activation rules (pure, no I/O). Shared by every backend path that can move a rider to
 * ACTIVE: tryActivateRiderIfEligible (payment / status hooks) and the onboarding-progress heal.
 *
 * The rule: a rider is activated only when
 *   - identity is verified (Aadhaar both sides or single, selfie, PAN when present),
 *   - every mandatory vehicle document is VERIFIED: a driving licence, an RC or rental proof,
 *     an EV or rental proof for EVs, and every document the vehicle type's catalog entry
 *     (rider_onboarding_vehicle_types.document_requirements.required_docs) lists,
 *   - the onboarding fee is paid,
 *   - no first-vehicle / KYC document is still waiting for manual review, and
 *   - in RIDER_ELIGIBILITY_MODE=enforce, the eligibility gate also passes.
 *
 * An onboarding soft-skip ("DL later") lets a rider continue the funnel; it is never a verified
 * document and never satisfies this rule.
 */

export type DocumentSide = "front" | "back";

export type ActivationDoc = {
  id: number;
  docType: string;
  verified?: boolean | null;
  metadata?: unknown;
};

export type FilesByDocId = Map<number, { side?: string | null }[]>;

const COMPOSITE_BASE_TYPES = new Set(["aadhaar", "dl"]);

function readSideVerification(
  metadata: unknown,
): Partial<Record<DocumentSide, { verified?: boolean; verificationStatus?: string }>> {
  if (!metadata || typeof metadata !== "object") return {};
  const raw = (metadata as Record<string, unknown>).sideVerification;
  if (!raw || typeof raw !== "object") return {};
  return raw as Partial<Record<DocumentSide, { verified?: boolean; verificationStatus?: string }>>;
}

function isSideVerified(metadata: unknown, side: DocumentSide): boolean {
  const entry = readSideVerification(metadata)[side];
  return entry?.verified === true || entry?.verificationStatus === "approved";
}

export function isCompositeDocSideComplete(
  doc: ActivationDoc,
  side: DocumentSide,
  filesByDocId: FilesByDocId,
): boolean {
  if (!COMPOSITE_BASE_TYPES.has(doc.docType)) return false;
  const files = filesByDocId.get(doc.id) ?? [];
  const hasSide = files.some((f) => (f.side || "").toLowerCase() === side);
  if (hasSide) {
    if (isSideVerified(doc.metadata, side)) return true;
    const sv = readSideVerification(doc.metadata);
    if (Object.keys(sv).length === 0 && doc.verified) return true;
    return false;
  }
  return Boolean(doc.verified);
}

export function checkIdentityDocsVerified(docs: ActivationDoc[], filesByDocId: FilesByDocId): boolean {
  const aadhaarRow = docs.find((d) => d.docType === "aadhaar");
  let hasAadhaar = false;
  if (aadhaarRow) {
    hasAadhaar =
      isCompositeDocSideComplete(aadhaarRow, "front", filesByDocId) &&
      isCompositeDocSideComplete(aadhaarRow, "back", filesByDocId);
  } else {
    const hasAadhaarFront = docs.some((d) => d.docType === "aadhaar_front" && d.verified);
    const hasAadhaarBack = docs.some((d) => d.docType === "aadhaar_back" && d.verified);
    const hasAadhaarSingle = docs.some((d) => d.docType === "aadhaar" && d.verified);
    hasAadhaar = (hasAadhaarFront && hasAadhaarBack) || hasAadhaarSingle;
  }

  const hasSelfie = docs.some((d) => d.docType === "selfie" && d.verified);
  const panDoc = docs.find((d) => d.docType === "pan");
  const panOk = !panDoc || Boolean(panDoc.verified);
  return hasAadhaar && hasSelfie && panOk;
}

export function hasVerifiedDrivingLicence(docs: ActivationDoc[], filesByDocId: FilesByDocId): boolean {
  const dlRow = docs.find((d) => d.docType === "dl");
  if (dlRow) {
    return (
      isCompositeDocSideComplete(dlRow, "front", filesByDocId) &&
      isCompositeDocSideComplete(dlRow, "back", filesByDocId)
    );
  }
  const hasDLFront = docs.some((d) => d.docType === "dl_front" && d.verified);
  const hasDLBack = docs.some((d) => d.docType === "dl_back" && d.verified);
  return hasDLFront && hasDLBack;
}

function isEvVehicleType(vehicleType: string | null | undefined): boolean {
  const v = String(vehicleType || "").toLowerCase();
  return v.includes("ev") || v.includes("electric");
}

/**
 * The long-standing vehicle rule (unchanged): verified DL, verified RC or rental proof, and for
 * EVs a verified EV or rental proof.
 */
export function checkVehicleDocsVerified(
  docs: ActivationDoc[],
  vehicleType: string | null | undefined,
  filesByDocId: FilesByDocId,
): boolean {
  if (!hasVerifiedDrivingLicence(docs, filesByDocId)) return false;
  const hasRC = docs.some((d) => d.docType === "rc" && d.verified);
  const hasRentalProof = docs.some((d) => d.docType === "rental_proof" && d.verified);
  const hasEVProof = docs.some((d) => d.docType === "ev_proof" && d.verified);
  if (!hasRC && !hasRentalProof) return false;
  if (isEvVehicleType(vehicleType) && !hasEVProof && !hasRentalProof) return false;
  return true;
}

/** One catalog required_docs code, satisfied only by a VERIFIED document (skips never count). */
export function isRequiredDocCodeVerified(
  code: string,
  docs: ActivationDoc[],
  filesByDocId: FilesByDocId,
): boolean {
  const c = String(code || "").trim().toLowerCase();
  if (!c) return true;
  if (c === "dl" || c === "dl_front" || c === "dl_back" || c === "driving_licence" || c === "driving_license") {
    return hasVerifiedDrivingLicence(docs, filesByDocId);
  }
  if (c === "rc") {
    return docs.some((d) => (d.docType === "rc" || d.docType === "rental_proof") && d.verified);
  }
  if (c === "ev_proof" || c === "ev_ownership_proof") {
    return docs.some((d) => (d.docType === "ev_proof" || d.docType === "ev_ownership_proof") && d.verified);
  }
  return docs.some((d) => d.docType === c && d.verified);
}

/**
 * Every mandatory vehicle document verified: the long-standing rule AND every catalog-required
 * document for the chosen vehicle type (when the catalog lists any).
 */
export function strictVehicleDocsVerified(input: {
  docs: ActivationDoc[];
  filesByDocId: FilesByDocId;
  vehicleType: string | null | undefined;
  requiredDocs: readonly string[] | null | undefined;
}): boolean {
  if (!checkVehicleDocsVerified(input.docs, input.vehicleType, input.filesByDocId)) return false;
  const required = (input.requiredDocs ?? []).filter((c) => typeof c === "string" && c.trim());
  return required.every((code) => isRequiredDocCodeVerified(code, input.docs, input.filesByDocId));
}

export type ActivationDecision =
  | { action: "none"; reason: "blocked" | "identity_unverified" | "vehicle_docs_unverified" | "not_eligible" }
  | { action: "manual_review"; onboardingStage: "APPROVAL" | "PAYMENT" }
  | { action: "await_payment" }
  | { action: "activate" };

/**
 * Decision for a rider who is NOT yet active (already-active riders are handled by the caller:
 * they are kept unless first-vehicle docs are waiting for manual review).
 *
 * eligibilityGate: result of the enforce-mode eligibility gate; null when it was not evaluated
 * or failed on an infrastructure error (the document rule above still applies in full).
 */
export function decideRiderActivation(input: {
  status: string | null | undefined;
  identityVerified: boolean;
  vehicleDocsVerified: boolean;
  enforceEligibility: boolean;
  eligibilityGate: boolean | null;
  manualReviewPending: boolean;
  paymentCompleted: boolean;
}): ActivationDecision {
  const status = String(input.status || "").toUpperCase();
  if (status === "BLOCKED" || status === "BANNED") return { action: "none", reason: "blocked" };
  if (!input.identityVerified) return { action: "none", reason: "identity_unverified" };
  if (!input.vehicleDocsVerified) return { action: "none", reason: "vehicle_docs_unverified" };
  if (input.enforceEligibility && input.eligibilityGate === false) return { action: "none", reason: "not_eligible" };
  if (input.manualReviewPending) {
    return { action: "manual_review", onboardingStage: input.paymentCompleted ? "APPROVAL" : "PAYMENT" };
  }
  if (!input.paymentCompleted) return { action: "await_payment" };
  return { action: "activate" };
}

/** Vehicle type chosen during onboarding (onboarding_vehicle_selection.metadata.vehicleChoice). */
export function readVehicleChoiceFromDocs(docs: { docType: string; metadata?: unknown }[]): string | null {
  const sel = docs.find((d) => d.docType === "onboarding_vehicle_selection");
  const meta = sel?.metadata;
  if (!meta || typeof meta !== "object") return null;
  const choice = (meta as Record<string, unknown>).vehicleChoice;
  return typeof choice === "string" && choice.trim() ? choice.trim() : null;
}
