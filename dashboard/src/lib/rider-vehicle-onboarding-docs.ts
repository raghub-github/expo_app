/**
 * Skip-aware vehicle onboarding completeness for dashboard KYC / activation.
 * Keep skip aliases in sync with backend rider-onboarding-progress-docs.ts.
 */

import { isCanonicallyVerified } from "@/lib/rider-document-verification-pipeline";
import type { OnboardingProgressMap, OnboardingStepStatus } from "@/lib/rider-onboarding-stage-machine";

export type VehicleOnboardingDoc = {
  id?: number;
  docType: string;
  verified?: boolean | null;
  verificationStatus?: string | null;
  verificationMethod?: string | null;
  fileUrl?: string | null;
  metadata?: unknown;
};

export type VehicleSelectionMeta = {
  flow: "dl_rc" | "rental_ev" | "payment" | null;
  choice: string;
  submittedFor: string;
  skipped: string[];
};

function readMeta(metadata: unknown): Record<string, unknown> {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return metadata as Record<string, unknown>;
  }
  return {};
}

export function normalizeOnboardingDocCode(code: string | null | undefined): string {
  const c = String(code || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_");
  if (
    c === "dl" ||
    c === "driving_licence" ||
    c === "driving_license" ||
    c === "dl_front" ||
    c === "dl_back"
  ) {
    return "dl";
  }
  if (c === "rc" || c === "registration_certificate" || c === "vehicle_rc") {
    return "rc";
  }
  if (c === "rental" || c === "rental_proof") return "rental_proof";
  if (c === "ev" || c === "ev_proof" || c === "ev_ownership_proof") return "ev_proof";
  return c;
}

export function isOnboardingDocSkipped(skipped: string[], code: string): boolean {
  const want = normalizeOnboardingDocCode(code);
  return skipped.some((s) => normalizeOnboardingDocCode(s) === want);
}

export function readVehicleSelectionMeta(docs: VehicleOnboardingDoc[]): VehicleSelectionMeta {
  const selection = docs.find((d) => d.docType === "onboarding_vehicle_selection");
  const meta = readMeta(selection?.metadata);
  const rawFlow = String(meta.onboardingFlow || meta.vehicleOnboardingFlow || meta.flow || "")
    .trim()
    .toLowerCase();
  const flow =
    rawFlow === "dl_rc" || rawFlow === "rental_ev" || rawFlow === "payment" ? rawFlow : null;
  const skipped = Array.isArray(meta.skippedOnboardingDocs)
    ? meta.skippedOnboardingDocs.map((c) => String(c || "").trim()).filter(Boolean)
    : [];
  return {
    flow,
    choice: typeof meta.vehicleChoice === "string" ? meta.vehicleChoice.trim() : "",
    submittedFor:
      typeof meta.vehicleDocsSubmittedFor === "string" ? meta.vehicleDocsSubmittedFor.trim() : "",
    skipped,
  };
}

function hasSubmittedDocFile(doc: { fileUrl?: string | null } | undefined): boolean {
  const url = String(doc?.fileUrl || "").trim().toLowerCase();
  return Boolean(url) && url !== "pending" && url !== "n/a";
}

function isDashboardCompletedDoc(doc: VehicleOnboardingDoc | undefined): boolean {
  if (!doc) return false;
  if (isCanonicallyVerified(doc)) return true;
  const method = String(doc.verificationMethod || "").toUpperCase();
  if (
    method === "APP_VERIFIED" ||
    method.startsWith("CASHFREE_") ||
    method === "RAZORPAY_BANK"
  ) {
    return true;
  }
  const url = String(doc.fileUrl || "").toLowerCase();
  return url.includes("electronic_verified") || url.includes("digilocker_verified");
}

function hasDlPresent(docs: VehicleOnboardingDoc[]): boolean {
  const present = (docType: string) =>
    docs.some(
      (d) => d.docType === docType && (hasSubmittedDocFile(d) || isDashboardCompletedDoc(d)),
    );
  return present("dl") || (present("dl_front") && present("dl_back"));
}

function hasRcPresent(docs: VehicleOnboardingDoc[]): boolean {
  return docs.some(
    (d) => d.docType === "rc" && (hasSubmittedDocFile(d) || isDashboardCompletedDoc(d)),
  );
}

function hasRentalPresent(docs: VehicleOnboardingDoc[]): boolean {
  return docs.some(
    (d) =>
      (d.docType === "rental_proof" || d.docType === "ev_proof") &&
      (hasSubmittedDocFile(d) || isDashboardCompletedDoc(d)),
  );
}

function hasEvPresent(docs: VehicleOnboardingDoc[]): boolean {
  return docs.some(
    (d) =>
      (d.docType === "ev_proof" || d.docType === "ev_ownership_proof") &&
      (hasSubmittedDocFile(d) || isDashboardCompletedDoc(d)),
  );
}

export function hasDlVerified(
  docs: VehicleOnboardingDoc[],
  isCompositeDlVerified?: (doc: VehicleOnboardingDoc) => boolean,
): boolean {
  const dlRow = docs.find((d) => d.docType === "dl");
  if (dlRow) {
    if (isCompositeDlVerified) return isCompositeDlVerified(dlRow);
    return isCanonicallyVerified(dlRow);
  }
  return (
    (docs.some((d) => d.docType === "dl_front" && isCanonicallyVerified(d)) &&
      docs.some((d) => d.docType === "dl_back" && isCanonicallyVerified(d))) ||
    docs.some((d) => d.docType === "dl" && isCanonicallyVerified(d))
  );
}

export function hasRcVerified(docs: VehicleOnboardingDoc[]): boolean {
  return docs.some((d) => d.docType === "rc" && isCanonicallyVerified(d));
}

export function hasRentalVerified(docs: VehicleOnboardingDoc[]): boolean {
  return docs.some((d) => d.docType === "rental_proof" && isCanonicallyVerified(d));
}

export function hasEvVerified(docs: VehicleOnboardingDoc[]): boolean {
  return docs.some(
    (d) =>
      (d.docType === "ev_proof" || d.docType === "ev_ownership_proof") && isCanonicallyVerified(d),
  );
}

/** Vehicle docs present enough to continue (uploaded/verified, or intentionally skipped). */
export function areVehicleDocsSubmitted(docs: VehicleOnboardingDoc[]): boolean {
  const { flow, choice, submittedFor, skipped } = readVehicleSelectionMeta(docs);
  const dlOk = isOnboardingDocSkipped(skipped, "dl") || hasDlPresent(docs);
  const rcOk =
    isOnboardingDocSkipped(skipped, "rc") || hasRcPresent(docs) || hasRentalPresent(docs);
  const rentalOk = isOnboardingDocSkipped(skipped, "rental_proof") || hasRentalPresent(docs);
  const evOk = isOnboardingDocSkipped(skipped, "ev_proof") || hasEvPresent(docs);

  if (flow === "payment") {
    return Boolean(choice && submittedFor && submittedFor === choice);
  }
  if (flow === "rental_ev") {
    if (submittedFor && choice && submittedFor === choice) return rentalOk && evOk;
    return rentalOk && evOk;
  }

  const ownVehicleReady = dlOk && rcOk;
  if (submittedFor && choice && submittedFor === choice) {
    return ownVehicleReady || rentalOk;
  }
  return ownVehicleReady || rentalOk;
}

/**
 * Required vehicle docs VERIFIED (the activation gate). Same rule as before this file existed:
 * a verified DL, a verified RC or rental proof, and for EVs an EV or rental proof.
 * Onboarding soft-skips ("DL later") and the payment / rental_ev flows do NOT count as
 * verified here. They only count as submitted (areVehicleDocsSubmitted). Changing who may
 * be activated without a verified licence is an owner decision, not a code default.
 */
export function areVehicleDocsVerified(
  docs: VehicleOnboardingDoc[],
  vehicleType?: string | null,
  isCompositeDlVerified?: (doc: VehicleOnboardingDoc) => boolean,
): boolean {
  const dlOk = hasDlVerified(docs, isCompositeDlVerified);
  const rcOk = hasRcVerified(docs) || hasRentalVerified(docs);
  const rentalOk = hasRentalVerified(docs);
  const evOk = hasEvVerified(docs);

  if (!dlOk) return false;
  if (!rcOk) return false;

  const isEV =
    String(vehicleType || "")
      .toLowerCase()
      .includes("ev") ||
    String(vehicleType || "")
      .toLowerCase()
      .includes("electric");
  if (isEV && !evOk && !rentalOk) return false;
  return true;
}

function stepFromFlags(opts: {
  done: boolean;
  present: boolean;
  skipped?: boolean;
}): OnboardingStepStatus {
  if (opts.skipped) return "skipped";
  if (opts.done) return "completed";
  if (opts.present) return "pending_manual_review";
  return "not_started";
}

export function buildDashboardOnboardingProgress(input: {
  aadhaarVerified: boolean;
  aadhaarPresent: boolean;
  selfieVerified: boolean;
  selfiePresent: boolean;
  panVerified: boolean;
  panPresent: boolean;
  panSkipOverride: boolean;
  vehicleReady: boolean;
  vehicleVerified: boolean;
  paymentCompleted: boolean;
  onboardingStage: string;
}): OnboardingProgressMap {
  const aadhaar = stepFromFlags({
    done: input.aadhaarVerified,
    present: input.aadhaarPresent,
  });
  const face = stepFromFlags({
    done: input.selfieVerified,
    present: input.selfiePresent,
  });
  const pan: OnboardingStepStatus = input.panSkipOverride
    ? "skipped"
    : input.panPresent
      ? stepFromFlags({ done: input.panVerified, present: true })
      : "skipped";
  const vehicle: OnboardingStepStatus = input.vehicleVerified
    ? "completed"
    : input.vehicleReady
      ? "pending_manual_review"
      : "not_started";
  const payment: OnboardingStepStatus = input.paymentCompleted
    ? "completed"
    : input.vehicleReady
      ? "in_progress"
      : "not_started";
  const approval: OnboardingStepStatus =
    input.onboardingStage === "ACTIVE"
      ? "completed"
      : input.paymentCompleted
        ? "pending_manual_review"
        : "not_started";

  return {
    aadhaar,
    face,
    pan,
    vehicle,
    payment,
    approval,
  };
}
