"use client";
import { useAppParams } from "@/hooks/useAppSearchParams";

import { useState, useEffect, useCallback, useRef, Fragment } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useDashboardAccessQuery } from "@/hooks/queries/useDashboardAccessQuery";
import { usePermissionsQuery } from "@/hooks/queries/usePermissionsQuery";
import { invalidateRiderSummary } from "@/lib/cache-invalidation";
import { notifyPendingOnboardingChanged } from "@/lib/riders/pending-onboarding-refresh";
import { useRiderDashboardOptional } from "@/context/RiderDashboardContext";
import { DocumentViewer } from "@/components/riders/DocumentViewer";
import { DocumentEditModal } from "@/components/riders/DocumentEditModal";
import {
  DocumentDetailModalShell,
  DocumentSummaryBlock,
  maskDocNumberForBlock,
} from "@/components/riders/DocumentSummaryBlock";
import { PanSkipInlineControl } from "@/components/riders/PanSkipOverridePanel";
import {
  pickRcOwnerName,
  rcDashboardStatusLabel,
  readRcDocumentVersion,
  readRcReviewHistory,
  resolveRcVerificationState,
} from "@/lib/rider-rc-verification-state";
import {
  Edit,
  CheckCircle,
  XCircle,
  Eye,
  Loader2,
  AlertCircle,
  X,
  Upload,
  Trash2,
  FileText,
} from "lucide-react";
import { LoadingButton } from "@/components/ui/LoadingButton";
import { CopyTextButton } from "@/components/ui/CopyTextButton";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { ONBOARDING_STAGE_LABELS } from "@/types/rider-dashboard";
import { computeIdentityVerificationProgress } from "@/lib/rider-identity-doc-requirements";
import { documentActionKey } from "@/lib/rider-document-side-verification";
import { ElectronicVerifyPanel } from "@/components/verification/ElectronicVerifyPanel";
import { DocAutoVerificationDetailsView } from "@/components/verification/DocAutoVerificationDetails";
import { getRiderDocAutoVerificationDisplay } from "@/lib/rider-doc-auto-verification";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { RiderEligibilitySummaryCard } from "./RiderEligibilitySummaryCard";
import { RiderVehiclesCard } from "./RiderVehiclesCard";
import {
  ElectronicVerifyReviewModal,
  type ElectronicVerifyPending,
} from "@/components/verification/ElectronicVerifyReviewModal";
import { usePermission } from "@/hooks/usePermission";
import { resolveAttachmentProxyUrl, withAttachmentCacheBust } from "@/lib/attachments/resolve-attachment-proxy-url";

interface Rider {
  id: number;
  name: string | null;
  mobile: string;
  countryCode: string;
  aadhaarNumber: string | null;
  panNumber: string | null;
  dob: string | null;
  selfieUrl?: string | null;
  onboardingStage: string;
  kycStatus: string;
  status: string;
  vehicleChoice?: string | null;
  city: string | null;
  state: string | null;
  district?: string | null;
  region?: string | null;
  pincode?: string | null;
  address?: string | null;
  registeredCity?: string | null;
  registeredState?: string | null;
  registeredRegion?: string | null;
  registeredDistrict?: string | null;
  registeredPincode?: string | null;
  registeredAddress?: string | null;
  createdAt: string;
  updatedAt: string;
  panSkipOverride?: boolean | null;
  panSkipReason?: string | null;
  panSkipEnabledBy?: number | null;
  panSkipEnabledByEmail?: string | null;
  panSkipEnabledByName?: string | null;
  panSkipEnabledAt?: string | Date | null;
}

interface VehicleInfo {
  id: number;
  vehicleType: string;
  registrationNumber: string;
  make: string | null;
  model: string | null;
  fuelType: string | null;
  vehicleCategory: string | null;
  acType: string | null;
}

interface Document {
  id: number;
  docType: string;
  fileUrl: string;
  r2Key: string | null;
  docNumber: string | null;
  verificationMethod: string;
  verificationStatus?: string | null;
  requiresManualReview?: boolean | null;
  verified: boolean;
  verifierUserId: number | null;
  verifierName: string | null;
  rejectedReason: string | null;
  extractedName: string | null;
  extractedDob: string | null;
  extractedDataSummary?: Record<string, unknown> | null;
  lastVerificationId?: string | null;
  lastProviderReference?: string | null;
  metadata?: Record<string, unknown> | null;
  verifiedAt?: string | null;
  createdAt: string;
}

function isSelfieDocType(docType: string | null | undefined): boolean {
  const t = String(docType || "").toLowerCase();
  return t === "selfie" || t === "profile_photo";
}

function isAllowedBrowserUploadFile(file: File): boolean {
  const type = (file.type || "").toLowerCase();
  if (["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"].includes(type)) {
    return true;
  }
  return !type && /\.(jpe?g|png|webp|pdf)$/i.test(file.name || "");
}

function isManualUploadMethod(method: string | null | undefined): boolean {
  return String(method || "MANUAL_UPLOAD").toUpperCase() === "MANUAL_UPLOAD";
}

function isAppVerifiedMethod(method: string | null | undefined): boolean {
  return String(method || "").toUpperCase() === "APP_VERIFIED";
}

function isDashboardElectronicMethod(method: string | null | undefined): boolean {
  const m = String(method || "").toUpperCase();
  return m.startsWith("CASHFREE_") || m === "RAZORPAY_BANK";
}

function isElectronicallyVerifiedMethod(method: string | null | undefined): boolean {
  return isAppVerifiedMethod(method) || isDashboardElectronicMethod(method);
}

function formatRiderAddressLine(parts: {
  address?: string | null;
  district?: string | null;
  city?: string | null;
  region?: string | null;
  state?: string | null;
  pincode?: string | null;
}): string {
  const primary = String(parts.address || "").trim();
  if (primary) {
    const pin = String(parts.pincode || "").trim();
    return pin && !primary.includes(pin) ? `${primary}, ${pin}` : primary;
  }
  const list = [parts.district, parts.city, parts.region, parts.state, parts.pincode]
    .map((x) => String(x || "").trim())
    .filter(Boolean);
  const deduped: string[] = [];
  for (const p of list) {
    if (deduped[deduped.length - 1]?.toLowerCase() !== p.toLowerCase()) deduped.push(p);
  }
  return deduped.length ? deduped.join(", ") : "—";
}

function verificationMethodBadge(method: string | null | undefined): {
  label: string;
  className: string;
} {
  if (isAppVerifiedMethod(method)) {
    return { label: "App Verified", className: "bg-blue-100 text-blue-800" };
  }
  if (isDashboardElectronicMethod(method)) {
    return { label: "Dashboard electronic", className: "bg-violet-100 text-violet-800" };
  }
  return { label: "Manual Upload", className: "bg-gray-100 text-gray-800" };
}

function verificationMethodFooter(method: string | null | undefined): string {
  if (isAppVerifiedMethod(method)) return "Already verified through app";
  if (isDashboardElectronicMethod(method)) {
    return "Verified electronically from rider dashboard";
  }
  return "";
}

interface OnboardingPayment {
  id: number;
  riderId: number;
  amount: string;
  provider: string;
  refId: string;
  paymentId: string | null;
  status: string;
  createdAt: string;
}

interface WorkingLocationHistoryEntry {
  id: number;
  state: string | null;
  region: string | null;
  district: string | null;
  city: string | null;
  pincode: string | null;
  address: string | null;
  lat: number | null;
  lon: number | null;
  source: string | null;
  isCurrent: boolean;
  changedAt: string;
}

interface PaymentMethod {
  id: number;
  methodType: string;
  accountHolderName: string;
  bankName?: string | null;
  ifsc?: string | null;
  branch?: string | null;
  accountNumberMasked?: string | null;
  upiId?: string | null;
  verificationStatus: string;
  verificationProofType?: string | null;
  verifiedAt?: string | null;
  createdAt: string;
}

interface RiderData {
  rider: Rider;
  documents: Document[];
  vehicle?: VehicleInfo | null;
  onboardingPayments?: OnboardingPayment[];
  paymentMethods?: PaymentMethod[];
  workingLocationHistory?: WorkingLocationHistoryEntry[];
}

const DOCUMENT_LABELS: Record<string, string> = {
  aadhaar_front: "Aadhaar Card (Front)",
  aadhaar_back: "Aadhaar Card (Back)",
  pan: "PAN Card",
  dl_front: "Driving License (Front)",
  dl_back: "Driving License (Back)",
  rc: "RC (Registration Certificate)",
  selfie: "Selfie / Profile Photo",
  rental_proof: "Rental Proof (EV Bikes)",
  ev_proof: "EV Ownership Proof",
  bank_proof: "Bank Proof (Passbook/Statement/Cheque)",
  insurance: "Insurance Certificate",
  vehicle_image: "Vehicle Photo",
  upi_qr_proof: "UPI QR Code Proof",
  other: "Other Document",
};

const NON_IMAGE_FILE_URLS = new Set([
  "pending",
  "digilocker_verified",
  "aadhaar_masking_verified",
  "electronic_verified",
  "cashfree_dl_verified",
  "cashfree_rc_verified",
  "cashfree_pan_verified",
  "pan_number_submitted",
  "n/a",
  "na",
]);

function isNonImageFileRef(raw: string | null | undefined): boolean {
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return true;
  if (NON_IMAGE_FILE_URLS.has(value)) return true;
  // Electronic / stub markers stored as fileUrl (no real bytes in R2).
  if (
    value.includes("cashfree_") &&
    (value.includes("_verified") || value.includes("electronic"))
  ) {
    return true;
  }
  if (value.endsWith("_verified") && !value.includes("/") && !value.startsWith("http")) {
    return true;
  }
  for (const placeholder of NON_IMAGE_FILE_URLS) {
    if (
      value.includes(`key=${placeholder}`) ||
      value.includes(`key=${encodeURIComponent(placeholder)}`) ||
      value.endsWith(`/${placeholder}`)
    ) {
      return true;
    }
  }
  return false;
}

/** True when URL / key points at a PDF (not a displayable raster image). */
function isPdfAttachmentRef(raw: string | null | undefined): boolean {
  const value = String(raw || "").trim().toLowerCase();
  if (!value || isNonImageFileRef(value)) return false;
  if (value.includes(".pdf")) return true;
  if (value.includes("application%2fpdf") || value.includes("application/pdf")) return true;
  if (value.includes("mime=pdf") || value.includes("content-type=pdf")) return true;
  return false;
}

/** True when the doc has a real image/file the browser can show (any verify method). */
function hasDocumentPreview(document: Document | null, fallbackUrl?: string | null): boolean {
  return Boolean(resolveDocumentPreviewUrl(document, fallbackUrl));
}

/** Summary-card thumb: only real uploaded bytes (never Cashfree stubs). */
function summaryCardPreviewUrl(
  document: Document | null,
  docType: string,
  selfieUrl?: string | null,
  cacheBust?: number,
): string | null {
  const fallback = isSelfieDocType(docType) ? selfieUrl : null;
  const url = resolveDocumentPreviewUrl(document, fallback);
  if (!url) return null;
  const hasRealUpload =
    (Boolean(document?.r2Key) && !isNonImageFileRef(document?.r2Key)) ||
    (Boolean(document?.fileUrl) &&
      !isNonImageFileRef(document!.fileUrl) &&
      document!.fileUrl !== "pending" &&
      !String(document!.fileUrl).startsWith("placeholder")) ||
    (isSelfieDocType(docType) && Boolean(fallback) && !isNonImageFileRef(fallback));
  return hasRealUpload
    ? cacheBust
      ? withAttachmentCacheBust(url, cacheBust)
      : url
    : null;
}

function resolveDocumentPreviewUrl(
  document: Document | null,
  fallbackUrl?: string | null,
): string {
  const candidates = [
    document?.fileUrl,
    document?.r2Key,
    fallbackUrl,
  ];
  for (const raw of candidates) {
    const value = String(raw || "").trim();
    if (!value || isNonImageFileRef(value)) continue;
    const resolved = resolveAttachmentProxyUrl(value);
    if (resolved && !isNonImageFileRef(resolved)) {
      // Only accept browser-loadable absolute/relative image URLs.
      if (
        resolved.startsWith("http://") ||
        resolved.startsWith("https://") ||
        resolved.startsWith("/api/attachments/proxy") ||
        resolved.startsWith("/v1/attachments/proxy") ||
        resolved.startsWith("data:") ||
        resolved.startsWith("blob:")
      ) {
        return resolved;
      }
    }
    if (
      value.startsWith("http://") ||
      value.startsWith("https://") ||
      value.startsWith("/api/attachments/proxy") ||
      value.startsWith("/v1/attachments/proxy")
    ) {
      return value.startsWith("/v1/attachments/proxy")
        ? value.replace("/v1/attachments/proxy", "/api/attachments/proxy")
        : value;
    }
  }
  return "";
}

const DOCUMENT_SECTIONS = {
  identity: ["aadhaar_front", "aadhaar_back", "pan", "selfie"],
  vehicle: ["dl_front", "dl_back", "rc"],
  additional: ["rental_proof", "ev_proof", "bank_proof", "insurance", "vehicle_image", "upi_qr_proof"],
};

function readSkippedOnboardingDocs(documents: Document[] | null | undefined): string[] {
  const selection = (documents || []).find((d) => d.docType === "onboarding_vehicle_selection");
  const meta = (selection?.metadata || {}) as Record<string, unknown>;
  if (!Array.isArray(meta.skippedOnboardingDocs)) return [];
  return meta.skippedOnboardingDocs.map((c) => String(c || "").trim()).filter(Boolean);
}

function readVehicleOnboardingContext(args: {
  documents: Document[] | null | undefined;
  vehicleChoice?: string | null;
  fuelType?: string | null;
}): {
  flow: "dl_rc" | "rental_ev" | "payment" | null;
  vehicleChoice: string | null;
} {
  const selection = (args.documents || []).find(
    (d) => d.docType === "onboarding_vehicle_selection",
  );
  const meta = (selection?.metadata || {}) as Record<string, unknown>;
  const rawFlow = String(
    meta.vehicleOnboardingFlow || meta.onboardingFlow || meta.flow || "",
  )
    .trim()
    .toLowerCase();
  let flow: "dl_rc" | "rental_ev" | "payment" | null =
    rawFlow === "dl_rc" || rawFlow === "rental_ev" || rawFlow === "payment"
      ? rawFlow
      : null;

  const choice = String(
    meta.vehicleChoice || args.vehicleChoice || args.fuelType || "",
  )
    .trim()
    .toLowerCase();

  const docs = args.documents || [];
  const hasDlOrRc = docs.some((d) => {
    const t = String(d.docType || "").toLowerCase();
    return t === "dl" || t.startsWith("dl_") || t === "rc";
  });
  const hasRentalOrEv = docs.some((d) => {
    const t = String(d.docType || "").toLowerCase();
    return t === "rental_proof" || t === "ev_proof";
  });

  if (!flow) {
    if (hasRentalOrEv && !hasDlOrRc) flow = "rental_ev";
    else if (hasDlOrRc) flow = "dl_rc";
    else if (/rental|ev_bike|ev-bike/.test(choice)) flow = "rental_ev";
    else if (choice) flow = "dl_rc";
  }

  return { flow, vehicleChoice: choice || null };
}

/** Whether this doc type is needed for the rider's vehicle path (missing → not "Pending"). */
function isDocTypeNeededForVehicle(
  docType: string,
  ctx: { flow: "dl_rc" | "rental_ev" | "payment" | null },
): "required" | "optional" | "not_needed" {
  const t = docType.toLowerCase();

  if (t === "bank_proof" || t === "bank_account") return "optional";
  if (t === "insurance" || t === "vehicle_image" || t === "upi_qr_proof") {
    return "optional";
  }

  if (t === "rental_proof" || t === "ev_proof") {
    if (ctx.flow === "rental_ev") return "required";
    return "not_needed";
  }

  if (t === "dl" || t.startsWith("dl_") || t === "rc") {
    if (ctx.flow === "rental_ev") return "not_needed";
    // Default / own-vehicle path expects DL+RC.
    if (ctx.flow === "dl_rc" || ctx.flow == null) return "required";
    return "not_needed";
  }

  // Identity docs are always in scope for verification.
  if (
    t.startsWith("aadhaar") ||
    t === "pan" ||
    t === "selfie" ||
    t === "profile_photo"
  ) {
    return "required";
  }

  return "optional";
}

function resolveDocBlockMeta(
  doc: Document | null | undefined,
  docType: string,
  panSkipOverride: boolean,
  skippedOnboardingDocs: string[] = [],
  need: "required" | "optional" | "not_needed" = "optional",
): {
  status: "verified" | "pending" | "rejected" | "skipped" | "missing" | "not_required";
  statusLabel: string;
  subtitle?: string | null;
} {
  if (docType === "pan" && panSkipOverride && !doc?.verified) {
    return {
      status: "skipped",
      statusLabel: "Skipped",
      subtitle: "PAN skip override enabled",
    };
  }
  const skippedSet = new Set(
    skippedOnboardingDocs.map((c) => String(c || "").trim().toLowerCase()).filter(Boolean),
  );
  const isSkippedByRider =
    !doc?.verified &&
    (skippedSet.has(docType.toLowerCase()) ||
      (docType.startsWith("dl") && skippedSet.has("dl")) ||
      (docType === "rc" && skippedSet.has("rc")) ||
      ((docType === "bank_proof" || docType === "bank_account") &&
        (skippedSet.has("bank_proof") || skippedSet.has("bank_account"))) ||
      (docType.startsWith("aadhaar") && skippedSet.has("aadhaar")));
  if (isSkippedByRider && (!doc || !doc.fileUrl || doc.fileUrl === "pending" || isNonImageFileRef(doc.fileUrl))) {
    return {
      status: "skipped",
      statusLabel: "Skipped by rider",
      subtitle: "Optional document skipped during onboarding",
    };
  }
  if (doc?.rejectedReason) {
    if (docType === "rc") {
      const rcMeta = rcDashboardStatusLabel(resolveRcVerificationState(doc));
      return { status: rcMeta.status, statusLabel: rcMeta.statusLabel, subtitle: doc.rejectedReason };
    }
    return { status: "rejected", statusLabel: "Rejected", subtitle: "Needs re-upload" };
  }
  if (docType === "rc" && doc) {
    const rcMeta = rcDashboardStatusLabel(resolveRcVerificationState(doc));
    if (rcMeta.status !== "missing") {
      return rcMeta;
    }
  }
  if (doc?.verified) {
    const status = String(doc.verificationStatus || "").toLowerCase();
    const method = String(doc.verificationMethod || "").toUpperCase();
    const isSelfie = docType === "selfie" || docType === "profile_photo";
    // Rider-app selfie replace → Auto verified even if an older admin row lingered.
    if (
      isSelfie &&
      (status === "auto_verified" ||
        method === "APP_VERIFIED" ||
        method.startsWith("CASHFREE_"))
    ) {
      return {
        status: "verified",
        statusLabel: "Auto verified",
        subtitle: "App Verified",
      };
    }
    // Agent approve / admin upload (`approved` / MANUAL_UPLOAD) → Manual verified.
    if (status === "approved" || method === "MANUAL_UPLOAD") {
      return {
        status: "verified",
        statusLabel: "Manual verified",
        subtitle: "Approved by agent",
      };
    }
    if (
      status === "auto_verified" ||
      method === "APP_VERIFIED" ||
      method.startsWith("CASHFREE_") ||
      method === "RAZORPAY_BANK"
    ) {
      return {
        status: "verified",
        statusLabel: "Auto verified",
        subtitle: isAppVerifiedMethod(doc.verificationMethod)
          ? "App Verified"
          : isDashboardElectronicMethod(doc.verificationMethod)
            ? "Dashboard electronic"
            : "Cashfree",
      };
    }
    return {
      status: "verified",
      statusLabel: "Manual verified",
      subtitle: "Approved by agent",
    };
  }
  const hasSubmittedFile =
    Boolean(doc) &&
    ((Boolean(doc!.r2Key) && !isNonImageFileRef(doc!.r2Key)) ||
      (Boolean(doc!.fileUrl) &&
        doc!.fileUrl !== "pending" &&
        !String(doc!.fileUrl).startsWith("placeholder") &&
        !isNonImageFileRef(doc!.fileUrl)));
  // Row exists after admin remove (fileUrl=pending) — treat as missing, not pending review.
  if (doc && !hasSubmittedFile) {
    if (need === "not_needed") {
      return {
        status: "not_required",
        statusLabel: "Not required",
        subtitle: null,
      };
    }
    if (need === "optional") {
      return { status: "missing", statusLabel: "Optional", subtitle: "Not uploaded" };
    }
    return { status: "missing", statusLabel: "Missing", subtitle: "Not uploaded" };
  }
  // Submitted but not verified — always show Pending (even if type is usually optional).
  if (doc && hasSubmittedFile) {
    return { status: "pending", statusLabel: "Pending", subtitle: "Awaiting verification" };
  }
  if (need === "not_needed") {
    return {
      status: "not_required",
      statusLabel: "Not required",
      subtitle: "Not needed for this vehicle type",
    };
  }
  if (need === "optional") {
    return {
      status: "missing",
      statusLabel: "Not uploaded",
      subtitle: "Optional — no document uploaded",
    };
  }
  return {
    status: "missing",
    statusLabel: "Missing",
    subtitle: "Required — no document uploaded",
  };
}

export default function RiderOnboardingClient({ riderId: riderIdProp }: { riderId?: number } = {}) {
  // ALL HOOKS MUST BE CALLED FIRST - BEFORE ANY CONDITIONAL RETURNS
  const { data: permissionsData, isLoading: permissionsLoading, error: permissionsError } = usePermissionsQuery();
  const { data: dashboardAccessData, isLoading: dashboardAccessLoading, error: dashboardAccessError } = useDashboardAccessQuery();
  const { canPerformAction, isSuperAdmin: permissionIsSuperAdmin } = usePermission();

  const hasCachedPermissions = permissionsData != null;
  const hasCachedDashboardAccess = dashboardAccessData != null;
  const isSuperAdmin = permissionsData?.isSuperAdmin ?? permissionIsSuperAdmin ?? false;
  const exists = permissionsData?.exists ?? false;
  const canEditPanSkip =
    isSuperAdmin || canPerformAction("RIDER", "UPDATE");

  const params = useAppParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const riderDashboard = useRiderDashboardOptional();
  const riderId = riderIdProp ?? parseInt(params.id as string);

  const [riderData, setRiderData] = useState<RiderData | null>(null);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<{
    type: "not_found" | "invalid_id" | "generic";
    message: string;
  } | null>(null);
  const [selectedDocument, setSelectedDocument] = useState<Document | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState<Document | null>(null);
  /** Edit/upload UI inside Document Detail shell — never a second stacked modal. */
  const [detailEditing, setDetailEditing] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectingDoc, setRejectingDoc] = useState<Document | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [approveDoc, setApproveDoc] = useState<Document | null>(null);
  const [approveBusy, setApproveBusy] = useState(false);
  const [pendingEvByDocId, setPendingEvByDocId] = useState<
    Record<number, ElectronicVerifyPending>
  >({});
  const [evReviewDocId, setEvReviewDocId] = useState<number | null>(null);
  const [evReviewBusy, setEvReviewBusy] = useState(false);
  // Force image reload on card when document is updated (fixes stale image after edit)
  const [imageRefreshKeys, setImageRefreshKeys] = useState<Record<number, number>>({});
  const [mediaNonce, setMediaNonce] = useState(0);
  const [detailDocType, setDetailDocType] = useState<string | null>(null);

  // Check if user has rider access
  const hasRiderAccess = dashboardAccessData?.dashboards.some(
    (d) => d.dashboardType === "RIDER" && d.isActive
  ) ?? false;

  // Use ref to store the latest sync function to avoid dependency issues
  const syncDashboardStateFromRiderRef = useRef<((r: Rider | null) => void) | null>(null);  
  const syncDashboardStateFromRider = useCallback(
    (r: Rider | null) => {
      if (!riderDashboard || !r) return;
      if (riderDashboard.riderSummary) {
        riderDashboard.setRiderSummary({
          ...riderDashboard.riderSummary,
          rider: {
            ...riderDashboard.riderSummary.rider,
            onboardingStage: r.onboardingStage,
            kycStatus: r.kycStatus,
            status: r.status,
          },
        });
      }
      if (riderDashboard.riders?.length) {
        riderDashboard.setRiders(
          riderDashboard.riders.map((entry, idx) =>
            idx === 0
              ? {
                  ...entry,
                  onboarding_stage: r.onboardingStage,
                  kyc_status: r.kycStatus,
                  status: r.status,
                }
              : entry
          )
        );
      }
    },
    [riderDashboard]
  );

  // Update ref whenever sync function changes
  useEffect(() => {
    syncDashboardStateFromRiderRef.current = syncDashboardStateFromRider;
  }, [syncDashboardStateFromRider]);

  // Full fetch with loading state (initial load only)
  const fetchRiderData = useCallback(async () => {
    try {
      setLoading(true);
      setPageError(null);

      const response = await fetch(`/api/riders/${riderId}`, { cache: "no-store" });
      const text = await response.text();
      let result: { success?: boolean; data?: RiderData; error?: string };
      try {
        result = JSON.parse(text);
      } catch {
        setPageError({
          type: "generic",
          message: "Could not read the server response. Please try again.",
        });
        setRiderData(null);
        return;
      }

      if (!result.success) {
        const apiMessage = result.error || "Failed to fetch rider data";
        if (response.status === 404 || /rider not found/i.test(apiMessage)) {
          setPageError({
            type: "not_found",
            message: `Rider GMR${riderId} does not exist or may have been removed.`,
          });
        } else if (response.status === 400 || /invalid rider id/i.test(apiMessage)) {
          setPageError({
            type: "invalid_id",
            message: "The rider ID in this URL is not valid.",
          });
        } else if (response.status === 401) {
          setPageError({
            type: "generic",
            message: "Not authenticated",
          });
        } else {
          const safe =
            /Failed query:|column .* does not exist|PostgresError/i.test(apiMessage)
              ? "Unable to load this rider right now. Please try again in a moment."
              : apiMessage;
          setPageError({ type: "generic", message: safe });
        }
        setRiderData(null);
        return;
      }

      setRiderData(result.data ?? null);
      if (!result.data) {
        setPageError({
          type: "not_found",
          message: `Rider GMR${riderId} does not exist or may have been removed.`,
        });
        return;
      }
      syncDashboardStateFromRiderRef.current?.(result.data.rider ?? null);
    } catch (err) {
      setPageError({
        type: "generic",
        message: err instanceof Error ? err.message : "Failed to fetch rider data",
      });
      setRiderData(null);
    } finally {
      setLoading(false);
    }
  }, [riderId]);

  // Silent refetch without full-page loading ? use after approve/reject/edit so UI doesn?t flash
  const refetchRiderDataInBackground = useCallback(async () => {
    try {
      const response = await fetch(`/api/riders/${riderId}`, { cache: "no-store" });
      const text = await response.text();
      let result: { success?: boolean; data?: RiderData; error?: string };
      try {
        result = JSON.parse(text);
      } catch {
        return;
      }
      if (result.success && result.data) {
        setRiderData(result.data);
        syncDashboardStateFromRiderRef.current?.(result.data?.rider ?? null);
        setPageError(null);
        notifyPendingOnboardingChanged();
      }
    } catch {
      // Don?t set error state on background refetch ? user already saw success
    }
  }, [riderId]);

  // Fetch rider data - only fetch once when riderId changes
  useEffect(() => {
    if (isNaN(riderId)) {
      setPageError({
        type: "invalid_id",
        message: "The rider ID in this URL is not valid.",
      });
      setLoading(false);
      return;
    }

    fetchRiderData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riderId]); // Only depend on riderId to prevent infinite loops - fetchRiderData is stable now

  // If docs + payment are done but status is still not ACTIVE, sync once from the server.
  // GET /api/riders/[id] recomputes activation, so the page does not need a manual reload.
  const activationSyncKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!riderData || loading) return;
    const status = String(riderData.rider.status || "");
    const stage = String(riderData.rider.onboardingStage || "");
    const key = `${riderData.rider.id}:${status}:${stage}`;
    if (status === "ACTIVE" || status === "BLOCKED" || status === "BANNED") {
      if (activationSyncKeyRef.current !== key) {
        activationSyncKeyRef.current = key;
        notifyPendingOnboardingChanged();
      }
      return;
    }
    const paymentCompleted = (riderData.onboardingPayments ?? []).some(
      (payment) => String(payment.status || "").toLowerCase() === "completed",
    );
    if (!paymentCompleted || activationSyncKeyRef.current === key) return;
    activationSyncKeyRef.current = key;
    void refetchRiderDataInBackground();
  }, [riderData, loading, refetchRiderDataInBackground]);

  if ((permissionsError || dashboardAccessError) && !hasCachedPermissions && !hasCachedDashboardAccess) {
    const msg = permissionsError instanceof Error ? permissionsError.message : dashboardAccessError instanceof Error ? dashboardAccessError.message : "Failed to load access.";
    return (
      <div className="space-y-6 p-6">
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-6">
          <p className="text-amber-800 font-semibold">Could not load permissions</p>
          <p className="text-amber-700 text-sm mt-2">{msg}</p>
          <button type="button" onClick={() => router.refresh()} className="mt-4 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700">
            Retry
          </button>
        </div>
      </div>
    );
  }

  // Server layout already verified RIDER access; don't block content on client permission load.
  // Only show "User not found" once we have permission data and user isn't in system.
  if (hasCachedPermissions && !exists) {
    return (
      <div className="space-y-6 p-6">
        <div className="rounded-lg border border-yellow-200 bg-yellow-50 p-6">
          <p className="text-yellow-600 font-semibold">User Not Found</p>
          <p className="text-yellow-500 text-sm mt-2">
            Your account is not registered in the system. Please contact your administrator.
          </p>
        </div>
      </div>
    );
  }

  // Safety net only: server layout already enforces RIDER access. Require cached
  // dashboard-access data so a brief cache miss after refetch never flashes Access Denied.
  if (hasCachedDashboardAccess && !isSuperAdmin && !hasRiderAccess) {
    return (
      <ModalPortal>
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-md" aria-hidden />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rider-access-denied-title"
            className="relative z-[201] w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <h2
              id="rider-access-denied-title"
              className="text-lg font-semibold text-rose-700"
            >
              Access Denied
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              You don&apos;t have permission to access the Rider Dashboard. Please contact
              your administrator.
            </p>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => router.push("/dashboard")}
                className="rounded-lg bg-[#0A2342] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0A2342]/90"
              >
                Back to dashboard
              </button>
            </div>
          </div>
        </div>
      </ModalPortal>
    );
  }

  const handleViewDocument = (doc: Document) => {
    setSelectedDocument(doc);
    setViewerOpen(true);
  };

  const handlePreviewSummaryImage = (docType: string, doc: Document | null) => {
    const preview = summaryCardPreviewUrl(doc, docType, riderData?.rider?.selfieUrl);
    if (!preview) return;
    if (doc) {
      handleViewDocument({ ...doc, fileUrl: preview });
      return;
    }
    // Selfie may live only on riders.selfie_url with no document row yet.
    handleViewDocument({
      id: 0,
      docType,
      fileUrl: preview,
      r2Key: null,
      docNumber: null,
      verificationMethod: "MANUAL_UPLOAD",
      verified: false,
      verifierUserId: null,
      verifierName: null,
      rejectedReason: null,
      extractedName: null,
      extractedDob: null,
      extractedDataSummary: null,
      lastVerificationId: null,
      lastProviderReference: null,
      metadata: null,
      verifiedAt: null,
      createdAt: new Date().toISOString(),
    });
  };

  const handleEditDocument = (doc: Document) => {
    const isSelfie = isSelfieDocType(doc.docType);
    // Selfie: admin may replace/remove anytime (including App Verified / Auto verified).
    if (isSelfie || isManualUploadMethod(doc.verificationMethod)) {
      setEditingDoc(doc);
      setDetailDocType(doc.docType);
      setDetailEditing(true);
    }
  };

  const bumpDocumentImage = (docId?: number) => {
    const now = Date.now();
    setMediaNonce(now);
    if (docId && docId > 0) {
      setImageRefreshKeys((prev) => ({ ...prev, [docId]: now }));
    }
  };

  const uploadDocumentImage = async (target: Document, file: File) => {
    if (!isAllowedBrowserUploadFile(file)) {
      throw new Error("Invalid file type. Allowed types: JPEG, PNG, WebP, PDF");
    }
    if (file.size > 10 * 1024 * 1024) {
      throw new Error("File size exceeds 10MB limit");
    }

    const formData = new FormData();
    const displayDocType = isSelfieDocType(target.docType) ? "selfie" : target.docType;
    formData.append("displayDocType", displayDocType);
    if (target.docNumber != null && String(target.docNumber).trim()) {
      formData.append("docNumber", String(target.docNumber).trim());
    }
    formData.append("file", file);

    const isNew = target.id <= 0;
    const response = await fetch(
      isNew
        ? `/api/riders/${riderId}/documents`
        : `/api/riders/${riderId}/documents/${target.id}`,
      {
        method: isNew ? "POST" : "PUT",
        body: formData,
      },
    );

    const text = await response.text();
    let result: { success?: boolean; data?: { id?: number; fileUrl?: string | null }; error?: string };
    try {
      result = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(response.ok ? "Invalid response from server" : `Update failed (${response.status})`);
    }
    if (!result.success) {
      throw new Error(result.error || "Failed to update document");
    }

    const savedId = result.data?.id && result.data.id > 0 ? result.data.id : target.id;
    bumpDocumentImage(savedId);

    if (isSelfieDocType(target.docType) && result.data?.fileUrl) {
      const nextUrl = withAttachmentCacheBust(String(result.data.fileUrl), Date.now());
      setRiderData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          rider: { ...prev.rider, selfieUrl: nextUrl },
          documents: prev.documents.map((d) =>
            d.id === savedId || (isSelfieDocType(d.docType) && (d.id === target.id || target.id <= 0))
              ? {
                  ...d,
                  id: savedId > 0 ? savedId : d.id,
                  fileUrl: String(result.data?.fileUrl || d.fileUrl),
                  verified: true,
                  verificationMethod: "MANUAL_UPLOAD",
                }
              : d,
          ),
        };
      });
    }

    setDetailEditing(false);
    setEditingDoc(null);
    await refetchRiderDataInBackground();
  };

  const handleStartUpload = (docType: string) => {
    if (isBlocked) return;
    const existing = getLatestDocument(docType);
    if (existing && existing.id > 0) {
      setEditingDoc(existing);
    } else {
      setEditingDoc({
        id: 0,
        docType,
        fileUrl: "pending",
        r2Key: null,
        docNumber: null,
        verificationMethod: "MANUAL_UPLOAD",
        verified: false,
        verifierUserId: null,
        verifierName: null,
        rejectedReason: null,
        extractedName: null,
        extractedDob: null,
        extractedDataSummary: null,
        lastVerificationId: null,
        lastProviderReference: null,
        metadata: null,
        verifiedAt: null,
        createdAt: new Date().toISOString(),
      });
    }
    setDetailDocType(docType);
    setDetailEditing(true);
  };

  const handleSaveEdit = async (data: { docNumber?: string; file?: File }) => {
    if (!editingDoc) return;

    try {
      setActionLoading(
        editingDoc.id > 0 ? documentActionKey(editingDoc) : `upload:${editingDoc.docType}`,
      );

      if (data.file) {
        await uploadDocumentImage(editingDoc, data.file);
        return;
      }

      const formData = new FormData();
      formData.append("displayDocType", isSelfieDocType(editingDoc.docType) ? "selfie" : editingDoc.docType);
      if (data.docNumber !== undefined && data.docNumber !== null) {
        formData.append("docNumber", String(data.docNumber).trim() || "");
      } else if (editingDoc.docNumber != null && String(editingDoc.docNumber).trim()) {
        formData.append("docNumber", String(editingDoc.docNumber).trim());
      }

      const isNew = editingDoc.id <= 0;
      const response = await fetch(
        isNew
          ? `/api/riders/${riderId}/documents`
          : `/api/riders/${riderId}/documents/${editingDoc.id}`,
        {
          method: isNew ? "POST" : "PUT",
          body: formData,
        }
      );

      const text = await response.text();
      let result: { success?: boolean; data?: unknown; error?: string };
      try {
        result = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(response.ok ? "Invalid response from server" : `Update failed (${response.status})`);
      }

      if (!result.success) {
        throw new Error(result.error || "Failed to update document");
      }

      setDetailEditing(false);
      setEditingDoc(null);
      await refetchRiderDataInBackground();
    } catch (err) {
      console.error("Error updating document:", err);
      alert(err instanceof Error ? err.message : "Failed to update document");
    } finally {
      setActionLoading(null);
    }
  };

  const handleReplaceImage = async (docType: string, file: File) => {
    if (isBlocked) return;
    const existing = getLatestDocument(docType);
    const target: Document = existing && existing.id > 0
      ? existing
      : {
          id: 0,
          docType,
          fileUrl: "pending",
          r2Key: null,
          docNumber: null,
          verificationMethod: "MANUAL_UPLOAD",
          verified: false,
          verifierUserId: null,
          verifierName: null,
          rejectedReason: null,
          extractedName: null,
          extractedDob: null,
          extractedDataSummary: null,
          lastVerificationId: null,
          lastProviderReference: null,
          metadata: null,
          verifiedAt: null,
          createdAt: new Date().toISOString(),
        };

    try {
      setActionLoading(target.id > 0 ? documentActionKey(target) : `upload:${docType}`);
      await uploadDocumentImage(target, file);
    } catch (err) {
      console.error("Error replacing document image:", err);
      alert(err instanceof Error ? err.message : "Failed to upload image");
    } finally {
      setActionLoading(null);
    }
  };

  const handleRemoveEdit = async (docOverride?: Document | null) => {
    const target = docOverride ?? editingDoc;
    if (!target) return;
    if (target.id <= 0) {
      setEditingDoc(null);
      return;
    }

    try {
      setActionLoading(documentActionKey(target));

      const formData = new FormData();
      formData.append("displayDocType", target.docType);
      formData.append("removeImage", "true");
      if (target.docNumber != null && String(target.docNumber).trim()) {
        formData.append("docNumber", String(target.docNumber).trim());
      }

      const response = await fetch(
        `/api/riders/${riderId}/documents/${target.id}`,
        {
          method: "PUT",
          body: formData,
        }
      );

      const text = await response.text();
      let result: { success?: boolean; error?: string };
      try {
        result = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(response.ok ? "Invalid response from server" : `Remove failed (${response.status})`);
      }

      if (!result.success) {
        throw new Error(result.error || "Failed to remove document image");
      }

      // Optimistic clear so Edit modal / cards never flash a broken preview.
      if (target.docType === "selfie" || target.docType === "profile_photo") {
        setRiderData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            rider: { ...prev.rider, selfieUrl: null },
            documents: prev.documents.map((d) =>
              d.id === target.id
                ? {
                    ...d,
                    fileUrl: "pending",
                    r2Key: null,
                    verified: false,
                    verificationMethod: "MANUAL_UPLOAD",
                    verificationStatus: "pending",
                  }
                : d,
            ),
          };
        });
      }

      setEditingDoc(null);
      setDetailEditing(false);
      setDetailDocType(null);
      bumpDocumentImage(target.id);
      // Silent refresh — do not full-page "Loading rider verification…"
      await refetchRiderDataInBackground();
    } catch (err) {
      console.error("Error removing document image:", err);
      alert(err instanceof Error ? err.message : "Failed to remove document image");
      throw err;
    } finally {
      setActionLoading(null);
    }
  };

  const handleApproveDocument = (doc: Document) => {
    if (!isManualUploadMethod(doc.verificationMethod)) return;
    setApproveDoc(doc);
  };

  const handleConfirmApprove = async (docOverride?: Document) => {
    const doc = docOverride ?? approveDoc;
    if (!doc) return;

    try {
      setApproveBusy(true);
      setActionLoading(documentActionKey(doc));

      const pendingEv = pendingEvByDocId[doc.id];
      const response = await fetch(
        `/api/riders/${riderId}/documents/${doc.id}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayDocType: doc.docType,
            expectedDocumentVersion: readRcDocumentVersion(doc.metadata),
            ...(pendingEv
              ? {
                  electronicVerify: {
                    verifiedData: {
                      ...pendingEv.data,
                      ...(pendingEv.ifscUsed
                        ? { ifsc: pendingEv.ifscUsed }
                        : {}),
                      ...(doc.docType === "bank_proof" && pendingEv.numberUsed
                        ? {
                            account_number_masked: `•••• ${String(pendingEv.numberUsed).replace(/\D/g, "").slice(-4)}`,
                          }
                        : {}),
                    },
                    docNumber: pendingEv.numberUsed,
                    bankAccount:
                      doc.docType === "bank_proof"
                        ? String(pendingEv.numberUsed).replace(/\D/g, "")
                        : undefined,
                    ifsc: pendingEv.ifscUsed ?? undefined,
                    verificationId: pendingEv.verificationId,
                    providerReference: pendingEv.providerReference,
                    confidence: pendingEv.confidence,
                    provider: "cashfree",
                  },
                }
              : {}),
          }),
        }
      );

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || "Failed to approve document");
      }

      const { data } = result;
      if (data && riderData) {
        setRiderData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            rider: {
              ...prev.rider,
              ...(data.kycStatus != null && { kycStatus: data.kycStatus }),
              ...(data.onboardingStage != null && { onboardingStage: data.onboardingStage }),
              ...(data.status != null && { status: data.status }),
            },
            documents: prev.documents.map((d) =>
              d.id === doc.id && d.docType === doc.docType
                ? {
                    ...d,
                    verified: true,
                    verificationStatus: pendingEv
                      ? "auto_verified"
                      : "approved",
                    verificationMethod: pendingEv
                      ? "CASHFREE_AUTO"
                      : "MANUAL_UPLOAD",
                    verifiedAt:
                      data.document?.verifiedAt ?? new Date().toISOString(),
                    requiresManualReview: false,
                    docNumber: pendingEv?.numberUsed || d.docNumber,
                    extractedDataSummary: pendingEv
                      ? {
                          verifiedData: pendingEv.data,
                          provider: "cashfree",
                          confidence: pendingEv.confidence ?? null,
                        }
                      : d.extractedDataSummary,
                    verifierUserId: data.document.verifierUserId ?? d.verifierUserId,
                    rejectedReason: null,
                  }
                : d
            ),
          };
        });
        syncDashboardStateFromRiderRef.current?.({
          ...riderData.rider,
          kycStatus: data.kycStatus ?? riderData.rider.kycStatus,
          onboardingStage: data.onboardingStage ?? riderData.rider.onboardingStage,
          status: data.status ?? riderData.rider.status,
        });
        invalidateRiderSummary(queryClient, riderId);
        notifyPendingOnboardingChanged();
        // Always refetch so vehicle / payment / aggregates match backend (all doc types).
        void refetchRiderDataInBackground();
      }
      if (pendingEv) {
        setPendingEvByDocId((prev) => {
          const next = { ...prev };
          delete next[doc.id];
          return next;
        });
        setEvReviewDocId(null);
      }
      setApproveDoc(null);
    } catch (err) {
      console.error("Error approving document:", err);
      alert(err instanceof Error ? err.message : "Failed to approve document");
    } finally {
      setApproveBusy(false);
      setActionLoading(null);
    }
  };

  /** Provider fetch only — show review modal; do not mark verified / write projection. */
  const handleElectronicVerified = (
    doc: Document,
    data: Record<string, unknown>,
    meta?: {
      numberUsed: string;
      ifscUsed?: string | null;
      verificationId?: string | null;
      providerReference?: string | null;
      confidence?: number | null;
    },
  ) => {
    const pending: ElectronicVerifyPending = {
      docId: doc.id,
      docType: doc.docType,
      docLabel: DOCUMENT_LABELS[doc.docType] || doc.docType,
      numberUsed:
        meta?.numberUsed ||
        String(
          data.pan ||
            data.dl_number ||
            data.reg_no ||
            data.account_number_masked ||
            "",
        ).trim(),
      ifscUsed: meta?.ifscUsed ?? null,
      data,
      verificationId: meta?.verificationId ?? null,
      providerReference: meta?.providerReference ?? null,
      confidence: meta?.confidence ?? null,
    };
    setPendingEvByDocId((prev) => ({ ...prev, [doc.id]: pending }));
    setEvReviewDocId(doc.id);
  };

  /** Empty card: create stub doc, then same review → approve flow as the rider app. */
  const handleElectronicWithoutDoc = async (
    docType: string,
    data: Record<string, unknown>,
    meta?: {
      numberUsed: string;
      ifscUsed?: string | null;
      verificationId?: string | null;
      providerReference?: string | null;
      confidence?: number | null;
    },
  ) => {
    try {
      setActionLoading(`upload:${docType}`);
      const res = await fetch(`/api/riders/${riderId}/documents/ensure`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayDocType: docType }),
      });
      const result = await res.json();
      if (!result.success || !result.data) {
        throw new Error(result.error || "Could not prepare document");
      }
      const stub = result.data as Document;
      setRiderData((prev) => {
        if (!prev) return prev;
        const exists = prev.documents.some((d) => d.id === stub.id && d.docType === stub.docType);
        return {
          ...prev,
          documents: exists
            ? prev.documents.map((d) =>
                d.id === stub.id && d.docType === stub.docType ? { ...d, ...stub } : d,
              )
            : [...prev.documents, stub],
        };
      });
      handleElectronicVerified(stub, data, meta);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Electronic verify failed");
    } finally {
      setActionLoading(null);
    }
  };

  const handleApproveFromEvReview = async () => {
    if (evReviewDocId == null || approveBusy) return;
    const pending = pendingEvByDocId[evReviewDocId];
    const doc = riderData?.documents.find((d) => d.id === evReviewDocId);
    if (!doc || !isManualUploadMethod(doc.verificationMethod)) return;
    // The review modal is already the confirmation. Do not open a second dialog.
    await handleConfirmApprove({
      ...doc,
      docNumber: pending?.numberUsed || doc.docNumber,
    });
  };

  const handleDiscardEvReview = () => {
    if (evReviewDocId == null) return;
    const id = evReviewDocId;
    setPendingEvByDocId((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setEvReviewDocId(null);
  };

  const handleRejectDocument = (doc: Document) => {
    // Only allow rejecting MANUAL_UPLOAD documents
    if (!isManualUploadMethod(doc.verificationMethod)) {
      return;
    }
    
    setRejectingDoc(doc);
    setRejectReason("");
    setRejectModalOpen(true);
  };

  const handleConfirmReject = async () => {
    if (!rejectingDoc || !rejectReason.trim()) {
      alert("Please provide a rejection reason");
      return;
    }

    try {
      setActionLoading(documentActionKey(rejectingDoc));

      const response = await fetch(
        `/api/riders/${riderId}/documents/${rejectingDoc.id}/reject`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            reason: rejectReason.trim(),
            displayDocType: rejectingDoc.docType,
            expectedDocumentVersion: readRcDocumentVersion(rejectingDoc.metadata),
          }),
        }
      );

      const result = await response.json();

      if (!result.success) {
        throw new Error(result.error || "Failed to reject document");
      }

      // Optimistic update: mark document as rejected in state
      if (rejectingDoc && riderData) {
        setRiderData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            documents: prev.documents.map((d) =>
              d.id === rejectingDoc.id && d.docType === rejectingDoc.docType
                ? {
                    ...d,
                    verified: false,
                    verificationStatus: "rejected",
                    rejectedReason: rejectReason.trim(),
                    requiresManualReview: true,
                    verifiedAt: null,
                  }
                : d
            ),
          };
        });
      }
      setRejectModalOpen(false);
      setRejectingDoc(null);
      setRejectReason("");
      notifyPendingOnboardingChanged();
      refetchRiderDataInBackground();
      invalidateRiderSummary(queryClient, riderId);
    } catch (err) {
      console.error("Error rejecting document:", err);
      alert(err instanceof Error ? err.message : "Failed to reject document");
    } finally {
      setActionLoading(null);
    }
  };

  const getDocumentsByType = (docType: string): Document[] => {
    if (!riderData) return [];
    return riderData.documents.filter((doc) => doc.docType === docType);
  };

  const getLatestDocument = (docType: string): Document | null => {
    const docs = getDocumentsByType(docType);
    if (docs.length > 0) return docs[0];
    if (docType === "selfie") {
      const profile = getDocumentsByType("profile_photo");
      if (profile.length > 0) return profile[0];
    }
    if (docType === "profile_photo") {
      const selfie = getDocumentsByType("selfie");
      if (selfie.length > 0) return selfie[0];
    }
    // App Cashfree bank verify used to write only rider_payment_methods —
    // surface that as a bank_proof card so agents aren't stuck on "No document".
    if (docType === "bank_proof") {
      const pm = riderData?.paymentMethods?.find((p) => p.methodType === "bank");
      if (!pm) return null;
      const verified = String(pm.verificationStatus).toLowerCase() === "verified";
      // Pending/rejected bank without a real bank_proof row → empty card + EV.
      if (!verified) return null;
      return {
        id: -Math.abs(pm.id),
        docType: "bank_proof",
        fileUrl: "electronic_verified",
        r2Key: null,
        docNumber: pm.accountNumberMasked ?? null,
        verificationMethod: "APP_VERIFIED",
        verified: true,
        verifierUserId: null,
        verifierName: null,
        rejectedReason: null,
        extractedName: pm.accountHolderName,
        extractedDob: null,
        extractedDataSummary: {
          verifiedData: {
            name_at_bank: pm.accountHolderName,
            bank_name: pm.bankName,
            branch_name: pm.branch,
            ifsc: pm.ifsc,
            account_number_masked: pm.accountNumberMasked,
            account_status: "VALID",
          },
          provider: "cashfree",
          method: "APP_VERIFIED",
          source: "rider_payment_methods",
        },
        metadata: {
          ifsc: pm.ifsc,
          bankAccountMasked: pm.accountNumberMasked,
          bankHolderName: pm.accountHolderName,
          bankVerificationOnly: true,
        },
        verifiedAt: pm.verifiedAt ?? null,
        createdAt: pm.createdAt,
      };
    }
    return null;
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#E8F5EC] p-6">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-[#0A2342]" />
          <p className="text-sm font-medium text-[#0A2342]">Loading rider verification…</p>
        </div>
      </div>
    );
  }

  if (pageError) {
    const isNotFound = pageError.type === "not_found";
    const isInvalidId = pageError.type === "invalid_id";
    const isAuth =
      /not authenticated|session/i.test(pageError.message);

    return (
      <div className="flex min-h-[70vh] flex-col items-center justify-center bg-[#E8F5EC] px-6 py-12">
        <AlertCircle
          className={`mb-4 h-10 w-10 ${
            isNotFound || isInvalidId ? "text-amber-600" : "text-rose-600"
          }`}
        />
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-400">
          Verification desk
        </p>
        <h1 className="mt-2 text-center text-2xl font-semibold tracking-tight text-[#0A2342]">
          {isAuth
            ? "Session expired"
            : isNotFound
              ? "Rider not found"
              : isInvalidId
                ? "Invalid rider ID"
                : "Could not load rider"}
        </h1>
        <p className="mx-auto mt-3 max-w-md text-center text-sm leading-relaxed text-gray-600">
          {isAuth
            ? "Please sign in again, then open this rider from the list."
            : pageError.message}
        </p>
        {isNotFound && !isNaN(riderId) && (
          <p className="mt-2 font-mono text-xs text-gray-400">GMR{riderId}</p>
        )}
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <button
            type="button"
            onClick={() => router.push(isAuth ? "/login" : "/dashboard/riders")}
            className="w-full rounded-lg bg-[#0A2342] px-5 py-2.5 text-sm font-semibold text-white sm:w-auto"
          >
            {isAuth ? "Go to login" : "Back to riders list"}
          </button>
          {!isInvalidId && !isAuth && (
            <button
              type="button"
              onClick={() => void fetchRiderData()}
              className="w-full rounded-lg border border-gray-300 bg-transparent px-5 py-2.5 text-sm font-semibold text-gray-700 sm:w-auto"
            >
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!riderData) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center bg-[#E8F5EC] p-6">
        <Loader2 className="h-8 w-8 animate-spin text-[#0A2342]" />
      </div>
    );
  }

  const isAlreadyVerified = riderData.rider.onboardingStage === "ACTIVE" && riderData.rider.kycStatus === "APPROVED";
  const isBlocked = riderData.rider.status === "BLOCKED" || riderData.rider.status === "BANNED";
  const vehicleDocCtx = readVehicleOnboardingContext({
    documents: riderData.documents,
    vehicleChoice: riderData.rider.vehicleChoice,
    fuelType: riderData.vehicle?.fuelType,
  });
  const skippedOnboardingDocs = readSkippedOnboardingDocs(riderData.documents);
  const allDocTypesForPending = [
    ...DOCUMENT_SECTIONS.identity,
    ...DOCUMENT_SECTIONS.vehicle,
    ...DOCUMENT_SECTIONS.additional,
  ];
  const pendingVerificationDocs = allDocTypesForPending
    .map((docType) => {
      const doc = getLatestDocument(docType);
      const need = isDocTypeNeededForVehicle(docType, vehicleDocCtx);
      const meta = resolveDocBlockMeta(
        doc,
        docType,
        Boolean(riderData.rider.panSkipOverride),
        skippedOnboardingDocs,
        need,
      );
      return meta.status === "pending"
        ? { docType, label: DOCUMENT_LABELS[docType] || docType }
        : null;
    })
    .filter((x): x is { docType: string; label: string } => Boolean(x));
  const hasPendingVerification = pendingVerificationDocs.length > 0;
  const riderInitials = (riderData.rider.name || "R")
    .trim()
    .split(/\s+/)
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-[#E8F5EC]">
      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:space-y-8 sm:p-6 lg:p-8">
      {/* Plain header — no card */}
      <div className="flex flex-col gap-4 border-b border-black/5 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-500">
            Rider KYC · Verification desk
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#0A2342] sm:text-3xl">
            Rider Onboarding Verification
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-gray-600">
            Review identity, vehicle, and supporting documents. Approve, reject, or verify electronically.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-white/70 px-3 py-1 text-xs font-semibold text-[#0A2342]">
              GMR{riderData.rider.id}
            </span>
            <span className="rounded-full bg-white/70 px-3 py-1 text-xs font-semibold text-emerald-800">
              {riderData.rider.kycStatus}
            </span>
            <span className="rounded-full bg-white/70 px-3 py-1 text-xs font-medium text-gray-700">
              {ONBOARDING_STAGE_LABELS[riderData.rider.onboardingStage] ?? riderData.rider.onboardingStage}
            </span>
            {hasPendingVerification ? (
              <span className="rounded-full bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-800 ring-1 ring-rose-200">
                Verification pending · {pendingVerificationDocs.length}
              </span>
            ) : null}
          </div>
        </div>
        <button
          onClick={() => {
            const returnTo =
              typeof window !== "undefined"
                ? new URLSearchParams(window.location.search).get("returnTo")
                : null;
            if (returnTo && returnTo.startsWith("/dashboard/riders")) {
              router.push(returnTo);
              return;
            }
            router.push("/dashboard/riders");
          }}
          className="shrink-0 rounded-lg border border-gray-300 bg-white/80 px-4 py-2.5 text-sm font-semibold text-gray-800"
        >
          ← Back to riders
        </button>
      </div>

      {/* Warning Banners */}
      {hasPendingVerification && (
        <div className="rounded-2xl border border-rose-300 bg-rose-50/95 p-4 shadow-sm backdrop-blur">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-rose-600" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-rose-900">
                Verification pending
              </h3>
              <p className="mt-1 text-sm text-rose-800">
                {pendingVerificationDocs.length} document
                {pendingVerificationDocs.length === 1 ? "" : "s"} submitted and awaiting
                review
                {pendingVerificationDocs.length
                  ? `: ${pendingVerificationDocs.map((d) => d.label).join(", ")}`
                  : ""}
                . Highlighted cards below need action.
              </p>
            </div>
          </div>
        </div>
      )}

      {isAlreadyVerified && !hasPendingVerification && (
        <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/90 p-4 shadow-sm backdrop-blur">
          <div className="flex items-start gap-3">
            <CheckCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-emerald-600" />
            <div>
              <h3 className="text-sm font-semibold text-emerald-900">Rider already verified</h3>
              <p className="mt-1 text-sm text-emerald-800">
                Onboarding is complete and documents are verified. Re-run verification only when required.
              </p>
            </div>
          </div>
        </div>
      )}

      {isAlreadyVerified && hasPendingVerification && (
        <div className="rounded-2xl border border-amber-200/80 bg-amber-50/90 p-4 shadow-sm backdrop-blur">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-600" />
            <div>
              <h3 className="text-sm font-semibold text-amber-900">
                Rider active — some documents still pending
              </h3>
              <p className="mt-1 text-sm text-amber-800">
                Account is active, but the highlighted documents below still need verification.
              </p>
            </div>
          </div>
        </div>
      )}

      {isBlocked && (
        <div className="rounded-2xl border border-rose-200/80 bg-rose-50/90 p-4 shadow-sm backdrop-blur">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-rose-600" />
            <div>
              <h3 className="text-sm font-semibold text-rose-900">Rider account blocked</h3>
              <p className="mt-1 text-sm text-rose-800">
                Unblock this rider from the main dashboard before verifying documents. Status:{" "}
                <span className="font-semibold">{riderData.rider.status}</span>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Rider Info Summary */}
      <div className="overflow-hidden rounded-3xl border border-white/80 bg-white/95 shadow-[0_18px_50px_-32px_rgba(10,35,66,0.35)] backdrop-blur">
        <div className="flex flex-col gap-4 border-b border-gray-100 bg-gradient-to-r from-slate-50 to-white px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-4 min-w-0">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#0A2342] text-lg font-semibold text-white shadow-lg shadow-[#0A2342]/25">
              {riderInitials}
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold text-[#0A2342]">
                {riderData.rider.name || "Unnamed rider"}
              </h2>
              <p className="mt-0.5 text-sm text-gray-500">
                GMR{riderData.rider.id} · {riderData.rider.mobile}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
              {riderData.rider.status}
            </span>
            <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-100">
              KYC · {riderData.rider.kycStatus}
            </span>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 sm:p-6 md:grid-cols-3 lg:grid-cols-4">
          {(
            [
              ["Rider ID", `GMR${riderData.rider.id}`, false],
              ["Name", riderData.rider.name || "—", false],
              ["Mobile", riderData.rider.mobile, false],
              [
                "Onboarding stage",
                ONBOARDING_STAGE_LABELS[riderData.rider.onboardingStage] ??
                  riderData.rider.onboardingStage,
                false,
              ],
              ["KYC status", riderData.rider.kycStatus, false],
              ["Account status", riderData.rider.status, false],
              [
                "Registered Address",
                formatRiderAddressLine({
                  address: riderData.rider.registeredAddress,
                  district: riderData.rider.registeredDistrict,
                  city: riderData.rider.registeredCity,
                  region: riderData.rider.registeredRegion,
                  state: riderData.rider.registeredState,
                  pincode: riderData.rider.registeredPincode,
                }),
                true,
              ],
            ] as Array<[string, string, boolean]>
          ).map(([label, value, wide]) => (
            <div
              key={label}
              className={`rounded-2xl border border-gray-100 bg-gradient-to-b from-gray-50/80 to-white px-4 py-3${
                wide ? " sm:col-span-2 lg:col-span-2" : ""
              }`}
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{label}</p>
              <p
                className={`mt-1 text-sm font-semibold text-gray-900${
                  wide ? " break-words" : " truncate"
                }`}
              >
                {value}
              </p>
            </div>
          ))}
          {(riderData.vehicle || riderData.rider.vehicleChoice) && (
            <>
              <div className="rounded-2xl border border-gray-100 bg-gradient-to-b from-gray-50/80 to-white px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Vehicle / Fuel</p>
                <p className="mt-1 truncate text-sm font-semibold text-gray-900">
                  {riderData.vehicle?.fuelType || riderData.rider.vehicleChoice || "—"}
                </p>
              </div>
              {riderData.vehicle && (
                <>
                  <div className="rounded-2xl border border-gray-100 bg-gradient-to-b from-gray-50/80 to-white px-4 py-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Vehicle type</p>
                    <p className="mt-1 truncate text-sm font-semibold text-gray-900">
                      {String(riderData.vehicle.vehicleType || "—").charAt(0).toUpperCase() +
                        String(riderData.vehicle.vehicleType || "").slice(1).toLowerCase()}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-gray-100 bg-gradient-to-b from-gray-50/80 to-white px-4 py-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Make</p>
                    <p className="mt-1 truncate text-sm font-semibold text-gray-900">{riderData.vehicle.make || "—"}</p>
                  </div>
                  <div className="rounded-2xl border border-gray-100 bg-gradient-to-b from-gray-50/80 to-white px-4 py-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Model</p>
                    <p className="mt-1 truncate text-sm font-semibold text-gray-900">{riderData.vehicle.model || "—"}</p>
                  </div>
                  {riderData.vehicle.registrationNumber && (
                    <div className="rounded-2xl border border-gray-100 bg-gradient-to-b from-gray-50/80 to-white px-4 py-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Registration</p>
                      <p className="mt-1 truncate font-mono text-sm font-semibold text-gray-900">
                        {riderData.vehicle.registrationNumber}
                      </p>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Working Address — current + previous history (above Onboarding fees) */}
      {(() => {
        const workingLine = formatRiderAddressLine({
          address: riderData.rider.address,
          district: riderData.rider.district,
          city: riderData.rider.city,
          region: riderData.rider.region,
          state: riderData.rider.state,
          pincode: riderData.rider.pincode,
        });
        const history = riderData.workingLocationHistory ?? [];
        const previous = history.filter((h) => !h.isCurrent);
        const sourceLabel = (source: string | null | undefined) => {
          switch (String(source || "").toLowerCase()) {
            case "duty_update":
              return "Duty update";
            case "gps_auto":
              return "GPS";
            case "manual_select":
              return "Manual select";
            case "manual_other":
              return "Manual other";
            case "system_backfill":
              return "System";
            default:
              return source || "—";
          }
        };
        return (
          <div className="overflow-hidden rounded-3xl border border-emerald-100 bg-white shadow-[0_18px_50px_-32px_rgba(10,35,66,0.3)]">
            <div className="border-b border-emerald-100 bg-gradient-to-r from-emerald-50 to-white px-6 py-5">
              <h2 className="text-lg font-semibold text-[#0A2342]">Working Address</h2>
              <p className="mt-1 text-sm text-gray-500">
                Current work area. Updates when the rider changes working location; previous areas stay in history.
              </p>
            </div>
            <div className="space-y-4 p-6">
              <div className="rounded-2xl border border-emerald-100 bg-emerald-50/40 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
                    Current working address
                  </p>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                    Current
                  </span>
                </div>
                <p className="mt-1 text-sm font-semibold text-gray-900 break-words">{workingLine}</p>
              </div>

              {previous.length > 0 ? (
                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                    Previous working addresses
                  </p>
                  <div className="overflow-x-auto rounded-2xl border border-gray-100">
                    <table className="min-w-full divide-y divide-gray-100 text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">
                            Address
                          </th>
                          <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">
                            Source
                          </th>
                          <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">
                            Changed
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 bg-white">
                        {previous.map((h) => (
                          <tr key={h.id} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2.5 text-sm font-medium text-gray-900 break-words">
                              {formatRiderAddressLine({
                                address: h.address,
                                district: h.district,
                                city: h.city,
                                region: h.region,
                                state: h.state,
                                pincode: h.pincode,
                              })}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-gray-600">
                              {sourceLabel(h.source)}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-gray-600 whitespace-nowrap">
                              {h.changedAt
                                ? new Date(h.changedAt).toLocaleString("en-IN", {
                                    day: "numeric",
                                    month: "short",
                                    year: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })
                                : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-gray-500">
                  No previous working address yet. History appears after the rider changes their work location.
                </p>
              )}
            </div>
          </div>
        );
      })()}

      {/* Onboarding Fees Section */}
      {riderData.onboardingPayments && riderData.onboardingPayments.length > 0 && (
        <div className="overflow-hidden rounded-3xl border border-violet-100 bg-white shadow-[0_18px_50px_-32px_rgba(10,35,66,0.3)]">
          <div className="border-b border-violet-100 bg-gradient-to-r from-violet-50 to-white px-6 py-5">
            <h2 className="text-lg font-semibold text-[#0A2342]">Onboarding fees</h2>
            <p className="mt-1 text-sm text-gray-500">Registration payments linked to this rider</p>
          </div>
          <div className="p-6">
          <div className="mb-4 rounded-2xl border border-violet-100 bg-violet-50/50 p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Total paid</span>
              <span className="text-2xl font-bold tabular-nums text-[#0A2342]">
                ₹{riderData.onboardingPayments.filter((p) => p.status === "completed").reduce((sum, p) => sum + Number(p.amount), 0).toFixed(2)}
              </span>
            </div>
            {riderData.onboardingPayments.some(p => p.status !== "completed") && (
              <div className="mt-2 text-xs text-amber-600">
                Note: Some payments are pending or failed
              </div>
            )}
          </div>
          <div className="overflow-x-auto rounded-2xl border border-gray-100">
            <table className="min-w-full divide-y divide-gray-100 text-sm">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">Ref ID</th>
                  <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">Amount</th>
                  <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">Provider</th>
                  <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">Status</th>
                  <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">Payment ID</th>
                  <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-500">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {riderData.onboardingPayments.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/80">
                    <td className="px-3 py-2.5 font-mono text-xs text-gray-900">{p.refId || "—"}</td>
                    <td className="px-3 py-2.5 font-bold tabular-nums text-gray-900">₹{Number(p.amount).toFixed(2)}</td>
                    <td className="px-3 py-2.5 text-xs text-gray-600">{p.provider || "—"}</td>
                    <td className="px-3 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        p.status === "completed" ? "bg-emerald-100 text-emerald-800" :
                        p.status === "failed" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"
                      }`}>
                        {p.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-gray-600">{p.paymentId || "—"}</td>
                    <td className="px-3 py-2.5 text-xs text-gray-600">{new Date(p.createdAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
        </div>
      )}

      {/* Verification Progress Summary */}
      <div className="overflow-hidden rounded-2xl border border-white/80 bg-white shadow-[0_18px_50px_-32px_rgba(10,35,66,0.3)]">
        <div className="border-b border-gray-100 bg-gradient-to-r from-slate-50 to-white px-4 py-2.5 sm:px-5">
          <h2 className="text-base font-semibold text-[#0A2342]">Verification progress</h2>
          <p className="text-xs text-gray-500">Identity and vehicle document completion</p>
        </div>
        <div className="space-y-2.5 p-3 sm:p-4">
          {(() => {
            const allDocs = riderData.documents || [];
            const panSkipOverride = Boolean(riderData.rider.panSkipOverride);
            const identityProgress = computeIdentityVerificationProgress(
              allDocs,
              (docType) => Boolean(getLatestDocument(docType)?.verified),
              (docType) => getLatestDocument(docType) != null,
              { panSkipOverride },
            );
            const identityVerified = identityProgress.verified;
            const identityUploaded = identityProgress.uploaded;
            const identityTotal = identityProgress.total;
            
            const skippedVehicleTypes = new Set(
              skippedOnboardingDocs.map((c) => String(c || "").trim().toLowerCase()),
            );
            const requiredVehicleTypes = DOCUMENT_SECTIONS.vehicle.filter((docType) => {
              if (docType.startsWith("dl") && (skippedVehicleTypes.has("dl") || skippedVehicleTypes.has("dl_front") || skippedVehicleTypes.has("dl_back"))) {
                return false;
              }
              if (docType === "rc" && skippedVehicleTypes.has("rc")) return false;
              return isDocTypeNeededForVehicle(docType, vehicleDocCtx) !== "not_needed";
            });
            const vehicleVerified = requiredVehicleTypes.filter((docType) => {
              const doc = allDocs.find((d) => d.docType === docType || (docType.startsWith("dl") && d.docType === "dl"));
              return Boolean(doc?.verified);
            }).length;
            const vehicleUploaded = requiredVehicleTypes.filter(
              (docType) => allDocs.some((d) => d.docType === docType || (docType.startsWith("dl") && d.docType === "dl"))
            ).length;
            const vehicleTotal = requiredVehicleTypes.length;
            
            const additionalDocs = allDocs.filter(d => DOCUMENT_SECTIONS.additional.includes(d.docType));
            const additionalVerified = additionalDocs.filter(d => d.verified).length;
            
            const allRequiredVerified = identityProgress.complete && vehicleVerified === vehicleTotal;
            const paymentCompleted = (riderData.onboardingPayments ?? []).some((p) => p.status === "completed");
            const isActive = riderData.rider.status === "ACTIVE";
            
            return (
              <>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <ProgressBar label="Identity Documents" current={identityVerified} total={identityTotal} uploaded={identityUploaded} />
                  <ProgressBar label="Vehicle Documents" current={vehicleVerified} total={vehicleTotal} uploaded={vehicleUploaded} />
                </div>
                {additionalDocs.length > 0 && (
                  <ProgressBar label="Additional Documents" current={additionalVerified} total={additionalDocs.length} />
                )}
                
                {allRequiredVerified && paymentCompleted && isActive && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
                      <CheckCircle className="h-4 w-4 shrink-0" />
                      Rider is active and ready to accept orders.
                    </p>
                  </div>
                )}

                {allRequiredVerified && paymentCompleted && !isActive && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      All documents verified and payment received. Activating rider…
                    </p>
                  </div>
                )}

                {allRequiredVerified && !paymentCompleted && (
                  <div className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-sky-900">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      Documents verified. Waiting for onboarding payment before activation.
                    </p>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Backend-authoritative service eligibility (§41) — which services this rider can
          actually receive, and the documents gating the rest. */}
      <RiderEligibilitySummaryCard riderId={riderId} />

      {/* Per-vehicle eligibility + verification history (§46). */}
      <RiderVehiclesCard riderId={riderId} />

      {/* Identity Documents */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3.5 sm:px-5">
          <h2 className="text-base font-semibold text-[#0A2342]">Identity Documents</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Click a block for details. Manual approve and Cashfree verify use the same{" "}
            <span className="font-medium text-slate-700">rider_documents</span> records.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 sm:p-5 xl:grid-cols-3 xl:items-stretch">
          {DOCUMENT_SECTIONS.identity.map((docType) => {
            const doc = getLatestDocument(docType);
            if (docType === "aadhaar_back") {
              const aadhaarMethod =
                getLatestDocument("aadhaar_front")?.verificationMethod ||
                doc?.verificationMethod;
              if (isElectronicallyVerifiedMethod(aadhaarMethod)) return null;
            }
            const aadhaarFrontLabel =
              docType === "aadhaar_front" &&
              isElectronicallyVerifiedMethod(doc?.verificationMethod)
                ? "Aadhaar Card"
                : undefined;
            const title = aadhaarFrontLabel || DOCUMENT_LABELS[docType] || docType;
            const panSkip = Boolean(riderData.rider.panSkipOverride);
            const meta = resolveDocBlockMeta(
              doc,
              docType,
              panSkip,
              skippedOnboardingDocs,
              isDocTypeNeededForVehicle(docType, vehicleDocCtx),
            );
            const rawNumber =
              doc?.docNumber ||
              (docType === "aadhaar_front" || docType === "aadhaar_back"
                ? riderData.rider.aadhaarNumber
                : docType === "pan"
                  ? riderData.rider.panNumber
                  : null);
            const kind =
              docType.startsWith("aadhaar") ? "aadhaar" : docType === "pan" ? "pan" : undefined;
            const previewUrl = summaryCardPreviewUrl(
              doc,
              docType,
              riderData.rider.selfieUrl,
              mediaNonce || (doc && doc.id > 0 ? imageRefreshKeys[doc.id] : undefined),
            );
            return (
              <DocumentSummaryBlock
                key={docType}
                title={title}
                status={meta.status}
                statusLabel={meta.statusLabel}
                subtitle={meta.subtitle}
                maskedNumber={
                  DOC_TYPES_WITH_NUMBER.has(docType)
                    ? maskDocNumberForBlock(rawNumber, kind)
                    : "—"
                }
                showDocumentNumber={DOC_TYPES_WITH_NUMBER.has(docType)}
                previewImageUrl={previewUrl}
                previewIsPdf={Boolean(previewUrl && isPdfAttachmentRef(previewUrl))}
                onPreviewClick={() => handlePreviewSummaryImage(docType, doc)}
                onClick={() => {
                  // Missing selfie → one upload modal only (no Document Detail → Confirm → Edit chain).
                  if (
                    docType === "selfie" &&
                    (meta.status === "missing" || meta.status === "rejected") &&
                    !isBlocked
                  ) {
                    handleStartUpload(docType);
                    return;
                  }
                  setDetailDocType(docType);
                }}
              />
            );
          })}
        </div>
        <div className="border-t border-slate-100 px-4 py-3 sm:px-5">
          <PanSkipInlineControl
            riderId={riderId}
            panSkipOverride={Boolean(riderData.rider.panSkipOverride)}
            panSkipReason={riderData.rider.panSkipReason}
            panSkipEnabledByName={riderData.rider.panSkipEnabledByName}
            panSkipEnabledByEmail={riderData.rider.panSkipEnabledByEmail}
            panSkipEnabledAt={riderData.rider.panSkipEnabledAt}
            panVerified={Boolean(getLatestDocument("pan")?.verified)}
            canEdit={canEditPanSkip && !isBlocked}
            onUpdated={() => void refetchRiderDataInBackground()}
            compact
          />
        </div>
      </div>

      {/* Vehicle Documents */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3.5 sm:px-5">
          <h2 className="text-base font-semibold text-[#0A2342]">Vehicle Documents</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            DL / RC upload and Cashfree electronic verify. Click a block for details.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 sm:p-5 xl:grid-cols-3 xl:items-stretch">
          {DOCUMENT_SECTIONS.vehicle.map((docType) => {
            const doc = getLatestDocument(docType);
            const meta = resolveDocBlockMeta(
              doc,
              docType,
              false,
              skippedOnboardingDocs,
              isDocTypeNeededForVehicle(docType, vehicleDocCtx),
            );
            return (
              <DocumentSummaryBlock
                key={docType}
                title={DOCUMENT_LABELS[docType] || docType}
                status={meta.status}
                statusLabel={meta.statusLabel}
                subtitle={meta.subtitle}
                maskedNumber={
                  DOC_TYPES_WITH_NUMBER.has(docType)
                    ? maskDocNumberForBlock(doc?.docNumber)
                    : "—"
                }
                showDocumentNumber={DOC_TYPES_WITH_NUMBER.has(docType)}
                previewImageUrl={summaryCardPreviewUrl(doc, docType)}
                previewIsPdf={Boolean(
                  (() => {
                    const u = summaryCardPreviewUrl(doc, docType);
                    return u && isPdfAttachmentRef(u);
                  })(),
                )}
                onPreviewClick={() => handlePreviewSummaryImage(docType, doc)}
                onClick={() => setDetailDocType(docType)}
              />
            );
          })}
        </div>
      </div>

      {/* Additional Documents */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3.5 sm:px-5">
          <h2 className="text-base font-semibold text-[#0A2342]">Additional Documents</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Optional proofs (rental, EV, bank, insurance, vehicle photo, UPI). Click a block for details.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 sm:p-5 xl:grid-cols-3 xl:items-stretch">
          {DOCUMENT_SECTIONS.additional.map((docType) => {
            const doc = getLatestDocument(docType);
            const meta = resolveDocBlockMeta(
              doc,
              docType,
              false,
              skippedOnboardingDocs,
              isDocTypeNeededForVehicle(docType, vehicleDocCtx),
            );
            return (
              <DocumentSummaryBlock
                key={docType}
                title={
                  docType === "bank_proof"
                    ? `${DOCUMENT_LABELS[docType] || docType} (Optional)`
                    : DOCUMENT_LABELS[docType] || docType
                }
                status={meta.status}
                statusLabel={meta.statusLabel}
                subtitle={meta.subtitle}
                maskedNumber={
                  DOC_TYPES_WITH_NUMBER.has(docType)
                    ? maskDocNumberForBlock(doc?.docNumber)
                    : "—"
                }
                showDocumentNumber={DOC_TYPES_WITH_NUMBER.has(docType)}
                previewImageUrl={summaryCardPreviewUrl(doc, docType)}
                previewIsPdf={Boolean(
                  (() => {
                    const u = summaryCardPreviewUrl(doc, docType);
                    return u && isPdfAttachmentRef(u);
                  })(),
                )}
                onPreviewClick={() => handlePreviewSummaryImage(docType, doc)}
                onClick={() => setDetailDocType(docType)}
              />
            );
          })}
        </div>
      </div>

      <DocumentDetailModalShell
        open={Boolean(detailDocType)}
        size={
          detailDocType &&
          (detailDocType.startsWith("dl") ||
            detailDocType === "rc" ||
            detailDocType.startsWith("aadhaar") ||
            detailDocType === "pan")
            ? "wide"
            : "default"
        }
        title={
          detailDocType
            ? (() => {
                const doc = getLatestDocument(detailDocType);
                if (
                  detailDocType === "aadhaar_front" &&
                  isElectronicallyVerifiedMethod(doc?.verificationMethod)
                ) {
                  return "Aadhaar Card";
                }
                return DOCUMENT_LABELS[detailDocType] || detailDocType;
              })()
            : "Document details"
        }
        statusLabel={
          detailDocType
            ? resolveDocBlockMeta(
                getLatestDocument(detailDocType),
                detailDocType,
                Boolean(riderData.rider.panSkipOverride),
                readSkippedOnboardingDocs(riderData.documents),
              ).statusLabel
            : null
        }
        onClose={() => {
          setDetailDocType(null);
          setDetailEditing(false);
          setEditingDoc(null);
        }}
      >
        {detailDocType ? (
          (() => {
            const docType = detailDocType;
            const doc = getLatestDocument(docType);
            const isIdentity = DOCUMENT_SECTIONS.identity.includes(docType);
            const isAdditional = DOCUMENT_SECTIONS.additional.includes(docType);
            const aadhaarFrontLabel =
              docType === "aadhaar_front" &&
              isElectronicallyVerifiedMethod(doc?.verificationMethod)
                ? "Aadhaar Card"
                : undefined;
            const isSyntheticBank = docType === "bank_proof" && doc != null && doc.id < 0;
            const realBankDoc =
              docType === "bank_proof"
                ? getDocumentsByType("bank_proof")[0] ?? null
                : doc;
            const actionDoc = isAdditional && docType === "bank_proof" ? realBankDoc : doc;

            if (detailEditing && editingDoc) {
              return (
                <DocumentEditModal
                  variant="embedded"
                  hideChrome
                  isOpen
                  onClose={() => {
                    setDetailEditing(false);
                    setEditingDoc(null);
                  }}
                  onSave={handleSaveEdit}
                  onRemove={handleRemoveEdit}
                  currentDocNumber={editingDoc.docNumber}
                  currentImageUrl={
                    resolveDocumentPreviewUrl(
                      editingDoc,
                      isSelfieDocType(editingDoc.docType)
                        ? riderData?.rider?.selfieUrl
                        : null,
                    )
                      ? withAttachmentCacheBust(
                          resolveDocumentPreviewUrl(
                            editingDoc,
                            isSelfieDocType(editingDoc.docType)
                              ? riderData?.rider?.selfieUrl
                              : null,
                          ),
                          mediaNonce || imageRefreshKeys[editingDoc.id] || Date.now(),
                        )
                      : null
                  }
                  currentR2Key={
                    editingDoc.fileUrl === "pending" || !editingDoc.r2Key
                      ? null
                      : editingDoc.r2Key
                  }
                  docType={editingDoc.docType}
                  isLoading={
                    actionLoading === documentActionKey(editingDoc) ||
                    actionLoading === `upload:${editingDoc.docType}`
                  }
                />
              );
            }

            return (
              <DocumentCard
                riderId={riderId}
                docType={docType}
                document={doc}
                isOptional={docType === "bank_proof"}
                titleOverride={aadhaarFrontLabel}
                riderDob={riderData?.rider?.dob ?? null}
                riderAadhaarNumber={
                  isIdentity ? riderData?.rider?.aadhaarNumber ?? null : null
                }
                riderPanNumber={
                  isIdentity ? riderData?.rider?.panNumber ?? null : null
                }
                fallbackPreviewUrl={
                  isSelfieDocType(docType)
                    ? riderData?.rider?.selfieUrl
                      ? withAttachmentCacheBust(
                          riderData.rider.selfieUrl,
                          mediaNonce ||
                            (actionDoc && actionDoc.id > 0
                              ? imageRefreshKeys[actionDoc.id]
                              : undefined),
                        )
                      : null
                    : null
                }
                imageRefreshKey={
                  mediaNonce ||
                  (actionDoc && actionDoc.id > 0
                    ? imageRefreshKeys[actionDoc.id]
                    : doc
                      ? imageRefreshKeys[doc.id]
                      : undefined)
                }
                onView={() => {
                  if (!doc || (isSyntheticBank && docType === "bank_proof")) return;
                  const previewFallback =
                    isSelfieDocType(docType) ? riderData?.rider?.selfieUrl : null;
                  if (!hasDocumentPreview(doc, previewFallback)) return;
                  handleViewDocument({
                    ...doc,
                    fileUrl:
                      resolveDocumentPreviewUrl(doc, previewFallback) || doc.fileUrl,
                  });
                }}
                onEdit={() => {
                  if (isBlocked) return;
                  if (isSelfieDocType(docType)) {
                    if (actionDoc && actionDoc.id > 0) {
                      handleEditDocument(actionDoc);
                    } else {
                      handleStartUpload(docType);
                    }
                    return;
                  }
                  if (
                    actionDoc &&
                    isManualUploadMethod(actionDoc.verificationMethod)
                  ) {
                    handleEditDocument(actionDoc);
                  }
                }}
                onReplaceImage={
                  !isBlocked
                    ? (file) => handleReplaceImage(docType, file)
                    : undefined
                }
                onUpload={() => !isBlocked && handleStartUpload(docType)}
                onRemoveImage={
                  isSelfieDocType(docType)
                    ? async () => {
                        if (isBlocked) return;
                        if (!actionDoc || actionDoc.id <= 0) {
                          handleStartUpload(docType);
                          return;
                        }
                        const ok =
                          typeof window !== "undefined"
                            ? window.confirm(
                                "Remove this selfie? The rider will need a new photo.",
                              )
                            : true;
                        if (!ok) return;
                        await handleRemoveEdit(actionDoc);
                      }
                    : undefined
                }
                onApprove={() =>
                  actionDoc &&
                  isManualUploadMethod(actionDoc.verificationMethod) &&
                  !actionDoc.verified &&
                  !isBlocked &&
                  handleApproveDocument(actionDoc)
                }
                onReject={() =>
                  actionDoc &&
                  isManualUploadMethod(actionDoc.verificationMethod) &&
                  !actionDoc.verified &&
                  !isBlocked &&
                  handleRejectDocument(actionDoc)
                }
                onElectronicVerified={
                  actionDoc
                    ? (data, meta) => handleElectronicVerified(actionDoc, data, meta)
                    : EV_KIND_BY_DOC_TYPE[docType]
                      ? (data, meta) => handleElectronicWithoutDoc(docType, data, meta)
                      : undefined
                }
                pendingElectronicReview={
                  actionDoc && actionDoc.id > 0
                    ? pendingEvByDocId[actionDoc.id] ?? null
                    : null
                }
                onOpenPendingElectronicReview={
                  actionDoc && actionDoc.id > 0
                    ? () => setEvReviewDocId(actionDoc.id)
                    : undefined
                }
                isLoading={
                  actionDoc
                    ? actionLoading === documentActionKey(actionDoc)
                    : actionLoading === `upload:${docType}`
                }
                isDisabled={isBlocked}
                allVersions={getDocumentsByType(docType)}
                allowEmptyElectronicVerify={Boolean(EV_KIND_BY_DOC_TYPE[docType])}
              />
            );
          })()
        ) : null}
      </DocumentDetailModalShell>

      {/* Document Viewer */}
      {selectedDocument && (
        <DocumentViewer
          isOpen={viewerOpen}
          onClose={() => {
            setViewerOpen(false);
            setSelectedDocument(null);
          }}
          imageUrl={
            (() => {
              const url =
                resolveDocumentPreviewUrl(
                  selectedDocument,
                  isSelfieDocType(selectedDocument.docType)
                    ? riderData?.rider?.selfieUrl
                    : null,
                ) || selectedDocument.fileUrl || "";
              return url
                ? withAttachmentCacheBust(url, mediaNonce || imageRefreshKeys[selectedDocument.id])
                : url;
            })()
          }
          documentName={DOCUMENT_LABELS[selectedDocument.docType] ?? selectedDocument.docType ?? "Document"}
          documentNumber={selectedDocument.docNumber ?? null}
        />
      )}

      {/* Reject Modal */}
      {rejectModalOpen && rejectingDoc && (
        <RejectModal
          isOpen={rejectModalOpen}
          onClose={() => {
            setRejectModalOpen(false);
            setRejectingDoc(null);
            setRejectReason("");
          }}
          onConfirm={handleConfirmReject}
          documentName={DOCUMENT_LABELS[rejectingDoc.docType] || rejectingDoc.docType}
          reason={rejectReason}
          onReasonChange={setRejectReason}
          isLoading={actionLoading === documentActionKey(rejectingDoc)}
        />
      )}

      <ConfirmModal
        open={approveDoc != null}
        title="Approve document?"
        closeOnBackdrop={false}
        description={
          approveDoc ? (
            <span>
              Review the provider / document details first. Confirm only if you want to
              approve{" "}
              <span className="font-semibold text-gray-900">
                {DOCUMENT_LABELS[approveDoc.docType] || approveDoc.docType}
              </span>
              {approveDoc.docNumber ? (
                <>
                  {" "}
                  (<span className="font-mono">{approveDoc.docNumber}</span>)
                </>
              ) : null}
              .
            </span>
          ) : null
        }
        confirmLabel="Approve"
        cancelLabel="Cancel"
        confirmBusy={approveBusy}
        onClose={() => {
          if (!approveBusy) setApproveDoc(null);
        }}
        onConfirm={handleConfirmApprove}
      />

      <ElectronicVerifyReviewModal
        open={evReviewDocId != null && !!pendingEvByDocId[evReviewDocId]}
        pending={evReviewDocId != null ? pendingEvByDocId[evReviewDocId] ?? null : null}
        busy={evReviewBusy || approveBusy}
        onClose={() => setEvReviewDocId(null)}
        onApprove={handleApproveFromEvReview}
        onDiscard={handleDiscardEvReview}
      />
      </div>
    </div>
  );
}

// Doc types that have a document number (Aadhaar, PAN, DL, RC)
const DOC_TYPES_WITH_NUMBER = new Set([
  "aadhaar",
  "aadhaar_front",
  "aadhaar_back",
  "pan",
  "dl",
  "dl_front",
  "dl_back",
  "rc",
  "bank_proof",
]);

/** rider docType → verification-engine kind for agent electronic verify. */
const EV_KIND_BY_DOC_TYPE: Record<
  string,
  "pan" | "driving_licence" | "vehicle_rc" | "bank_account" | "aadhaar"
> = {
  aadhaar: "aadhaar",
  aadhaar_front: "aadhaar",
  pan: "pan",
  dl: "driving_licence",
  dl_front: "driving_licence",
  rc: "vehicle_rc",
  bank_proof: "bank_account",
};

// Document Card Component ? equal height, aligned, doc number always shown, image cache-bust
function RcManualReviewPanel({ document }: { document: Document }) {
  const state = resolveRcVerificationState(document);
  const meta = document.metadata && typeof document.metadata === "object" ? document.metadata : {};
  const summary =
    document.extractedDataSummary && typeof document.extractedDataSummary === "object"
      ? document.extractedDataSummary
      : {};
  const cashfree =
    (summary.verifiedData && typeof summary.verifiedData === "object"
      ? (summary.verifiedData as Record<string, unknown>)
      : null) ||
    (meta.cashfreeVerifiedData && typeof meta.cashfreeVerifiedData === "object"
      ? (meta.cashfreeVerifiedData as Record<string, unknown>)
      : null);
  const ownerName =
    String(meta.rcOwnerName || "").trim() || pickRcOwnerName(cashfree);
  const aadhaarName = String(meta.aadhaarNameCompared || "").trim();
  const version = readRcDocumentVersion(meta);
  const history = readRcReviewHistory(meta);
  if (
    state !== "MANUAL_REVIEW_PENDING" &&
    state !== "MANUAL_VERIFIED" &&
    state !== "MANUAL_REJECTED" &&
    state !== "NAME_MISMATCH" &&
    history.length === 0
  ) {
    return null;
  }
  const label = rcDashboardStatusLabel(state);
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-[12px] text-slate-800">
      <p className="font-semibold text-amber-950">{label.statusLabel}</p>
      <p className="mt-0.5 text-[11px] text-amber-900">{label.subtitle}</p>
      <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
        <p>
          <span className="text-slate-500">RC owner (Cashfree)</span>
          <span className="ml-1 font-medium">{ownerName || "—"}</span>
        </p>
        <p>
          <span className="text-slate-500">Rider / Aadhaar name</span>
          <span className="ml-1 font-medium">{aadhaarName || "—"}</span>
        </p>
        <p>
          <span className="text-slate-500">Active version</span>
          <span className="ml-1 font-mono font-medium">{version}</span>
        </p>
        {document.rejectedReason ? (
          <p className="sm:col-span-2">
            <span className="text-slate-500">Rejection reason</span>
            <span className="ml-1 font-medium">{document.rejectedReason}</span>
          </p>
        ) : null}
      </div>
      {history.length > 0 ? (
        <div className="mt-2 border-t border-amber-200/80 pt-2">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Previous submissions
          </p>
          <ul className="mt-1 space-y-1">
            {history.map((row) => (
              <li key={row.version} className="text-[11px] text-slate-600">
                Version {row.version} · {row.status || "—"}
                {row.rejectionReason ? ` · ${row.rejectionReason}` : ""}
                {row.uploadedAt ? ` · ${new Date(row.uploadedAt).toLocaleString()}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

interface DocumentCardProps {
  riderId: number;
  docType: string;
  document: Document | null;
  isOptional?: boolean;
  titleOverride?: string;
  riderDob?: string | null;
  riderAadhaarNumber?: string | null;
  riderPanNumber?: string | null;
  /** Extra image URL (e.g. riders.selfie_url) when doc.fileUrl is missing/placeholder. */
  fallbackPreviewUrl?: string | null;
  imageRefreshKey?: number;
  onView: () => void;
  onEdit: () => void;
  onUpload?: () => void;
  /** Immediate file replace (selfie / any image) without opening the edit modal. */
  onReplaceImage?: (file: File) => void | Promise<void>;
  /** Selfie (and similar): remove current image without opening the edit modal. */
  onRemoveImage?: () => void | Promise<void>;
  onApprove: () => void;
  onReject: () => void;
  onElectronicVerified?: (
    data: Record<string, unknown>,
    meta?: {
      numberUsed: string;
      ifscUsed?: string | null;
      verificationId?: string | null;
      providerReference?: string | null;
      confidence?: number | null;
    },
  ) => void;
  pendingElectronicReview?: ElectronicVerifyPending | null;
  onOpenPendingElectronicReview?: () => void;
  isLoading: boolean;
  isDisabled?: boolean;
  allVersions: Document[];
  /** Show Cashfree EV even when no upload exists (bank electronic-only path). */
  allowEmptyElectronicVerify?: boolean;
}

function DocumentCard({
  riderId,
  docType,
  document,
  isOptional = false,
  titleOverride,
  riderDob,
  riderAadhaarNumber,
  riderPanNumber,
  fallbackPreviewUrl,
  imageRefreshKey,
  onView,
  onEdit,
  onUpload,
  onReplaceImage,
  onRemoveImage,
  onApprove,
  onReject,
  onElectronicVerified,
  pendingElectronicReview,
  onOpenPendingElectronicReview,
  isLoading,
  isDisabled = false,
  allVersions,
  allowEmptyElectronicVerify = false,
}: DocumentCardProps) {
  const [evFormOpen, setEvFormOpen] = useState(false);
  const [previewBroken, setPreviewBroken] = useState(false);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const hasMultipleVersions = allVersions.length > 1;
  const showDocNumber = DOC_TYPES_WITH_NUMBER.has(docType);
  const autoVerifyDisplay =
    document && docType !== "aadhaar_back"
      ? getRiderDocAutoVerificationDisplay(document)
      : null;
  const numberFromAuto =
    autoVerifyDisplay?.rows.find((r) =>
      [
        "PAN",
        "Masked Aadhaar",
        "DL number",
        "Registration number",
        "Aadhaar",
        "Account number",
      ].includes(r.label),
    )?.value ?? null;
  const docNumberDisplay = showDocNumber
    ? (
        document?.docNumber?.trim() ||
        numberFromAuto ||
        (docType === "pan" ? riderPanNumber?.trim() : null) ||
        (docType === "aadhaar_front" || docType === "aadhaar"
          ? riderAadhaarNumber?.trim()
          : null) ||
        "?"
      )
    : document
      ? "N/A"
      : "?";
  const imageUrl = resolveDocumentPreviewUrl(document, fallbackPreviewUrl);
  const displayImageUrl = imageUrl
    ? withAttachmentCacheBust(imageUrl, imageRefreshKey)
    : "";
  const imageKey = displayImageUrl
    ? `${displayImageUrl}-${imageRefreshKey ?? document?.id ?? ""}`
    : "no-image";
  const isPdfPreview = Boolean(displayImageUrl && isPdfAttachmentRef(displayImageUrl));
  const hasRealUpload =
    (Boolean(document?.r2Key) && !isNonImageFileRef(document?.r2Key)) ||
    (Boolean(document?.fileUrl) &&
      !isNonImageFileRef(document!.fileUrl) &&
      document!.fileUrl !== "pending" &&
      !String(document!.fileUrl).startsWith("placeholder"));
  // Only show image area when a real upload exists — hide for electronic-only verifies.
  const showPreview =
    Boolean(displayImageUrl) &&
    !previewBroken &&
    hasRealUpload &&
    hasDocumentPreview(document, fallbackPreviewUrl) &&
    !isPdfPreview;
  const showPdfPreview = Boolean(displayImageUrl) && hasRealUpload && isPdfPreview;

  useEffect(() => {
    setPreviewBroken(false);
  }, [imageUrl, document?.id, imageRefreshKey]);
  const canApproveReject =
    Boolean(document) &&
    hasRealUpload &&
    isManualUploadMethod(document!.verificationMethod) &&
    !document!.verified &&
    !isDisabled;
  const canOfferEmptyActions =
    !isDisabled &&
    (!document || !hasRealUpload) &&
    !isElectronicallyVerifiedMethod(document?.verificationMethod);
  const canEv =
    Boolean(EV_KIND_BY_DOC_TYPE[docType]) &&
    (allowEmptyElectronicVerify || Boolean(document)) &&
    Boolean(onElectronicVerified);
  const openElectronicVerify = () => {
    if (pendingElectronicReview && onOpenPendingElectronicReview) {
      onOpenPendingElectronicReview();
      return;
    }
    setEvFormOpen(true);
  };
  const evButtonLabel = pendingElectronicReview ? "Review fetched details" : "Verify electronically";

  return (
    <div className="space-y-3">
      {/* Summary rows */}
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <div className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] gap-2 border-b border-slate-100 px-3 py-2 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)]">
          <p className="text-[11px] font-medium text-slate-500">Document</p>
          <p className="min-w-0 truncate text-[13px] font-semibold text-[#0A2342]">
            {titleOverride || DOCUMENT_LABELS[docType] || docType}
            {isOptional ? (
              <span className="ml-1 text-[11px] font-medium text-slate-400">(Optional)</span>
            ) : null}
            {hasMultipleVersions ? (
              <span className="ml-1.5 text-[11px] font-medium text-slate-400">
                · {allVersions.length} versions
              </span>
            ) : null}
          </p>
        </div>

        {document ? (
          <>
            {showDocNumber ? (
              <div className="grid grid-cols-1 items-start gap-2 border-b border-slate-100 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-slate-500">Method</p>
                  <div className="mt-0.5 min-w-0">
                    {(() => {
                      const badge = verificationMethodBadge(document.verificationMethod);
                      return (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                        >
                          <CheckCircle className="h-3 w-3" />
                          {badge.label}
                        </span>
                      );
                    })()}
                  </div>
                </div>

                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-slate-500">Number</p>
                  <div className="mt-0.5 flex min-w-0 items-center gap-2">
                    <p className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold tabular-nums text-slate-900">
                      {docNumberDisplay}
                    </p>
                  </div>
                </div>

                {docNumberDisplay && docNumberDisplay !== "?" && docNumberDisplay !== "N/A" ? (
                  <div className="pt-5 sm:pt-0">
                    <CopyTextButton value={String(docNumberDisplay)} />
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] items-center gap-2 border-b border-slate-100 px-3 py-2 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)]">
                <p className="text-[11px] font-medium text-slate-500">Method</p>
                <div className="min-w-0">
                  {(() => {
                    const badge = verificationMethodBadge(document.verificationMethod);
                    return (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                      >
                        <CheckCircle className="h-3 w-3" />
                        {badge.label}
                      </span>
                    );
                  })()}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="px-3 py-4 text-center">
            <p className="text-sm font-semibold text-slate-700">
              {isOptional ? "Optional — not submitted" : "No document uploaded"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Upload and verify here if the rider cannot finish this step in the app.
            </p>
          </div>
        )}
      </div>

      {document && showPdfPreview && displayImageUrl ? (
        <button
          type="button"
          onClick={onView}
          className="group relative flex h-28 w-full flex-col items-center justify-center gap-1.5 overflow-hidden rounded-lg border border-rose-200 bg-rose-50"
        >
          <FileText className="h-8 w-8 text-rose-600" />
          <span className="text-xs font-bold uppercase tracking-wide text-rose-700">PDF attached</span>
          <span className="text-[10px] font-semibold text-rose-600/80">Tap to view</span>
        </button>
      ) : document && showPreview && displayImageUrl ? (
        <button
          type="button"
          onClick={onView}
          className={
            docType === "selfie" || docType === "profile_photo"
              ? "group relative mx-auto flex h-52 w-52 items-center justify-center overflow-hidden rounded-full border-2 border-emerald-200 bg-slate-100 shadow-sm"
              : "group relative block h-28 w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100"
          }
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={imageKey}
            src={displayImageUrl}
            alt={DOCUMENT_LABELS[docType]}
            className="h-full w-full object-cover object-center"
            onError={() => setPreviewBroken(true)}
          />
          <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition group-hover:bg-black/25">
            <Eye className="h-5 w-5 text-white opacity-0 drop-shadow transition group-hover:opacity-100" />
          </span>
        </button>
      ) : !document && (docType === "selfie" || docType === "profile_photo") && fallbackPreviewUrl ? (
        <button
          type="button"
          onClick={onView}
          className="group relative mx-auto flex h-52 w-52 items-center justify-center overflow-hidden rounded-full border-2 border-emerald-200 bg-slate-100 shadow-sm"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={fallbackPreviewUrl} alt="Selfie" className="h-full w-full object-cover" />
          <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition group-hover:bg-black/25">
            <Eye className="h-5 w-5 text-white opacity-0 drop-shadow transition group-hover:opacity-100" />
          </span>
        </button>
      ) : null}

      {document && autoVerifyDisplay ? (
        <DocAutoVerificationDetailsView display={autoVerifyDisplay} variant="premium" />
      ) : document &&
        isElectronicallyVerifiedMethod(document.verificationMethod) &&
        !showPreview ? (
        <p className="rounded-lg border border-dashed border-sky-200 bg-sky-50/70 px-3 py-2 text-center text-[11px] text-sky-900">
          {isDashboardElectronicMethod(document.verificationMethod)
            ? "Verified electronically from dashboard. No structured provider fields were stored."
            : "Verified through the app. No structured provider fields were stored."}
        </p>
      ) : null}

      {docType === "rc" && document ? (
        <RcManualReviewPanel document={document} />
      ) : null}

      {(() => {
        const isSelfieDoc = docType === "selfie" || docType === "profile_photo";
        const selfieHasImage =
          isSelfieDoc &&
          (Boolean(showPreview) ||
            Boolean(fallbackPreviewUrl && !isNonImageFileRef(fallbackPreviewUrl)) ||
            hasRealUpload);
        // Cashfree / app-verified KYC docs hide manual actions — except selfie,
        // which admins must always be able to remove or replace.
        const electronicOnly =
          document &&
          hasRealUpload &&
          isElectronicallyVerifiedMethod(document.verificationMethod) &&
          !isSelfieDoc;
        if (electronicOnly) return null;

        // Form replaces the actions inside Document Detail — never a second stacked modal.
        const evKind = EV_KIND_BY_DOC_TYPE[docType];
        if (evFormOpen && canEv && evKind) {
          return (
            <ElectronicVerifyPanel
              className=""
              defaultOpen
              onClose={() => setEvFormOpen(false)}
              subjectType="rider"
              subjectId={riderId}
              docKind={evKind}
              verified={Boolean(document?.verified)}
              hasPendingReview={!!pendingElectronicReview}
              onOpenPendingReview={onOpenPendingElectronicReview}
              imageKey={document?.r2Key}
              prefill={{
                number:
                  document?.docNumber?.trim() && document.docNumber.trim() !== "?"
                    ? document.docNumber
                    : evKind === "pan"
                      ? riderPanNumber ?? null
                      : evKind === "aadhaar"
                        ? riderAadhaarNumber ?? null
                        : null,
                name: null,
                dob: document?.extractedDob || riderDob || null,
                ifsc: null,
              }}
              onVerified={(data, meta) => {
                onElectronicVerified?.(data, meta);
                setEvFormOpen(false);
              }}
            />
          );
        }

        return (
          <div className="rounded-lg border border-slate-200 px-3 py-2.5">
            <p className="mb-2 text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-400">
              Actions
            </p>

            {isSelfieDoc && selfieHasImage && !isDisabled ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  ref={replaceInputRef}
                  type="file"
                  accept="image/jpeg,image/jpg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.currentTarget.value = "";
                    if (file && onReplaceImage) void onReplaceImage(file);
                  }}
                />
                {showPreview || displayImageUrl || fallbackPreviewUrl ? (
                  <button
                    type="button"
                    onClick={onView}
                    disabled={!showPreview && !displayImageUrl && !fallbackPreviewUrl}
                    className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Eye className="h-3.5 w-3.5 shrink-0" />
                    View
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    if (onReplaceImage) {
                      replaceInputRef.current?.click();
                      return;
                    }
                    onEdit();
                  }}
                  disabled={isLoading || isDisabled}
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                  title="Upload a new selfie"
                >
                  {isLoading ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                  )}
                  {isLoading ? "Uploading…" : "Upload new"}
                </button>
                {onRemoveImage ? (
                  <button
                    type="button"
                    onClick={() => void onRemoveImage()}
                    disabled={isLoading || isDisabled}
                    className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                    title="Remove selfie from storage and database"
                  >
                    {isLoading ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                    )}
                    Remove
                  </button>
                ) : null}
              </div>
            ) : canOfferEmptyActions ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {onUpload ? (
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => onUpload()}
                    className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {isLoading ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5 shrink-0" />
                    )}
                    {isLoading ? "Uploading…" : "Upload manually"}
                  </button>
                ) : null}
                {canEv ? (
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={openElectronicVerify}
                    className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
                  >
                    {evButtonLabel}
                  </button>
                ) : null}
              </div>
            ) : document && hasRealUpload && isManualUploadMethod(document.verificationMethod) ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {showPreview || showPdfPreview || document.r2Key || imageUrl ? (
                  <button
                    type="button"
                    onClick={onView}
                    disabled={!showPreview && !showPdfPreview && !imageUrl}
                    className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Eye className="h-3.5 w-3.5 shrink-0" />
                    {showPdfPreview ? "View PDF" : "View"}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={onEdit}
                  disabled={isLoading || isDisabled}
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                  title={isDisabled ? "Cannot edit - rider is blocked" : "Edit document"}
                >
                  <Edit className="h-3.5 w-3.5 shrink-0" />
                  Edit
                </button>
                {canApproveReject ? (
                  <>
                    <button
                      type="button"
                      onClick={onApprove}
                      disabled={isLoading || isDisabled}
                      className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                      title="Approve"
                    >
                      {isLoading ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                      ) : (
                        <CheckCircle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={onReject}
                      disabled={isLoading || isDisabled}
                      className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                      title="Reject"
                    >
                      <XCircle className="h-3.5 w-3.5 shrink-0" />
                      Reject
                    </button>
                  </>
                ) : null}
                {canEv && !document.verified ? (
                  <button
                    type="button"
                    onClick={openElectronicVerify}
                    disabled={isLoading || isDisabled}
                    className="col-span-2 inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-800 hover:bg-violet-100 disabled:opacity-50 sm:col-span-1 lg:col-span-1"
                  >
                    {evButtonLabel}
                  </button>
                ) : null}
              </div>
            ) : document && isElectronicallyVerifiedMethod(document.verificationMethod) ? (
              <p className="text-center text-xs text-slate-500">
                {verificationMethodFooter(document.verificationMethod)}
              </p>
            ) : (
              <p className="text-center text-xs text-slate-500">No actions available.</p>
            )}

          </div>
        );
      })()}
    </div>
  );
}

// Reject Modal Component
interface RejectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  documentName: string;
  reason: string;
  onReasonChange: (reason: string) => void;
  isLoading: boolean;
}

function RejectModal({
  isOpen,
  onClose,
  onConfirm,
  documentName,
  reason,
  onReasonChange,
  isLoading,
}: RejectModalProps) {
  if (!isOpen) return null;

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[160] flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-md">
        <div className="relative z-[161] w-full max-w-md rounded-2xl bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b p-6">
            <h2 className="text-xl font-semibold text-gray-900">Reject Document</h2>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
            aria-label="Close modal"
          >
            <X className="h-5 w-5 text-gray-500" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-sm text-gray-600">
            Rejecting: <span className="font-semibold">{documentName}</span>
          </p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Rejection Reason <span className="text-red-500">*</span>
            </label>
            <textarea
              value={reason}
              onChange={(e) => onReasonChange(e.target.value)}
              placeholder="Enter reason for rejection..."
              rows={4}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              required
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 p-6 border-t bg-gray-50">
          <button
            onClick={onClose}
            disabled={isLoading}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>
          <LoadingButton
            onClick={onConfirm}
            loading={isLoading}
            disabled={!reason.trim()}
            className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Reject Document
          </LoadingButton>
        </div>
      </div>
      </div>
    </ModalPortal>
  );
}

// Step circles connected by lines — one circle per required document step.
function ProgressBar({
  label,
  current,
  total,
  uploaded,
}: {
  label: string;
  current: number;
  total: number;
  uploaded?: number;
}) {
  const steps = Math.max(1, total);
  const done = Math.max(0, Math.min(current, steps));
  const isComplete = done === steps && total > 0;

  return (
    <div className="rounded-xl border border-gray-100 bg-gradient-to-b from-slate-50/80 to-white px-3 py-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold text-[#0A2342]">{label}</span>
        <span
          className={`shrink-0 text-[11px] font-semibold tabular-nums ${
            isComplete ? "text-emerald-600" : "text-gray-500"
          }`}
        >
          {done}/{steps} verified
          {typeof uploaded === "number" ? ` · ${uploaded}/${steps} uploaded` : ""}
          {isComplete ? " ✓" : ""}
        </span>
      </div>
      <div className="flex w-full items-center" aria-hidden>
        {Array.from({ length: steps }, (_, i) => {
          const filled = i < done;
          const connectorFilled = i < done;
          return (
            <Fragment key={i}>
              <span
                className={`h-3 w-3 shrink-0 rounded-full border-2 transition-colors ${
                  filled
                    ? "border-emerald-500 bg-emerald-500"
                    : "border-gray-300 bg-white"
                }`}
                title={`Step ${i + 1}${filled ? " complete" : ""}`}
              />
              {i < steps - 1 ? (
                <span
                  className={`mx-1.5 h-[2px] min-w-[12px] flex-1 rounded-full ${
                    connectorFilled ? "bg-emerald-500" : "bg-gray-200"
                  }`}
                />
              ) : null}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

// Vehicle Info Item Component  
function VehicleInfoItem({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="bg-white rounded-lg p-3 shadow-sm border border-violet-100">
      <p className="text-xs text-gray-500 mb-1 uppercase tracking-wide">{label}</p>
      <p className={`text-sm font-semibold truncate ${highlight ? 'text-violet-900 font-bold font-mono' : 'text-gray-900'}`}>
        {value}
      </p>
    </div>
  );
}

