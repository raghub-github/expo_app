"use client";

import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useState, useRef } from "react";
import { flushSync } from "react-dom";
import { useAppSearchParams } from "@/hooks/useAppSearchParams";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ElectronicVerifyPanel } from "@/components/verification/ElectronicVerifyPanel";
import {
  Store,
  ArrowLeft,
  CheckCircle,
  XCircle,
  Loader2,
  AlertCircle,
  Clock,
  Copy,
  ChevronDown,
  ChevronRight,
  Pencil,
  Save,
  FileText,
  ExternalLink,
  Eye,
  UserCircle,
  X,
  ImagePlus,
  AlertTriangle,
  MapPin,
  Phone,
  Mail,
  Calendar,
  Utensils,
  Upload,
  Truck,
  Wallet,
  Timer,
  PenLine,
  ShieldCheck,
  Percent,
} from "lucide-react";
import {
  DOCUMENT_REJECTION_ISSUE_CODES,
  DOCUMENT_REJECTION_ISSUE_ACTIONS,
  DOCUMENT_REJECTION_ISSUE_LABELS,
  type DocumentRejectionIssueCode,
  rejectionDetailForDocType,
  rejectionRequiresNewFileUpload,
} from "@/lib/merchant-store-document-rejection";
import { dispatchMerchantResubmittedDocsRefresh } from "@/lib/merchants/merchant-resubmitted-docs-refresh";
import {
  rejectableFieldsForStep,
  labelsForRejectedFields,
  buildStepRejectionDetailV2,
} from "@/lib/merchants/step-rejection-fields";
import { VerificationPageSkeleton } from "./VerificationPageSkeleton";
import { toast } from "sonner";
import { MenuReferenceReviewBlock } from "@/components/verification/MenuReferenceReviewBlock";
import { MenuReferenceRejectionSnapshot } from "@/components/verification/MenuReferenceRejectionSnapshot";
import {
  hasCapturedOnboardingPayment,
  OnboardingPaymentDetailsList,
} from "@/components/verification/OnboardingPaymentDetails";
import type { MenuMediaFile } from "@/lib/merchant-menu-media";
import { R2Image } from "@/components/ui/R2Image";
import {
  coerceGalleryImageList as normalizeGalleryImages,
  profileMediaR2KeyFromUrl,
  maxGalleryImages,
} from "@/lib/merchant/store-profile-media";
import { resolveAttachmentProxyUrl, isPdfAttachment } from "@/lib/attachments/resolve-attachment-proxy-url";
import { DocumentAttachmentThumb } from "@/components/verification/DocumentAttachmentThumb";
import { DocAutoVerificationDetails } from "@/components/verification/DocAutoVerificationDetails";
import {
  getAdminDocAutoVerificationDisplay,
  isProviderAutoVerifiedWithoutImage,
  mergeAutoVerificationMetadata,
  pickGstFetchedBusinessInfo,
} from "@/lib/merchant-doc-auto-verification";
import {
  STORE_VERIFICATION_STEP_LABELS as ONBOARDING_STEP_LABELS,
  STORE_VERIFICATIONS_PATH,
  parseStoreVerificationStepParam,
} from "@/lib/merchants/store-verification-path";
import { isStoreDelisted } from "@/lib/merchants/store-delist";
import { useStoreVerificationLiveSync } from "@/hooks/useStoreVerificationLiveSync";
import { MissingOptionalStoreDocs } from "@/components/verification/MissingOptionalStoreDocs";

/** Console: filter `profile-media-gallery` (development-only). */
function galleryProfileMediaDebug(...args: unknown[]) {
  if (typeof window === "undefined" || process.env.NODE_ENV !== "development") return;
  console.info("[profile-media-gallery]", ...args);
}

function mergePortalIntoRelativeHref(href: string, portal: "admin" | "merchant" | null): string {
  if (!portal || !href.startsWith("/")) return href;
  try {
    const u = new URL(href, "http://localhost");
    if (!u.searchParams.has("portal")) u.searchParams.set("portal", portal);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return href;
  }
}

const VerificationLocationMap = dynamic(
  () =>
    import("@/components/verification/VerificationLocationMap").then((m) => ({
      default: m.VerificationLocationMap,
    })),
  { ssr: false, loading: () => <div className="h-48 rounded bg-gray-100 animate-pulse" /> }
);

function formatBankAccountNumberFull(n: unknown): string {
  if (n == null || n === "") return "—";
  return String(n).trim() || "—";
}

function BankAccountsVerificationPanel({
  accounts,
  compact = false,
  storeId,
  locked = false,
}: {
  accounts: Record<string, unknown>[] | null | undefined;
  compact?: boolean;
  storeId?: number;
  locked?: boolean;
}) {
  const [remoteAccounts, setRemoteAccounts] = useState<Record<string, unknown>[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draftById, setDraftById] = useState<Record<number, Record<string, string>>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [uploadingId, setUploadingId] = useState<number | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const bankProofInputRef = useRef<HTMLInputElement | null>(null);
  const upiQrInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetRef = useRef<{ accountId: number; field: "bank_proof_file_url" | "upi_qr_screenshot_url" } | null>(null);

  const refreshAccounts = async () => {
    if (!storeId) return;
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const res = await fetch(`/api/merchant/stores/${storeId}/bank-accounts`, { credentials: "include" });
      const data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || !data?.success) {
        throw new Error(typeof data?.error === "string" ? data.error : "Failed to load bank accounts");
      }
      setRemoteAccounts(Array.isArray(data.accounts) ? data.accounts : []);
    } catch (e) {
      setRemoteError(e instanceof Error ? e.message : "Failed to load bank accounts");
    } finally {
      setRemoteLoading(false);
    }
  };

  useEffect(() => {
    void refreshAccounts();
  }, [storeId]);

  const propAccounts = Array.isArray(accounts) && accounts.length > 0 ? accounts : [];
  const list =
    storeId != null
      ? remoteAccounts.length > 0
        ? remoteAccounts
        : propAccounts
      : propAccounts;

  if (remoteLoading && list.length === 0 && storeId != null) {
    return (
      <div className="rounded-2xl border border-slate-200/90 bg-white px-4 py-10 text-center shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-indigo-600" />
        <p className="mt-2 text-sm font-medium text-slate-600">Loading bank accounts…</p>
      </div>
    );
  }

  if (list.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-200 bg-white px-4 py-10 text-center shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
        <Wallet className="mx-auto h-8 w-8 text-slate-300" aria-hidden />
        <p className="mt-2 text-sm font-semibold text-slate-800">No payout account yet</p>
        <p className="mt-1 text-[12px] text-slate-500">
          Merchant adds bank / UPI details during onboarding.
        </p>
        {remoteError ? <p className="mt-2 text-[12px] text-red-600">{remoteError}</p> : null}
      </div>
    );
  }

  const isImageUrl = (u: string) => /\.(png|jpe?g|webp|gif)(\?|$)/i.test(u);
  const tileCls =
    "min-w-0 rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3.5 py-3";
  const labelCls = "text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500";
  const valueCls = "mt-1.5 break-words text-[13px] font-semibold leading-snug text-slate-900";
  const inputEditCls =
    "mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] outline-none focus:border-indigo-400";

  const startEdit = (acc: Record<string, unknown>) => {
    const id = Number(acc.id);
    if (!Number.isFinite(id)) return;
    setEditingId(id);
    setDraftById((prev) => ({
      ...prev,
      [id]: {
        account_holder_name: String(acc.account_holder_name ?? ""),
        beneficiary_name:
          String((acc as { beneficiary_name?: unknown }).beneficiary_name ?? "").trim() ||
          String((acc as { name_at_bank?: unknown }).name_at_bank ?? "").trim() ||
          String(acc.account_holder_name ?? ""),
        account_number: String(acc.account_number ?? ""),
        ifsc_code: String(acc.ifsc_code ?? ""),
        bank_name: String(acc.bank_name ?? ""),
        branch_name: String(acc.branch_name ?? ""),
        account_type: String(acc.account_type ?? ""),
        upi_id: String(acc.upi_id ?? ""),
      },
    }));
  };

  const saveEdit = async (accountId: number) => {
    if (!storeId) return;
    const d = draftById[accountId];
    if (!d) return;
    setSavingId(accountId);
    try {
      const res = await fetch(`/api/merchant/stores/${storeId}/bank-accounts/${accountId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          update: {
            account_holder_name: d.account_holder_name,
            beneficiary_name: d.beneficiary_name,
            account_number: d.account_number,
            ifsc_code: d.ifsc_code,
            bank_name: d.bank_name,
            branch_name: d.branch_name,
            account_type: d.account_type,
            upi_id: d.upi_id,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || !data?.success) throw new Error(typeof data?.error === "string" ? data.error : "Save failed");
      setEditingId(null);
      toast.success("Bank details saved");
      await refreshAccounts();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSavingId(null);
    }
  };

  const onUploadInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    const target = uploadTargetRef.current;
    uploadTargetRef.current = null;
    if (!f || !target || !storeId) return;
    if (locked) return;
    setUploadingId(target.accountId);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const up = await fetch(`/api/merchant/stores/${storeId}/bank-accounts/upload`, {
        method: "POST",
        body: fd,
        credentials: "include",
      });
      const upData = (await up.json().catch(() => ({}))) as any;
      if (!up.ok || !upData?.success || typeof upData.url !== "string") {
        throw new Error(typeof upData?.error === "string" ? upData.error : "Upload failed");
      }
      const url = upData.url as string;
      const res = await fetch(`/api/merchant/stores/${storeId}/bank-accounts/${target.accountId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ update: { [target.field]: url } }),
      });
      const data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || !data?.success) throw new Error(typeof data?.error === "string" ? data.error : "Save failed");
      toast.success("Proof updated");
      await refreshAccounts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadingId(null);
    }
  };

  const markBankVerified = async (accountId: number, next: boolean) => {
    if (!storeId || locked) return;
    if (!next) {
      const acc = list.find((a) => Number(a.id) === accountId);
      const method = String(
        (acc as { verification_method?: unknown } | undefined)?.verification_method ?? ""
      ).toUpperCase();
      if (method.includes("CASHFREE")) {
        toast.error("Cashfree-verified accounts cannot be unverified here");
        return;
      }
    }
    setSavingId(accountId);
    try {
      const res = await fetch(`/api/merchant/stores/${storeId}/bank-accounts/${accountId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          update: {
            is_verified: next,
            verification_status: next ? "verified" : "pending",
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || !data?.success) throw new Error(typeof data?.error === "string" ? data.error : "Update failed");
      toast.success(next ? "Bank marked verified" : "Bank marked pending");
      await refreshAccounts();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Update failed");
    } finally {
      setSavingId(null);
    }
  };

  const markUpiVerified = async (accountId: number, next: boolean) => {
    if (!storeId || locked) return;
    setSavingId(accountId);
    try {
      const res = await fetch(`/api/merchant/stores/${storeId}/bank-accounts/${accountId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          update: {
            upi_verified: next,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || !data?.success) throw new Error(typeof data?.error === "string" ? data.error : "Update failed");
      toast.success(next ? "UPI marked verified" : "UPI marked pending");
      await refreshAccounts();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Update failed");
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <input ref={bankProofInputRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={onUploadInputChange} />
      <input ref={upiQrInputRef} type="file" accept="image/*" className="hidden" onChange={onUploadInputChange} />
      {remoteError ? (
        <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{remoteError}</p>
      ) : null}
      {list.map((acc) => {
        const id = acc.id as number;
        const primary = acc.is_primary === true;
        const payout = (acc.payout_method as string) || "—";
        const verified = acc.is_verified === true;
        const upi = typeof acc.upi_id === "string" && acc.upi_id.trim() ? acc.upi_id.trim() : null;
        const upiVerified = acc.upi_verified;
        const proofBankRaw = (acc.bank_proof_file_url as string) || null;
        const proofBank = proofBankRaw ? resolveAttachmentProxyUrl(proofBankRaw) : null;
        const proofQrRaw = (acc.upi_qr_screenshot_url as string) || null;
        const proofQr = proofQrRaw ? resolveAttachmentProxyUrl(proofQrRaw) : null;
        const vStatus = (acc.verification_status as string) || null;
        const verificationMethod = String(
          (acc as { verification_method?: unknown }).verification_method ?? ""
        )
          .trim()
          .toUpperCase();
        const isCashfreeBankVerified =
          verified &&
          (verificationMethod.includes("CASHFREE") ||
            verificationMethod === "BAV" ||
            verificationMethod.includes("CASHFREE_BAV"));
        const isCashfreeUpiVerified =
          upiVerified === true &&
          (verificationMethod.includes("CASHFREE_UPI") || verificationMethod.includes("CASHFREE"));
        const holderName = String(acc.account_holder_name ?? "").trim();
        const beneficiaryRaw = String(
          (acc as { beneficiary_name?: unknown }).beneficiary_name ??
            (acc as { name_at_bank?: unknown }).name_at_bank ??
            ""
        ).trim();
        const beneficiary = beneficiaryRaw || holderName;
        const hasUpiDetails = !!upi || upiVerified === true || upiVerified === false || !!proofQr;
        const isEditing = editingId === Number(id);
        const proofIsImage = proofBank ? isImageUrl(proofBank) : false;
        return (
          <article
            key={id}
            className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_8px_30px_rgba(15,23,42,0.04)]"
          >
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-gradient-to-r from-slate-50/90 to-white px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100">
                  <Wallet className="h-4 w-4" aria-hidden />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">Account #{id}</h3>
                    {primary ? (
                      <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-indigo-800">
                        Primary
                      </span>
                    ) : null}
                    {isCashfreeBankVerified || isCashfreeUpiVerified ? (
                      <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-teal-800 ring-1 ring-teal-200/80">
                        Cashfree
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {(acc.bank_name as string) || "Payout account"} · {payout}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    verified
                      ? "bg-emerald-600 text-white"
                      : "bg-amber-50 text-amber-900 ring-1 ring-amber-200/80"
                  }`}
                >
                  {verified ? (
                    <>
                      <CheckCircle className="h-3.5 w-3.5" />
                      {isCashfreeBankVerified ? "Cashfree verified" : "Verified"}
                    </>
                  ) : (
                    <>
                      <Clock className="h-3.5 w-3.5" />
                      Pending
                    </>
                  )}
                </span>
                {storeId != null && !locked && (
                  <>
                    {!verified ? (
                      <button
                        type="button"
                        disabled={savingId === Number(id) || isEditing}
                        onClick={() => void markBankVerified(Number(id), true)}
                        className="inline-flex cursor-pointer items-center rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        Mark verified
                      </button>
                    ) : !isCashfreeBankVerified ? (
                      <button
                        type="button"
                        disabled={savingId === Number(id) || isEditing}
                        onClick={() => void markBankVerified(Number(id), false)}
                        className="inline-flex cursor-pointer items-center rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        Unverify
                      </button>
                    ) : null}
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          disabled={savingId === Number(id)}
                          onClick={() => void saveEdit(Number(id))}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {savingId === Number(id) ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="h-3.5 w-3.5" />
                          )}
                          Save
                        </button>
                        <button
                          type="button"
                          disabled={savingId === Number(id)}
                          onClick={() => setEditingId(null)}
                          className="inline-flex cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startEdit(acc)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                    )}
                  </>
                )}
              </div>
            </header>

            <div className="grid grid-cols-1 gap-0 lg:grid-cols-2">
              {/* Bank — 50% */}
              <section className="min-w-0 space-y-3 border-b border-slate-100 p-4 sm:p-5 lg:border-b-0 lg:border-r">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">Bank</p>
                    <p className="text-[12px] text-slate-500">Account & proof</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className={tileCls}>
                    <p className={labelCls}>Holder</p>
                    {isEditing ? (
                      <input
                        value={draftById[Number(id)]?.account_holder_name ?? ""}
                        onChange={(e) =>
                          setDraftById((prev) => ({
                            ...prev,
                            [Number(id)]: {
                              ...(prev[Number(id)] ?? {}),
                              account_holder_name: e.target.value,
                            },
                          }))
                        }
                        className={inputEditCls}
                      />
                    ) : (
                      <p className={valueCls}>{holderName || "—"}</p>
                    )}
                  </div>
                  <div className={tileCls}>
                    <p className={labelCls}>Beneficiary</p>
                    {isEditing ? (
                      <input
                        value={draftById[Number(id)]?.beneficiary_name ?? ""}
                        onChange={(e) =>
                          setDraftById((prev) => ({
                            ...prev,
                            [Number(id)]: {
                              ...(prev[Number(id)] ?? {}),
                              beneficiary_name: e.target.value,
                            },
                          }))
                        }
                        className={inputEditCls}
                      />
                    ) : (
                      <p className={valueCls}>{beneficiary || "—"}</p>
                    )}
                  </div>
                  <div className={tileCls}>
                    <p className={labelCls}>Account number</p>
                    {isEditing ? (
                      <input
                        value={draftById[Number(id)]?.account_number ?? ""}
                        onChange={(e) =>
                          setDraftById((prev) => ({
                            ...prev,
                            [Number(id)]: {
                              ...(prev[Number(id)] ?? {}),
                              account_number: e.target.value,
                            },
                          }))
                        }
                        className={`${inputEditCls} font-mono`}
                      />
                    ) : (
                      <p className={`${valueCls} font-mono tracking-tight`}>
                        {formatBankAccountNumberFull(acc.account_number)}
                      </p>
                    )}
                  </div>
                  <div className={tileCls}>
                    <p className={labelCls}>IFSC</p>
                    {isEditing ? (
                      <input
                        value={draftById[Number(id)]?.ifsc_code ?? ""}
                        onChange={(e) =>
                          setDraftById((prev) => ({
                            ...prev,
                            [Number(id)]: { ...(prev[Number(id)] ?? {}), ifsc_code: e.target.value },
                          }))
                        }
                        className={inputEditCls}
                      />
                    ) : (
                      <p className={`${valueCls} font-mono`}>{(acc.ifsc_code as string) || "—"}</p>
                    )}
                  </div>
                  <div className={`${tileCls} sm:col-span-2`}>
                    <p className={labelCls}>Bank / branch</p>
                    {isEditing ? (
                      <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          value={draftById[Number(id)]?.bank_name ?? ""}
                          onChange={(e) =>
                            setDraftById((prev) => ({
                              ...prev,
                              [Number(id)]: { ...(prev[Number(id)] ?? {}), bank_name: e.target.value },
                            }))
                          }
                          placeholder="Bank"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] outline-none focus:border-indigo-400"
                        />
                        <input
                          value={draftById[Number(id)]?.branch_name ?? ""}
                          onChange={(e) =>
                            setDraftById((prev) => ({
                              ...prev,
                              [Number(id)]: {
                                ...(prev[Number(id)] ?? {}),
                                branch_name: e.target.value,
                              },
                            }))
                          }
                          placeholder="Branch"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] outline-none focus:border-indigo-400"
                        />
                      </div>
                    ) : (
                      <p className={valueCls}>
                        {(acc.bank_name as string) || "—"}
                        {(acc.branch_name as string) ? ` · ${acc.branch_name as string}` : ""}
                      </p>
                    )}
                  </div>
                  <div className={tileCls}>
                    <p className={labelCls}>Payout method</p>
                    <p className={valueCls}>{payout}</p>
                  </div>
                  {vStatus ? (
                    <div className={tileCls}>
                      <p className={labelCls}>Record status</p>
                      <p className={valueCls}>{vStatus}</p>
                    </div>
                  ) : null}
                </div>

                <div>
                  <p className={labelCls}>Bank proof</p>
                  {proofBank ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (proofIsImage) setPreviewUrl(proofBank);
                        else window.open(proofBank, "_blank", "noopener,noreferrer");
                      }}
                      className="group relative mt-1.5 block w-full cursor-zoom-in overflow-hidden rounded-2xl border border-slate-200 bg-slate-100"
                      title={proofIsImage ? "Open preview" : "Open file"}
                    >
                      {proofIsImage ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={proofBank}
                          alt="Bank proof"
                          className="h-40 w-full object-contain p-2 transition group-hover:scale-[1.02]"
                        />
                      ) : (
                        <div className="flex h-40 flex-col items-center justify-center gap-2">
                          <FileText className="h-8 w-8 text-indigo-500" />
                          <span className="text-[12px] font-semibold text-indigo-700">Open PDF / file</span>
                        </div>
                      )}
                      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/55 to-transparent px-3 py-2 text-left text-[11px] font-semibold text-white">
                        {proofIsImage ? "Click to preview" : "Open attachment"}
                      </span>
                    </button>
                  ) : (
                    <div className="mt-1.5 flex h-40 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 text-center">
                      <ImagePlus className="h-7 w-7 text-slate-300" />
                      <p className="mt-1.5 text-[12px] font-medium text-slate-500">No bank proof uploaded</p>
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {proofBank ? (
                      <a
                        href={proofBank}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open
                      </a>
                    ) : null}
                    {storeId != null && !locked && (
                      <button
                        type="button"
                        disabled={uploadingId === Number(id)}
                        onClick={() => {
                          uploadTargetRef.current = { accountId: Number(id), field: "bank_proof_file_url" };
                          bankProofInputRef.current?.click();
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        {uploadingId === Number(id) ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        {proofBank ? "Replace proof" : "Upload proof"}
                      </button>
                    )}
                  </div>
                </div>
              </section>

              {/* UPI — 50% */}
              <section className="min-w-0 space-y-3 bg-indigo-50/30 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-indigo-800">UPI</p>
                    <p className="text-[12px] text-indigo-700/80">Alternate payout</p>
                  </div>
                  {!locked && storeId != null && (
                    <>
                      {upiVerified !== true ? (
                        <button
                          type="button"
                          disabled={savingId === Number(id) || isEditing}
                          onClick={() => void markUpiVerified(Number(id), true)}
                          className="inline-flex cursor-pointer items-center rounded-xl border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-50 disabled:opacity-50"
                        >
                          Verify UPI
                        </button>
                      ) : !isCashfreeUpiVerified ? (
                        <button
                          type="button"
                          disabled={savingId === Number(id) || isEditing}
                          onClick={() => void markUpiVerified(Number(id), false)}
                          className="inline-flex cursor-pointer items-center rounded-xl border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-50 disabled:opacity-50"
                        >
                          Unverify UPI
                        </button>
                      ) : (
                        <span className="rounded-full bg-teal-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-teal-800 ring-1 ring-teal-200/80">
                          Cashfree UPI
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5">
                  <div className="rounded-xl border border-indigo-100 bg-white px-3.5 py-3">
                    <p className={labelCls}>UPI ID</p>
                    {isEditing ? (
                      <input
                        value={draftById[Number(id)]?.upi_id ?? ""}
                        onChange={(e) =>
                          setDraftById((prev) => ({
                            ...prev,
                            [Number(id)]: { ...(prev[Number(id)] ?? {}), upi_id: e.target.value },
                          }))
                        }
                        className={inputEditCls}
                      />
                    ) : (
                      <p className={`${valueCls} break-all`}>{upi ?? "—"}</p>
                    )}
                  </div>
                  <div className="rounded-xl border border-indigo-100 bg-white px-3.5 py-3">
                    <p className={labelCls}>UPI verified</p>
                    <p className={valueCls}>
                      {upiVerified === true ? (
                        <span className="text-emerald-700">
                          Yes{isCashfreeUpiVerified ? " · Cashfree" : ""}
                        </span>
                      ) : upiVerified === false ? (
                        "No"
                      ) : (
                        "—"
                      )}
                    </p>
                  </div>
                  <div className="rounded-xl border border-indigo-100 bg-white px-3.5 py-3">
                    <p className={labelCls}>UPI QR</p>
                    <div className="mt-2 flex flex-wrap items-start gap-3">
                      {proofQr ? (
                        <button
                          type="button"
                          onClick={() => setPreviewUrl(proofQr)}
                          className="h-28 w-28 shrink-0 cursor-zoom-in overflow-hidden rounded-2xl border border-indigo-200 bg-white shadow-sm"
                          title="Preview UPI QR"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={proofQr} alt="UPI QR" className="h-full w-full object-cover" />
                        </button>
                      ) : (
                        <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-2xl border border-dashed border-indigo-200 bg-indigo-50/50 text-[10px] font-medium text-indigo-400">
                          No QR
                        </div>
                      )}
                      {storeId != null && !locked && (
                        <button
                          type="button"
                          disabled={uploadingId === Number(id)}
                          onClick={() => {
                            uploadTargetRef.current = {
                              accountId: Number(id),
                              field: "upi_qr_screenshot_url",
                            };
                            upiQrInputRef.current?.click();
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-50 disabled:opacity-50"
                        >
                          <Upload className="h-3.5 w-3.5" />
                          Upload QR
                        </button>
                      )}
                    </div>
                  </div>
                  {!hasUpiDetails && (
                    <p className="text-[11px] text-indigo-800/70">No UPI details provided.</p>
                  )}
                </div>
              </section>
            </div>
          </article>
        );
      })}

      {previewUrl != null && (
        <div
          className="fixed inset-0 z-[90] flex flex-col bg-black/95"
          role="dialog"
          aria-modal="true"
          aria-label="Bank proof preview"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5">
            <p className="text-sm font-semibold text-white">Proof preview</p>
            <div className="flex items-center gap-1.5">
              <a
                href={previewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open
              </a>
              <button
                type="button"
                onClick={() => setPreviewUrl(null)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
              >
                <X className="h-4 w-4" />
                Close
              </button>
            </div>
          </div>
          <button
            type="button"
            className="flex min-h-0 flex-1 items-center justify-center p-4"
            onClick={() => setPreviewUrl(null)}
            aria-label="Close preview"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewUrl}
              alt="Preview"
              className="max-h-[calc(100vh-5rem)] max-w-full object-contain"
              onClick={(e) => e.stopPropagation()}
            />
          </button>
        </div>
      )}
    </div>
  );
}

function formatAgreementDate(v: unknown): string {
  if (v == null) return "—";
  const s = String(v).trim();
  if (!s) return "—";
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toLocaleString();
  return s;
}

function AgreementYesNo({ value }: { value: boolean | null | undefined }) {
  if (value === true) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[12px] font-semibold text-emerald-800 ring-1 ring-emerald-200/70">
        <CheckCircle className="h-3.5 w-3.5" aria-hidden />
        Yes
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[12px] font-semibold text-slate-600 ring-1 ring-slate-200/80">
      No
    </span>
  );
}

function AgreementDetailTile({
  label,
  value,
  span,
}: {
  label: string;
  value: React.ReactNode;
  span?: boolean;
}) {
  return (
    <div
      className={`min-w-0 rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3.5 py-3 ${
        span ? "sm:col-span-2" : ""
      }`}
    >
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{label}</p>
      <div className="mt-1.5 break-words text-[13px] font-semibold leading-snug text-slate-900">
        {value ?? "—"}
      </div>
    </div>
  );
}

/** Sign & submit (step 8) — agreement acceptance + signature. */
function AgreementSignSubmitPanel({
  agreementAcceptance,
  showSignature = true,
}: {
  agreementAcceptance: Record<string, unknown> | null | undefined;
  showSignature?: boolean;
}) {
  const agg = agreementAcceptance ?? null;
  if (!agg) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-200 bg-white px-4 py-10 text-center shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
        <PenLine className="mx-auto h-8 w-8 text-slate-300" aria-hidden />
        <p className="mt-2 text-sm font-semibold text-slate-800">No agreement record</p>
        <p className="mt-1 text-[12px] text-slate-500">
          The merchant has not signed and submitted the contract yet.
        </p>
      </div>
    );
  }

  const pdfUrl = typeof agg.contract_pdf_url === "string" ? agg.contract_pdf_url.trim() : "";
  const signatureUrl =
    typeof agg.signature_data_url === "string" ? agg.signature_data_url.trim() : "";
  const termsOk = agg.terms_accepted === true;
  const contractRead = agg.contract_read_confirmed === true;
  const firstPct = agg.commission_first_month_pct;
  const secondPct = agg.commission_from_second_month_pct;
  const commissionText =
    firstPct != null || secondPct != null
      ? [
          firstPct != null ? `${String(firstPct)}% (1st month)` : null,
          secondPct != null ? `${String(secondPct)}% (2nd+)` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "—";

  return (
    <div className="space-y-4">
      <article className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_8px_30px_rgba(15,23,42,0.04)]">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 bg-gradient-to-r from-slate-50/90 to-white px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 ring-1 ring-indigo-100">
              <PenLine className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">Agreement acceptance</h3>
              <p className="mt-0.5 text-[12px] text-slate-500">
                Signed by {(agg.signer_name as string) || "—"} ·{" "}
                {formatAgreementDate(agg.accepted_at)}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {termsOk ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-800 ring-1 ring-emerald-200/80">
                    <ShieldCheck className="h-3 w-3" aria-hidden />
                    Terms accepted
                  </span>
                ) : null}
                {contractRead ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-sky-800 ring-1 ring-sky-200/80">
                    <CheckCircle className="h-3 w-3" aria-hidden />
                    Contract read
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          {pdfUrl ? (
            <a
              href={pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12px] font-semibold text-indigo-800 shadow-sm hover:bg-indigo-100"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              Open contract PDF
            </a>
          ) : null}
        </header>

        <div className="space-y-4 p-4 sm:p-5">
          <section>
            <div className="mb-2.5 flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-50 text-violet-700">
                <UserCircle className="h-3.5 w-3.5" aria-hidden />
              </span>
              <div>
                <h4 className="text-sm font-semibold text-slate-900">Signer</h4>
                <p className="text-[11px] text-slate-500">Who accepted the agreement</p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <AgreementDetailTile label="Signer name" value={(agg.signer_name as string) || "—"} />
              <AgreementDetailTile
                label="Signer phone"
                value={
                  <span className="inline-flex items-center gap-1.5">
                    <Phone className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                    {(agg.signer_phone as string) || "—"}
                  </span>
                }
              />
              <AgreementDetailTile
                label="Signer email"
                value={
                  <span className="inline-flex items-center gap-1.5 break-all">
                    <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
                    {(agg.signer_email as string) || "—"}
                  </span>
                }
              />
            </div>
          </section>

          <section>
            <div className="mb-2.5 flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                <FileText className="h-3.5 w-3.5" aria-hidden />
              </span>
              <div>
                <h4 className="text-sm font-semibold text-slate-900">Acceptance details</h4>
                <p className="text-[11px] text-slate-500">Terms, read confirmation & schedule</p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              <AgreementDetailTile
                label="Accepted at"
                value={
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                    {formatAgreementDate(agg.accepted_at)}
                  </span>
                }
              />
              <AgreementDetailTile
                label="Terms accepted"
                value={<AgreementYesNo value={agg.terms_accepted === true} />}
              />
              <AgreementDetailTile
                label="Contract read"
                value={<AgreementYesNo value={agg.contract_read_confirmed === true} />}
              />
              <AgreementDetailTile
                label="Commission"
                value={
                  <span className="inline-flex items-center gap-1.5">
                    <Percent className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                    {commissionText}
                  </span>
                }
              />
              {agg.agreement_effective_from != null ? (
                <AgreementDetailTile
                  label="Effective from"
                  value={formatAgreementDate(agg.agreement_effective_from)}
                />
              ) : null}
              {agg.agreement_effective_to != null ? (
                <AgreementDetailTile
                  label="Effective to"
                  value={formatAgreementDate(agg.agreement_effective_to)}
                />
              ) : null}
            </div>
          </section>

          {showSignature ? (
            <section>
              <div className="mb-2.5 flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                  <PenLine className="h-3.5 w-3.5" aria-hidden />
                </span>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900">Signature</h4>
                  <p className="text-[11px] text-slate-500">Captured at submission</p>
                </div>
              </div>
              {signatureUrl ? (
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-[linear-gradient(180deg,#fff_0%,#f8fafc_100%)] p-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={signatureUrl}
                    alt="Signer signature"
                    className="mx-auto h-28 w-auto max-w-full object-contain sm:h-32"
                  />
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/80 px-4 py-8 text-center text-[12px] font-medium text-slate-500">
                  No signature on file
                </div>
              )}
            </section>
          ) : null}
        </div>
      </article>
    </div>
  );
}

interface StoreDetail {
  id: number;
  store_id: string;
  name: string;
  city: string | null;
  approval_status: string;
  store_name?: string;
  store_display_name?: string | null;
  full_address?: string | null;
  store_email?: string | null;
  created_at?: string | null;
  current_onboarding_step?: number | null;
  onboarding_completed?: boolean | null;
  delisted_at?: string | null;
}

interface VerificationDataStore {
  store_name?: string | null;
  owner_full_name?: string | null;
  store_display_name?: string | null;
  store_description?: string | null;
  store_email?: string | null;
  store_phones?: string[] | null;
  full_address?: string | null;
  landmark?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  banner_url?: string | null;
  gallery_images?: string[] | null;
  cuisine_types?: string[] | null;
  food_categories?: string[] | null;
  avg_preparation_time_minutes?: number | null;
  packaging_charge_amount?: number | null;
  min_order_amount?: number | null;
  delivery_radius_km?: number | null;
  is_pure_veg?: boolean | null;
  accepts_online_payment?: boolean | null;
  accepts_cash?: boolean | null;
  store_type?: string | null;
  custom_store_type?: string | null;
  created_at?: string | null;
  [key: string]: unknown;
}

type StepVerification = {
  verified_at: string | null;
  verified_by: number | null;
  verified_by_name: string | null;
  notes: string | null;
  rejection?: {
    rejected_at: string;
    rejection_reason: string;
    step_label?: string | null;
    rejected_by?: number | null;
    rejected_by_name?: string | null;
    email_sent?: boolean;
    email_skip_reason?: string | null;
    merchant_resubmitted_at?: string | null;
    /** Step 3: snapshot of menu PDF/sheet/photo statuses at rejection. */
    rejection_detail?: unknown | null;
  } | null;
};

type StepEditRecord = {
  field_key: string;
  old_value: string | null;
  new_value: string | null;
  edited_by: number | null;
  edited_by_name: string | null;
  edited_at: string;
};

export type { MenuMediaFile };

/** Must match POST /api/merchant/stores/[id]/documents/verify docType values. */
const DOC_TYPES = [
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
  "bank_proof",
  "other",
] as const;

const DOC_TYPE_LABELS: Record<(typeof DOC_TYPES)[number], string> = {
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
  bank_proof: "Bank proof",
  other: "Other document",
};

const FINAL_APPROVE_REMARK_PRESETS = [
  "GatiMitra congratulates you on the successful onboarding of your store on our platform.\nThank you for choosing GatiMitra as your partner. We appreciate your trust and support.\nYour store and menu details will be updated on the platform within 24 hours. Once the details are updated and your store is live, you will be able to start receiving customer orders through GatiMitra.",
  "We are happy to inform you that your store has been successfully onboarded on the GatiMitra platform.\nThank you for choosing GatiMitra as your business partner. We truly appreciate your trust and support.\nYour store and menu details will be updated on the platform within 24 hours. Once your store is live, you will be able to start receiving customer orders through GatiMitra.",
] as const;

/** Single source for step 4 list, verify gating, and PATCH /documents number fields. */
const STEP4_DOCUMENT_ROWS = [
  { docType: "pan", summary: "PAN", listLabel: "PAN number", numberKey: "pan_document_number", urlKey: "pan_document_url", verifiedKey: "pan_is_verified", rejectionKey: "pan_rejection_reason" },
  { docType: "gst", summary: "GST", listLabel: "GST number", numberKey: "gst_document_number", urlKey: "gst_document_url", verifiedKey: "gst_is_verified", rejectionKey: "gst_rejection_reason" },
  { docType: "aadhaar", summary: "Aadhaar", listLabel: "Aadhaar number", numberKey: "aadhaar_document_number", urlKey: "aadhaar_document_url", verifiedKey: "aadhaar_is_verified", rejectionKey: "aadhaar_rejection_reason" },
  { docType: "fssai", summary: "FSSAI", listLabel: "FSSAI number", numberKey: "fssai_document_number", urlKey: "fssai_document_url", verifiedKey: "fssai_is_verified", rejectionKey: "fssai_rejection_reason" },
  { docType: "drug_license", summary: "Drug license", listLabel: "Drug license", numberKey: "drug_license_document_number", urlKey: "drug_license_document_url", verifiedKey: "drug_license_is_verified", rejectionKey: "drug_license_rejection_reason" },
  { docType: "trade_license", summary: "Trade license", listLabel: "Trade license number", numberKey: "trade_license_document_number", urlKey: "trade_license_document_url", verifiedKey: "trade_license_is_verified", rejectionKey: "trade_license_rejection_reason" },
  { docType: "shop_establishment", summary: "Shop establishment", listLabel: "Shop establishment number", numberKey: "shop_establishment_document_number", urlKey: "shop_establishment_document_url", verifiedKey: "shop_establishment_is_verified", rejectionKey: "shop_establishment_rejection_reason" },
  { docType: "udyam", summary: "Udyam", listLabel: "Udyam number", numberKey: "udyam_document_number", urlKey: "udyam_document_url", verifiedKey: "udyam_is_verified", rejectionKey: "udyam_rejection_reason" },
  { docType: "other", summary: "Other", listLabel: "Other document number", numberKey: "other_document_number", urlKey: "other_document_url", verifiedKey: "other_is_verified", rejectionKey: "other_rejection_reason" },
  { docType: "bank_proof", summary: "Bank proof", listLabel: "Bank proof number", numberKey: "bank_proof_document_number", urlKey: "bank_proof_document_url", verifiedKey: "bank_proof_is_verified", rejectionKey: "bank_proof_rejection_reason" },
  { docType: "pharmacist_certificate", summary: "Pharmacist cert.", listLabel: "Pharmacist certificate number", numberKey: "pharmacist_certificate_document_number", urlKey: "pharmacist_certificate_document_url", verifiedKey: "pharmacist_certificate_is_verified", rejectionKey: "pharmacist_certificate_rejection_reason" },
  { docType: "pharmacy_council_registration", summary: "Pharmacy council", listLabel: "Pharmacy council registration number", numberKey: "pharmacy_council_registration_document_number", urlKey: "pharmacy_council_registration_document_url", verifiedKey: "pharmacy_council_registration_is_verified", rejectionKey: "pharmacy_council_registration_rejection_reason" },
] as const;

type Step4DocRow = (typeof STEP4_DOCUMENT_ROWS)[number];

type Step4DocPreviewPayload = {
  url: string;
  title: string;
  metaLines?: { label: string; value: string }[];
};

/** Aadhaar back image URL is stored in `aadhaar_document_metadata` (e.g. `back_url`). */
function getAadhaarBackUrl(doc: Record<string, unknown>): string {
  const raw = doc.aadhaar_document_metadata;
  if (raw == null) return "";
  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s) return "";
    try {
      const o = JSON.parse(s) as Record<string, unknown>;
      const u = o.back_url;
      return typeof u === "string" ? u.trim() : "";
    } catch {
      return "";
    }
  }
  if (typeof raw === "object" && raw !== null) {
    const u = (raw as Record<string, unknown>).back_url;
    return typeof u === "string" ? u.trim() : "";
  }
  return "";
}

function formatDocMetaDate(v: unknown): string | null {
  if (v == null || v === "") return null;
  const s = String(v);
  if (s.includes("T") && s.length > 10) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? s : d.toLocaleString();
  }
  if (s.length >= 10) {
    const d = new Date(s.slice(0, 10));
    return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString();
  }
  return s;
}

function buildStep4DocumentPreviewMeta(
  doc: Record<string, unknown>,
  row: Step4DocRow,
  opts?: { aadhaarSide?: "front" | "back" }
): { label: string; value: string }[] {
  const p = row.docType;
  const lines: { label: string; value: string }[] = [];

  const pushIf = (label: string, key: string) => {
    const v = doc[key];
    if (v == null || v === "") return;
    const str = typeof v === "string" ? v.trim() : String(v);
    if (!str) return;
    lines.push({ label, value: str });
  };

  if (p === "aadhaar") {
    const side = opts?.aadhaarSide ?? "front";
    lines.push({ label: "Side", value: side === "back" ? "Back of card" : "Front" });
  }

  pushIf("Document number", `${p}_document_number`);
  if (p === "pan") pushIf("Holder name", "pan_holder_name");
  if (p === "aadhaar") pushIf("Holder name", "aadhaar_holder_name");
  pushIf("File name", `${p}_document_name`);
  if (p === "drug_license") pushIf("License type", "drug_license_type");
  if (p === "pharmacy_council_registration") pushIf("Registration type", "pharmacy_council_registration_type");
  if (p === "other") pushIf("Other type", "other_document_type");
  pushIf("Issued date", `${p}_issued_date`);
  pushIf("Expiry date", `${p}_expiry_date`);

  const isExpired = doc[`${p}_is_expired`];
  if (isExpired === true) lines.push({ label: "Marked expired", value: "Yes" });
  else if (isExpired === false) lines.push({ label: "Marked expired", value: "No" });

  const ver = doc[`${p}_is_verified`];
  if (ver === true) lines.push({ label: "Verification", value: "Verified" });
  else if (ver === false) lines.push({ label: "Verification", value: "Not verified" });

  const vAt = formatDocMetaDate(doc[`${p}_verified_at`]);
  if (vAt) lines.push({ label: "Verified at", value: vAt });

  const rr = doc[`${p}_rejection_reason`];
  if (typeof rr === "string" && rr.trim()) {
    lines.push({ label: "Rejection reason", value: rr.trim() });
  }

  const dv = doc[`${p}_document_version`];
  if (dv != null && dv !== "") lines.push({ label: "Version", value: String(dv) });

  const autoDisplay = getAdminDocAutoVerificationDisplay(p, doc);
  if (autoDisplay) {
    if (autoDisplay.method) lines.push({ label: "Auto-verify method", value: autoDisplay.method });
    if (autoDisplay.status) {
      lines.push({
        label: "Auto-verify status",
        value: autoDisplay.status === "verified" ? "Provider verified" : "Needs manual review",
      });
    }
    for (const rowDetail of autoDisplay.rows) {
      if (lines.some((l) => l.label === rowDetail.label && l.value === rowDetail.value)) continue;
      lines.push(rowDetail);
    }
  }

  return lines;
}

function step4DocResubmitted(flags: unknown, docType: string): boolean {
  if (!flags || typeof flags !== "object" || flags === null) return false;
  const v = (flags as Record<string, unknown>)[docType];
  return v === true || v === "true";
}

/** True if any document row is still rejected but has a partner/dashboard re-upload pending review. */
function step4AnyResubmittedAfterReject(documents: unknown): boolean {
  if (!documents || typeof documents !== "object" || documents === null) return false;
  const doc = documents as Record<string, unknown>;
  const flags = doc.step4_resubmission_flags;
  for (const row of STEP4_DOCUMENT_ROWS) {
    const rr = doc[row.rejectionKey];
    if (typeof rr !== "string" || rr.trim() === "") continue;
    const det = rejectionDetailForDocType(doc.step4_rejection_details, row.docType);
    if (!rejectionRequiresNewFileUpload(det)) continue;
    if (step4DocResubmitted(flags, row.docType)) return true;
  }
  return false;
}

type PendingResubmissionRow = {
  id?: number;
  verification_step: number;
  field_key: string;
  payload: Record<string, unknown>;
  proxy_url?: string | null;
  r2_object_key?: string | null;
};

function pendingForField(
  pending: PendingResubmissionRow[] | null | undefined,
  fieldKey: string
): PendingResubmissionRow | null {
  if (!pending?.length) return null;
  return pending.find((p) => p.field_key === fieldKey) ?? null;
}

function hasPendingForVerificationStep(
  pending: PendingResubmissionRow[] | null | undefined,
  stepNum: number | null | undefined
): boolean {
  if (!pending?.length || stepNum == null) return false;
  return pending.some((p) => Number(p.verification_step) === Number(stepNum));
}

function coercePendingBoolDisplay(raw: unknown): string | null {
  if (raw === true || raw === 1 || raw === "1" || raw === "true" || raw === "yes") return "Yes";
  if (raw === false || raw === 0 || raw === "0" || raw === "false" || raw === "no") return "No";
  return null;
}

function pendingTextValue(row: PendingResubmissionRow | null): string | null {
  if (!row) return null;
  const payload = row.payload && typeof row.payload === "object" ? row.payload : {};
  const key = row.field_key;
  const raw = payload[key];
  const boolLabel = coercePendingBoolDisplay(raw);
  if (boolLabel) return boolLabel;
  if (Array.isArray(raw)) {
    const joined = raw.map((x) => String(x).trim()).filter(Boolean).join(", ");
    if (joined) return joined;
  }
  const direct = String(raw ?? "").trim();
  if (direct && direct !== "true" && direct !== "false") return direct;
  if (direct === "true" || direct === "false") return coercePendingBoolDisplay(direct);
  const docNum = String(payload.document_number ?? "").trim();
  if (docNum) return docNum;
  if (key === "store_type" && payload.custom_store_type) {
    const custom = String(payload.custom_store_type).trim();
    return custom ? `OTHERS (${custom})` : "OTHERS";
  }
  const note = String(payload.note ?? "").trim();
  if (note) return note;
  return null;
}

/** Parse pending map_location row → lat/lng (Partner/AM stage as map_location, not latitude/longitude). */
function pendingMapCoordsFromRow(row: PendingResubmissionRow | null): { lat: number; lng: number } | null {
  if (!row) return null;
  const payload = row.payload && typeof row.payload === "object" ? row.payload : {};
  let lat = Number(payload.latitude ?? payload.lat);
  let lng = Number(payload.longitude ?? payload.lng ?? payload.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    const raw = String(payload.map_location ?? payload.document_number ?? "").trim();
    const m = raw.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (m) {
      lat = Number(m[1]);
      lng = Number(m[2]);
    }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function pendingGalleryUrlsFromRow(row: PendingResubmissionRow | null): string[] {
  if (!row) return [];
  const payload = row.payload && typeof row.payload === "object" ? row.payload : {};
  const arr = Array.isArray(payload.gallery_images)
    ? payload.gallery_images
    : Array.isArray(payload.urls)
      ? payload.urls
      : [];
  return arr.map(String).map((s) => s.trim()).filter(Boolean);
}

/** UI field keys → pending display (maps latitude/longitude → map_location pending). */
function pendingDisplayValue(
  pending: PendingResubmissionRow[] | null | undefined,
  fieldKey: string
): string | null {
  if (fieldKey === "latitude" || fieldKey === "longitude") {
    const mapRow =
      pendingForField(pending, "map_location") || pendingForField(pending, fieldKey);
    const coords = pendingMapCoordsFromRow(mapRow);
    if (coords) return fieldKey === "latitude" ? String(coords.lat) : String(coords.lng);
  }
  return pendingTextValue(pendingForField(pending, fieldKey));
}

function pendingMediaUrl(row: PendingResubmissionRow | null): string | null {
  if (!row) return null;
  const payload = row.payload && typeof row.payload === "object" ? row.payload : {};
  const url =
    (typeof payload.banner_url === "string" && payload.banner_url.trim()) ||
    (typeof payload.document_url === "string" && payload.document_url.trim()) ||
    (typeof payload.proxy_url === "string" && payload.proxy_url.trim()) ||
    (typeof row.proxy_url === "string" && row.proxy_url.trim()) ||
    "";
  return url || null;
}

function pendingFileLabel(row: PendingResubmissionRow | null): string | null {
  const url = pendingMediaUrl(row);
  if (!url) return null;
  try {
    const u = new URL(url, "http://local.invalid");
    const key = u.searchParams.get("key") || u.pathname;
    const base = decodeURIComponent(key.split("/").pop() || "");
    return base || "New file uploaded";
  } catch {
    return "New file uploaded";
  }
}

function Step4RejectionBreakdown({ detailsRoot, docType }: { detailsRoot: unknown; docType: string }) {
  const d = rejectionDetailForDocType(detailsRoot, docType);
  if (!d) return null;
  return (
    <ul className="mt-1 max-w-[min(100%,280px)] list-inside list-disc space-y-1.5 text-[10px] text-red-900">
      {d.issues.map((code) => (
        <li key={code} className="leading-snug">
          <span className="font-semibold">{DOCUMENT_REJECTION_ISSUE_LABELS[code]}</span>
          <span className="block pl-3.5 font-normal text-red-800/90">{DOCUMENT_REJECTION_ISSUE_ACTIONS[code]}</span>
        </li>
      ))}
      {d.note ? <li className="list-none pl-0 italic text-red-800/85">Note: {d.note}</li> : null}
    </ul>
  );
}

function DocVerifyButton({
  storeId,
  docType,
  isVerified,
  isRejected,
  hasResubmittedAfterReject,
  step4RejectionDetailsRoot,
  adminOverrideMode,
  canPerformVerify = true,
  onSuccess,
}: {
  storeId: number;
  docType: (typeof DOC_TYPES)[number];
  isVerified: boolean;
  isRejected: boolean;
  hasResubmittedAfterReject: boolean;
  step4RejectionDetailsRoot: unknown;
  adminOverrideMode: boolean;
  canPerformVerify?: boolean;
  onSuccess: (payload: { action: "verify"; docType: (typeof DOC_TYPES)[number] }) => void;
}) {
  const [loading, setLoading] = useState(false);
  const structured = rejectionDetailForDocType(step4RejectionDetailsRoot, docType);
  const needsFileReupload = rejectionRequiresNewFileUpload(structured);
  // Never allow "Verify again" until the partner has actually resubmitted
  // (new file and/or updated details). Text-only rejections used to skip this gate.
  const canVerifyWhileRejected = adminOverrideMode || hasResubmittedAfterReject;

  const handleVerify = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/merchant/stores/${storeId}/documents/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ docType, action: "verify", override: adminOverrideMode }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        const label = DOC_TYPE_LABELS[docType] ?? docType;
        toast.success(`${label} verified.`, {
          style: { background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46" },
        });
        onSuccess({ action: "verify", docType });
        dispatchMerchantResubmittedDocsRefresh();
      } else {
        toast.error(typeof data?.error === "string" ? data.error : "Failed to verify document");
      }
    } finally {
      setLoading(false);
    }
  };

  if (isVerified) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-100 px-3 py-2 text-[12px] font-semibold text-emerald-800 ring-1 ring-emerald-200/80">
        <CheckCircle className="h-3.5 w-3.5" />
        Verified
      </span>
    );
  }
  if (!canPerformVerify) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-xl bg-amber-100 px-3 py-2 text-[12px] font-semibold text-amber-800 ring-1 ring-amber-200/80">
        Pending review
      </span>
    );
  }
  if (isRejected && canVerifyWhileRejected) {
    return (
      <div className="flex max-w-[260px] flex-col gap-1">
        {hasResubmittedAfterReject ? (
          <p className="text-[10px] leading-snug text-gray-600">
            {needsFileReupload
              ? "New file uploaded — review and verify."
              : "Partner updated details — review and verify."}
          </p>
        ) : adminOverrideMode ? (
          <p className="text-[10px] leading-snug text-gray-600">Admin override enabled — verify now.</p>
        ) : null}
        <button
          type="button"
          disabled={loading}
          onClick={handleVerify}
          className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle className="h-3.5 w-3.5" />}
          {adminOverrideMode ? "Override & Verify" : "Verify again"}
        </button>
      </div>
    );
  }
  if (isRejected) {
    return (
      <div className="flex flex-col gap-1">
        <p className="max-w-[260px] text-[10px] leading-snug text-gray-500">
          {needsFileReupload
            ? "The document image was rejected. The store must upload a new file on the partner portal before you can verify again."
            : "This document was rejected. Wait until the store updates the details on the partner portal before you can verify again."}
        </p>
        <button
          type="button"
          disabled
          title={
            needsFileReupload
              ? "Available after a new document file is uploaded from the partner portal"
              : "Available after the store updates document details on the partner portal"
          }
          className="inline-flex w-fit cursor-not-allowed items-center gap-1 rounded border border-gray-200 bg-gray-50 px-2 py-0.5 text-[10px] font-semibold text-gray-400"
        >
          Verify again
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      disabled={loading}
      onClick={handleVerify}
      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2 text-[12px] font-semibold text-amber-950 shadow-sm hover:bg-amber-100 disabled:opacity-50"
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle className="h-3.5 w-3.5" />}
      Verify
    </button>
  );
}

function DocRejectButton({
  storeId,
  docType,
  isRejected,
  rejectionReason,
  rejectionDetailsRoot,
  docLabel,
  onSuccess,
}: {
  storeId: number;
  docType: (typeof DOC_TYPES)[number];
  isRejected: boolean;
  rejectionReason: string | null;
  rejectionDetailsRoot: unknown;
  docLabel: string;
  onSuccess: (payload: {
    action: "reject";
    docType: (typeof DOC_TYPES)[number];
    rejectionIssues: DocumentRejectionIssueCode[];
    rejectionNote: string;
    rejectionReason: string;
    email?: {
      attempted?: boolean;
      sent?: boolean;
      skippedReason?: string;
    };
    steps?: Record<number, StepVerification>;
  }) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedIssues, setSelectedIssues] = useState<DocumentRejectionIssueCode[]>([]);
  const [extraNote, setExtraNote] = useState("");

  const toggleIssue = (code: DocumentRejectionIssueCode) => {
    setSelectedIssues((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const handleRejectClick = () => {
    setSelectedIssues([]);
    setExtraNote("");
    setModalOpen(true);
  };

  const handleRejectSubmit = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/merchant/stores/${storeId}/documents/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          docType,
          action: "reject",
          rejection_issues: selectedIssues,
          rejection_note: extraNote.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setModalOpen(false);
        const em = data.email as
          | { attempted?: boolean; sent?: boolean; skippedReason?: string }
          | undefined;
        if (em?.attempted && !em.sent) {
          if (em.skippedReason === "NOT_CONFIGURED") {
            toast.warning(
              "Document rejected, but email was not sent. Configure EMAIL_ID + EMAIL_APP_PASSWORD in dashboard .env.local."
            );
          } else if (em.skippedReason === "SMTP_AUTH_FAILED") {
            toast.warning("Document rejected, but Zoho rejected SMTP login. Check app password in .env.local.");
          } else if (em.skippedReason === "NO_RECIPIENT") {
            toast.warning("Document rejected, but no store email found to notify the merchant.");
          } else {
            toast.warning("Document rejected, but sending the email failed. Check server logs.");
          }
        } else if (em?.sent) {
          toast.success(`${docLabel} rejection emailed to the store contact.`, {
            style: { background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46" },
          });
        } else {
          toast.success(`${docLabel} marked as rejected.`, {
            style: { background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46" },
          });
        }
        onSuccess({
          action: "reject",
          docType,
          rejectionIssues: selectedIssues,
          rejectionNote: extraNote.trim(),
          rejectionReason:
            typeof data?.rejection_reason === "string" && data.rejection_reason.trim()
              ? data.rejection_reason
              : "Rejected by verifier",
          email: em,
          steps: data.steps,
        });
        dispatchMerchantResubmittedDocsRefresh();
      } else {
        toast.error(typeof data?.error === "string" ? data.error : "Failed to reject document");
      }
    } finally {
      setLoading(false);
    }
  };

  if (isRejected) {
    return (
      <span className="inline-flex flex-col items-start gap-0.5">
        <span className="inline-flex items-center gap-0.5 rounded bg-red-100 px-2 py-0.5 text-[10px] font-medium text-red-800">
          <XCircle className="h-3 w-3" />
          Rejected
        </span>
        <Step4RejectionBreakdown detailsRoot={rejectionDetailsRoot} docType={docType} />
        {rejectionReason && (
          <span className="max-w-[min(100%,280px)] text-[10px] text-red-800/90" title={rejectionReason}>
            Summary: {rejectionReason}
          </span>
        )}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={loading}
        onClick={handleRejectClick}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-[12px] font-semibold text-red-800 shadow-sm hover:bg-red-100 disabled:opacity-50"
      >
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
        Reject
      </button>
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !loading && setModalOpen(false)}>
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white p-4 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <p className="mb-1 text-sm font-medium text-gray-900">Reject {docLabel}</p>
            <p className="mb-3 text-xs text-gray-500">
              Select everything that is wrong. The store will only be asked to fix what you select (e.g. number only vs new image).
            </p>
            <div className="mb-3 space-y-2">
              {DOCUMENT_REJECTION_ISSUE_CODES.map((code) => (
                <label key={code} className="flex cursor-pointer items-start gap-2 rounded border border-gray-100 bg-gray-50/80 px-2 py-1.5 text-xs hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={selectedIssues.includes(code)}
                    onChange={() => toggleIssue(code)}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-gray-300"
                  />
                  <span>
                    <span className="font-medium text-gray-900">{DOCUMENT_REJECTION_ISSUE_LABELS[code]}</span>
                    <span className="mt-0.5 block text-[10px] leading-snug text-gray-500">{DOCUMENT_REJECTION_ISSUE_ACTIONS[code]}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-gray-500">Optional note</p>
            <textarea
              value={extraNote}
              onChange={(e) => setExtraNote(e.target.value)}
              placeholder="Extra context for the store (optional)…"
              className="mb-3 w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
              rows={2}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => !loading && setModalOpen(false)}
                className="rounded border border-gray-300 px-3 py-1 text-sm text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={loading || selectedIssues.length === 0}
                onClick={handleRejectSubmit}
                className="rounded bg-red-600 px-3 py-1 text-sm text-white hover:bg-red-700 disabled:opacity-50"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Reject"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function docAttachmentLooksPdf(url: string): boolean {
  return isPdfAttachment(url);
}

/** Step 4 document upload/replace.
 * Preview is handled by clicking the document thumbnail (full-screen modal).
 */
function DocFileUpload({
  storeId,
  docType,
  side,
  onUploaded,
}: {
  storeId: number;
  docType: string;
  side?: "front" | "back";
  currentUrl?: string | null;
  onUploaded?: (payload: unknown) => void | Promise<void>;
}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const doUpload = async () => {
    if (!selectedFile || uploading) return;
    setShowReplaceConfirm(false);
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", selectedFile);
      form.append("docType", docType);
      if (docType === "aadhaar") form.append("side", side === "back" ? "back" : "front");
      const res = await fetch(`/api/merchant/stores/${storeId}/documents/upload`, {
        method: "POST",
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(typeof data?.error === "string" ? data.error : "Document upload failed");
        return;
      }
      toast.success("Document uploaded");
      setSelectedFile(null);
      if (inputRef.current) inputRef.current.value = "";
      onUploaded?.(data);
    } catch {
      toast.error("Document upload failed");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex w-full flex-col items-stretch gap-1.5 py-0.5">
      <input
        ref={inputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.pdf,image/*,application/pdf"
        onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
        disabled={uploading}
        className="hidden"
      />
      <button
        type="button"
        onClick={() => {
          if (selectedFile) {
            setShowReplaceConfirm(true);
            return;
          }
          inputRef.current?.click();
        }}
        disabled={uploading}
        className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-2 text-[11px] font-semibold text-indigo-800 shadow-sm hover:border-indigo-300 hover:bg-indigo-100 disabled:opacity-50"
      >
        {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
        {selectedFile ? "Replace & save" : "Upload file"}
      </button>
      {selectedFile ? (
        <p className="truncate text-center text-[10px] text-slate-500" title={selectedFile.name}>
          {selectedFile.name}
        </p>
      ) : null}

      {showReplaceConfirm && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="relative w-full max-w-sm rounded-xl border border-gray-200 bg-white shadow-xl">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 className="text-base font-semibold text-gray-900">Replace document?</h2>
              <p className="mt-2 text-sm text-gray-600">
                Replacing will remove the old file and upload the new one for this document.
              </p>
              {selectedFile ? (
                <p className="mt-1 text-xs text-gray-500">
                  New file: <span className="font-medium text-gray-700">{selectedFile.name}</span>
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
              <button
                type="button"
                onClick={() => setShowReplaceConfirm(false)}
                disabled={uploading}
                className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => void doUpload()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Upload & replace
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuFileUpload({
  storeId,
  existingFileCount,
  onSuccess,
}: {
  storeId: number;
  existingFileCount: number;
  onSuccess: () => void;
}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const doUpload = async (replace: boolean) => {
    if (!selectedFile) return;
    setUploadError(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", selectedFile);
      if (replace) form.append("replace", "true");
      const res = await fetch(`/api/merchant/stores/${storeId}/media/upload`, {
        method: "POST",
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setSelectedFile(null);
        setShowReplaceConfirm(false);
        if (inputRef.current) inputRef.current.value = "";
        onSuccess();
      } else {
        setUploadError(data?.error || "Upload failed");
      }
    } catch {
      setUploadError("Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setSelectedFile(file || null);
    setUploadError(null);
  };

  const handleSaveClick = () => {
    if (!selectedFile) return;
    if (existingFileCount > 0) {
      setShowReplaceConfirm(true);
    } else {
      doUpload(false);
    }
  };

  const handleReplaceConfirm = () => {
    doUpload(true);
  };

  return (
    <div className="mt-0">
      <input
        ref={inputRef}
        type="file"
        accept=".csv,.xls,.xlsx,.png,.jpg,.jpeg,.gif,.webp,image/*,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={handleFileChange}
        disabled={uploading}
        className="sr-only"
        id={`menu-file-upload-${storeId}`}
      />
      <label
        htmlFor={`menu-file-upload-${storeId}`}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center transition-colors ${
          uploading
            ? "pointer-events-none border-slate-200 bg-slate-50 opacity-70"
            : selectedFile
              ? "border-indigo-300 bg-indigo-50/50 hover:border-indigo-400 hover:bg-indigo-50"
              : "border-slate-300 bg-slate-50/80 hover:border-indigo-300 hover:bg-indigo-50/40"
        }`}
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white shadow-sm ring-1 ring-slate-200/80">
          {uploading ? (
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
          ) : (
            <Upload className="h-4 w-4 text-indigo-600" aria-hidden />
          )}
        </span>
        <div>
          <p className="text-sm font-semibold text-slate-800">
            {selectedFile ? selectedFile.name : "Choose menu file"}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            PNG, JPG, CSV, or XLS · max 15 MB
            {existingFileCount > 0 ? " · replaces existing files on save" : ""}
          </p>
        </div>
      </label>
      {selectedFile && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={uploading}
            onClick={handleSaveClick}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {existingFileCount > 0 ? "Save & replace" : "Upload file"}
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => {
              setSelectedFile(null);
              setUploadError(null);
              if (inputRef.current) inputRef.current.value = "";
            }}
            className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            Clear
          </button>
        </div>
      )}
      {uploadError && <p className="mt-2 text-xs text-red-600">{uploadError}</p>}

      {/* Replace confirmation modal */}
      {showReplaceConfirm && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="replace-menu-title"
        >
          <div className="relative w-full max-w-sm rounded-xl border border-gray-200 bg-white shadow-xl">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 id="replace-menu-title" className="text-base font-semibold text-gray-900">
                Replace menu file
              </h2>
              <p className="mt-2 text-sm text-gray-600">
                Existing menu file(s) will be removed and replaced by the new file. This cannot be undone.
              </p>
              {selectedFile && (
                <p className="mt-1 text-xs text-gray-500">
                  New file: <span className="font-medium text-gray-700">{selectedFile.name}</span>
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
              <button
                type="button"
                onClick={() => setShowReplaceConfirm(false)}
                disabled={uploading}
                className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={handleReplaceConfirm}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                Yes, save & replace
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Format time string (HH:MM:SS or HH:MM) to HH:MM */
function formatTime(v: unknown): string {
  if (v == null) return "—";
  const s = String(v).trim();
  if (!s) return "—";
  const part = s.split(":").slice(0, 2).join(":");
  return part || "—";
}

function OperatingHoursBlock({ oh }: { oh: Record<string, unknown> | null }) {
  if (!oh) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/80 px-4 py-6 text-center">
        <p className="text-sm font-medium text-slate-600">No operating hours set</p>
      </div>
    );
  }
  const is24 = !!oh.is_24_hours;
  const sameAll = !!oh.same_for_all_days;
  const closed = (oh.closed_days as string[] | null) ?? [];
  const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
  const dayLabels: Record<string, string> = {
    monday: "Monday",
    tuesday: "Tuesday",
    wednesday: "Wednesday",
    thursday: "Thursday",
    friday: "Friday",
    saturday: "Saturday",
    sunday: "Sunday",
  };
  const dayShort: Record<string, string> = {
    monday: "Mon",
    tuesday: "Tue",
    wednesday: "Wed",
    thursday: "Thu",
    friday: "Fri",
    saturday: "Sat",
    sunday: "Sun",
  };

  const rows = days.map((day) => {
    const markedClosed = closed.includes(day) || oh[`${day}_open`] === false;
    if (is24 && !markedClosed) {
      return {
        day,
        closed: false,
        slots: [{ label: "Slot 1", text: "00:00 – 23:59" }],
      };
    }
    if (markedClosed || !oh[`${day}_open`]) {
      return { day, closed: true, slots: [] as Array<{ label: string; text: string }> };
    }
    const s1Start = formatTime(oh[`${day}_slot1_start`]);
    const s1End = formatTime(oh[`${day}_slot1_end`]);
    const s2Start = formatTime(oh[`${day}_slot2_start`]);
    const s2End = formatTime(oh[`${day}_slot2_end`]);
    const slots: Array<{ label: string; text: string }> = [];
    if (s1Start !== "—" && s1End !== "—") {
      slots.push({ label: "Slot 1", text: `${s1Start} – ${s1End}` });
    }
    if (s2Start !== "—" && s2End !== "—") {
      slots.push({ label: "Slot 2", text: `${s2Start} – ${s2End}` });
    }
    return { day, closed: false, slots };
  });

  const hasAnySlots = rows.some((r) => !r.closed && r.slots.length > 0);

  return (
    <div className="space-y-3">
      {is24 && (
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200/80 bg-gradient-to-r from-emerald-50 to-teal-50/60 px-4 py-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
            <Clock className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <p className="text-sm font-semibold text-emerald-950">Open 24 hours</p>
            <p className="text-[12px] text-emerald-800/80">All-day slots shown for each day below</p>
          </div>
        </div>
      )}
      {sameAll && !is24 && (
        <p className="text-[11px] font-medium text-slate-500">Same schedule for all open days</p>
      )}
      {!hasAnySlots && !is24 && (
        <p className="text-[12px] text-slate-500">No time slots configured yet</p>
      )}
      <div className="overflow-hidden rounded-xl border border-slate-200/80">
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-b border-slate-100 bg-slate-50/90 px-3.5 py-2 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 sm:grid-cols-[6.5rem_minmax(0,1fr)]">
          <span>Day</span>
          <span>Time slots</span>
        </div>
        {rows.map((row, i) => (
          <div
            key={row.day}
            className={`grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3 px-3.5 py-2.5 sm:grid-cols-[6.5rem_minmax(0,1fr)] ${
              i > 0 ? "border-t border-slate-100" : ""
            } ${i % 2 === 0 ? "bg-white" : "bg-slate-50/50"}`}
          >
            <div className="min-w-0">
              <p className="hidden text-[13px] font-semibold text-slate-800 sm:block">
                {dayLabels[row.day]}
              </p>
              <p className="text-[13px] font-semibold text-slate-800 sm:hidden">
                {dayShort[row.day]}
              </p>
            </div>
            <div className="min-w-0">
              {row.closed ? (
                <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-500 ring-1 ring-slate-200/80">
                  Closed
                </span>
              ) : row.slots.length === 0 ? (
                <span className="text-[12px] font-medium text-slate-400">No slots set</span>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {row.slots.map((slot) => (
                    <span
                      key={`${row.day}-${slot.label}`}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1 text-[12px] font-semibold tabular-nums text-indigo-900 ring-1 ring-indigo-100"
                      title={slot.label}
                    >
                      <span className="text-[9px] font-bold uppercase tracking-wide text-indigo-500">
                        {slot.label}
                      </span>
                      {slot.text}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function OperatingHoursEditor({
  storeId,
  oh,
  onSaved,
}: {
  storeId: number;
  oh: Record<string, unknown> | null;
  onSaved?: () => void;
}) {
  const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

  const base = oh ?? {};
  const initialEnableSlot2 = DAYS.some((d) => {
    const s = base[`${d}_slot2_start`];
    const e = base[`${d}_slot2_end`];
    return typeof s === "string" && s.trim() !== "" && typeof e === "string" && e.trim() !== "";
  });

  const [enableSlot2, setEnableSlot2] = useState<boolean>(initialEnableSlot2);
  const [form, setForm] = useState<Record<string, unknown>>(() => ({ ...base }));
  const [saving, setSaving] = useState(false);
  const initialRef = useRef<{ enableSlot2: boolean; snapshot: string } | null>(null);
  const lastSeedSnapshotRef = useRef<string>("");

  useEffect(() => {
    // Re-seed only when underlying values actually changed, and only if user is not mid-edit.
    const seed = { ...(oh ?? {}) };
    const snapObj: Record<string, unknown> = {
      same_for_all_days: !!seed.same_for_all_days,
      is_24_hours: !!seed.is_24_hours,
      closed_days: Array.isArray(seed.closed_days) ? seed.closed_days : [],
    };
    for (const d of DAYS) {
      snapObj[`${d}_open`] = !!seed[`${d}_open`];
      snapObj[`${d}_slot1_start`] = (seed[`${d}_slot1_start`] as string | null) ?? null;
      snapObj[`${d}_slot1_end`] = (seed[`${d}_slot1_end`] as string | null) ?? null;
      snapObj[`${d}_slot2_start`] = (seed[`${d}_slot2_start`] as string | null) ?? null;
      snapObj[`${d}_slot2_end`] = (seed[`${d}_slot2_end`] as string | null) ?? null;
    }
    const nextSeedSnapshot = JSON.stringify(snapObj);
    if (nextSeedSnapshot === lastSeedSnapshotRef.current && initialRef.current != null) return;
    lastSeedSnapshotRef.current = nextSeedSnapshot;

    const init = DAYS.some((d) => {
      const s = (oh ?? {})[`${d}_slot2_start`];
      const e = (oh ?? {})[`${d}_slot2_end`];
      return typeof s === "string" && s.trim() !== "" && typeof e === "string" && e.trim() !== "";
    });

    // If there are local edits (dirty) or we're saving, do not clobber the form.
    // The next successful save will refetch and re-seed when safe.
    const currentlyDirty =
      initialRef.current == null
        ? false
        : initialRef.current.enableSlot2 !== enableSlot2 ||
          initialRef.current.snapshot !== buildSnapshot(enableSlot2);
    if (saving || currentlyDirty) return;

    setForm({ ...(oh ?? {}) });
    setEnableSlot2(init);
    initialRef.current = { enableSlot2: init, snapshot: nextSeedSnapshot };
  }, [storeId, oh]); // eslint-disable-line react-hooks/exhaustive-deps

  const toTimeOrNull = (v: string): string | null => {
    const t = v.trim();
    return t ? t.slice(0, 5) : null;
  };

  const setDay = (day: (typeof DAYS)[number], key: string, value: unknown) => {
    setForm((prev) => ({ ...prev, [`${day}_${key}`]: value }));
  };

  const closedDays = DAYS.filter((d) => !form[`${d}_open`]) as string[];

  const buildSnapshot = (nextEnableSlot2: boolean): string => {
    const snapObj: Record<string, unknown> = {
      same_for_all_days: !!form.same_for_all_days,
      is_24_hours: !!form.is_24_hours,
      closed_days: closedDays,
    };
    for (const d of DAYS) {
      const open = !!form[`${d}_open`];
      snapObj[`${d}_open`] = open;
      snapObj[`${d}_slot1_start`] = open ? ((form[`${d}_slot1_start`] as string | null) ?? null) : null;
      snapObj[`${d}_slot1_end`] = open ? ((form[`${d}_slot1_end`] as string | null) ?? null) : null;
      snapObj[`${d}_slot2_start`] =
        nextEnableSlot2 && open ? ((form[`${d}_slot2_start`] as string | null) ?? null) : null;
      snapObj[`${d}_slot2_end`] =
        nextEnableSlot2 && open ? ((form[`${d}_slot2_end`] as string | null) ?? null) : null;
    }
    return JSON.stringify(snapObj);
  };

  const dirty =
    initialRef.current == null
      ? false
      : initialRef.current.enableSlot2 !== enableSlot2 ||
        initialRef.current.snapshot !== buildSnapshot(enableSlot2);

  const save = async () => {
    if (!Number.isFinite(storeId)) return;
    if (!dirty) return;
    setSaving(true);
    const minSpinnerMs = 500;
    const startedAt = Date.now();
    try {
      const payload: Record<string, unknown> = {
        same_for_all_days: !!form.same_for_all_days,
        is_24_hours: !!form.is_24_hours,
        closed_days: closedDays,
      };

      for (const d of DAYS) {
        const open = !!form[`${d}_open`];
        const s1Start = open ? (form[`${d}_slot1_start`] as string | null) : null;
        const s1End = open ? (form[`${d}_slot1_end`] as string | null) : null;
        const s2Start =
          enableSlot2 && open ? ((form[`${d}_slot2_start`] as string | null) ?? null) : null;
        const s2End =
          enableSlot2 && open ? ((form[`${d}_slot2_end`] as string | null) ?? null) : null;

        payload[`${d}_open`] = open;
        payload[`${d}_slot1_start`] = s1Start ?? null;
        payload[`${d}_slot1_end`] = s1End ?? null;
        payload[`${d}_slot2_start`] = s2Start ?? null;
        payload[`${d}_slot2_end`] = s2End ?? null;
      }

      const res = await fetch(`/api/merchant/stores/${storeId}/operating-hours`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(typeof data?.error === "string" ? data.error : "Failed to save timings");
        return;
      }
      toast.success("Timings saved");
      onSaved?.();
      initialRef.current = { enableSlot2, snapshot: buildSnapshot(enableSlot2) };
    } catch {
      toast.error("Failed to save timings");
    } finally {
      const elapsed = Date.now() - startedAt;
      if (elapsed < minSpinnerMs) {
        await new Promise((r) => setTimeout(r, minSpinnerMs - elapsed));
      }
      setSaving(false);
    }
  };

  if (!oh) {
    return (
      <div className="rounded border border-gray-200 bg-white p-3">
        <p className="text-xs text-gray-500">No operating hours data.</p>
      </div>
    );
  }

  // If store is in 24h mode, keep UI minimal.
  if (form.is_24_hours) {
    return <OperatingHoursBlock oh={oh} />;
  }

  return (
    <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-semibold text-slate-700">Edit weekly hours</p>
        <label className="inline-flex cursor-pointer items-center gap-2 text-[10px] text-gray-700">
          <input
            type="checkbox"
            checked={enableSlot2}
            onChange={(e) => setEnableSlot2(e.target.checked)}
            className="sr-only"
          />
          <span
            className={`relative h-4 w-8 rounded-full transition-colors ${
              enableSlot2 ? "bg-indigo-600" : "bg-gray-200"
            }`}
          >
            <span
              className={`absolute left-0 top-0 h-3 w-3 rounded-full bg-white transition-transform ${
                enableSlot2 ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </span>
          Slot 2
        </label>
      </div>

      <div className="mt-2 space-y-1">
        {DAYS.map((d) => {
          const open = !!form[`${d}_open`];
          const s1Start = (form[`${d}_slot1_start`] as string | null) ?? "";
          const s1End = (form[`${d}_slot1_end`] as string | null) ?? "";
          const s2Start = (form[`${d}_slot2_start`] as string | null) ?? "";
          const s2End = (form[`${d}_slot2_end`] as string | null) ?? "";
          return (
            <div key={d} className="grid grid-cols-12 items-center gap-2 rounded border border-gray-100 px-2 py-1">
              <div className="col-span-2 text-[10px] font-medium text-gray-600">{d.slice(0, 3)}</div>
              <label className="col-span-2 inline-flex items-center gap-2 text-[10px] text-gray-700">
                <input
                  type="checkbox"
                  checked={open}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, [`${d}_open`]: e.target.checked }));
                  }}
                  className="sr-only"
                />
                <span
                  className={`relative h-4 w-8 rounded-full transition-colors ${
                    open ? "bg-indigo-600" : "bg-gray-200"
                  }`}
                >
                  <span
                    className={`absolute left-0 top-0 h-3 w-3 rounded-full bg-white transition-transform ${
                      open ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </span>
                {open ? "Open" : "Close"}
              </label>

              <div className="col-span-4 flex items-center gap-1">
                <input
                  type="time"
                  disabled={!open}
                  value={s1Start}
                  onChange={(e) => setDay(d, "slot1_start", toTimeOrNull(e.target.value))}
                  className="w-full rounded border border-gray-200 px-1 py-0.5 text-[10px] focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-gray-50"
                />
                <span className="text-[10px] text-gray-400">-</span>
                <input
                  type="time"
                  disabled={!open}
                  value={s1End}
                  onChange={(e) => setDay(d, "slot1_end", toTimeOrNull(e.target.value))}
                  className="w-full rounded border border-gray-200 px-1 py-0.5 text-[10px] focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-gray-50"
                />
              </div>

              {enableSlot2 ? (
                <div className="col-span-4 flex items-center gap-1">
                  <input
                    type="time"
                    disabled={!open}
                    value={s2Start}
                    onChange={(e) => setDay(d, "slot2_start", toTimeOrNull(e.target.value))}
                    className="w-full rounded border border-gray-200 px-1 py-0.5 text-[10px] focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-gray-50"
                  />
                  <span className="text-[10px] text-gray-400">-</span>
                  <input
                    type="time"
                    disabled={!open}
                    value={s2End}
                    onChange={(e) => setDay(d, "slot2_end", toTimeOrNull(e.target.value))}
                    className="w-full rounded border border-gray-200 px-1 py-0.5 text-[10px] focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-gray-50"
                  />
                </div>
              ) : (
                <div className="col-span-4 text-[10px] text-gray-400">Slot 2 off</div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={saving}
          onClick={() => {
            setForm({ ...(oh ?? {}) });
            const init = DAYS.some((d) => {
              const s = (oh ?? {})[`${d}_slot2_start`];
              const e = (oh ?? {})[`${d}_slot2_end`];
              return typeof s === "string" && s.trim() !== "" && typeof e === "string" && e.trim() !== "";
            });
            setEnableSlot2(init);
          }}
          className="inline-flex cursor-pointer items-center rounded border border-gray-300 bg-white px-3 py-1 text-[10px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={saving || !dirty}
          onClick={() => void save()}
          className={`inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3 py-1 text-[10px] font-medium text-white hover:bg-indigo-700 disabled:opacity-100 disabled:cursor-not-allowed ${
            !dirty && !saving ? "opacity-50" : ""
          }`}
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          {saving ? "Saving..." : "Save timings"}
        </button>
      </div>
    </div>
  );
}

function StepDetailContent({
  stepNum,
  store,
  documents,
  menuFiles,
  menuReviewStoreId,
  menuReviewInteractive,
  onMenuMediaUpdated,
  operatingHours,
  onboardingPayments,
  agreementAcceptance,
  bankAccounts,
  bankAccountsStoreId,
}: {
  stepNum: number;
  store: VerificationDataStore;
  documents: Record<string, unknown> | null;
  menuFiles?: MenuMediaFile[];
  menuReviewStoreId?: number;
  menuReviewInteractive?: boolean;
  onMenuMediaUpdated?: () => void;
  operatingHours?: Record<string, unknown> | null;
  onboardingPayments?: Record<string, unknown>[];
  agreementAcceptance?: Record<string, unknown> | null;
  bankAccounts?: Record<string, unknown>[] | null;
  bankAccountsStoreId?: number;
}) {
  const row = (label: string, value: React.ReactNode) => (
    <div key={label} className="flex gap-2 py-0.5 text-xs">
      <span className="w-36 shrink-0 font-medium text-gray-500">{label}</span>
      <span className="min-w-0 flex-1 break-words whitespace-pre-wrap text-gray-900">{value ?? "—"}</span>
    </div>
  );

  if (stepNum === 1) {
    const bannerUrl = store.banner_url as string | null | undefined;
    const gallery = normalizeGalleryImages(store.gallery_images);
    const customStoreType =
      typeof store.custom_store_type === "string" ? store.custom_store_type.trim() : "";
    const detailTile = (label: string, value: React.ReactNode) => (
      <div
        key={label}
        className="min-w-0 rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3.5 py-3"
      >
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{label}</p>
        <div className="mt-1.5 break-words text-[13px] font-semibold leading-snug text-slate-900">
          {value ?? "—"}
        </div>
      </div>
    );
    return (
      <div className="mt-0 space-y-4 border-t border-gray-200 pt-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {detailTile("Store name", store.store_name)}
          {detailTile("Display name", store.store_display_name)}
          {detailTile("Owner full name", (store.owner_full_name as string | null | undefined) ?? null)}
          {detailTile(
            "Store type",
            store.store_type ? (
              <span className="inline-flex items-center rounded-md border border-indigo-100 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-indigo-800">
                {String(store.store_type).replace(/_/g, " ")}
              </span>
            ) : (
              "—"
            )
          )}
          {detailTile("Email", store.store_email)}
          {detailTile("Phones", Array.isArray(store.store_phones) ? store.store_phones.join(", ") : null)}
          {customStoreType ? detailTile("Custom store type", customStoreType) : null}
        </div>
        <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3.5">
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
            Description
          </p>
          <p className="max-w-3xl whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-800">
            {(store.store_description as string)?.trim() || "—"}
          </p>
        </div>
        <div className="rounded-xl border border-slate-100 bg-white p-3.5">
          <div className="flex flex-col gap-5 md:flex-row md:items-start md:gap-8">
            <div className="min-w-0 flex-1">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Banner</p>
              {bannerUrl ? (
                <R2Image
                  src={bannerUrl}
                  alt="Store banner"
                  className="max-h-52 w-full max-w-md rounded-xl border border-slate-200 object-cover shadow-sm"
                />
              ) : (
                <p className="text-[11px] text-slate-400">No banner uploaded</p>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Gallery</p>
              {gallery.length > 0 ? (
                <div className="flex max-h-44 flex-wrap gap-2.5 overflow-y-auto">
                  {gallery.map((url, i) => (
                    <R2Image
                      key={`${i}-${url.slice(0, 48)}`}
                      src={url}
                      alt={`Gallery ${i + 1}`}
                      className="h-[4.5rem] w-[4.5rem] shrink-0 rounded-xl border border-slate-200 object-cover shadow-sm sm:h-24 sm:w-24"
                    />
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">No gallery images</p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (stepNum === 2) {
    const detailTile = (label: string, value: React.ReactNode, span?: boolean) => (
      <div
        key={label}
        className={`min-w-0 rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3.5 py-3 ${
          span ? "sm:col-span-2 lg:col-span-3" : ""
        }`}
      >
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{label}</p>
        <div className="mt-1.5 break-words text-[13px] font-semibold leading-snug text-slate-900">
          {value ?? "—"}
        </div>
      </div>
    );
    return (
      <div className="mt-0 space-y-3 border-t border-gray-200 pt-3">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {detailTile("Full address", store.full_address, true)}
          {detailTile("Landmark", store.landmark)}
          {detailTile("City", store.city)}
          {detailTile("State", store.state)}
          {detailTile("Postal code", store.postal_code)}
          {detailTile("Country", store.country)}
          {detailTile("Latitude", store.latitude != null ? String(store.latitude) : null)}
          {detailTile("Longitude", store.longitude != null ? String(store.longitude) : null)}
        </div>
      </div>
    );
  }
  if (stepNum === 3) {
    const chipList = (items: string[] | null | undefined) => {
      if (!Array.isArray(items) || items.length === 0) {
        return <span className="text-[13px] font-medium text-slate-400">Not set</span>;
      }
      return (
        <div className="flex flex-wrap gap-1.5">
          {items.map((t) => (
            <span
              key={t}
              className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/70"
            >
              {t}
            </span>
          ))}
        </div>
      );
    };
    const detailTile = (label: string, value: React.ReactNode) => (
      <div
        key={label}
        className="min-w-0 rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3.5 py-3"
      >
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{label}</p>
        <div className="mt-1.5 min-w-0">{value}</div>
      </div>
    );
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
          <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                <Utensils className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Tags</h3>
                <p className="text-[11px] text-slate-500">Cuisine & categories</p>
              </div>
            </div>
            <div className="space-y-2.5">
              {detailTile("Cuisine types", chipList(store.cuisine_types as string[] | null))}
              {detailTile("Food categories", chipList(store.food_categories as string[] | null))}
            </div>
          </section>
          {menuFiles && menuFiles.length > 0 && menuReviewStoreId != null && (
            <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
              <div className="mb-3 flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
                  <FileText className="h-4 w-4" aria-hidden />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Menu reference</h3>
                  <p className="text-[11px] text-slate-500">Click an image to open preview</p>
                </div>
              </div>
              <MenuReferenceReviewBlock
                storeId={menuReviewStoreId}
                files={menuFiles}
                onUpdated={onMenuMediaUpdated}
                interactive={!!menuReviewInteractive}
                embedded
              />
            </section>
          )}
        </div>
        <p className="text-[11px] text-slate-500">Menu items are managed in the store dashboard.</p>
      </div>
    );
  }
  if (stepNum === 4) {
    const doc = documents || {};
    const docRec = doc as Record<string, unknown>;
    type RoStep4Entry = { row: Step4DocRow; aadhaarSide?: "front" | "back" };
    const dynamicEntries: RoStep4Entry[] = [];
    for (const e of STEP4_DOCUMENT_ROWS) {
      const hasNumber = doc[e.numberKey] != null && String(doc[e.numberKey]).trim() !== "";
      const frontUrl = String(doc[e.urlKey] ?? "").trim();
      const hasFrontUrl = !!frontUrl;
      const hasBackUrl = e.docType === "aadhaar" ? !!getAadhaarBackUrl(docRec) : false;
      if (e.docType === "aadhaar") {
        if (hasNumber || hasFrontUrl) dynamicEntries.push({ row: e, aadhaarSide: "front" });
        if (hasBackUrl) dynamicEntries.push({ row: e, aadhaarSide: "back" });
        continue;
      }
      if (hasNumber || hasFrontUrl) dynamicEntries.push({ row: e });
    }
    return (
      <div className="mt-2 border-t border-gray-200 pt-2">
        {dynamicEntries.length === 0 ? (
          <p className="py-1 text-xs text-gray-500">No document records for this store.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {dynamicEntries.map((item) => {
              const e = item.row;
              const isAadhaarBack = e.docType === "aadhaar" && item.aadhaarSide === "back";
              const key = `${e.numberKey}${item.aadhaarSide ? `-${item.aadhaarSide}` : ""}`;
              const listLabel = isAadhaarBack ? "Aadhaar (back)" : e.listLabel;
              const fileHref = isAadhaarBack ? getAadhaarBackUrl(docRec) : (doc[e.urlKey] as string) || "";
              return (
                <div key={key} className="flex flex-col gap-1 border-b border-gray-100 py-1 last:border-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex min-w-0 flex-1 gap-2 text-xs">
                      <span className="w-28 shrink-0 font-medium text-gray-500">{listLabel}</span>
                      <span className="text-gray-900">{(doc[e.numberKey] as string) ?? "—"}</span>
                      {!isAadhaarBack && !!doc[e.verifiedKey] && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-100 px-1 py-0.5 text-[10px] font-medium text-emerald-800">
                          Verified
                        </span>
                      )}
                      {!isAadhaarBack &&
                        !!doc[e.rejectionKey] &&
                        rejectionRequiresNewFileUpload(rejectionDetailForDocType(doc.step4_rejection_details, e.docType)) &&
                        step4DocResubmitted(doc.step4_resubmission_flags, e.docType) && (
                          <span className="inline-flex shrink-0 items-center rounded bg-sky-100 px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-900">
                            Resubmitted
                          </span>
                        )}
                    </div>
                    {fileHref ? (
                      <a
                        href={resolveAttachmentProxyUrl(fileHref) || fileHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-700"
                      >
                        <ExternalLink className="h-2.5 w-2.5" />
                        Open
                      </a>
                    ) : null}
                  </div>
                  {e.docType === "fssai" && !!doc.fssai_expiry_date && (
                    <div className="flex gap-2 py-0.5 text-xs">
                      <span className="w-28 shrink-0 font-medium text-gray-500">FSSAI expiry</span>
                      <span className="text-gray-900">
                        {new Date(doc.fssai_expiry_date as string).toLocaleDateString()}
                      </span>
                    </div>
                  )}
                  {!isAadhaarBack && !!doc[e.rejectionKey] && (
                    <div className="ml-[7.5rem] min-w-0 rounded border border-red-100 bg-red-50/40 px-2 py-1.5">
                      <p className="text-[10px] font-semibold text-red-900">What was rejected</p>
                      <Step4RejectionBreakdown detailsRoot={doc.step4_rejection_details} docType={e.docType} />
                      <p className="mt-1 text-[10px] text-red-800/90">
                        {(doc[e.rejectionKey] as string) ?? ""}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
  if (stepNum === 5) {
    const detailTile = (label: string, value: React.ReactNode) => (
      <div
        key={label}
        className="min-w-0 rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3.5 py-3"
      >
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{label}</p>
        <div className="mt-1.5 break-words text-[13px] font-semibold leading-snug text-slate-900">
          {value ?? "—"}
        </div>
      </div>
    );
    const yesNo = (v: boolean | null | undefined) =>
      v == null ? "—" : v ? (
        <span className="text-emerald-700">Yes</span>
      ) : (
        <span className="text-slate-500">No</span>
      );
    const cuisine = Array.isArray(store.cuisine_types) ? store.cuisine_types : [];
    return (
      <div className="space-y-4">
        <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
              <Truck className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Service settings</h3>
              <p className="text-[11px] text-slate-500">Order minimums, radius, prep & packaging</p>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {detailTile(
              "Min order (₹)",
              store.min_order_amount != null ? String(store.min_order_amount) : null
            )}
            {detailTile(
              "Delivery radius (km)",
              store.delivery_radius_km != null ? String(store.delivery_radius_km) : null
            )}
            {detailTile(
              "Avg prep (min)",
              store.avg_preparation_time_minutes != null
                ? String(store.avg_preparation_time_minutes)
                : null
            )}
            {detailTile(
              "Packaging charge (₹)",
              store.packaging_charge_amount != null ? String(store.packaging_charge_amount) : null
            )}
          </div>
        </section>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                <Utensils className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Cuisine & diet</h3>
                <p className="text-[11px] text-slate-500">How the kitchen is tagged</p>
              </div>
            </div>
            <div className="space-y-2.5">
              <div className="rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3.5 py-3">
                <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                  Cuisine types
                </p>
                <div className="mt-1.5">
                  {cuisine.length === 0 ? (
                    <span className="text-[13px] font-medium text-slate-400">Not set</span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {cuisine.map((t) => (
                        <span
                          key={t}
                          className="inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/70"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              {detailTile("Pure veg", yesNo(store.is_pure_veg as boolean | null))}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
                <Wallet className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Payments</h3>
                <p className="text-[11px] text-slate-500">Accepted payment methods</p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {detailTile("Online payment", yesNo(store.accepts_online_payment as boolean | null))}
              {detailTile("Accepts cash", yesNo(store.accepts_cash as boolean | null))}
            </div>
          </section>
        </div>

        <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Clock className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Store timings</h3>
              <p className="text-[11px] text-slate-500">Weekly operating schedule</p>
            </div>
          </div>
          <OperatingHoursBlock oh={operatingHours ?? null} />
        </section>
      </div>
    );
  }
  if (stepNum === 6) {
    return (
      <div className="space-y-4">
        <BankAccountsVerificationPanel accounts={bankAccounts} storeId={bankAccountsStoreId} />
      </div>
    );
  }
  if (stepNum === 7) {
    const payments = onboardingPayments ?? [];
    return (
      <div className="space-y-4">
        <OnboardingPaymentDetailsList payments={payments} />
      </div>
    );
  }
  if (stepNum === 8) {
    return (
      <AgreementSignSubmitPanel agreementAcceptance={agreementAcceptance} showSignature />
    );
  }
  return null;
}

/** Single field row: read-only value + Edit button, or (when editing) input + Save button. */
function FieldWithEditSave({
  fieldKey,
  label,
  displayValue,
  resubmittedValue,
  isEditing,
  onStartEdit,
  onSave,
  saving,
  editNode,
  variant = "default",
  hideEdit = false,
}: {
  fieldKey: string;
  label: string;
  displayValue: React.ReactNode;
  /** When partner/AM staged a new value, show Old + New side by side. */
  resubmittedValue?: React.ReactNode | null;
  isEditing: boolean;
  onStartEdit: () => void;
  onSave: () => void | Promise<void>;
  saving: boolean;
  editNode: React.ReactNode;
  /** `row`: label and value on one line (compact grids). `document`: full-width ID numbers (step 4). `tile`: stacked card fields (step 1). */
  variant?: "default" | "row" | "document" | "tile";
  hideEdit?: boolean;
}) {
  const displayStr =
    displayValue == null || displayValue === ""
      ? "—"
      : typeof displayValue === "string" || typeof displayValue === "number"
        ? String(displayValue)
        : null;
  const hasResubmit =
    resubmittedValue != null &&
    resubmittedValue !== "" &&
    !(typeof resubmittedValue === "string" && !resubmittedValue.trim());

  const valueBlock = hasResubmit ? (
    <div className="min-w-0 flex-1 space-y-1.5">
      <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5">
        <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">Old</p>
        <div className="break-all text-sm text-slate-700" title={displayStr ?? undefined}>
          {displayValue ?? "—"}
        </div>
      </div>
      <div className="rounded border border-sky-200 bg-sky-50 px-2 py-1.5">
        <p className="text-[9px] font-semibold uppercase tracking-wide text-sky-700">New (resubmitted)</p>
        <div className="break-all text-sm font-medium text-sky-950">{resubmittedValue}</div>
      </div>
    </div>
  ) : (
    <span className="min-w-0 flex-1 break-all text-gray-900" title={displayStr ?? undefined}>
      {displayValue ?? "—"}
    </span>
  );

  const actions = isEditing ? (
    <>
      <div className="min-w-0 flex-1">{editNode}</div>
      <button
        type="button"
        onClick={() => void onSave()}
        disabled={saving}
        className="inline-flex cursor-pointer shrink-0 items-center gap-1 rounded border border-indigo-600 bg-indigo-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
      >
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
        Save
      </button>
    </>
  ) : (
    <>
      {valueBlock}
      {!hideEdit ? (
      <button
        type="button"
        onClick={onStartEdit}
        className="inline-flex cursor-pointer shrink-0 items-center gap-1 self-start rounded border border-gray-300 bg-white px-2 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
      >
        <Pencil className="h-3.5 w-3.5" />
        Edit
      </button>
      ) : null}
    </>
  );

  if (variant === "tile") {
    return (
      <div
        key={fieldKey}
        className="group relative min-w-0 rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors hover:border-indigo-200 hover:from-white hover:to-indigo-50/40"
      >
        <div className="mb-1.5 flex items-start justify-between gap-2">
          <label className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
            {label}
          </label>
          {!isEditing && !hideEdit ? (
            <button
              type="button"
              onClick={onStartEdit}
              title={`Edit ${label}`}
              aria-label={`Edit ${label}`}
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent text-slate-400 opacity-70 transition-all hover:border-slate-200 hover:bg-white hover:text-indigo-600 hover:opacity-100 group-hover:opacity-100"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        {isEditing ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <div className="min-w-0 flex-1">{editNode}</div>
            <button
              type="button"
              onClick={() => void onSave()}
              disabled={saving}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-indigo-600 bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save
            </button>
          </div>
        ) : hasResubmit ? (
          <div className="space-y-1.5">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
              <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">Old</p>
              <div className="mt-0.5 break-words text-sm leading-snug text-slate-700" title={displayStr ?? undefined}>
                {displayValue ?? "—"}
              </div>
            </div>
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2">
              <p className="text-[9px] font-semibold uppercase tracking-wide text-sky-700">New (resubmitted)</p>
              <div className="mt-0.5 break-words text-sm font-medium leading-snug text-sky-950">
                {resubmittedValue}
              </div>
            </div>
          </div>
        ) : (
          <div
            className="break-words text-[13px] font-semibold leading-snug tracking-tight text-slate-900"
            title={displayStr ?? undefined}
          >
            {displayValue ?? "—"}
          </div>
        )}
      </div>
    );
  }

  if (variant === "document") {
    return (
      <div key={fieldKey} className="rounded-lg border border-gray-100 bg-white/90 px-2.5 py-2 text-xs">
        <div className="mb-1.5 flex items-start justify-between gap-2">
          <label className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">{label}</label>
          {!isEditing ? (
            <button
              type="button"
              onClick={onStartEdit}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-gray-300 bg-white px-2 py-1 text-[10px] font-medium text-gray-700 hover:bg-gray-50"
            >
              <Pencil className="h-3 w-3" />
              Edit
            </button>
          ) : null}
        </div>
        {isEditing ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <div className="min-w-0 flex-1">{editNode}</div>
            <button
              type="button"
              onClick={() => void onSave()}
              disabled={saving}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-indigo-600 bg-indigo-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save
            </button>
          </div>
        ) : hasResubmit ? (
          <div className="space-y-1.5">
            <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5">
              <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">Old</p>
              <p
                className="break-all font-mono text-sm font-medium leading-snug text-slate-700"
                title={displayStr ?? undefined}
              >
                {displayStr ?? displayValue ?? "—"}
              </p>
            </div>
            <div className="rounded border border-sky-200 bg-sky-50 px-2 py-1.5">
              <p className="text-[9px] font-semibold uppercase tracking-wide text-sky-700">New (resubmitted)</p>
              <p className="break-all font-mono text-sm font-medium leading-snug text-sky-950">
                {resubmittedValue}
              </p>
            </div>
          </div>
        ) : (
          <p
            className="break-all font-mono text-sm font-medium leading-snug tracking-tight text-gray-900"
            title={displayStr ?? undefined}
          >
            {displayStr ?? displayValue ?? "—"}
          </p>
        )}
      </div>
    );
  }

  if (variant === "row") {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 py-1 text-xs">
        <span className="w-[6.75rem] shrink-0 font-medium text-gray-500">{label}</span>
        <div className="flex min-w-0 min-h-[1.75rem] flex-1 flex-wrap items-center gap-2">{actions}</div>
      </div>
    );
  }

  return (
    <div key={fieldKey} className="flex flex-col gap-1 py-1.5 text-xs">
      <label className="font-medium text-gray-500">{label}</label>
      <div className="flex flex-wrap items-start gap-2">{actions}</div>
    </div>
  );
}

function newLocalPreviewId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `pv_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function profileMediaProxyFromResponse(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const o = data as Record<string, unknown>;
  if (typeof o.proxyUrl === "string" && o.proxyUrl.trim()) return o.proxyUrl.trim();
  if (typeof o.url === "string" && o.url.trim()) return o.url.trim();
  return null;
}

type GallerySlot =
  | { kind: "empty"; slotIndex: number }
  | { kind: "starting"; slotIndex: number }
  | { kind: "image"; slotIndex: number; url: string }
  | { kind: "pending"; slotIndex: number; id: string; blobUrl: string };

/** Fixed N slots: saved images first, then in-flight previews, then clean empties (optionally first empty shows spinner while upload kicks in). */
function buildGallerySlots(
  maxSlots: number,
  urls: string[],
  pending: { id: string; url: string; slotIndex: number }[],
  uploading: boolean
): GallerySlot[] {
  const out: GallerySlot[] = [];
  const pendingBySlot = new Map<number, { id: string; url: string }>();
  for (const p of pending) {
    if (typeof p?.slotIndex === "number" && p.slotIndex >= 0 && p.slotIndex < maxSlots) {
      pendingBySlot.set(p.slotIndex, { id: p.id, url: p.url });
    }
  }
  for (let i = 0; i < maxSlots; i++) {
    if (i < urls.length) {
      out.push({ kind: "image", slotIndex: i, url: urls[i] });
      continue;
    }
    const p = pendingBySlot.get(i);
    if (p) {
      out.push({ kind: "pending", slotIndex: i, id: p.id, blobUrl: p.url });
      continue;
    }
    if (uploading && i === urls.length && pending.length === 0) {
      out.push({ kind: "starting", slotIndex: i });
      continue;
    }
    out.push({ kind: "empty", slotIndex: i });
  }
  return out;
}

function Step1ProfileMediaSection({
  bannerUrl,
  pendingBannerUrl,
  galleryUrls,
  pendingGalleryUrls,
  pendingGalleryNote,
  storeId,
  canEdit,
  onServerSynced,
  onProfileMediaSaved,
  showBanner = true,
  showGallery = true,
}: {
  bannerUrl: string | null | undefined;
  /** Staged resubmit banner — shown as New next to live Old banner. */
  pendingBannerUrl?: string | null;
  galleryUrls: string[];
  /** Staged resubmit gallery URLs — Old | New compare. */
  pendingGalleryUrls?: string[] | null;
  /** When gallery was acknowledged without URL list. */
  pendingGalleryNote?: string | null;
  storeId: number;
  canEdit: boolean;
  onServerSynced: () => void;
  /** Merges proxy URL into step form immediately so the UI updates without waiting for refetch (no full page reload). */
  onProfileMediaSaved?: (payload: { kind: "banner"; proxyUrl: string } | { kind: "gallery"; proxyUrl: string }) => void;
  /** When false, only gallery is rendered (banner shown elsewhere, e.g. next to description). */
  showBanner?: boolean;
  /** When false, banner-only (used beside description). */
  showGallery?: boolean;
}) {
  const [lightbox, setLightbox] = useState<{
    kind: "banner" | "gallery";
    url: string;
  } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState<{
    kind: "banner" | "gallery";
    url: string;
  } | null>(null);
  const [bannerUploading, setBannerUploading] = useState(false);
  const [bannerLocalPreview, setBannerLocalPreview] = useState<string | null>(null);
  /** Single state so uploading + pending thumbs commit together under flushSync (gallery loader was missing otherwise). */
  const [galleryUploadUi, setGalleryUploadUi] = useState<{
    uploading: boolean;
    pending: { id: string; url: string; slotIndex: number }[];
  }>({ uploading: false, pending: [] });
  const [localGalleryUrls, setLocalGalleryUrls] = useState<string[]>(() =>
    Array.isArray(galleryUrls) ? [...galleryUrls] : []
  );
  const galleryPending = galleryUploadUi.pending;
  const galleryUploading = galleryUploadUi.uploading;
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);
  const lightboxGalleryAddRef = useRef<HTMLInputElement>(null);
  const lightboxBannerReplaceRef = useRef<HTMLInputElement>(null);
  const galleryPickSlotRef = useRef<number | null>(null);
  const maxG = maxGalleryImages();

  useEffect(() => {
    // Keep local gallery in sync when store changes / refetch completes.
    setLocalGalleryUrls(Array.isArray(galleryUrls) ? [...galleryUrls] : []);
  }, [storeId, galleryUrls]);

  const effectiveGalleryUrls = localGalleryUrls;
  const gallerySlotsUsed = effectiveGalleryUrls.length + galleryPending.length;
  /** Show gallery add control when there is room; disable interactions while a batch is uploading. */
  const galleryAddEligible = canEdit && gallerySlotsUsed < maxG;
  const bannerInteractDisabled = !canEdit || bannerUploading || removeBusy;

  const open = (kind: "banner" | "gallery", url: string) => setLightbox({ kind, url });
  const close = () => setLightbox(null);

  const openRemoveConfirm = (kind: "banner" | "gallery", url: string) => {
    if (!canEdit) return;
    setRemoveConfirm({ kind, url });
  };

  const handleConfirmRemove = async () => {
    if (!removeConfirm) return;
    const url = removeConfirm.url;
    const k = profileMediaR2KeyFromUrl(url);
    if (!k) {
      toast.error("Cannot resolve storage key for this image.");
      setRemoveConfirm(null);
      return;
    }
    setRemoveBusy(true);
    try {
      const res = await fetch(`/api/merchant/stores/${storeId}/profile-media/remove`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ key: k }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        toast.error(typeof data.error === "string" ? data.error : "Remove failed");
        return;
      }
      toast.success("Removed from store and cloud storage");
      setLightbox((prev) => (prev?.url === url ? null : prev));
      setRemoveConfirm(null);
      setLocalGalleryUrls((prev) => prev.filter((x) => x !== url));
      onServerSynced();
    } finally {
      setRemoveBusy(false);
    }
  };

  const postProfileMedia = async (file: File, type: "banner" | "gallery", index: number) => {
    galleryProfileMediaDebug("postProfileMedia start", {
      storeId,
      type,
      index,
      name: file.name,
      size: file.size,
      mime: file.type,
    });
    const formData = new FormData();
    formData.append("file", file);
    formData.append("type", type);
    if (type === "gallery") formData.append("index", String(index));
    formData.append("apply_to_store", "true");
    // Match partnersite onboarding path: …/onboarding/assets/{banner|gallery}/…
    formData.append("onboarding", "1");
    const res = await fetch(`/api/merchant/stores/${storeId}/profile-media`, {
      method: "POST",
      body: formData,
      credentials: "include",
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
      success?: boolean;
      error?: string;
      code?: string;
    };
    galleryProfileMediaDebug("postProfileMedia response", {
      status: res.status,
      ok: res.ok,
      success: data.success,
      error: data.error,
      code: data.code,
    });
    if (!res.ok || !data.success) {
      throw new Error(typeof data.error === "string" ? data.error : "Upload failed");
    }
    return data;
  };

  /** Schedule network work after paint so flushSync thumbnail/spinner commits before fetch. */
  const scheduleUploadWork = (fn: () => void) => {
    if (typeof window === "undefined") {
      fn();
      return;
    }
    window.setTimeout(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(fn);
      });
    }, 0);
  };

  useEffect(() => {
    if (!removeConfirm) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !removeBusy) setRemoveConfirm(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [removeConfirm, removeBusy]);

  useEffect(() => {
    galleryProfileMediaDebug("Step1ProfileMediaSection props", {
      storeId,
      canEdit,
      galleryUrlsLen: effectiveGalleryUrls.length,
      galleryPendingLen: galleryPending.length,
      galleryUploading,
      galleryAddEligible,
      maxG,
    });
  }, [storeId, canEdit, effectiveGalleryUrls.length, galleryPending.length, galleryUploading, galleryAddEligible, maxG]);

  const startBannerFileUpload = (file: File) => {
    if (!canEdit || bannerUploading) return;
    const localUrl = URL.createObjectURL(file);
    flushSync(() => {
      setBannerLocalPreview(localUrl);
      setBannerUploading(true);
    });
    scheduleUploadWork(() => {
      void (async () => {
        try {
          const data = await postProfileMedia(file, "banner", 0);
          const proxyUrl = profileMediaProxyFromResponse(data);
          if (proxyUrl) onProfileMediaSaved?.({ kind: "banner", proxyUrl });
          toast.success("Banner saved");
          close();
          onServerSynced();
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Upload failed");
        } finally {
          URL.revokeObjectURL(localUrl);
          setBannerLocalPreview(null);
          setBannerUploading(false);
        }
      })();
    });
  };

  const computeAvailableGallerySlots = () => {
    const used = new Set<number>();
    for (let i = 0; i < effectiveGalleryUrls.length; i++) used.add(i);
    for (const p of galleryPending) used.add(p.slotIndex);
    const available: number[] = [];
    for (let i = 0; i < maxG; i++) if (!used.has(i)) available.push(i);
    return { used, available };
  };

  const uploadSelectedGalleryFiles = async (files: File[]) => {
    if (!files.length) return;
    const { available } = computeAvailableGallerySlots();
    const pendingSlots = available.length;
    if (files.length > pendingSlots) {
      toast.error(
        `Gallery allows at most ${maxG} images. You can add ${Math.max(0, pendingSlots)} more — you selected ${files.length}.`
      );
      return;
    }
    const slotAssignments = available.slice(0, files.length);
    const entries = files.map((file, i) => ({
      id: newLocalPreviewId(),
      file,
      url: URL.createObjectURL(file),
      slotIndex: slotAssignments[i]!,
    }));

    flushSync(() => {
      setGalleryUploadUi((prev) => ({
        uploading: true,
        pending: [...prev.pending, ...entries.map(({ id, url, slotIndex }) => ({ id, url, slotIndex }))],
      }));
    });

    scheduleUploadWork(() => {
      void (async () => {
        try {
          let added = 0;
          for (let i = 0; i < entries.length; i++) {
            const { id, file: f, url, slotIndex } = entries[i];
            try {
              const data = await postProfileMedia(f, "gallery", slotIndex);
              const proxyUrl = profileMediaProxyFromResponse(data);
              if (proxyUrl) {
                onProfileMediaSaved?.({ kind: "gallery", proxyUrl });
                // Optimistic UI update: show uploaded image immediately without page reload/refetch.
                setLocalGalleryUrls((prev) => [...prev, proxyUrl]);
              }
              added += 1;
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Upload failed");
            } finally {
              URL.revokeObjectURL(url);
              setGalleryUploadUi((prev) => ({
                ...prev,
                pending: prev.pending.filter((p) => p.id !== id),
              }));
            }
          }
          if (added === 1) toast.success("Gallery image added");
          else if (added > 1) toast.success(`${added} gallery images added`);
          close();
          if (added > 0) onServerSynced();
        } finally {
          setGalleryUploadUi((prev) => ({ ...prev, uploading: false }));
        }
      })();
    });
  };

  const onGalleryInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    const files = list?.length ? Array.from(list) : [];
    galleryProfileMediaDebug("onGalleryInputChange", {
      fileCount: files.length,
      galleryUploading,
      canEdit,
      galleryUrlsLen: galleryUrls.length,
      galleryPendingLen: galleryPending.length,
    });
    // Allow selecting the same files again next time.
    e.target.value = "";
    galleryPickSlotRef.current = null;
    if (e.target.dataset.pickSlot) delete e.target.dataset.pickSlot;
    if (!files.length) {
      galleryProfileMediaDebug("onGalleryInputChange bail: no files");
      return;
    }
    if (galleryUploading) {
      galleryProfileMediaDebug("onGalleryInputChange bail: galleryUploading");
      toast.error("Gallery upload already in progress. Please wait.");
      return;
    }
    if (!canEdit) {
      galleryProfileMediaDebug("onGalleryInputChange bail: !canEdit");
      toast.error("Gallery is read-only for this store status.");
      return;
    }
    void uploadSelectedGalleryFiles(files);
  };

  const removableKey = lightbox ? profileMediaR2KeyFromUrl(lightbox.url) : null;
  const displayBannerSrc = bannerLocalPreview || bannerUrl || null;
  const pendingBannerSrc =
    typeof pendingBannerUrl === "string" && pendingBannerUrl.trim() ? pendingBannerUrl.trim() : null;
  const showPendingBannerCompare = !!pendingBannerSrc && !bannerLocalPreview;
  const pendingGalleryList = Array.isArray(pendingGalleryUrls)
    ? pendingGalleryUrls.map((u) => String(u).trim()).filter(Boolean)
    : [];
  const pendingGalleryAck =
    typeof pendingGalleryNote === "string" && pendingGalleryNote.trim()
      ? pendingGalleryNote.trim()
      : null;
  const showPendingGalleryCompare = pendingGalleryList.length > 0 || !!pendingGalleryAck;
  const gallerySlots = buildGallerySlots(maxG, effectiveGalleryUrls, galleryPending, galleryUploading);
  const thumbFrame =
    "flex h-[4.5rem] w-[4.5rem] shrink-0 items-center justify-center rounded-xl sm:h-24 sm:w-24";
  const canPickGalleryFiles = canEdit && galleryAddEligible && !galleryUploading;
  const openGalleryMultiPicker = () => {
    if (!canPickGalleryFiles) return;
    galleryPickSlotRef.current = null;
    if (galleryInputRef.current) {
      delete galleryInputRef.current.dataset.pickSlot;
      galleryInputRef.current.click();
    }
  };
  const galleryInlineInputId = `gm-profile-gallery-inline-${storeId}`;
  const lightboxGalleryInputId = `gm-profile-gallery-lightbox-${storeId}`;

  return (
    <>
      <div className="mt-0 pt-0">
        {showBanner && showGallery ? (
          <div className="mb-4 flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <ImagePlus className="h-3.5 w-3.5" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Banner & gallery</h3>
              <p className="text-[11px] text-slate-500">Storefront imagery shown to customers</p>
            </div>
          </div>
        ) : showGallery ? (
          <div className="mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Gallery</h3>
            <p className="text-[11px] text-slate-500">Up to {maxG} images</p>
          </div>
        ) : null}
        <div className={`flex flex-col gap-5 md:items-start md:gap-6 ${showBanner && showGallery ? "md:flex-row" : ""}`}>
          {showBanner ? (
          <div className="min-w-0 flex-1">
            {showGallery ? (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Banner</p>
              {canEdit && (
                <>
                  <input
                    ref={bannerInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) startBannerFileUpload(f);
                    }}
                  />
                  <button
                    type="button"
                    disabled={bannerInteractDisabled}
                    onClick={() => bannerInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:pointer-events-none disabled:opacity-50"
                  >
                    {bannerUploading ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
                    ) : (
                      <ImagePlus className="h-3 w-3 shrink-0" />
                    )}
                    {bannerUrl || bannerLocalPreview ? "Replace" : "Add"}
                  </button>
                </>
              )}
            </div>
            ) : (
              canEdit ? (
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <input
                    ref={bannerInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) startBannerFileUpload(f);
                    }}
                  />
                  <button
                    type="button"
                    disabled={bannerInteractDisabled}
                    onClick={() => bannerInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:pointer-events-none disabled:opacity-50"
                  >
                    {bannerUploading ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
                    ) : (
                      <ImagePlus className="h-3 w-3 shrink-0" />
                    )}
                    {bannerUrl || bannerLocalPreview ? "Replace" : "Add"}
                  </button>
                </div>
              ) : null
            )}
            {showPendingBannerCompare ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">Old banner</p>
                  {displayBannerSrc ? (
                    <button
                      type="button"
                      onClick={() => open("banner", displayBannerSrc)}
                      className="block w-full cursor-zoom-in overflow-hidden rounded-xl border border-slate-200 shadow-sm text-left focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <R2Image
                        src={displayBannerSrc}
                        alt="Old store banner"
                        className="max-h-40 w-full max-w-md rounded-xl object-cover"
                      />
                    </button>
                  ) : (
                    <p className="text-[11px] text-slate-400">No previous banner</p>
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-sky-700">New (resubmitted)</p>
                  <button
                    type="button"
                    onClick={() => open("banner", pendingBannerSrc)}
                    className="block w-full cursor-zoom-in overflow-hidden rounded-xl border border-sky-200 bg-sky-50/40 shadow-sm text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
                  >
                    <R2Image
                      src={pendingBannerSrc}
                      alt="Resubmitted store banner"
                      className="max-h-40 w-full max-w-md rounded-xl object-cover"
                    />
                  </button>
                </div>
              </div>
            ) : displayBannerSrc ? (
              <div className="relative inline-block max-w-md overflow-hidden rounded-xl shadow-sm ring-1 ring-slate-200/80">
                <button
                  type="button"
                  onClick={() => !bannerUploading && displayBannerSrc && open("banner", displayBannerSrc)}
                  disabled={bannerUploading}
                  className="block cursor-zoom-in text-left focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:cursor-wait disabled:opacity-90"
                >
                  <R2Image
                    src={displayBannerSrc}
                    alt="Store banner"
                    className="max-h-44 w-full max-w-md rounded-xl object-cover"
                  />
                  {bannerUploading && (
                    <div
                      className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-xl bg-black/45 backdrop-blur-[1px]"
                      aria-live="polite"
                    >
                      <Loader2 className="h-7 w-7 animate-spin text-white" aria-hidden />
                      <span className="px-2 text-center text-[10px] font-medium text-white">Uploading…</span>
                    </div>
                  )}
                </button>
                {canEdit && bannerUrl && profileMediaR2KeyFromUrl(bannerUrl) && (
                  <button
                    type="button"
                    title="Remove banner"
                    disabled={removeBusy || bannerUploading}
                    onClick={(e) => {
                      e.stopPropagation();
                      openRemoveConfirm("banner", bannerUrl);
                    }}
                    className="absolute right-2 top-2 z-10 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-red-600/95 text-white shadow-md hover:bg-red-700 disabled:opacity-50"
                  >
                    <X className="h-4 w-4" strokeWidth={2.5} />
                  </button>
                )}
              </div>
            ) : bannerUploading ? (
              <div className="flex h-32 max-w-md min-w-[11rem] items-center justify-center gap-2 rounded-xl border border-dashed border-indigo-200 bg-indigo-50/70 px-4">
                <Loader2 className="h-7 w-7 shrink-0 animate-spin text-indigo-600" aria-hidden />
                <span className="text-[11px] font-medium text-indigo-900">Uploading banner…</span>
              </div>
            ) : (
              <div className="flex h-28 max-w-md items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4">
                <p className="text-[11px] text-slate-400">No banner uploaded</p>
              </div>
            )}
          </div>
          ) : null}
          {showGallery ? (
          <div className="min-w-0 flex-1">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Gallery</p>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                Up to {maxG} images · {maxG - gallerySlotsUsed} left
              </span>
              {canEdit && (
                <>
                  <input
                    id={galleryInlineInputId}
                    ref={galleryInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    tabIndex={-1}
                    onChange={onGalleryInputChange}
                  />
                  <button
                    type="button"
                    disabled={!canPickGalleryFiles}
                    onClick={openGalleryMultiPicker}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:pointer-events-none disabled:opacity-50"
                  >
                    {galleryUploading ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
                    ) : (
                      <ImagePlus className="h-3 w-3 shrink-0" aria-hidden />
                    )}
                    Add images
                  </button>
                </>
              )}
            </div>
            {showPendingGalleryCompare ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">Old gallery</p>
                  {effectiveGalleryUrls.length > 0 ? (
                    <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto">
                      {effectiveGalleryUrls.map((url, i) => (
                        <button
                          key={`old-g-${i}-${url.slice(0, 40)}`}
                          type="button"
                          onClick={() => open("gallery", url)}
                          className={`${thumbFrame} cursor-zoom-in overflow-hidden border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500`}
                        >
                          <R2Image src={url} alt={`Old gallery ${i + 1}`} className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-gray-400">No previous gallery images</p>
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-sky-700">New (resubmitted)</p>
                  {pendingGalleryList.length > 0 ? (
                    <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto rounded border border-sky-200 bg-sky-50/40 p-2">
                      {pendingGalleryList.map((url, i) => (
                        <button
                          key={`new-g-${i}-${url.slice(0, 40)}`}
                          type="button"
                          onClick={() => open("gallery", url)}
                          className={`${thumbFrame} cursor-zoom-in overflow-hidden border border-sky-200 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500`}
                        >
                          <R2Image src={url} alt={`New gallery ${i + 1}`} className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded border border-sky-200 bg-sky-50 px-2 py-1.5 text-[11px] text-sky-950">
                      {pendingGalleryAck || "Gallery update submitted"}
                    </div>
                  )}
                </div>
              </div>
            ) : (
            <div
              className="flex max-h-72 flex-wrap items-start gap-3 overflow-y-auto"
              aria-label="Gallery images, 5 slots"
            >
              {gallerySlots.map((slot) => {
                if (slot.kind === "image") {
                  const url = slot.url;
                  return (
                    <div
                      key={`gallery-img-${slot.slotIndex}-${url.slice(0, 48)}`}
                      className={`relative ${thumbFrame} overflow-hidden border border-slate-200 bg-white shadow-sm ring-1 ring-slate-100`}
                    >
                      <button
                        type="button"
                        onClick={() => open("gallery", url)}
                        className="absolute inset-0 cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <R2Image src={url} alt={`Gallery ${slot.slotIndex + 1}`} className="h-full w-full object-cover" />
                      </button>
                      {canEdit && profileMediaR2KeyFromUrl(url) && (
                        <button
                          type="button"
                          title="Remove from gallery"
                          disabled={removeBusy || galleryUploading}
                          onClick={(e) => {
                            e.stopPropagation();
                            openRemoveConfirm("gallery", url);
                          }}
                          className="absolute -right-1 -top-1 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-red-600 text-white shadow-md ring-2 ring-white hover:bg-red-700 disabled:opacity-50"
                        >
                          <X className="h-3.5 w-3.5" strokeWidth={2.5} />
                        </button>
                      )}
                    </div>
                  );
                }
                if (slot.kind === "pending") {
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      onClick={() => open("gallery", slot.blobUrl)}
                      title="Preview uploading image"
                      className={`group relative ${thumbFrame} cursor-zoom-in overflow-hidden border-2 border-indigo-300 bg-gray-50 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500`}
                    >
                      <img src={slot.blobUrl} alt="" className="h-full w-full object-cover" />
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-black/50">
                        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-white sm:h-6 sm:w-6" aria-hidden />
                        <span className="text-[9px] font-medium text-white">Upload…</span>
                      </div>
                    </button>
                  );
                }
                if (slot.kind === "starting") {
                  return (
                    <div
                      key={`gallery-starting-${slot.slotIndex}`}
                      className={`${thumbFrame} cursor-wait border-2 border-dashed border-indigo-200 bg-indigo-50/80`}
                      aria-live="polite"
                      aria-busy="true"
                    >
                      <Loader2 className="h-6 w-6 shrink-0 animate-spin text-indigo-600" aria-hidden />
                    </div>
                  );
                }
                return (
                  <button
                    key={`gallery-empty-${slot.slotIndex}`}
                    type="button"
                    disabled={!canPickGalleryFiles}
                    onClick={openGalleryMultiPicker}
                    title={
                      canPickGalleryFiles
                        ? "Select one or more images"
                        : galleryUploading
                          ? "Upload in progress"
                          : "Gallery full or view only"
                    }
                    aria-label={`Add gallery images, slot ${slot.slotIndex + 1}`}
                    className={`group ${thumbFrame} overflow-hidden border border-dashed border-slate-300 bg-gradient-to-b from-slate-50 to-slate-100/70 transition-colors hover:border-indigo-300 hover:from-indigo-50/80 hover:to-white focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-slate-300 disabled:hover:from-slate-50 disabled:hover:to-slate-100/70 ${
                      canPickGalleryFiles ? "cursor-pointer" : ""
                    }`}
                  >
                    <div className="flex flex-col items-center gap-0.5 px-1">
                      <ImagePlus
                        className="h-5 w-5 text-slate-300 transition-colors group-hover:text-indigo-500 group-disabled:opacity-30 sm:h-6 sm:w-6"
                        aria-hidden
                      />
                      <span className="text-[9px] font-medium text-slate-400 group-hover:text-indigo-600">
                        Add
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
            )}
          </div>
          ) : null}
        </div>
      </div>

      {lightbox != null && (
        <div
          className="fixed inset-0 z-[90] flex flex-col bg-black/95"
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
            <span className="text-xs font-medium text-white">
              {lightbox.kind === "banner" ? "Banner" : "Gallery"}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id={lightboxGalleryInputId}
                ref={lightboxGalleryAddRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                tabIndex={-1}
                onChange={onGalleryInputChange}
              />
              <input
                ref={lightboxBannerReplaceRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) startBannerFileUpload(f);
                }}
              />
              {canEdit && lightbox.kind === "gallery" && galleryAddEligible && (
                <button
                  type="button"
                  disabled={galleryUploading}
                  onClick={() => {
                    galleryPickSlotRef.current = null;
                    if (lightboxGalleryAddRef.current) {
                      delete lightboxGalleryAddRef.current.dataset.pickSlot;
                      lightboxGalleryAddRef.current.click();
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20 disabled:opacity-50"
                >
                  {galleryUploading ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
                  ) : (
                    <ImagePlus className="h-3.5 w-3.5" />
                  )}
                  Add images
                </button>
              )}
              {canEdit && lightbox.kind === "banner" && (
                <button
                  type="button"
                  disabled={bannerInteractDisabled}
                  onClick={() => lightboxBannerReplaceRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20 disabled:opacity-50"
                >
                  {bannerUploading ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
                  ) : (
                    <ImagePlus className="h-3.5 w-3.5" />
                  )}
                  Replace banner
                </button>
              )}
              {canEdit && removableKey && (
                <button
                  type="button"
                  disabled={removeBusy}
                  onClick={() => openRemoveConfirm(lightbox.kind, lightbox.url)}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-400/80 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-100 hover:bg-red-900/50 disabled:opacity-50"
                >
                  {removeBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
                  Remove
                </button>
              )}
              <button
                type="button"
                onClick={close}
                className="inline-flex items-center gap-1 rounded-lg border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
              >
                <X className="h-4 w-4" />
                Close
              </button>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center p-4" onClick={close}>
            <div onClick={(e) => e.stopPropagation()} className="flex max-h-full max-w-full">
              <R2Image
                src={lightbox.url}
                alt=""
                className="max-h-[calc(100vh-5rem)] max-w-full object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {removeConfirm != null && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
          role="presentation"
          onClick={() => {
            if (!removeBusy) setRemoveConfirm(null);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="remove-media-title"
            className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                <AlertTriangle className="h-5 w-5" aria-hidden />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="remove-media-title" className="text-sm font-semibold text-gray-900">
                  Remove this {removeConfirm.kind === "banner" ? "banner" : "gallery"} image?
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-gray-600">
                  This action cannot be undone. The file will be removed from the store record and deleted from cloud
                  storage (R2).
                </p>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={removeBusy}
                    onClick={() => setRemoveConfirm(null)}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={removeBusy}
                    onClick={() => void handleConfirmRemove()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-600 bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {removeBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                    Remove image
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function StepDetailContentEditable({
  stepNum,
  form,
  onChange,
  editingField,
  onStartEdit,
  onSaveField,
  savingField,
  adminOverrideMode,
  menuFiles,
  storeIdForUpload,
  onMenuUploadComplete,
  menuReviewInteractive,
  onMenuMediaUpdated,
  storeIdForDocUpload,
  onDocumentsUpdated,
  onDocumentPreview,
  operatingHours,
  onboardingPayments,
  agreementAcceptance,
  bankAccounts,
  storeIdForProfileMedia,
  profileMediaInteractive,
  onProfileMediaUpdated,
  onProfileMediaSaved,
  onOperatingHoursUpdated,
  canPerformVerify = true,
  onStep4DocVerified,
  onStep4DocRejected,
  pendingResubmissions,
}: {
  stepNum: number;
  form: VerificationDataStore & { documents?: Record<string, unknown> | null };
  onChange: (updates: Partial<VerificationDataStore>) => void;
  editingField: string | null;
  onStartEdit: (fieldKey: string) => void;
  onSaveField: (fieldKey: string) => void | Promise<void>;
  savingField: string | null;
  adminOverrideMode: boolean;
  menuFiles?: MenuMediaFile[];
  storeIdForUpload?: number;
  onMenuUploadComplete?: () => void;
  menuReviewInteractive?: boolean;
  onMenuMediaUpdated?: () => void;
  storeIdForDocUpload?: number;
  onDocumentsUpdated?: (payload?: unknown) => void;
  onDocumentPreview?: (payload: Step4DocPreviewPayload) => void;
  operatingHours?: Record<string, unknown> | null;
  onboardingPayments?: Record<string, unknown>[];
  agreementAcceptance?: Record<string, unknown> | null;
  bankAccounts?: Record<string, unknown>[] | null;
  storeIdForProfileMedia?: number;
  profileMediaInteractive?: boolean;
  onProfileMediaUpdated?: () => void;
  onProfileMediaSaved?: (
    payload: { kind: "banner"; proxyUrl: string } | { kind: "gallery"; proxyUrl: string }
  ) => void;
  onOperatingHoursUpdated?: () => void;
  canPerformVerify?: boolean;
  /** When all docs with data are verified, parent may mark step 4 verified. */
  onStep4DocVerified?: (docType: string, documents: Record<string, unknown>) => void;
  onStep4DocRejected?: (payload: {
    docType: string;
    documents: Record<string, unknown>;
    steps?: Record<number, StepVerification>;
  }) => void;
  pendingResubmissions?: PendingResubmissionRow[] | null;
}) {
  const set = (key: keyof VerificationDataStore, value: unknown) => {
    onChange({ [key]: value });
  };
  const inputCls =
    "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20";
  const pendingFor = (fieldKey: string) => pendingForField(pendingResubmissions, fieldKey);
  const pendingDisplay = (fieldKey: string) => pendingDisplayValue(pendingResubmissions, fieldKey);
  const [gstSubmitReady, setGstSubmitReady] = useState(false);
  const [gstEditing, setGstEditing] = useState(false);
  const [gstChangeOpen, setGstChangeOpen] = useState(false);
  const [gstSubmitting, setGstSubmitting] = useState(false);
  const [gstChanging, setGstChanging] = useState(false);

  const gstDocs = (form.documents ?? null) as Record<string, unknown> | null;
  const gstDisplay = getAdminDocAutoVerificationDisplay("gst", gstDocs);
  const gstNumber = String(gstDocs?.gst_document_number ?? "").replace(/\s+/g, "").toUpperCase();
  const gstHasBusinessDetails = (gstDisplay?.rows ?? []).some((row) => row.label !== "GSTIN");
  const gstProviderVerified = gstDisplay?.status === "verified" && gstHasBusinessDetails;
  const gstReadyToSubmit = !gstEditing && (gstSubmitReady || gstProviderVerified);
  const gstRefetchKey = useRef("");

  const saveFetchedGstDetails = async (verifiedData: Record<string, unknown>) => {
    if (storeIdForDocUpload == null) return;
    const fetched = pickGstFetchedBusinessInfo(verifiedData);
    const legal = fetched.legal_business_name ?? "";
    const trade = String(verifiedData.trade_name_of_business ?? "").trim();
    if (!legal && !trade) return;
    const place = fetched.principal_place_of_business ?? "";
    const regDate = fetched.effective_registration_date ?? "";
    const confirmedGstin = String(verifiedData.GSTIN ?? verifiedData.gstin ?? gstNumber)
      .replace(/\s+/g, "")
      .toUpperCase();
    const docs = { ...((form.documents ?? {}) as Record<string, unknown>) };
    const wasVerified = docs.gst_is_verified === true;
    const metadata = mergeAutoVerificationMetadata(docs.gst_document_metadata, {
      method: "CASHFREE_AUTO",
      status: "verified",
      verified_at: new Date().toISOString(),
      verified_data: verifiedData,
      document_number: confirmedGstin || gstNumber || null,
    });
    docs.gst_document_metadata = metadata;
    docs.gst_verification_method = "CASHFREE_AUTO";
    if (confirmedGstin) docs.gst_document_number = confirmedGstin;
    if (legal) docs.gst_legal_business_name = legal;
    if (place) docs.gst_principal_place_of_business = place;
    if (regDate) docs.gst_effective_registration_date = regDate;
    onChange({ documents: docs } as Partial<VerificationDataStore>);
    setGstEditing(false);
    setGstSubmitReady(true);
    const patchDocs = (body: Record<string, unknown>) =>
      fetch(`/api/merchant/stores/${storeIdForDocUpload}/documents`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null);
    if (confirmedGstin && confirmedGstin !== gstNumber) {
      await patchDocs({ gst_document_number: confirmedGstin });
    }
    await patchDocs({
      gst_document_metadata: metadata,
      gst_verified_details: verifiedData,
      gst_verification_method: "CASHFREE_AUTO",
      ...(wasVerified ? { gst_is_verified: true } : {}),
      ...(legal ? { gst_legal_business_name: legal } : {}),
      ...(place ? { gst_principal_place_of_business: place } : {}),
      ...(regDate ? { gst_effective_registration_date: regDate } : {}),
    });
  };

  useEffect(() => {
    if (stepNum !== 4 || storeIdForDocUpload == null || gstEditing) return;
    if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(gstNumber)) return;
    if (gstHasBusinessDetails) return;
    if (gstRefetchKey.current === gstNumber) return;
    gstRefetchKey.current = gstNumber;
    let cancelled = false;
    void (async () => {
      const res = await fetch("/api/super-admin/verification/submit", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subjectType: "merchant_store",
          subjectId: Number(storeIdForDocUpload),
          docKind: "gstin",
          gstin: gstNumber,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (cancelled || !res.ok || !body?.success) {
        if (cancelled) gstRefetchKey.current = "";
        return;
      }
      const outcome = (body.outcome ?? {}) as {
        kind?: string;
        status?: string;
        verified_data?: Record<string, unknown>;
        business_identifier?: string | null;
      };
      const fetched = { ...(outcome.verified_data ?? {}) };
      if (!fetched.GSTIN && outcome.business_identifier) fetched.GSTIN = outcome.business_identifier;
      const legalName = String(fetched.legal_name_of_business ?? fetched.trade_name_of_business ?? "").trim();
      if (outcome.kind !== "auto" || !legalName) return;
      if (outcome.status !== "verified" && outcome.status !== "manual_review") return;
      await saveFetchedGstDetails(fetched);
    })();
    return () => {
      cancelled = true;
    };
  }, [stepNum, storeIdForDocUpload, gstEditing, gstNumber, gstHasBusinessDetails]);

  if (stepNum === 1) {
    const fields: Array<{ key: string; label: string; display: React.ReactNode; editNode: React.ReactNode }> = [
      {
        key: "store_name",
        label: "Store name",
        display: form.store_name ?? "",
        editNode: (
          <input
            type="text"
            value={(form.store_name as string) ?? ""}
            onChange={(e) => set("store_name", e.target.value)}
            className={inputCls}
          />
        ),
      },
      {
        key: "store_display_name",
        label: "Display name",
        display: form.store_display_name ?? "",
        editNode: (
          <input
            type="text"
            value={(form.store_display_name as string) ?? ""}
            onChange={(e) => set("store_display_name", e.target.value)}
            className={inputCls}
          />
        ),
      },
      {
        key: "owner_full_name",
        label: "Owner full name",
        display: (typeof form.owner_full_name === "string" && form.owner_full_name.trim()) || "—",
        editNode: (
          <input
            type="text"
            value={(form.owner_full_name as string) ?? ""}
            onChange={(e) => set("owner_full_name", e.target.value)}
            className={inputCls}
          />
        ),
      },
      {
        key: "store_description",
        label: "Description",
        display: (form.store_description as string)?.trim() ? String(form.store_description) : "—",
        editNode: (
          <textarea
            rows={4}
            value={(form.store_description as string) ?? ""}
            onChange={(e) => set("store_description", e.target.value)}
            className={inputCls}
          />
        ),
      },
      {
        key: "store_type",
        label: "Store type",
        display: form.store_type ? (
          <span className="inline-flex items-center rounded-md border border-indigo-100 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-indigo-800">
            {String(form.store_type).replace(/_/g, " ")}
          </span>
        ) : (
          "—"
        ),
        editNode: (
          <input
            type="text"
            value={(form.store_type as string) ?? ""}
            onChange={(e) => set("store_type", e.target.value)}
            placeholder="e.g. RESTAURANT"
            className={inputCls}
          />
        ),
      },
      {
        key: "custom_store_type",
        label: "Custom store type",
        display: (form.custom_store_type as string) ?? "—",
        editNode: (
          <input
            type="text"
            value={(form.custom_store_type as string) ?? ""}
            onChange={(e) => set("custom_store_type", e.target.value)}
            className={inputCls}
          />
        ),
      },
      {
        key: "store_email",
        label: "Email",
        display: form.store_email ?? "",
        editNode: (
          <input
            type="text"
            value={(form.store_email as string) ?? ""}
            onChange={(e) => set("store_email", e.target.value)}
            className={inputCls}
          />
        ),
      },
      {
        key: "store_phones",
        label: "Phones",
        display: Array.isArray(form.store_phones) ? form.store_phones.join(", ") : "—",
        editNode: (
          <input
            type="text"
            value={Array.isArray(form.store_phones) ? form.store_phones.join(", ") : ""}
            onChange={(e) => set("store_phones", e.target.value.split(/[\s,]+/).filter(Boolean))}
            className={inputCls}
          />
        ),
      },
    ];
    const bannerUrl = form.banner_url as string | null | undefined;
    const gallery = normalizeGalleryImages(form.gallery_images);
    const customStoreType =
      typeof form.custom_store_type === "string" ? form.custom_store_type.trim() : "";
    const hasCustomStoreType = customStoreType.length > 0;
    const topRowKeys = ["store_name", "store_display_name", "owner_full_name"] as const;
    const midRowKeys = ["store_type", "store_email", "store_phones"] as const;
    const fieldByKey = Object.fromEntries(fields.map((f) => [f.key, f]));
    const renderField = (key: string) => {
      const f = fieldByKey[key];
      if (!f) return null;
      return (
        <FieldWithEditSave
          key={f.key}
          fieldKey={f.key}
          label={f.label}
          displayValue={f.display}
          resubmittedValue={pendingDisplay(f.key)}
          isEditing={editingField === f.key}
          onStartEdit={() => onStartEdit(f.key)}
          onSave={() => onSaveField(f.key)}
          saving={savingField === f.key}
          editNode={f.editNode}
          variant="tile"
        />
      );
    };
    const descField = fieldByKey.store_description;
    const pendingBanner = pendingMediaUrl(pendingFor("banner_url"));
    const pendingGalleryRow = pendingFor("gallery_images");
    const pendingGallery = pendingGalleryUrlsFromRow(pendingGalleryRow);
    const pendingGalleryNote =
      pendingGalleryRow && pendingGallery.length === 0
        ? String((pendingGalleryRow.payload as Record<string, unknown>)?.note ?? "Gallery update submitted").trim()
        : null;
    return (
      <div className="space-y-5">
        <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Store className="h-3.5 w-3.5" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Store details</h3>
              <p className="text-[11px] text-slate-500">Core identity and contact information</p>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {topRowKeys.map((k) => renderField(k))}
            {midRowKeys.map((k) => renderField(k))}
            {hasCustomStoreType ? renderField("custom_store_type") : null}
          </div>
        </section>

        {descField ? (
          <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-5">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                  <FileText className="h-3.5 w-3.5" aria-hidden />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Description</h3>
                  <p className="text-[11px] text-slate-500">How the store presents itself to customers</p>
                </div>
              </div>
              {editingField !== descField.key ? (
                <button
                  type="button"
                  onClick={() => onStartEdit(descField.key)}
                  title="Edit description"
                  aria-label="Edit description"
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit
                </button>
              ) : null}
            </div>
            {editingField === descField.key ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1">{descField.editNode}</div>
                <button
                  type="button"
                  onClick={() => void onSaveField(descField.key)}
                  disabled={savingField === descField.key}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-indigo-600 bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingField === descField.key ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save
                </button>
              </div>
            ) : pendingDisplay(descField.key) ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">Old</p>
                  <p className="mt-1 max-w-3xl whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-700">
                    {(form.store_description as string)?.trim() || "—"}
                  </p>
                </div>
                <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-3">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-sky-700">New (resubmitted)</p>
                  <p className="mt-1 max-w-3xl whitespace-pre-wrap break-words text-[13px] font-medium leading-relaxed text-sky-950">
                    {pendingDisplay(descField.key)}
                  </p>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-100 bg-gradient-to-br from-slate-50/90 to-white px-4 py-3.5">
                <p className="max-w-3xl whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-800">
                  {(form.store_description as string)?.trim() || "—"}
                </p>
              </div>
            )}
          </section>
        ) : null}

        {storeIdForProfileMedia != null ? (
          <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-5">
            <Step1ProfileMediaSection
              bannerUrl={bannerUrl}
              pendingBannerUrl={pendingBanner}
              galleryUrls={gallery}
              pendingGalleryUrls={pendingGallery}
              pendingGalleryNote={pendingGalleryNote}
              storeId={storeIdForProfileMedia}
              canEdit={!!profileMediaInteractive}
              onServerSynced={onProfileMediaUpdated ?? (() => {})}
              onProfileMediaSaved={onProfileMediaSaved}
              showBanner
              showGallery
            />
          </section>
        ) : (
          <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-5">
            <div className="mb-3.5">
              <h3 className="text-sm font-semibold text-slate-900">Banner & gallery</h3>
              <p className="text-[11px] text-slate-500">Storefront imagery shown to customers</p>
            </div>
            <div className="flex flex-col gap-5 md:flex-row md:items-start md:gap-8">
              <div className="min-w-0 flex-1">
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Banner</p>
                {bannerUrl ? (
                  <R2Image
                    src={bannerUrl}
                    alt="Store banner"
                    className="max-h-52 w-full max-w-md rounded-xl border border-slate-200 object-cover shadow-sm"
                  />
                ) : (
                  <p className="text-[11px] text-slate-400">No banner uploaded</p>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Gallery</p>
                {gallery.length > 0 ? (
                  <div className="flex max-h-44 flex-wrap gap-2.5 overflow-y-auto">
                    {gallery.map((url, i) => (
                      <R2Image
                        key={`${i}-${url.slice(0, 48)}`}
                        src={url}
                        alt={`Gallery ${i + 1}`}
                        className="h-[4.5rem] w-[4.5rem] shrink-0 rounded-xl object-cover shadow-sm sm:h-24 sm:w-24"
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">No gallery images</p>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    );
  }
  if (stepNum === 2) {
    const fields: Array<{ key: string; label: string; display: React.ReactNode; editNode: React.ReactNode; span?: boolean }> = [
      { key: "full_address", label: "Full address", span: true, display: form.full_address ?? "—", editNode: <textarea rows={2} value={(form.full_address as string) ?? ""} onChange={(e) => set("full_address", e.target.value)} className={inputCls} /> },
      { key: "landmark", label: "Landmark", display: form.landmark ?? "—", editNode: <input type="text" value={(form.landmark as string) ?? ""} onChange={(e) => set("landmark", e.target.value)} className={inputCls} /> },
      { key: "city", label: "City", display: form.city ?? "—", editNode: <input type="text" value={(form.city as string) ?? ""} onChange={(e) => set("city", e.target.value)} className={inputCls} /> },
      { key: "state", label: "State", display: form.state ?? "—", editNode: <input type="text" value={(form.state as string) ?? ""} onChange={(e) => set("state", e.target.value)} className={inputCls} /> },
      { key: "postal_code", label: "Postal code", display: form.postal_code ?? "—", editNode: <input type="text" value={(form.postal_code as string) ?? ""} onChange={(e) => set("postal_code", e.target.value)} className={inputCls} /> },
      { key: "country", label: "Country", display: form.country ?? "—", editNode: <input type="text" value={(form.country as string) ?? ""} onChange={(e) => set("country", e.target.value)} className={inputCls} /> },
      { key: "latitude", label: "Latitude", display: form.latitude != null ? String(form.latitude) : "—", editNode: <input type="number" value={form.latitude ?? ""} onChange={(e) => set("latitude", e.target.value === "" ? null : Number(e.target.value))} className={inputCls} /> },
      { key: "longitude", label: "Longitude", display: form.longitude != null ? String(form.longitude) : "—", editNode: <input type="number" value={form.longitude ?? ""} onChange={(e) => set("longitude", e.target.value === "" ? null : Number(e.target.value))} className={inputCls} /> },
    ];
    const newMapCoords = pendingMapCoordsFromRow(pendingFor("map_location"));
    const addressFields = fields.filter((f) =>
      ["full_address", "landmark", "city", "state", "postal_code", "country"].includes(f.key)
    );
    const coordFields = fields.filter((f) => f.key === "latitude" || f.key === "longitude");
    return (
      <div className="space-y-4">
        <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
              <MapPin className="h-3.5 w-3.5" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Address details</h3>
              <p className="text-[11px] text-slate-500">Outlet address submitted by the store</p>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {addressFields.map((f) => (
              <div key={f.key} className={f.span ? "sm:col-span-2 lg:col-span-3" : undefined}>
                <FieldWithEditSave
                  fieldKey={f.key}
                  label={f.label}
                  displayValue={f.display}
                  resubmittedValue={pendingDisplay(f.key)}
                  isEditing={editingField === f.key}
                  onStartEdit={() => onStartEdit(f.key)}
                  onSave={() => onSaveField(f.key)}
                  saving={savingField === f.key}
                  editNode={f.editNode}
                  variant="tile"
                />
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <MapPin className="h-3.5 w-3.5" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Map location</h3>
                <p className="text-[11px] text-slate-500">Confirm pin on Mapbox · coordinates update address when moved</p>
              </div>
            </div>
            {(form.latitude != null || form.longitude != null) && (
              <span className="verification-num rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
                {form.latitude ?? "—"}, {form.longitude ?? "—"}
              </span>
            )}
          </div>
          <div className="mb-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {coordFields.map((f) => (
              <FieldWithEditSave
                key={f.key}
                fieldKey={f.key}
                label={f.label}
                displayValue={f.display}
                resubmittedValue={pendingDisplay(f.key)}
                isEditing={editingField === f.key}
                onStartEdit={() => onStartEdit(f.key)}
                onSave={() => onSaveField(f.key)}
                saving={savingField === f.key}
                editNode={f.editNode}
                variant="tile"
              />
            ))}
          </div>
          {newMapCoords ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Old map location</p>
                <div className="overflow-hidden rounded-xl border border-slate-200 shadow-sm">
                  <VerificationLocationMap
                    latitude={form.latitude ?? null}
                    longitude={form.longitude ?? null}
                    onCoordinatesChange={() => {}}
                    readOnly
                    className="mt-0"
                  />
                </div>
              </div>
              <div className="min-w-0 space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-sky-700">New (resubmitted)</p>
                <div className="overflow-hidden rounded-xl border border-sky-200 bg-sky-50/30 shadow-sm">
                  <VerificationLocationMap
                    latitude={newMapCoords.lat}
                    longitude={newMapCoords.lng}
                    onCoordinatesChange={() => {}}
                    readOnly
                    className="mt-0"
                  />
                  <p className="verification-num border-t border-sky-100 px-3 py-1.5 text-[11px] font-medium text-sky-900">
                    {newMapCoords.lat}, {newMapCoords.lng}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200 shadow-sm">
              <VerificationLocationMap
                latitude={form.latitude ?? null}
                longitude={form.longitude ?? null}
                onCoordinatesChange={(lat, lng) => {
                  set("latitude", lat);
                  set("longitude", lng);
                }}
                onReverseGeocode={(addr) => {
                  if (addr.place_name != null) set("full_address", addr.place_name);
                  if (addr.city != null) set("city", addr.city);
                  if (addr.state != null) set("state", addr.state);
                  if (addr.postal_code != null) set("postal_code", addr.postal_code);
                  if (addr.country != null) set("country", addr.country);
                }}
                className="mt-0"
              />
            </div>
          )}
        </section>
      </div>
    );
  }
  if (stepNum === 3) {
    const chipList = (items: string[] | null | undefined, empty = "Not set") => {
      if (!Array.isArray(items) || items.length === 0) {
        return <span className="text-[13px] font-medium text-slate-400">{empty}</span>;
      }
      return (
        <div className="flex flex-wrap gap-1.5">
          {items.map((t) => (
            <span
              key={t}
              className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/70"
            >
              {t}
            </span>
          ))}
        </div>
      );
    };
    const fields: Array<{ key: string; label: string; display: React.ReactNode; editNode: React.ReactNode }> = [
      {
        key: "cuisine_types",
        label: "Cuisine types",
        display: chipList(Array.isArray(form.cuisine_types) ? form.cuisine_types : null),
        editNode: (
          <input
            type="text"
            value={Array.isArray(form.cuisine_types) ? form.cuisine_types.join(", ") : ""}
            onChange={(e) =>
              set(
                "cuisine_types",
                e.target.value
                  .split(/[\s,]+/)
                  .map((x) => x.trim())
                  .filter(Boolean)
              )
            }
            placeholder="e.g. North Indian, Fast Food"
            className={inputCls}
          />
        ),
      },
      {
        key: "food_categories",
        label: "Food categories",
        display: chipList(Array.isArray(form.food_categories) ? form.food_categories : null),
        editNode: (
          <input
            type="text"
            value={Array.isArray(form.food_categories) ? form.food_categories.join(", ") : ""}
            onChange={(e) =>
              set(
                "food_categories",
                e.target.value
                  .split(/[\s,]+/)
                  .map((x) => x.trim())
                  .filter(Boolean)
              )
            }
            placeholder="e.g. Biryani, Thali, Snacks"
            className={inputCls}
          />
        ),
      },
    ];
    const imageCount =
      menuFiles?.reduce((n, f) => n + (f.reference_images?.length ?? (f.menu_url || f.public_url ? 1 : 0)), 0) ??
      0;
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
          <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                <Utensils className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Tags</h3>
                <p className="text-[11px] text-slate-500">Cuisine & categories</p>
              </div>
            </div>
            <div className="space-y-2.5">
              {fields.map((f) => (
                <FieldWithEditSave
                  key={f.key}
                  fieldKey={f.key}
                  label={f.label}
                  displayValue={f.display}
                  resubmittedValue={pendingDisplay(f.key)}
                  isEditing={editingField === f.key}
                  onStartEdit={() => onStartEdit(f.key)}
                  onSave={() => onSaveField(f.key)}
                  saving={savingField === f.key}
                  editNode={f.editNode}
                  variant="tile"
                />
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
                  <FileText className="h-4 w-4" aria-hidden />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Menu reference</h3>
                  <p className="text-[11px] text-slate-500">
                    Click an image to open preview · accept or reject from here or in preview
                  </p>
                </div>
              </div>
              {imageCount > 0 ? (
                <span className="rounded-full bg-violet-50 px-2.5 py-1 text-[11px] font-semibold text-violet-800 ring-1 ring-violet-200/70">
                  {imageCount} image{imageCount === 1 ? "" : "s"}
                </span>
              ) : null}
            </div>

            {menuFiles && menuFiles.length > 0 && storeIdForUpload != null ? (
              <MenuReferenceReviewBlock
                storeId={storeIdForUpload}
                files={menuFiles}
                onUpdated={onMenuMediaUpdated}
                interactive={!!menuReviewInteractive}
                embedded
              />
            ) : (
              <div className="mb-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/80 px-4 py-8 text-center">
                <p className="text-sm font-semibold text-slate-800">No menu files yet</p>
                <p className="mt-1 text-[11px] text-slate-500">Upload a reference image or sheet below</p>
              </div>
            )}

            {storeIdForUpload != null && onMenuUploadComplete && (
              <div className="mt-4 border-t border-slate-100 pt-3.5">
                <div className="mb-2.5 flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                    <Upload className="h-3.5 w-3.5" aria-hidden />
                  </span>
                  <div>
                    <p className="text-[13px] font-semibold text-slate-900">Upload menu file</p>
                    <p className="text-[11px] text-slate-500">PNG, JPG, CSV, or XLS · max 15 MB</p>
                  </div>
                </div>
                <MenuFileUpload
                  storeId={storeIdForUpload}
                  existingFileCount={menuFiles?.length ?? 0}
                  onSuccess={onMenuUploadComplete}
                />
              </div>
            )}
          </section>
        </div>

        <p className="text-[11px] text-slate-500">Menu items are managed in the store dashboard.</p>
      </div>
    );
  }
  if (stepNum === 4) {
    const doc = form.documents ?? {};
    const docRec = doc as Record<string, unknown>;
    const updateDoc = (key: string, value: string) => {
      onChange({ documents: { ...doc, [key]: value || null } } as Partial<VerificationDataStore>);
    };
    type Step4ExpandedEntry = { row: Step4DocRow; aadhaarSide?: "front" | "back" };
    const dynamicEntries: Step4ExpandedEntry[] = [];
    for (const row of STEP4_DOCUMENT_ROWS) {
      const hasNumber = doc[row.numberKey] != null && String(doc[row.numberKey]).trim() !== "";
      const frontUrl = String(doc[row.urlKey] ?? "").trim();
      const hasFrontUrl = !!frontUrl;
      const backUrl = row.docType === "aadhaar" ? getAadhaarBackUrl(docRec) : "";
      const hasBackUrl = !!backUrl;

      if (row.docType === "aadhaar") {
        if (hasNumber || hasFrontUrl) dynamicEntries.push({ row, aadhaarSide: "front" });
        if (hasBackUrl) dynamicEntries.push({ row, aadhaarSide: "back" });
        continue;
      }
      if (hasNumber || hasFrontUrl) dynamicEntries.push({ row });
    }
    const verifiedDocCount = dynamicEntries.filter(({ row }) => !!doc[row.verifiedKey]).length;
    const pendingDocCount = dynamicEntries.length - verifiedDocCount;
    return (
      <div className="space-y-5">
        {dynamicEntries.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-white px-4 py-10 text-center shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
            <FileText className="mx-auto h-8 w-8 text-slate-300" aria-hidden />
            <p className="mt-2 text-sm font-semibold text-slate-800">No documents yet</p>
            <p className="mt-1 text-[12px] text-slate-500">
              Add document numbers or upload files to start verification. Optional documents skipped during onboarding can be added below.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                  Compliance pack
                </p>
                <p className="mt-0.5 text-base font-semibold text-slate-900">
                  {dynamicEntries.length} document{dynamicEntries.length === 1 ? "" : "s"} to review
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1.5 font-semibold text-emerald-800 ring-1 ring-emerald-100">
                  <CheckCircle className="h-3.5 w-3.5" />
                  {verifiedDocCount} verified
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 font-semibold text-amber-900 ring-1 ring-amber-100">
                  <Clock className="h-3.5 w-3.5" />
                  {pendingDocCount} open
                </span>
              </div>
            </div>
            <div className="flex flex-col gap-5">
            {dynamicEntries.map((entry) => {
              const { row, aadhaarSide } = entry;
              const isAadhaarBack = row.docType === "aadhaar" && aadhaarSide === "back";
              const key = `${row.numberKey}${aadhaarSide ? `-${aadhaarSide}` : ""}`;
              const anchorId = `step4-doc-${key}`;
              const isVerified = !!doc[row.verifiedKey];
              const isRejected = !!doc[row.rejectionKey];
              const rejectionStructured = rejectionDetailForDocType(doc.step4_rejection_details, row.docType);
              const needsImageResubmission = rejectionRequiresNewFileUpload(rejectionStructured);
              const pendingDoc = pendingFor(row.docType);
              const pendingDocNumber = pendingTextValue(pendingDoc);
              const pendingDocUrlRaw = pendingMediaUrl(pendingDoc);
              const pendingDocUrl = pendingDocUrlRaw ? resolveAttachmentProxyUrl(pendingDocUrlRaw) : "";
              const hasPendingDocFile = !!String(pendingDocUrl).trim();
              const hasResubmittedAfterReject =
                (isRejected && step4DocResubmitted(doc.step4_resubmission_flags, row.docType)) ||
                !!pendingDoc;
              const fileUrlRaw = isAadhaarBack
                ? getAadhaarBackUrl(docRec)
                : (doc[row.urlKey] as string) || "";
              const fileUrl = resolveAttachmentProxyUrl(fileUrlRaw);
              const hasFile = !!String(fileUrl).trim();
              const noImageNeeded = isProviderAutoVerifiedWithoutImage(
                row.docType,
                docRec,
                hasFile,
              );
              const thumbEmptyMessage = noImageNeeded ? "No images needed" : "No file";
              const docFileName = docRec[`${row.docType}_document_name`];
              const fileName =
                typeof docFileName === "string" && docFileName.trim() ? docFileName.trim() : null;
              const listLabel = isAadhaarBack ? "Aadhaar (back)" : row.listLabel;
              const openPreview = () =>
                onDocumentPreview?.({
                  url: fileUrl,
                  title: listLabel,
                  metaLines: buildStep4DocumentPreviewMeta(docRec, row, {
                    aadhaarSide: row.docType === "aadhaar" ? (isAadhaarBack ? "back" : "front") : undefined,
                  }),
                });
              const openPendingPreview = () =>
                onDocumentPreview?.({
                  url: pendingDocUrl,
                  title: `${listLabel} (new)`,
                  metaLines: [
                    { label: "Status", value: "Resubmitted file awaiting review" },
                    {
                      label: "File",
                      value: pendingFileLabel(pendingDoc) || "New upload",
                    },
                  ],
                });
              const statusLabel = isVerified ? "Verified" : isRejected ? "Rejected" : "Pending";
              const accent =
                isVerified
                  ? "from-emerald-600 to-teal-600"
                  : isRejected
                    ? "from-rose-600 to-red-500"
                    : "from-slate-700 to-slate-900";
              const mediaTone =
                isVerified
                  ? "bg-emerald-50/80"
                  : isRejected
                    ? "bg-rose-50/70"
                    : "bg-[#f3f5f8]";
              return (
                <article
                  key={key}
                  id={anchorId}
                  className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_8px_30px_rgba(15,23,42,0.04)]"
                >
                  <div className="grid grid-cols-1 lg:grid-cols-[minmax(15rem,18.5rem)_minmax(0,1fr)]">
                    <div className={`relative border-b border-slate-200/70 lg:border-b-0 lg:border-r ${mediaTone}`}>
                      <div className={`absolute inset-y-0 left-0 w-1.5 bg-gradient-to-b ${accent}`} />
                      <div className="space-y-3 p-4 pl-5 sm:p-5 sm:pl-6">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
                              Document
                            </p>
                            <h3 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900">
                              {isAadhaarBack ? "Aadhaar back" : row.summary}
                            </h3>
                          </div>
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${
                              isVerified
                                ? "bg-emerald-600 text-white"
                                : isRejected
                                  ? "bg-rose-600 text-white"
                                  : "bg-slate-900 text-white"
                            }`}
                          >
                            {statusLabel}
                          </span>
                        </div>

                        {hasPendingDocFile && !isAadhaarBack ? (
                          <div className="space-y-3">
                            <div className="space-y-1">
                              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                                Old scan
                              </p>
                              <DocumentAttachmentThumb
                                url={fileUrlRaw}
                                fileName={fileName}
                                label={listLabel}
                                onImagePreview={hasFile ? openPreview : undefined}
                                emptyMessage={thumbEmptyMessage}
                                size="panel"
                              />
                            </div>
                            <div className="space-y-1">
                              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-sky-700">
                                New scan
                              </p>
                              <DocumentAttachmentThumb
                                url={pendingDocUrlRaw || pendingDocUrl}
                                fileName={pendingFileLabel(pendingDoc)}
                                label={`${listLabel} (new)`}
                                onImagePreview={openPendingPreview}
                                size="panel"
                                className="ring-2 ring-sky-300/70"
                              />
                            </div>
                          </div>
                        ) : (
                          <DocumentAttachmentThumb
                            url={fileUrlRaw}
                            fileName={fileName}
                            label={listLabel}
                            onImagePreview={hasFile ? openPreview : undefined}
                            emptyMessage={thumbEmptyMessage}
                            size="panel"
                          />
                        )}

                        <div className="flex flex-wrap gap-2">
                          {hasFile && (
                            <button
                              type="button"
                              onClick={openPreview}
                              className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-[11px] font-semibold text-slate-800 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden />
                              Preview
                            </button>
                          )}
                          {storeIdForDocUpload != null && (
                            <div className="min-w-[8rem] flex-1">
                              <DocFileUpload
                                storeId={storeIdForDocUpload}
                                docType={row.docType}
                                side={
                                  row.docType === "aadhaar"
                                    ? isAadhaarBack
                                      ? "back"
                                      : "front"
                                    : undefined
                                }
                                currentUrl={hasFile ? fileUrl : null}
                                onUploaded={(payload) => {
                                  const p = payload as { url?: unknown };
                                  const newUrl = typeof p?.url === "string" ? p.url : null;
                                  if (!newUrl) return;

                                  const nextDocs: Record<string, unknown> = {
                                    ...(form.documents ?? {}),
                                  } as Record<string, unknown>;
                                  const uploadedByMap =
                                    nextDocs.step4_uploaded_by &&
                                    typeof nextDocs.step4_uploaded_by === "object"
                                      ? { ...(nextDocs.step4_uploaded_by as Record<string, unknown>) }
                                      : {};
                                  const uploadedByEmail =
                                    typeof (payload as { uploaded_by_email?: unknown })?.uploaded_by_email ===
                                    "string"
                                      ? (payload as { uploaded_by_email: string }).uploaded_by_email
                                      : typeof (payload as { uploaded_by?: unknown })?.uploaded_by === "string"
                                        ? (payload as { uploaded_by: string }).uploaded_by
                                        : null;

                                  if (row.docType === "aadhaar" && isAadhaarBack) {
                                    const meta =
                                      nextDocs.aadhaar_document_metadata &&
                                      typeof nextDocs.aadhaar_document_metadata === "object"
                                        ? (nextDocs.aadhaar_document_metadata as Record<string, unknown>)
                                        : {};
                                    nextDocs.aadhaar_document_metadata = { ...meta, back_url: newUrl };
                                    if (uploadedByEmail) uploadedByMap.aadhaar_back = uploadedByEmail;
                                  } else {
                                    nextDocs[row.urlKey] = newUrl;
                                    if (uploadedByEmail) uploadedByMap[row.docType] = uploadedByEmail;
                                  }

                                  nextDocs[row.verifiedKey] = false;
                                  nextDocs[row.rejectionKey] = null;
                                  nextDocs.step4_uploaded_by = uploadedByMap;

                                  onChange({ documents: nextDocs } as Partial<VerificationDataStore>);
                                }}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex min-w-0 flex-col">
                      <div className="flex-1 space-y-4 p-4 sm:p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-[12px] text-slate-500">
                            {hasFile
                              ? "Review details, then verify or reject"
                              : noImageNeeded
                                ? "Provider auto-verified — number details below"
                                : "Upload a scan on the left to continue"}
                          </p>
                          {hasResubmittedAfterReject && needsImageResubmission && (
                            <span className="inline-flex items-center rounded-full bg-sky-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-sky-900">
                              Resubmitted
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {isAadhaarBack ? (
                            <div className="rounded-2xl bg-slate-50 px-3.5 py-3 ring-1 ring-slate-200/80 sm:col-span-2">
                              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">
                                Aadhaar number
                              </p>
                              <p className="mt-1 break-all font-mono text-base font-semibold text-slate-900">
                                {(doc[row.numberKey] as string) ?? "—"}
                              </p>
                              <p className="mt-2 text-[11px] leading-snug text-slate-500">
                                Same record as the front image. Use the front card for verify / reject.
                              </p>
                            </div>
                          ) : (
                            <div className={row.docType === "fssai" ? undefined : "sm:col-span-2"}>
                              <FieldWithEditSave
                                fieldKey={row.numberKey}
                                label={row.listLabel}
                                displayValue={
                                  <span className="font-mono tracking-wide">
                                    {(doc[row.numberKey] as string) ?? "—"}
                                  </span>
                                }
                                resubmittedValue={pendingDocNumber}
                                variant="tile"
                                isEditing={editingField === row.numberKey}
                                onStartEdit={() => onStartEdit(row.numberKey)}
                                onSave={() => onSaveField(row.numberKey)}
                                saving={savingField === row.numberKey}
                                hideEdit={row.docType === "gst" && (gstReadyToSubmit || isVerified)}
                                editNode={
                                  <input
                                    type="text"
                                    value={(doc[row.numberKey] as string) ?? ""}
                                    onChange={(e) => updateDoc(row.numberKey, e.target.value)}
                                    className={inputCls}
                                  />
                                }
                              />
                            </div>
                          )}
                          {row.docType === "fssai" &&
                            (!!doc.fssai_expiry_date ||
                              !!String(
                                (pendingDoc?.payload as Record<string, unknown> | undefined)
                                  ?.fssai_expiry_date ??
                                  (pendingDoc?.payload as Record<string, unknown> | undefined)
                                    ?.expiry_date ??
                                  ""
                              ).trim()) && (
                              <div className="rounded-xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/80 px-3 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                                  FSSAI expiry
                                </p>
                                {(() => {
                                  const oldExp = doc.fssai_expiry_date
                                    ? new Date(doc.fssai_expiry_date as string).toLocaleDateString()
                                    : "—";
                                  const pendingExpRaw = String(
                                    (pendingDoc?.payload as Record<string, unknown> | undefined)
                                      ?.fssai_expiry_date ??
                                      (pendingDoc?.payload as Record<string, unknown> | undefined)
                                        ?.expiry_date ??
                                      ""
                                  ).trim();
                                  const pendingExp = pendingExpRaw
                                    ? (() => {
                                        try {
                                          return new Date(pendingExpRaw).toLocaleDateString();
                                        } catch {
                                          return pendingExpRaw;
                                        }
                                      })()
                                    : null;
                                  if (pendingExp) {
                                    return (
                                      <div className="mt-1.5 space-y-1.5">
                                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                                          <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">
                                            Old
                                          </p>
                                          <p className="text-sm font-semibold text-slate-700">{oldExp}</p>
                                        </div>
                                        <div className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2">
                                          <p className="text-[9px] font-semibold uppercase tracking-wide text-sky-700">
                                            New
                                          </p>
                                          <p className="text-sm font-semibold text-sky-950">{pendingExp}</p>
                                        </div>
                                      </div>
                                    );
                                  }
                                  return (
                                    <p className="mt-1.5 text-[15px] font-semibold text-slate-900">{oldExp}</p>
                                  );
                                })()}
                              </div>
                            )}
                        </div>

                        <DocAutoVerificationDetails
                          docType={row.docType}
                          documents={docRec}
                          hidden={isAadhaarBack}
                          className="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 px-3.5 py-3"
                        />

                        {!isAadhaarBack &&
                          !isVerified &&
                          canPerformVerify &&
                          storeIdForDocUpload != null &&
                          (row.docType === "pan" || (row.docType === "gst" && !gstReadyToSubmit)) ? (
                          <ElectronicVerifyPanel
                            subjectType="merchant_store"
                            subjectId={Number(storeIdForDocUpload)}
                            docKind={row.docType === "pan" ? "pan" : "gstin"}
                            verified={isVerified}
                            prefill={{
                              number: (doc[row.numberKey] as string) ?? null,
                              name:
                                row.docType === "pan"
                                  ? ((docRec.pan_holder_name as string) ?? null)
                                  : null,
                            }}
                            onVerified={(verifiedData) => {
                              const nextDocs: Record<string, unknown> = {
                                ...(form.documents ?? {}),
                              } as Record<string, unknown>;
                              const metaKey =
                                row.docType === "pan"
                                  ? "pan_document_metadata"
                                  : "gst_document_metadata";
                              const method = "AGENT" as const;
                              nextDocs[metaKey] = mergeAutoVerificationMetadata(
                                nextDocs[metaKey],
                                {
                                  method,
                                  status: "verified",
                                  verified_at: new Date().toISOString(),
                                  verified_data: verifiedData ?? {},
                                  document_number: (doc[row.numberKey] as string) ?? null,
                                },
                              );
                              nextDocs[`${row.docType}_verification_method`] = method;
                              if (row.docType === "pan") {
                                const registered = String(verifiedData.registered_name ?? "").trim();
                                if (registered) nextDocs.pan_holder_name = registered;
                              }
                              if (row.docType === "gst") {
                                const legal = String(verifiedData.legal_name_of_business ?? "").trim();
                                const place = String(verifiedData.principal_place_address ?? "").trim();
                                const regDate = String(verifiedData.date_of_registration ?? "").trim();
                                if (legal) nextDocs.gst_legal_business_name = legal;
                                if (place) nextDocs.gst_principal_place_of_business = place;
                                if (regDate) nextDocs.gst_effective_registration_date = regDate;
                              }
                              onChange({
                                documents: nextDocs,
                              } as Partial<VerificationDataStore>);
                              if (row.docType === "gst") {
                                void saveFetchedGstDetails(verifiedData);
                              }
                            }}
                          />
                        ) : null}
                        {row.docType === "gst" &&
                        canPerformVerify &&
                        storeIdForDocUpload != null &&
                        (gstReadyToSubmit || isVerified) ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {!isVerified ? (
                              <button
                                type="button"
                                disabled={gstSubmitting}
                                onClick={() => {
                                  void (async () => {
                                    setGstSubmitting(true);
                                    try {
                                      const docs = (form.documents ?? {}) as Record<string, unknown>;
                                      const fetchedLegal = String(
                                        docs.gst_legal_business_name ??
                                          (docs.gst_document_metadata as { auto_verification?: { verified_data?: { legal_name_of_business?: unknown; trade_name_of_business?: unknown } } } | null)
                                            ?.auto_verification?.verified_data?.legal_name_of_business ??
                                          (docs.gst_document_metadata as { auto_verification?: { verified_data?: { trade_name_of_business?: unknown } } } | null)
                                            ?.auto_verification?.verified_data?.trade_name_of_business ??
                                          "",
                                      ).trim();
                                      if (!fetchedLegal) {
                                        toast.error("GST details are not fetched yet");
                                        return;
                                      }
                                      const gstPayload = {
                                        gst_document_number: docs.gst_document_number ?? null,
                                        gst_legal_business_name: docs.gst_legal_business_name ?? null,
                                        gst_principal_place_of_business:
                                          docs.gst_principal_place_of_business ?? null,
                                        gst_effective_registration_date:
                                          docs.gst_effective_registration_date ?? null,
                                        gst_document_metadata: docs.gst_document_metadata ?? null,
                                        gst_verified_details:
                                          (docs.gst_document_metadata as { auto_verification?: { verified_data?: unknown } } | null)
                                            ?.auto_verification?.verified_data ?? null,
                                        gst_verification_method: docs.gst_verification_method ?? "AGENT",
                                      };
                                      const saveGst = (body: Record<string, unknown>) =>
                                        fetch(`/api/merchant/stores/${storeIdForDocUpload}/documents`, {
                                          method: "PATCH",
                                          credentials: "include",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify(body),
                                        });
                                      const numberRes = await saveGst({
                                        gst_document_number: gstPayload.gst_document_number,
                                      });
                                      const numberData = await numberRes.json().catch(() => ({}));
                                      if (!numberRes.ok || !numberData?.success) {
                                        toast.error(
                                          typeof numberData?.error === "string"
                                            ? numberData.error
                                            : "Could not save GST",
                                        );
                                        return;
                                      }
                                      const patchRes = await saveGst({
                                        ...gstPayload,
                                        gst_is_verified: true,
                                      });
                                      const patchData = await patchRes.json().catch(() => ({}));
                                      if (!patchRes.ok || !patchData?.success) {
                                        toast.error(
                                          typeof patchData?.error === "string"
                                            ? patchData.error
                                            : "Could not save GST",
                                        );
                                        return;
                                      }
                                      const verifyRes = await fetch(
                                        `/api/merchant/stores/${storeIdForDocUpload}/documents/verify`,
                                        {
                                          method: "POST",
                                          credentials: "include",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({
                                            docType: "gst",
                                            action: "verify",
                                            override: adminOverrideMode,
                                          }),
                                        },
                                      );
                                      const verifyData = await verifyRes.json().catch(() => ({}));
                                      if (!verifyRes.ok || !verifyData?.success) {
                                        toast.error(
                                          typeof verifyData?.error === "string"
                                            ? verifyData.error
                                            : "GST saved, but verify failed",
                                        );
                                        return;
                                      }
                                      const nextDocs = { ...docs, gst_is_verified: true, gst_rejection_reason: null };
                                      onChange({ documents: nextDocs } as Partial<VerificationDataStore>);
                                      onStep4DocVerified?.("gst", nextDocs);
                                      toast.success("GST saved.");
                                    } finally {
                                      setGstSubmitting(false);
                                    }
                                  })();
                                }}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                              >
                                {gstSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                                Submit
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => setGstChangeOpen(true)}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[12px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Change GST
                            </button>
                          </div>
                        ) : null}
                      </div>

                      {!isAadhaarBack && storeIdForDocUpload != null && onDocumentsUpdated && (
                        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 bg-slate-50/80 px-4 py-3 sm:px-5">
                          {row.docType === "gst" && gstReadyToSubmit && !isVerified ? null : (
                          <DocVerifyButton
                            storeId={storeIdForDocUpload}
                            docType={row.docType}
                            isVerified={isVerified}
                            isRejected={isRejected}
                            hasResubmittedAfterReject={hasResubmittedAfterReject}
                            step4RejectionDetailsRoot={doc.step4_rejection_details}
                            adminOverrideMode={adminOverrideMode}
                            canPerformVerify={canPerformVerify}
                            onSuccess={() => {
                              const nextDocs: Record<string, unknown> = {
                                ...(form.documents ?? {}),
                              } as Record<string, unknown>;
                              nextDocs[row.verifiedKey] = true;
                              nextDocs[row.rejectionKey] = null;
                              if (
                                nextDocs.step4_rejection_details &&
                                typeof nextDocs.step4_rejection_details === "object"
                              ) {
                                const detail = {
                                  ...(nextDocs.step4_rejection_details as Record<string, unknown>),
                                };
                                delete detail[row.docType];
                                nextDocs.step4_rejection_details = detail;
                              }
                              if (
                                nextDocs.step4_resubmission_flags &&
                                typeof nextDocs.step4_resubmission_flags === "object"
                              ) {
                                const flags = {
                                  ...(nextDocs.step4_resubmission_flags as Record<string, unknown>),
                                };
                                flags[row.docType] = false;
                                nextDocs.step4_resubmission_flags = flags;
                              }
                              onChange({ documents: nextDocs } as Partial<VerificationDataStore>);
                              onStep4DocVerified?.(row.docType, nextDocs);
                            }}
                          />
                          )}
                          {!isVerified && canPerformVerify && (
                            <DocRejectButton
                              storeId={storeIdForDocUpload}
                              docType={row.docType}
                              isRejected={isRejected}
                              rejectionReason={(doc[row.rejectionKey] as string) ?? null}
                              rejectionDetailsRoot={doc.step4_rejection_details}
                              docLabel={row.listLabel}
                              onSuccess={(payload) => {
                                const nextDocs: Record<string, unknown> = {
                                  ...(form.documents ?? {}),
                                } as Record<string, unknown>;
                                nextDocs[row.verifiedKey] = false;
                                nextDocs[row.rejectionKey] =
                                  payload.rejectionReason || "Rejected by verifier";

                                const currentDetails =
                                  nextDocs.step4_rejection_details &&
                                  typeof nextDocs.step4_rejection_details === "object"
                                    ? {
                                        ...(nextDocs.step4_rejection_details as Record<
                                          string,
                                          unknown
                                        >),
                                      }
                                    : {};
                                currentDetails[row.docType] = {
                                  issues: payload.rejectionIssues,
                                  ...(payload.rejectionNote ? { note: payload.rejectionNote } : {}),
                                };
                                nextDocs.step4_rejection_details = currentDetails;

                                const currentFlags =
                                  nextDocs.step4_resubmission_flags &&
                                  typeof nextDocs.step4_resubmission_flags === "object"
                                    ? {
                                        ...(nextDocs.step4_resubmission_flags as Record<
                                          string,
                                          unknown
                                        >),
                                      }
                                    : {};
                                currentFlags[row.docType] = false;
                                nextDocs.step4_resubmission_flags = currentFlags;

                                onChange({ documents: nextDocs } as Partial<VerificationDataStore>);
                                onStep4DocRejected?.({
                                  docType: row.docType,
                                  documents: nextDocs,
                                  steps: payload.steps,
                                });
                              }}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
            </div>
            {gstChangeOpen ? (
              <div
                className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4"
                role="dialog"
                aria-modal="true"
                aria-labelledby="change-gst-title"
              >
                <div className="w-full max-w-sm rounded-xl border border-gray-200 bg-white shadow-xl">
                  <div className="border-b border-gray-100 px-4 py-3">
                    <h2 id="change-gst-title" className="text-base font-semibold text-gray-900">
                      Change GSTIN?
                    </h2>
                    <p className="mt-2 text-sm text-gray-600">
                      The verified GST details will be cleared. You can then enter the correct GSTIN and verify it again.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
                    <button
                      type="button"
                      disabled={gstChanging}
                      onClick={() => setGstChangeOpen(false)}
                      className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={gstChanging}
                      onClick={() => {
                        void (async () => {
                          if (storeIdForDocUpload == null) return;
                          setGstChanging(true);
                          try {
                            const res = await fetch(
                              `/api/merchant/stores/${storeIdForDocUpload}/documents`,
                              {
                                method: "PATCH",
                                credentials: "include",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ gst_is_verified: false }),
                              },
                            );
                            const data = await res.json().catch(() => ({}));
                            if (!res.ok || !data?.success) {
                              toast.error(
                                typeof data?.error === "string" ? data.error : "Could not clear GST",
                              );
                              return;
                            }
                            const docs = { ...((form.documents ?? {}) as Record<string, unknown>) };
                            docs.gst_is_verified = false;
                            docs.gst_legal_business_name = null;
                            docs.gst_principal_place_of_business = null;
                            docs.gst_effective_registration_date = null;
                            docs.gst_document_metadata = null;
                            docs.gst_verification_method = null;
                            const summary = { ...(docs.extracted_data_summary as Record<string, unknown> | undefined ?? {}) };
                            delete summary.gstin;
                            docs.extracted_data_summary = summary;
                            onChange({ documents: docs } as Partial<VerificationDataStore>);
                            setGstSubmitReady(false);
                            setGstEditing(true);
                            setGstChangeOpen(false);
                            onStartEdit("gst_document_number");
                          } finally {
                            setGstChanging(false);
                          }
                        })();
                      }}
                      className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {gstChanging ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                      Change GST
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </>
        )}
        {storeIdForDocUpload != null ? (
          <MissingOptionalStoreDocs
            storeId={storeIdForDocUpload}
            storeType={
              (typeof form.store_type === "string" && form.store_type) ||
              (typeof form.custom_store_type === "string" && form.custom_store_type) ||
              null
            }
            documents={docRec}
            onDocumentsChange={(next) =>
              onChange({ documents: next } as Partial<VerificationDataStore>)
            }
          />
        ) : null}
      </div>
    );
  }
  if (stepNum === 5) {
    const chipDisplay = (items: unknown) => {
      if (!Array.isArray(items) || items.length === 0) {
        return <span className="text-[13px] font-medium text-slate-400">Not set</span>;
      }
      return (
        <div className="flex flex-wrap gap-1.5">
          {items.map((t) => (
            <span
              key={String(t)}
              className="inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/70"
            >
              {String(t)}
            </span>
          ))}
        </div>
      );
    };
    const yesNoDisplay = (v: boolean | null | undefined) =>
      v == null ? (
        "—"
      ) : v ? (
        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-1 text-[12px] font-semibold text-emerald-800 ring-1 ring-emerald-200/70">
          Yes
        </span>
      ) : (
        <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-[12px] font-semibold text-slate-600 ring-1 ring-slate-200/80">
          No
        </span>
      );
    const serviceFields: Array<{
      key: string;
      label: string;
      display: React.ReactNode;
      editNode: React.ReactNode;
    }> = [
      {
        key: "min_order_amount",
        label: "Min order (₹)",
        display: form.min_order_amount != null ? String(form.min_order_amount) : "—",
        editNode: (
          <input
            type="number"
            value={form.min_order_amount ?? ""}
            onChange={(e) => set("min_order_amount", e.target.value === "" ? null : Number(e.target.value))}
            className={inputCls}
          />
        ),
      },
      {
        key: "delivery_radius_km",
        label: "Delivery radius (km)",
        display: form.delivery_radius_km != null ? String(form.delivery_radius_km) : "—",
        editNode: (
          <input
            type="number"
            value={form.delivery_radius_km ?? ""}
            onChange={(e) => set("delivery_radius_km", e.target.value === "" ? null : Number(e.target.value))}
            className={inputCls}
          />
        ),
      },
      {
        key: "avg_preparation_time_minutes",
        label: "Avg prep (minutes)",
        display: form.avg_preparation_time_minutes != null ? String(form.avg_preparation_time_minutes) : "—",
        editNode: (
          <input
            type="number"
            value={form.avg_preparation_time_minutes ?? ""}
            onChange={(e) =>
              set("avg_preparation_time_minutes", e.target.value === "" ? null : Number(e.target.value))
            }
            className={inputCls}
          />
        ),
      },
      {
        key: "packaging_charge_amount",
        label: "Packaging charge (₹)",
        display: form.packaging_charge_amount != null ? String(form.packaging_charge_amount) : "—",
        editNode: (
          <input
            type="number"
            value={(form.packaging_charge_amount as number | null) ?? ""}
            onChange={(e) =>
              set("packaging_charge_amount", e.target.value === "" ? null : Number(e.target.value))
            }
            className={inputCls}
          />
        ),
      },
    ];
    const cuisineFields = [
      {
        key: "cuisine_types",
        label: "Cuisine types",
        display: chipDisplay(form.cuisine_types),
        editNode: (
          <input
            type="text"
            value={Array.isArray(form.cuisine_types) ? form.cuisine_types.join(", ") : ""}
            onChange={(e) =>
              set(
                "cuisine_types",
                e.target.value
                  .split(/[\s,]+/)
                  .map((x) => x.trim())
                  .filter(Boolean)
              )
            }
            placeholder="e.g. North Indian, Fast Food"
            className={inputCls}
          />
        ),
      },
      {
        key: "is_pure_veg",
        label: "Pure veg",
        display: yesNoDisplay(form.is_pure_veg as boolean | null),
        editNode: (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={!!form.is_pure_veg}
              onChange={(e) => set("is_pure_veg", e.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            Pure vegetarian kitchen
          </label>
        ),
      },
    ];
    const paymentFields = [
      {
        key: "accepts_online_payment",
        label: "Online payment",
        display: yesNoDisplay(form.accepts_online_payment as boolean | null),
        editNode: (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={!!form.accepts_online_payment}
              onChange={(e) => set("accepts_online_payment", e.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            Accepts online payment
          </label>
        ),
      },
      {
        key: "accepts_cash",
        label: "Cash",
        display: yesNoDisplay(form.accepts_cash as boolean | null),
        editNode: (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={!!form.accepts_cash}
              onChange={(e) => set("accepts_cash", e.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            Accepts cash on delivery
          </label>
        ),
      },
    ];
    const renderTiles = (
      fields: Array<{ key: string; label: string; display: React.ReactNode; editNode: React.ReactNode }>
    ) =>
      fields.map((f) => (
        <FieldWithEditSave
          key={f.key}
          fieldKey={f.key}
          label={f.label}
          displayValue={f.display}
          resubmittedValue={pendingDisplay(f.key)}
          isEditing={editingField === f.key}
          onStartEdit={() => onStartEdit(f.key)}
          onSave={() => onSaveField(f.key)}
          saving={savingField === f.key}
          editNode={f.editNode}
          variant="tile"
        />
      ));
    return (
      <div className="space-y-4">
        <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
              <Truck className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Service settings</h3>
              <p className="text-[11px] text-slate-500">Order minimums, radius, prep & packaging</p>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {renderTiles(serviceFields)}
          </div>
        </section>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                <Utensils className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Cuisine & diet</h3>
                <p className="text-[11px] text-slate-500">Tags and pure-veg flag</p>
              </div>
            </div>
            <div className="space-y-2.5">{renderTiles(cuisineFields)}</div>
          </section>

          <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
                <Wallet className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Payments</h3>
                <p className="text-[11px] text-slate-500">Accepted payment methods</p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">{renderTiles(paymentFields)}</div>
          </section>
        </div>

        <section className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Timer className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Store timings</h3>
              <p className="text-[11px] text-slate-500">Weekly operating schedule</p>
            </div>
          </div>
          {storeIdForUpload != null ? (
            <OperatingHoursEditor
              storeId={storeIdForUpload}
              oh={operatingHours ?? null}
              onSaved={() => onOperatingHoursUpdated?.()}
            />
          ) : (
            <OperatingHoursBlock oh={operatingHours ?? null} />
          )}
        </section>
      </div>
    );
  }
  if (stepNum === 6) {
    const pendingBank = pendingFor("bank_proof");
    const pendingBankUrlRaw = pendingMediaUrl(pendingBank);
    const pendingBankUrl = pendingBankUrlRaw ? resolveAttachmentProxyUrl(pendingBankUrlRaw) : "";
    const oldBankProof =
      Array.isArray(bankAccounts) && bankAccounts.length > 0
        ? String(
            (bankAccounts.find((a) => a.is_primary === true) ?? bankAccounts[0])?.bank_proof_file_url ?? ""
          ).trim()
        : "";
    const oldBankProofResolved = oldBankProof ? resolveAttachmentProxyUrl(oldBankProof) : "";
    return (
      <div className="space-y-4">
        {pendingBank ? (
          <section className="rounded-2xl border border-sky-200 bg-sky-50/50 p-3.5 sm:p-4">
            <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.1em] text-sky-800">
              Bank proof — Old vs New (resubmitted)
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Old</p>
                {oldBankProofResolved ? (
                  <a
                    href={oldBankProofResolved}
                    target="_blank"
                    rel="noreferrer"
                    className="block overflow-hidden rounded-xl border border-slate-200 bg-white"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={oldBankProofResolved}
                      alt="Old bank proof"
                      className="max-h-44 w-full object-contain p-2"
                    />
                  </a>
                ) : (
                  <p className="text-[12px] text-slate-500">No previous bank proof on file</p>
                )}
              </div>
              <div className="min-w-0 space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-sky-700">
                  New (resubmitted)
                </p>
                {pendingBankUrl ? (
                  <a
                    href={pendingBankUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="block overflow-hidden rounded-xl border border-sky-200 bg-white"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={pendingBankUrl}
                      alt="New bank proof"
                      className="max-h-44 w-full object-contain p-2"
                    />
                  </a>
                ) : (
                  <p className="text-[12px] text-sky-900">
                    {pendingTextValue(pendingBank) || "Bank proof resubmitted"}
                  </p>
                )}
              </div>
            </div>
          </section>
        ) : null}
        <BankAccountsVerificationPanel
          accounts={bankAccounts}
          storeId={storeIdForUpload}
        />
      </div>
    );
  }
  if (stepNum === 7) {
    const payments = onboardingPayments ?? [];
    return (
      <div className="space-y-4">
        <OnboardingPaymentDetailsList payments={payments} />
      </div>
    );
  }
  if (stepNum === 8) {
    return (
      <AgreementSignSubmitPanel agreementAcceptance={agreementAcceptance} showSignature />
    );
  }
  return null;
}

export function StoreVerificationInner({
  storeId,
  returnTo,
  embedded = false,
  initialStep = null,
  onClose,
  canPerformVerify = true,
}: {
  storeId: string;
  returnTo: string | null;
  embedded?: boolean;
  initialStep?: number | null;
  onClose?: () => void;
  canPerformVerify?: boolean;
}) {
  const router = useRouter();
  const searchParams = useAppSearchParams();
  const reviewRejected = searchParams.get("reviewRejected") === "1";
  const portalParam = searchParams.get("portal");
  const portalForLinks =
    portalParam === "admin" || portalParam === "merchant" ? portalParam : null;
  const [store, setStore] = useState<StoreDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<"approve" | "reject" | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [stepVerifications, setStepVerifications] = useState<Record<number, StepVerification>>({});
  const [stepEdits, setStepEdits] = useState<Record<number, StepEditRecord[]>>({});
  const [verifyingStep, setVerifyingStep] = useState<number | null>(null);
  const [verificationData, setVerificationData] = useState<{
    store: VerificationDataStore;
    documents: Record<string, unknown> | null;
    operatingHours: Record<string, unknown> | null;
    onboardingPayments: Record<string, unknown>[];
    agreementAcceptance: Record<string, unknown> | null;
    bankAccounts: Record<string, unknown>[];
    assignedAreaManagers: {
      id: number;
      full_name: string | null;
      email: string | null;
      mobile: string | null;
    }[];
    pendingResubmissions: PendingResubmissionRow[];
  } | null>(null);
  const [expandedStep, setExpandedStep] = useState<number | null>(null);
  const stepFromUrl = parseStoreVerificationStepParam(searchParams.get("step"));
  /** Store summary card starts expanded so contact/address chips are visible. */
  const [storeHeaderExpanded, setStoreHeaderExpanded] = useState(true);
  const [verifyModalStep, setVerifyModalStepState] = useState<number | null>(
    () => initialStep ?? (!embedded ? stepFromUrl : null)
  );
  const verifyModalStepRef = useRef(verifyModalStep);
  verifyModalStepRef.current = verifyModalStep;
  const setVerifyModalStep = useCallback(
    (update: number | null | ((prev: number | null) => number | null)) => {
      const prev = verifyModalStepRef.current;
      const next = typeof update === "function" ? update(prev) : update;
      verifyModalStepRef.current = next;
      setVerifyModalStepState(next);
      if (embedded) return;
      const params = new URLSearchParams(searchParams.toString());
      if (next == null) params.delete("step");
      else params.set("step", String(next));
      const qs = params.toString();
      router.push(`${STORE_VERIFICATIONS_PATH}${qs ? `?${qs}` : ""}`, { scroll: false });
    },
    [embedded, searchParams, router]
  );
  // Header back / browser navigation update `?step=` — keep local step in sync.
  useEffect(() => {
    if (embedded) return;
    setVerifyModalStepState(stepFromUrl);
    verifyModalStepRef.current = stepFromUrl;
  }, [embedded, stepFromUrl]);
  const [adminOverrideMode, setAdminOverrideMode] = useState(
    () => initialStep != null || (!embedded && stepFromUrl != null)
  );
  const reverifyDeepLink = embedded && initialStep != null;
  const [stepEditForm, setStepEditForm] = useState<(VerificationDataStore & { documents?: Record<string, unknown> | null }) | null>(null);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [savingField, setSavingField] = useState<string | null>(null);
  const [editStartValues, setEditStartValues] = useState<Record<string, string>>({});
  const [historyModalStep, setHistoryModalStep] = useState<number | null>(null);
  const [showFinalDecisionModal, setShowFinalDecisionModal] = useState(false);
  const [finalDecisionAction, setFinalDecisionAction] = useState<"approve" | "reject" | null>(null);
  const [finalDecisionFloatExpanded, setFinalDecisionFloatExpanded] = useState(true);
  const [copySuccess, setCopySuccess] = useState(false);
  const [copyPhoneSuccess, setCopyPhoneSuccess] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);
  const [actionConfirm, setActionConfirm] = useState<{
    stepNum: number;
    action: "verify" | "pending" | "reject";
  } | null>(null);
  const [unverifyingStep, setUnverifyingStep] = useState<number | null>(null);
  /** Required when rejecting a step — emailed to the store owner (summary). */
  const [stepRejectReasonDraft, setStepRejectReasonDraft] = useState("");
  const [stepRejectFieldsDraft, setStepRejectFieldsDraft] = useState<string[]>([]);
  /** Per-field rejection reasons (required for each checked field). */
  const [stepRejectFieldReasonsDraft, setStepRejectFieldReasonsDraft] = useState<
    Record<string, string>
  >({});
  const [saveConfirm, setSaveConfirm] = useState<
    { type: "location" } | { type: "field"; fieldKey: string } | null
  >(null);
  const [editConfirmField, setEditConfirmField] = useState<string | null>(null);
  const [menuMediaFiles, setMenuMediaFiles] = useState<MenuMediaFile[]>([]);
  const [docPreview, setDocPreview] = useState<Step4DocPreviewPayload | null>(null);

  // Overview → open details; enter a step → collapse to store name.
  useEffect(() => {
    setStoreHeaderExpanded(verifyModalStep == null && !embedded);
  }, [verifyModalStep, embedded]);

  const queryClient = useQueryClient();
  const invalidateMerchantStoresStats = () => {
    void queryClient.invalidateQueries({ queryKey: ["merchant-stores", "stats"], exact: false });
    dispatchMerchantResubmittedDocsRefresh();
  };

  // Keep override for rejected-store review or deep-linked re-verify (e.g. pending doc on approved store).
  useEffect(() => {
    if (verifyModalStep == null && !reviewRejected && !reverifyDeepLink) {
      setAdminOverrideMode(false);
    }
  }, [verifyModalStep, reviewRejected, reverifyDeepLink]);

  const handleProfileMediaSaved = (
    payload: { kind: "banner"; proxyUrl: string } | { kind: "gallery"; proxyUrl: string }
  ) => {
    setStepEditForm((prev) => {
      if (!prev) return prev;
      if (payload.kind === "banner") {
        return { ...prev, banner_url: payload.proxyUrl };
      }
      const list = normalizeGalleryImages(prev.gallery_images);
      return { ...prev, gallery_images: [...list, payload.proxyUrl] };
    });
  };

  /**
   * Step modal form: full replace when switching steps; when staying on the same step, merge banner/gallery/documents
   * from refetches so uploads persist in the form without wiping in-progress text edits or resetting local upload UI.
   */
  const verifyModalStepForFormRef = useRef<number | null>(null);
  useEffect(() => {
    if (verifyModalStep == null) {
      verifyModalStepForFormRef.current = null;
      setStepEditForm(null);
      return;
    }
    if (!verificationData?.store) return;

    const stepChanged = verifyModalStepForFormRef.current !== verifyModalStep;
    verifyModalStepForFormRef.current = verifyModalStep;

    if (stepChanged) {
      setStepEditForm({
        ...verificationData.store,
        documents: verificationData.documents ?? null,
      });
      return;
    }

    setStepEditForm((prev) => {
      if (!prev) {
        return {
          ...verificationData.store,
          documents: verificationData.documents ?? null,
        };
      }
      const s = verificationData.store;
      return {
        ...prev,
        banner_url: s.banner_url ?? prev.banner_url,
        gallery_images:
          s.gallery_images !== undefined && s.gallery_images !== null
            ? s.gallery_images
            : prev.gallery_images,
        documents: verificationData.documents ?? prev.documents ?? null,
      };
    });
  }, [verifyModalStep, verificationData]);

  const prevVerifyStepForEditReset = useRef<number | null>(null);
  useEffect(() => {
    if (verifyModalStep == null) {
      prevVerifyStepForEditReset.current = null;
      setEditingField(null);
      setSavingField(null);
      setEditStartValues({});
      return;
    }
    const prev = prevVerifyStepForEditReset.current;
    prevVerifyStepForEditReset.current = verifyModalStep;
    if (prev !== verifyModalStep) {
      setEditingField(null);
      setSavingField(null);
      setEditStartValues({});
    }
  }, [verifyModalStep]);

  const refetchMenuMedia = () => {
    if (!store?.id) return;
    fetch(`/api/merchant/stores/${store.id}/media?scope=MENU_REFERENCE`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.success && Array.isArray(data.files)) setMenuMediaFiles(data.files);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (!store?.id) return;
    const step3Open = verifyModalStep === 3 || expandedStep === 3;
    if (!step3Open) return;
    fetch(`/api/merchant/stores/${store.id}/media?scope=MENU_REFERENCE`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.success && Array.isArray(data.files)) setMenuMediaFiles(data.files);
      })
      .catch(() => {});
  }, [store?.id, verifyModalStep, expandedStep]);

  const getDocSummaryForStore = (): string[] => {
    const doc = verificationData?.documents as Record<string, unknown> | undefined;
    if (!doc) return [];
    const out: string[] = [];
    for (const r of STEP4_DOCUMENT_ROWS) {
      if (doc[r.numberKey] || doc[r.urlKey]) {
        const rr = doc[r.rejectionKey];
        const rejected = typeof rr === "string" && rr.trim() !== "";
        const resub =
          rejected &&
          rejectionRequiresNewFileUpload(rejectionDetailForDocType(doc.step4_rejection_details, r.docType)) &&
          step4DocResubmitted(doc.step4_resubmission_flags, r.docType);
        out.push(resub ? `${r.summary} (Resubmitted)` : r.summary);
      }
    }
    return out;
  };

  const refetchOperatingHours = async () => {
    if (!store?.id) return;
    try {
      const res = await fetch(`/api/merchant/stores/${store.id}/operating-hours`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setVerificationData((prev) => (prev ? { ...prev, operatingHours: data } : prev));
      }
    } catch {
      // ignore
    }
  };

  /** For step 4: true only when every document that has data is individually verified. */
  const allStep4DocumentsVerified = (documents: Record<string, unknown> | null | undefined): boolean => {
    if (!documents) return false;
    const doc = documents as Record<string, unknown>;
    const withData = STEP4_DOCUMENT_ROWS.filter(
      (r) => !!(doc[r.numberKey] && String(doc[r.numberKey]).trim()) || !!doc[r.urlKey]
    );
    if (withData.length === 0) return true;
    return withData.every((r) => !!doc[r.verifiedKey]);
  };

  /** Step 3: every MENU_REFERENCE row and each image bundle entry is VERIFIED (no pending/rejected). */
  const menuStepAllItemsAccepted = (files: MenuMediaFile[]): boolean => {
    if (!files.length) return false;
    for (const f of files) {
      if (f.reference_images && f.reference_images.length > 0) {
        for (const e of f.reference_images) {
          const s = (e.verification_status || "PENDING").toUpperCase();
          if (s !== "VERIFIED") return false;
        }
      } else {
        const s = (f.verification_status || "PENDING").toUpperCase();
        if (s !== "VERIFIED") return false;
      }
    }
    return true;
  };

  const copyEmail = () => {
    const email = store?.store_email || verificationData?.store?.store_email;
    if (email && typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(email).then(
        () => {
          setCopySuccess(true);
          setTimeout(() => setCopySuccess(false), 1500);
        },
        () => {
          // ignore copy failure
        }
      );
    }
  };

  const copyPhone = () => {
    const phones = verificationData?.store?.store_phones;
    const text = Array.isArray(phones) && phones.length > 0 ? phones.join(", ") : null;
    if (text && typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(text).then(
        () => {
          setCopyPhoneSuccess(true);
          setTimeout(() => setCopyPhoneSuccess(false), 1500);
        },
        () => {
          // ignore copy failure
        }
      );
    }
  };

  useEffect(() => {
    let cancelled = false;
    const id = parseInt(storeId, 10);
    if (!Number.isFinite(id)) {
      setError("Invalid store id");
      setLoading(false);
      return () => {};
    }
    fetch(`/api/merchant/stores/${id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.success && data.store) {
          setStore({
            id: data.store.id,
            store_id: data.store.store_id,
            name: data.store.name,
            city: data.store.city,
            approval_status: data.store.approval_status,
            store_email: data.store.store_email ?? null,
            full_address: data.store.full_address ?? null,
            created_at: data.store.created_at ?? null,
            current_onboarding_step: data.store.current_onboarding_step ?? null,
            onboarding_completed: data.store.onboarding_completed ?? false,
            delisted_at: data.store.delisted_at ?? null,
          });
        } else {
          setError("Store not found");
        }
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load store");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [storeId]);

  // When user clicks "Verify" from the rejected-store list, we pass `reviewRejected=1`.
  // Auto-enable override so the rejected store steps render immediately (no extra intermediate screen).
  useEffect(() => {
    if (!reviewRejected) return;
    const s = (store?.approval_status || "").toUpperCase();
    const isRejectedLikeNow = s === "REJECTED" || s === "BLOCKED" || s === "SUSPENDED";
    if (isRejectedLikeNow) setAdminOverrideMode(true);
  }, [reviewRejected, store?.approval_status]);

  useEffect(() => {
    const stepToOpen = embedded ? initialStep : stepFromUrl;
    if (stepToOpen == null || !store?.id) return;
    if (embedded) setVerifyModalStepState(stepToOpen);
    const s = (store.approval_status || "").toUpperCase();
    if (
      s === "REJECTED" ||
      s === "BLOCKED" ||
      s === "SUSPENDED" ||
      (s === "APPROVED" && canPerformVerify)
    ) {
      setAdminOverrideMode(true);
    }
  }, [embedded, initialStep, stepFromUrl, store?.id, store?.approval_status, canPerformVerify]);

  const verificationLiveFpRef = useRef<string>("");
  const verificationResubmitFpRef = useRef<string>("");

  const applyVerificationDataPayload = useCallback((data: Record<string, unknown>) => {
    if (!data?.store || typeof data.store !== "object") return;
    setVerificationData({
      store: data.store as VerificationDataStore,
      documents: (data.documents as Record<string, unknown> | null) ?? null,
      operatingHours: (data.operatingHours as Record<string, unknown> | null) ?? null,
      onboardingPayments: Array.isArray(data.onboardingPayments)
        ? (data.onboardingPayments as Record<string, unknown>[])
        : [],
      agreementAcceptance: (data.agreementAcceptance as Record<string, unknown> | null) ?? null,
      bankAccounts: Array.isArray(data.bankAccounts) ? (data.bankAccounts as Record<string, unknown>[]) : [],
      assignedAreaManagers: Array.isArray(data.assignedAreaManagers)
        ? (data.assignedAreaManagers as {
            id: number;
            full_name: string | null;
            email: string | null;
            mobile: string | null;
          }[])
        : [],
      pendingResubmissions: Array.isArray(data.pendingResubmissions)
        ? (data.pendingResubmissions as PendingResubmissionRow[])
        : [],
    });
  }, []);

  const refetchLiveVerification = useCallback(async () => {
    if (!store?.id) return;
    try {
      const [stepsRes, vdRes] = await Promise.all([
        fetch(`/api/merchant/stores/${store.id}/verification-steps`, { cache: "no-store", credentials: "include" }),
        fetch(`/api/merchant/stores/${store.id}/verification-data`, { cache: "no-store" }),
      ]);
      const stepsBody = stepsRes.ok ? await stepsRes.json().catch(() => null) : null;
      const vdBody = vdRes.ok ? await vdRes.json().catch(() => null) : null;

      const stepsOk = Boolean(stepsBody?.success && stepsBody.steps);
      const vdOk = Boolean(vdBody?.success && vdBody.store);
      if (!stepsOk && !vdOk) return;

      const docs = vdOk ? ((vdBody.documents as Record<string, unknown> | null) ?? null) : null;
      const resubmitFp = JSON.stringify({
        pending: vdOk ? vdBody.pendingResubmissions ?? [] : null,
        step4flags: docs?.step4_resubmission_flags ?? null,
        rejectionResubmits: stepsOk
          ? Object.fromEntries(
              Object.entries(stepsBody.steps as Record<string, StepVerification>).map(([k, v]) => [
                k,
                v?.rejection?.merchant_resubmitted_at ?? null,
              ])
            )
          : null,
      });

      const fp = JSON.stringify({
        steps: stepsOk ? stepsBody.steps : null,
        edits: stepsOk ? stepsBody.edits ?? {} : null,
        pending: vdOk ? vdBody.pendingResubmissions ?? [] : null,
        documents: docs,
        store: vdOk
          ? {
              approval_status: (vdBody.store as VerificationDataStore)?.approval_status ?? null,
              current_onboarding_step:
                (vdBody.store as VerificationDataStore)?.current_onboarding_step ?? null,
              latitude: (vdBody.store as VerificationDataStore)?.latitude ?? null,
              longitude: (vdBody.store as VerificationDataStore)?.longitude ?? null,
              banner_url: (vdBody.store as VerificationDataStore)?.banner_url ?? null,
              gallery_images: (vdBody.store as VerificationDataStore)?.gallery_images ?? null,
            }
          : null,
      });
      if (fp === verificationLiveFpRef.current) return;
      verificationLiveFpRef.current = fp;

      if (stepsOk) {
        setStepVerifications(stepsBody.steps);
        setStepEdits(stepsBody.edits ?? {});
      }
      if (vdOk) {
        applyVerificationDataPayload(vdBody);
      }

      if (
        resubmitFp !== verificationResubmitFpRef.current &&
        verificationResubmitFpRef.current !== ""
      ) {
        dispatchMerchantResubmittedDocsRefresh();
      }
      verificationResubmitFpRef.current = resubmitFp;
    } catch {
      // ignore transient network errors; next poll / realtime event retries
    }
  }, [store?.id, applyVerificationDataPayload]);

  useStoreVerificationLiveSync(store?.id ?? null, refetchLiveVerification);

  useEffect(() => {
    if (!store?.id) return;
    fetch(`/api/merchant/stores/${store.id}/verification-steps`, { cache: "no-store", credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.success && data.steps) {
          setStepVerifications(data.steps);
          setStepEdits(data.edits ?? {});
        }
      })
      .catch(() => {});
  }, [store?.id]);

  useEffect(() => {
    if (!store?.id) return;
    let cancelled = false;
    fetch(`/api/merchant/stores/${store.id}/verification-data`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.success && data.store) {
          applyVerificationDataPayload(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [store?.id, applyVerificationDataPayload]);

  const handleVerifyStep = async (stepNumber: number, override = false): Promise<boolean> => {
    if (!store) return false;
    setVerifyingStep(stepNumber);
    try {
      const res = await fetch(`/api/merchant/stores/${store.id}/verification-steps`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: stepNumber, admin_override: override }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.steps) {
        setStepVerifications(data.steps);
        if (data.edits) setStepEdits(data.edits);
        invalidateMerchantStoresStats();
        // Refresh live store + clear pending Old/New after promote-on-verify.
        try {
          const vdRes = await fetch(`/api/merchant/stores/${store.id}/verification-data`, {
            cache: "no-store",
          });
          const vd = await vdRes.json().catch(() => null);
          if (vd?.success && vd.store) {
            setVerificationData({
              store: vd.store,
              documents: vd.documents ?? null,
              operatingHours: vd.operatingHours ?? null,
              onboardingPayments: Array.isArray(vd.onboardingPayments) ? vd.onboardingPayments : [],
              agreementAcceptance: vd.agreementAcceptance ?? null,
              bankAccounts: Array.isArray(vd.bankAccounts) ? vd.bankAccounts : [],
              assignedAreaManagers: Array.isArray(vd.assignedAreaManagers)
                ? vd.assignedAreaManagers
                : [],
              pendingResubmissions: Array.isArray(vd.pendingResubmissions)
                ? (vd.pendingResubmissions as PendingResubmissionRow[])
                : [],
            });
            setStepEditForm((prev) =>
              prev
                ? {
                    ...vd.store,
                    documents: vd.documents ?? prev.documents ?? null,
                  }
                : null
            );
          }
        } catch {
          /* non-fatal */
        }
        return true;
      }
      setError(data.error || "Failed to verify step");
      return false;
    } catch {
      setError("Failed to verify step");
      return false;
    } finally {
      setVerifyingStep(null);
    }
  };

  const snapshotPreviousValueForField = (stepNumber: number, fieldKey: string): unknown => {
    const storeSnap = (verificationData?.store || {}) as Record<string, unknown>;
    const docs = (verificationData?.documents || {}) as Record<string, unknown>;
    if (fieldKey === "map_location") {
      return {
        latitude: storeSnap.latitude ?? null,
        longitude: storeSnap.longitude ?? null,
      };
    }
    if (fieldKey === "banner_url") return storeSnap.banner_url ?? null;
    if (fieldKey === "gallery_images") return storeSnap.gallery_images ?? null;
    if (fieldKey === "store_phones") {
      const phones = storeSnap.store_phones;
      if (Array.isArray(phones)) return phones.map(String).join(", ");
      return phones ?? null;
    }
    if (["pan", "aadhaar", "fssai", "gst", "bank_proof"].includes(fieldKey)) {
      const numberKey: Record<string, string[]> = {
        pan: ["pan_document_number", "pan_number"],
        aadhaar: ["aadhaar_document_number", "aadhar_number"],
        fssai: ["fssai_document_number", "fssai_number"],
        gst: ["gst_document_number", "gst_number"],
        bank_proof: ["bank_proof_document_number"],
      };
      const urlKey: Record<string, string[]> = {
        pan: ["pan_document_url", "pan_image_url"],
        aadhaar: ["aadhaar_document_url", "aadhar_front_url"],
        fssai: ["fssai_document_url", "fssai_image_url"],
        gst: ["gst_document_url", "gst_image_url"],
        bank_proof: ["bank_proof_document_url", "bank_proof_file_url"],
      };
      const prev: Record<string, unknown> = {};
      for (const k of numberKey[fieldKey] || []) {
        const v = docs[k];
        if (v != null && String(v).trim()) {
          prev.document_number = v;
          break;
        }
      }
      for (const k of urlKey[fieldKey] || []) {
        const v = docs[k];
        if (v != null && String(v).trim()) {
          prev.document_url = v;
          break;
        }
      }
      if (fieldKey === "fssai") {
        const exp = docs.fssai_expiry_date;
        if (exp != null && String(exp).trim()) prev.expiry_date = exp;
      }
      return prev;
    }
    return storeSnap[fieldKey] ?? null;
  };

  const handleSetStepPending = async (
    stepNumber: number,
    rejectionReason?: string,
    rejectedFields?: string[],
    fieldReasons?: Record<string, string>
  ): Promise<void> => {
    if (!store) return;
    const fieldsForStep = rejectableFieldsForStep(stepNumber);
    const selected = rejectedFields ?? [];
    if (fieldsForStep.length > 0 && selected.length === 0) {
      setError("Select at least one field that is incorrect.");
      return;
    }

    const perField: Array<{ fieldKey: string; rejectionReason: string; previousValue?: unknown }> =
      [];
    if (fieldsForStep.length > 0) {
      for (const key of selected) {
        const reason = String(fieldReasons?.[key] || "").trim();
        if (reason.length < 3) {
          setError(`Enter a rejection reason for each selected field (min 3 characters).`);
          return;
        }
        perField.push({
          fieldKey: key,
          rejectionReason: reason,
          previousValue: snapshotPreviousValueForField(stepNumber, key),
        });
      }
    }

    const joinedReason =
      perField.length > 0
        ? perField.map((f) => `${f.fieldKey}: ${f.rejectionReason}`).join(" · ")
        : (rejectionReason?.trim() ?? "");
    const trimmed = joinedReason.trim() || (rejectionReason?.trim() ?? "");
    if (trimmed.length < 3) {
      setError("Please enter a clearer rejection reason (at least a few characters).");
      return;
    }

    const detailV2 =
      perField.length > 0
        ? buildStepRejectionDetailV2({
            step: stepNumber,
            fields: perField,
            note: trimmed,
          })
        : null;

    setUnverifyingStep(stepNumber);
    try {
      const res = await fetch(`/api/merchant/stores/${store.id}/verification-steps`, {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          step: stepNumber,
          rejection_reason: trimmed,
          ...(selected.length > 0 ? { rejected_fields: selected } : {}),
          ...(detailV2
            ? { step_rejection_detail: detailV2 }
            : selected.length > 0
              ? {
                  step_rejection_detail: {
                    version: 1,
                    rejected_fields: selected,
                    note: trimmed,
                  },
                }
              : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.steps) {
        setStepVerifications(data.steps);
        if (data.edits) setStepEdits(data.edits);
        invalidateMerchantStoresStats();
        // Re-reject after resubmit: clear staged New locally + refetch so footer → Awaiting Corrections
        setVerificationData((prev) =>
          prev ? { ...prev, pendingResubmissions: [] } : prev
        );
        try {
          const vdRes = await fetch(`/api/merchant/stores/${store.id}/verification-data`, {
            cache: "no-store",
          });
          const vd = await vdRes.json().catch(() => null);
          if (vd?.success && vd.store) {
            setVerificationData({
              store: vd.store,
              documents: vd.documents ?? null,
              operatingHours: vd.operatingHours ?? null,
              onboardingPayments: Array.isArray(vd.onboardingPayments) ? vd.onboardingPayments : [],
              agreementAcceptance: vd.agreementAcceptance ?? null,
              bankAccounts: Array.isArray(vd.bankAccounts) ? vd.bankAccounts : [],
              assignedAreaManagers: Array.isArray(vd.assignedAreaManagers)
                ? vd.assignedAreaManagers
                : [],
              pendingResubmissions: Array.isArray(vd.pendingResubmissions)
                ? (vd.pendingResubmissions as PendingResubmissionRow[])
                : [],
            });
            setStepEditForm((prev) =>
              prev
                ? {
                    ...vd.store,
                    documents: vd.documents ?? prev.documents ?? null,
                  }
                : null
            );
          }
        } catch {
          /* non-fatal */
        }
        // Stay on the step so footer shows "Awaiting Corrections"
        setActionConfirm(null);
        setStepRejectReasonDraft("");
        setStepRejectFieldsDraft([]);
        setStepRejectFieldReasonsDraft({});
        const em = data.email as
          | { attempted?: boolean; sent?: boolean; skippedReason?: string }
          | undefined;
        if (em?.attempted && !em.sent) {
          if (em.skippedReason === "NOT_CONFIGURED") {
            toast.warning(
              "Step reset, but email was not sent. Configure EMAIL_ID + EMAIL_APP_PASSWORD in dashboard .env.local and restart dev."
            );
          } else if (em.skippedReason === "SMTP_AUTH_FAILED") {
            toast.warning("Step reset, but Zoho rejected SMTP login. Check app password in .env.local.");
          } else if (em.skippedReason === "NO_RECIPIENT") {
            toast.warning("Step reset, but no store email found to notify the merchant.");
          } else if (em.skippedReason === "SMTP_ERROR" || em.skippedReason === "RESEND_ERROR") {
            toast.warning("Step reset, but sending the email failed. Check server logs.");
          }
        } else if (em?.sent) {
          toast.success("Rejection reason emailed to the store contact.", {
            style: { background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46" },
          });
        } else {
          toast.success("Step rejected — waiting for merchant resubmit.", {
            style: { background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46" },
          });
        }
      } else {
        setError(data.error || "Failed to set step to pending");
      }
    } catch {
      setError("Failed to set step to pending");
    } finally {
      setUnverifyingStep(null);
    }
  };

  const buildPatchPayloadForStep = (step: number): Record<string, unknown> | null => {
    if (!stepEditForm) return null;
    const f = stepEditForm;
    switch (step) {
      case 1:
        return {
          store_name: f.store_name ?? undefined,
          owner_full_name: f.owner_full_name ?? undefined,
          store_display_name: f.store_display_name ?? undefined,
          store_description: f.store_description ?? undefined,
          store_type: f.store_type ?? undefined,
          custom_store_type: f.custom_store_type ?? undefined,
          store_email: f.store_email ?? undefined,
          store_phones: Array.isArray(f.store_phones) ? f.store_phones : undefined,
        };
      case 2:
        return {
          full_address: f.full_address ?? undefined,
          landmark: f.landmark ?? undefined,
          city: f.city ?? undefined,
          state: f.state ?? undefined,
          postal_code: f.postal_code ?? undefined,
          country: f.country ?? undefined,
          latitude: f.latitude ?? undefined,
          longitude: f.longitude ?? undefined,
        };
      case 3:
        return {
          cuisine_types: Array.isArray(f.cuisine_types) ? f.cuisine_types : undefined,
        };
      case 4:
        return null; // step 4 uses documents PATCH
      case 5:
        return {
          min_order_amount: f.min_order_amount ?? undefined,
          delivery_radius_km: f.delivery_radius_km ?? undefined,
          avg_preparation_time_minutes: f.avg_preparation_time_minutes ?? undefined,
          packaging_charge_amount: f.packaging_charge_amount ?? undefined,
          is_pure_veg: f.is_pure_veg ?? undefined,
          accepts_online_payment: f.accepts_online_payment ?? undefined,
          accepts_cash: f.accepts_cash ?? undefined,
        };
      default:
        return {};
    }
  };

  /** Saves current step edits (store or documents) only. Returns true if save succeeded or nothing to save. */
  const saveStepEdits = async (step: number): Promise<boolean> => {
    if (!store || !stepEditForm) return false;
    if (step === 4 && stepEditForm.documents) {
      const docPayload: Record<string, string | null> = {};
      for (const r of STEP4_DOCUMENT_ROWS) {
        const v = stepEditForm.documents[r.numberKey];
        docPayload[r.numberKey] = v == null || v === "" ? null : String(v);
      }
      const docRes = await fetch(`/api/merchant/stores/${store.id}/documents`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(docPayload),
      });
      const docData = await docRes.json().catch(() => ({}));
      if (!docRes.ok || !docData?.success) {
        setError(docData?.error || "Failed to save document changes");
        return false;
      }
      return true;
    }
    const patchPayload = buildPatchPayloadForStep(step);
    if (patchPayload === null && step !== 4) return false;
    if (patchPayload != null && Object.keys(patchPayload).length > 0) {
      const patchRes = await fetch(`/api/merchant/stores/${store.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patchPayload),
      });
      const patchData = await patchRes.json().catch(() => ({}));
      if (!patchRes.ok || !patchData?.success) {
        setError(patchData?.error || "Failed to save changes");
        return false;
      }
    }
    return true;
  };

  /** Build payload for a single field (for per-field save). */
  const getFieldValueForEdit = (fieldKey: string): string => {
    if (!stepEditForm) return "";
    if (verifyModalStep === 4) {
      const v = stepEditForm.documents?.[fieldKey];
      return v != null && v !== "" ? String(v) : "";
    }
    const f = stepEditForm as Record<string, unknown>;
    const v = f[fieldKey];
    if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
    if (v == null || v === "") return "";
    return String(v);
  };

  const buildPayloadForField = (step: number, fieldKey: string): Record<string, unknown> | null => {
    if (!stepEditForm) return null;
    const f = stepEditForm as Record<string, unknown>;
    if (step === 4) {
      const doc = (stepEditForm.documents ?? {}) as Record<string, unknown>;
      const v = doc[fieldKey];
      return { [fieldKey]: v == null || v === "" ? null : String(v) };
    }
    const one: Record<string, unknown> = {};
    if (fieldKey === "store_phones") one.store_phones = Array.isArray(stepEditForm.store_phones) ? stepEditForm.store_phones : undefined;
    else if (fieldKey === "cuisine_types") one.cuisine_types = Array.isArray(stepEditForm.cuisine_types) ? stepEditForm.cuisine_types : undefined;
    else if (f[fieldKey] !== undefined) one[fieldKey] = f[fieldKey];
    return Object.keys(one).length ? one : null;
  };

  const saveFieldEdits = async (fieldKey: string): Promise<boolean> => {
    if (!store || !stepEditForm || verifyModalStep == null) return false;
    const step = verifyModalStep;
    if (step === 4) {
      const payload = buildPayloadForField(step, fieldKey);
      if (!payload) return false;
      const res = await fetch(`/api/merchant/stores/${store.id}/documents`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(data?.error || "Failed to save");
        return false;
      }
      return true;
    }
    const payload = buildPayloadForField(step, fieldKey);
    if (!payload || Object.keys(payload).length === 0) return false;
    const res = await fetch(`/api/merchant/stores/${store.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      setError(data?.error || "Failed to save");
      return false;
    }
    return true;
  };

  const handleStartEditField = (fieldKey: string) => {
    setEditStartValues((prev) => ({ ...prev, [fieldKey]: getFieldValueForEdit(fieldKey) }));
    setEditingField(fieldKey);
  };
  const handleConfirmEditField = () => {
    if (editConfirmField) {
      setEditStartValues((prev) => ({ ...prev, [editConfirmField]: getFieldValueForEdit(editConfirmField) }));
      setEditingField(editConfirmField);
      setEditConfirmField(null);
    }
  };

  const handleSaveField = async (fieldKey: string) => {
    if (!store || verifyModalStep == null) return;
    setSavingField(fieldKey);
    setError("");
    const oldValue = editStartValues[fieldKey] ?? null;
    try {
      const ok = await saveFieldEdits(fieldKey);
      if (ok) {
        const newValue = getFieldValueForEdit(fieldKey);
        const editRes = await fetch(`/api/merchant/stores/${store.id}/verification-steps/edits`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            step: verifyModalStep,
            field_key: fieldKey,
            old_value: oldValue || null,
            new_value: newValue || null,
          }),
        });
        const editData = await editRes.json().catch(() => ({}));
        if (editData?.success && store?.id) {
          fetch(`/api/merchant/stores/${store.id}/verification-steps`, { credentials: "include" })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (data?.success && data.edits) setStepEdits(data.edits);
            })
            .catch(() => {});
        }
        setEditStartValues((prev) => {
          const next = { ...prev };
          delete next[fieldKey];
          return next;
        });
        setEditingField(null);
      }
    } finally {
      setSavingField(null);
    }
  };

  const handleModalMarkVerified = async () => {
    if (verifyModalStep == null || !store) return;
    const step = verifyModalStep;
    setVerifyingStep(step);
    setError("");
    try {
      const saved = await saveStepEdits(step);
      if (!saved) {
        setVerifyingStep(null);
        return;
      }
      const success = await handleVerifyStep(step, adminOverrideMode);
      if (success) {
        // Locally bump store approval_status to UNDER_VERIFICATION after first verified step
        setStore((prev) => {
          if (!prev) return prev;
          const status = (prev.approval_status || "").toUpperCase();
          if (status === "UNDER_VERIFICATION" || status === "APPROVED" || status === "REJECTED") {
            return prev;
          }
          return { ...prev, approval_status: "UNDER_VERIFICATION" };
        });
        setVerifyModalStep(null);
        // Approved stores can still have pending steps. Keep override so the next pending step can be verified.
        if ((store.approval_status || "").toUpperCase() !== "APPROVED") {
          setAdminOverrideMode(false);
        }
        // Do not auto-open next step; agent opens it manually when needed.
      }
    } finally {
      setVerifyingStep(null);
    }
  };

  const handleVerify = async (action: "approve" | "reject") => {
    if (!store) return;
    setActionLoading(action);
    try {
      const res = await fetch(`/api/merchant/stores/${store.id}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          reason: action === "reject" ? rejectReason : undefined,
          message: rejectReason.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success) {
        setStore((s) =>
          s ? { ...s, approval_status: action === "approve" ? "APPROVED" : "REJECTED" } : null
        );
        invalidateMerchantStoresStats();
        setShowFinalDecisionModal(false);
        setFinalDecisionAction(null);
        const em = data.email as
          | { attempted?: boolean; sent?: boolean; skippedReason?: string }
          | undefined;
        if (em?.attempted && !em.sent) {
          if (em.skippedReason === "NOT_CONFIGURED") {
            toast.warning(
              "Saved, but no email was sent. Add EMAIL_ID + EMAIL_APP_PASSWORD (Zoho) or RESEND_API_KEY to dashboard .env.local — the partner site .env is separate — then restart npm run dev."
            );
          } else if (em.skippedReason === "SMTP_AUTH_FAILED") {
            toast.warning(
              "Zoho rejected login (535). Use the same App Password as partnersite: Zoho Mail → Security → App Password, update EMAIL_APP_PASSWORD in dashboard .env.local, restart dev. Default SMTP is smtp.zoho.in (same as partnersite)."
            );
          } else if (em.skippedReason === "SMTP_ERROR" || em.skippedReason === "RESEND_ERROR") {
            toast.warning(
              "Saved, but the email failed to send. Check the terminal for [email] errors and verify SMTP host/port/password or Resend API key."
            );
          }
        } else if (em && !em.attempted && em.skippedReason === "NO_RECIPIENT") {
          toast.warning(
            "Saved, but no email address found for this store. Add store email in merchant data or ensure the onboarding agreement has a signer email."
          );
        } else if (em?.sent) {
          toast.success("Notification email sent to the store contact.");
        }
        if (returnTo) {
          const dest = mergePortalIntoRelativeHref(returnTo, portalForLinks);
          const warnNav =
            em &&
            ((em.attempted && !em.sent) ||
              (!em.attempted && em.skippedReason === "NO_RECIPIENT"));
          if (warnNav) {
            setTimeout(() => router.push(dest), 2200);
          } else {
            router.push(dest);
          }
        }
      } else {
        setError(data.error || "Action failed");
      }
    } catch {
      setError("Action failed");
    } finally {
      setActionLoading(null);
    }
  };

  if (loading) {
    return <VerificationPageSkeleton />;
  }

  if (error && !store) {
    return (
      <div className="flex min-h-[min(60vh,28rem)] items-center justify-center rounded-xl border border-gray-200 bg-white p-6">
        <p className="text-center text-sm text-gray-500">{error}</p>
      </div>
    );
  }

  if (!store) return null;

  const statusUpper = (store.approval_status || "").toUpperCase();
  const isApproved = statusUpper === "APPROVED";
  const isRejectedLike =
    statusUpper === "REJECTED" || statusUpper === "BLOCKED" || statusUpper === "SUSPENDED";
  const isDelisted = isStoreDelisted(store);
  // Onboarding verify, rejected-store override, or approved-store doc/step re-verify (admin deep link).
  const canVerify =
    !isDelisted &&
    ((!isApproved && (!isRejectedLike || adminOverrideMode)) ||
      (isApproved && adminOverrideMode && canPerformVerify));
  const canPerformVerifyActions = canVerify && canPerformVerify;
  const openStepVerification =
    verifyModalStep != null
      ? stepVerifications[verifyModalStep] ??
        (stepVerifications as unknown as Record<string, StepVerification>)[String(verifyModalStep)]
      : undefined;
  const openStepAlreadyVerified = !!openStepVerification?.verified_at;
  // Approved-store document re-check applies only after that step is already verified.
  // A pending step on an approved store still needs Mark as verified.
  const isApprovedDocReverify =
    isApproved && adminOverrideMode && verifyModalStep != null && openStepAlreadyVerified;
  const approvedPendingStep =
    isApproved && canPerformVerifyActions && verifyModalStep != null && !openStepAlreadyVerified;
  const handleApprovedStoreStep4DocVerified = (
    docType: string,
    documents: Record<string, unknown>
  ) => {
    if (!isApproved) return;
    const label = DOC_TYPE_LABELS[docType as (typeof DOC_TYPES)[number]] ?? docType;
    toast.success(`${label} verified — store stays approved`, {
      style: { background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46" },
    });
    invalidateMerchantStoresStats();
    if (allStep4DocumentsVerified(documents) && reverifyDeepLink) {
      setTimeout(() => onClose?.(), 500);
    }
  };
  const onboardingStep = store.current_onboarding_step ?? 0;
  const step8Verified = !!(stepVerifications[8]?.verified_at);
  const canVerifyStep = (stepNum: number) =>
    stepNum === 1
      ? true
      : (() => {
          const prev = stepVerifications[stepNum - 1];
          // Allow progress if previous step is VERIFIED or REJECTED.
          // Only block when previous step is still pending (neither verified nor rejected).
          return !!(prev?.verified_at || prev?.rejection);
        })();

  /** First step that still needs attention — used for the header “current step” tag. */
  const currentStepFocus = (() => {
    for (let stepNum = 1; stepNum <= 8; stepNum++) {
      const row = stepVerifications[stepNum];
      if (row?.verified_at) continue;
      if (row?.rejection) {
        return { stepNum, status: "rejected" as const };
      }
      const merchantCompleted =
        stepNum === 6
          ? (verificationData?.bankAccounts?.length ?? 0) > 0 || onboardingStep >= 6
          : onboardingStep >= stepNum;
      if (!merchantCompleted) {
        return { stepNum, status: "pending" as const };
      }
      return { stepNum, status: "action_required" as const };
    }
    // All 8 steps verified — store still needs Final Approve / Reject.
    if (!isApproved && !isRejectedLike && !isDelisted) {
      return { stepNum: 8, status: "final_decision" as const };
    }
    return { stepNum: 8, status: "verified" as const };
  })();

  const awaitingFinalDecision =
    step8Verified &&
    canPerformVerifyActions &&
    !isApproved &&
    !isRejectedLike &&
    !isDelisted;

  const profileMediaStoreId =
    store.id ??
    (Number.isFinite(Number.parseInt(storeId, 10)) ? Number.parseInt(storeId, 10) : undefined);

  const storeEmail = store.store_email ?? verificationData?.store?.store_email ?? null;
  const createdAt = store.created_at ?? verificationData?.store?.created_at ?? null;
  const storePhones = (verificationData?.store?.store_phones && verificationData.store.store_phones.length > 0)
    ? verificationData.store.store_phones
    : [];
  const fullAddress =
    verificationData?.store?.full_address ||
    store.full_address ||
    null;

  const assignedAreaManagers = verificationData?.assignedAreaManagers ?? [];

  return (
    <div
      className={`verification-typo flex min-h-0 w-full flex-col ${
        verifyModalStep == null ? "gap-0 pb-2" : "gap-0 pb-0"
      }`}
    >
      {embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {embedded &&
            (verifyModalStep == null ? (
              <button
                type="button"
                onClick={() => onClose?.()}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900"
              >
                <ArrowLeft className="h-3 w-3" />
                Close
              </button>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (reverifyDeepLink) {
                      onClose?.();
                      return;
                    }
                    setAdminOverrideMode(false);
                    setVerifyModalStep(null);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
                >
                  <ArrowLeft className="h-3 w-3" />
                  {reverifyDeepLink ? "Close" : "Back to all steps"}
                </button>
                <span className="truncate text-xs font-medium text-gray-700">
                  Verify step {verifyModalStep}:{" "}
                  {ONBOARDING_STEP_LABELS[verifyModalStep] ?? `Step ${verifyModalStep}`}
                </span>
              </div>
            ))}
        </div>
      )}

      {/* Store summary card — whole top row toggles expand/collapse (not sticky) */}
      <div className="mb-4 shrink-0 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_2px_8px_rgba(15,23,42,0.04)]">
        <button
          type="button"
          onClick={() => setStoreHeaderExpanded((v) => !v)}
          aria-expanded={storeHeaderExpanded}
          aria-label={storeHeaderExpanded ? "Collapse store details" : "Expand store details"}
          className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-slate-100 bg-gradient-to-r from-indigo-50/80 via-white to-slate-50/70 px-4 py-3.5 text-left transition-colors hover:from-indigo-50 hover:via-indigo-50/30 hover:to-slate-50"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-md shadow-indigo-600/20">
            <Store className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden">
              <h1 className="min-w-0 truncate text-[15px] font-semibold tracking-tight text-slate-900">
                {store.name}
              </h1>
              {isApproved && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                  <CheckCircle className="h-2.5 w-2.5" />
                  Verified
                </span>
              )}
              {isRejectedLike && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-800">
                  <XCircle className="h-2.5 w-2.5" />
                  Rejected
                </span>
              )}
              {isDelisted && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-800">
                  <XCircle className="h-2.5 w-2.5" />
                  Delisted
                </span>
              )}
              {canVerify && !isRejectedLike && !isApproved && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  <FileText className="h-2.5 w-2.5" />
                  Pending
                </span>
              )}
              {isApproved && isApprovedDocReverify && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-900">
                  <FileText className="h-2.5 w-2.5" />
                  Doc review
                </span>
              )}
              {(canVerify || isRejectedLike) && !isDelisted && verifyModalStep == null && (
                <span
                  className={`inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    currentStepFocus.status === "verified"
                      ? "bg-emerald-100 text-emerald-800"
                      : currentStepFocus.status === "final_decision"
                        ? "bg-violet-100 text-violet-900"
                        : currentStepFocus.status === "rejected"
                          ? "bg-red-100 text-red-800"
                          : currentStepFocus.status === "action_required"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-slate-100 text-slate-700"
                  }`}
                  title={
                    currentStepFocus.status === "final_decision"
                      ? "Pending final approve / reject"
                      : ONBOARDING_STEP_LABELS[currentStepFocus.stepNum]
                  }
                >
                  Step {currentStepFocus.stepNum}
                  {" · "}
                  {currentStepFocus.status === "verified"
                    ? "Verified"
                    : currentStepFocus.status === "final_decision"
                      ? "Pending final decision"
                      : currentStepFocus.status === "rejected"
                        ? "Rejected"
                        : currentStepFocus.status === "action_required"
                          ? "Action required"
                          : "Pending"}
                </span>
              )}
            </div>
            {(store.store_id || createdAt != null) && (
              <div className="mt-1 flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden text-[11px] text-slate-500">
                {store.store_id ? (
                  <span className="verification-num inline-flex shrink-0 items-center rounded-md bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                    {store.store_id}
                  </span>
                ) : null}
                {createdAt != null ? (
                  <span className="inline-flex min-w-0 items-center gap-1 truncate">
                    <Calendar className="h-3 w-3 shrink-0 text-slate-400" aria-hidden />
                    <span className="truncate">
                      Created{" "}
                      <span className="font-medium text-slate-700">
                        {new Date(createdAt).toLocaleString(undefined, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </span>
                    </span>
                  </span>
                ) : null}
              </div>
            )}
          </div>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 shadow-sm">
            {storeHeaderExpanded ? (
              <ChevronDown className="h-4 w-4" aria-hidden />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden />
            )}
          </span>
        </button>

        {storeHeaderExpanded && (
          <div className="flex flex-nowrap items-stretch gap-2.5 overflow-x-auto px-3.5 py-3 sm:px-4">
            <div className="min-w-[10.5rem] flex-1 rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2.5">
              <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                <UserCircle className="h-3.5 w-3.5 text-indigo-600" aria-hidden />
                Area manager
              </div>
              {assignedAreaManagers.length > 0 ? (
                <div className="space-y-1">
                  {assignedAreaManagers.map((am) => (
                    <div key={am.id} className="min-w-0 text-[12px] leading-snug text-slate-800">
                      <p className="truncate font-semibold">{am.full_name?.trim() || "—"}</p>
                      {am.email ? <p className="truncate text-slate-500">{am.email}</p> : null}
                      {am.mobile ? (
                        <p className="verification-num text-slate-500">{String(am.mobile)}</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[12px] font-medium text-slate-400">None assigned</p>
              )}
            </div>

            <div className="min-w-[12rem] flex-[1.4] rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2.5">
              <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                <MapPin className="h-3.5 w-3.5 text-rose-500" aria-hidden />
                Address
              </div>
              <p className="line-clamp-2 text-[12px] font-medium leading-snug text-slate-800" title={fullAddress ?? undefined}>
                {fullAddress?.trim() || "—"}
              </p>
            </div>

            <div className="min-w-[9.5rem] flex-1 rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2.5">
              <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                <Phone className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
                {storePhones.length === 1 ? "Phone" : "Phones"}
              </div>
              {storePhones.length > 0 ? (
                <div className="flex items-center gap-1.5">
                  <p className="verification-num min-w-0 truncate text-[12px] font-semibold text-slate-800">
                    {storePhones.join(", ")}
                  </p>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      copyPhone();
                    }}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-slate-700"
                    title="Copy phone(s)"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  {copyPhoneSuccess ? (
                    <span className="text-[10px] font-medium text-emerald-600">Copied</span>
                  ) : null}
                </div>
              ) : (
                <p className="text-[12px] font-medium text-slate-400">—</p>
              )}
            </div>

            <div className="min-w-[11rem] flex-1 rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2.5">
              <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                <Mail className="h-3.5 w-3.5 text-sky-600" aria-hidden />
                Email
              </div>
              {storeEmail ? (
                <div className="flex items-center gap-1.5">
                  <p className="min-w-0 truncate text-[12px] font-semibold text-slate-800" title={storeEmail}>
                    {storeEmail}
                  </p>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      copyEmail();
                    }}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-slate-700"
                    title="Copy email"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  {copySuccess ? (
                    <span className="text-[10px] font-medium text-emerald-600">Copied</span>
                  ) : null}
                </div>
              ) : (
                <p className="text-[12px] font-medium text-slate-400">—</p>
              )}
            </div>
          </div>
        )}
      </div>

      {verifyModalStep == null && (
        <div className="space-y-4 pb-4">
          {canVerify && (
            <>
              {/* Progress strip */}
              <section className="rounded-2xl border border-slate-200/90 bg-white p-3 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-3.5">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Verification progress</h2>
                    <p className="text-[11px] text-slate-500">Tap a step to open review</p>
                  </div>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
                    {
                      [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => !!stepVerifications[n]?.verified_at)
                        .length
                    }
                    /8 verified
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((stepNum) => {
                    const label = ONBOARDING_STEP_LABELS[stepNum] ?? `Step ${stepNum}`;
                    const agentVerified = stepVerifications[stepNum]?.verified_at
                      ? stepVerifications[stepNum]
                      : null;
                    const stepRejection = stepVerifications[stepNum]?.rejection ?? null;
                    const merchantCompleted =
                      stepNum === 6
                        ? (verificationData?.bankAccounts?.length ?? 0) > 0 || onboardingStep >= 6
                        : onboardingStep >= stepNum;
                    const status = agentVerified
                      ? "verified"
                      : stepRejection
                        ? "rejected"
                        : !merchantCompleted
                          ? "pending_merchant"
                          : "pending_agent";
                    const canClickStep = canVerifyStep(stepNum);
                    const isCurrent = currentStepFocus.stepNum === stepNum;
                    const isFinalDecisionPill = stepNum === 8 && awaitingFinalDecision;

                    return (
                      <button
                        key={`step-strip-${stepNum}`}
                        type="button"
                        onClick={() => {
                          setAdminOverrideMode((prev) => prev || isRejectedLike);
                          setVerifyModalStep(stepNum);
                        }}
                        disabled={
                          verifyingStep !== null ||
                          unverifyingStep !== null ||
                          (status === "pending_agent" && !canClickStep && !agentVerified)
                        }
                        className={`inline-flex h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border px-1 text-[11px] font-semibold leading-none transition disabled:cursor-not-allowed disabled:opacity-50 ${
                          isFinalDecisionPill
                            ? "border-violet-300 bg-violet-50 text-violet-900 shadow-sm shadow-violet-200/40"
                            : isCurrent
                              ? "border-indigo-400 bg-indigo-50 text-indigo-900 shadow-sm shadow-indigo-200/50"
                              : status === "verified"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : status === "rejected"
                                  ? "border-red-200 bg-red-50 text-red-800"
                                  : "border-slate-200 bg-slate-50/80 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-800"
                        }`}
                        title={isFinalDecisionPill ? "Final review" : label}
                      >
                        <span className="inline-flex items-center gap-1">
                          {isFinalDecisionPill || agentVerified ? (
                            <CheckCircle
                              className={`h-3.5 w-3.5 shrink-0 ${
                                isFinalDecisionPill ? "text-violet-600" : "text-emerald-600"
                              }`}
                            />
                          ) : status === "rejected" ? (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                          ) : status === "pending_agent" ? (
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                          ) : (
                            <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          )}
                          <span>{stepNum}</span>
                        </span>
                        {!canClickStep && status === "pending_agent" && (
                          <span className="hidden text-[8px] font-medium uppercase tracking-wide text-slate-400 sm:inline">
                            Locked
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Step checklist */}
              <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
                <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                  <h2 className="text-sm font-semibold text-slate-900">Verification checklist</h2>
                  <p className="text-[11px] text-slate-500">
                    Click a row to preview details · use View to open full review
                  </p>
                </div>
                <div className="divide-y divide-slate-100">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((stepNum) => {
                    const label = ONBOARDING_STEP_LABELS[stepNum] ?? `Step ${stepNum}`;
                    const agentVerified = stepVerifications[stepNum]?.verified_at
                      ? stepVerifications[stepNum]
                      : null;
                    const stepRejection = stepVerifications[stepNum]?.rejection ?? null;
                    const merchantCompleted =
                      stepNum === 6
                        ? (verificationData?.bankAccounts?.length ?? 0) > 0 || onboardingStep >= 6
                        : onboardingStep >= stepNum;
                    const status = agentVerified
                      ? "verified"
                      : !merchantCompleted
                        ? "pending_merchant"
                        : "pending_agent";
                    const canClickStep = canVerifyStep(stepNum);
                    const showVerifyButton =
                      !agentVerified && status === "pending_agent" && canClickStep;
                    const isFinalDecisionStep = stepNum === 8 && awaitingFinalDecision;
                    const isExpanded = expandedStep === stepNum;
                    const isFocus = currentStepFocus.stepNum === stepNum;

                    return (
                      <div
                        key={stepNum}
                        className={`transition-colors ${
                          isFinalDecisionStep
                            ? "bg-violet-50/40"
                            : isFocus
                              ? "bg-indigo-50/30"
                              : agentVerified
                                ? "bg-white"
                                : "bg-white hover:bg-slate-50/60"
                        }`}
                      >
                        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2.5 sm:px-4">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedStep((prev) => (prev === stepNum ? null : stepNum))
                            }
                            className="flex min-w-0 cursor-pointer items-center gap-2.5 text-left"
                            aria-expanded={isExpanded}
                          >
                            <span
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border text-xs font-bold ${
                                isFinalDecisionStep
                                  ? "border-violet-200 bg-violet-100 text-violet-800"
                                  : agentVerified
                                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                    : status === "pending_agent"
                                      ? "border-amber-200 bg-amber-50 text-amber-800"
                                      : "border-slate-200 bg-slate-50 text-slate-500"
                              }`}
                            >
                              {agentVerified ? (
                                <CheckCircle className="h-4 w-4 text-emerald-600" />
                              ) : isFinalDecisionStep ? (
                                <Clock className="h-4 w-4 text-violet-600" />
                              ) : status === "pending_agent" ? (
                                <AlertCircle className="h-4 w-4 text-amber-500" />
                              ) : (
                                stepNum
                              )}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
                                <span className="truncate text-[13px] font-semibold text-slate-900">
                                  Step {stepNum}: {isFinalDecisionStep ? "Final review" : label}
                                </span>
                                {isFinalDecisionStep ? (
                                  <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-900">
                                    Pending final decision
                                  </span>
                                ) : (
                                  <>
                                    {merchantCompleted && (
                                      <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                                        Filled by store
                                      </span>
                                    )}
                                    {agentVerified && (
                                      <span
                                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                          agentVerified.notes === "ADMIN_OVERRIDE"
                                            ? "bg-emerald-200 text-emerald-950"
                                            : "bg-emerald-100 text-emerald-800"
                                        }`}
                                      >
                                        {agentVerified.notes === "ADMIN_OVERRIDE"
                                          ? "Verified by Admin"
                                          : "Verified"}
                                      </span>
                                    )}
                                    {!agentVerified && merchantCompleted && (
                                      <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                        Action required
                                      </span>
                                    )}
                                  </>
                                )}
                                {!isFinalDecisionStep && !agentVerified && stepRejection && (
                                  <span
                                    className="shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-800"
                                    title={stepRejection.rejection_reason}
                                  >
                                    Rejected
                                  </span>
                                )}
                                {!agentVerified &&
                                  (stepRejection?.merchant_resubmitted_at ||
                                    hasPendingForVerificationStep(
                                      verificationData?.pendingResubmissions,
                                      stepNum
                                    )) && (
                                    <span className="shrink-0 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-900">
                                      Store resubmitted
                                    </span>
                                  )}
                                {!agentVerified &&
                                  stepNum === 4 &&
                                  (step4AnyResubmittedAfterReject(verificationData?.documents) ||
                                    hasPendingForVerificationStep(
                                      verificationData?.pendingResubmissions,
                                      4
                                    )) && (
                                    <span className="shrink-0 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-900">
                                      Resubmitted
                                    </span>
                                  )}
                                {status === "pending_merchant" && (
                                  <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                                    Not filled by store
                                  </span>
                                )}
                                {status === "pending_agent" && !canClickStep && (
                                  <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                                    Verify previous step first
                                  </span>
                                )}
                              </span>
                              <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                                {isFinalDecisionStep
                                  ? "Awaiting your final approval or rejection."
                                  : agentVerified
                                    ? `Verified by ${agentVerified.verified_by_name ?? "—"} · ${
                                        agentVerified.verified_at != null
                                          ? new Date(agentVerified.verified_at).toLocaleString()
                                          : "—"
                                      }`
                                    : status === "pending_merchant"
                                      ? "Contact merchant (call / email) to complete this step."
                                      : !canClickStep
                                        ? `Verify step ${stepNum - 1} first`
                                        : "Ready for agent review"}
                              </span>
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {status !== "pending_merchant" && (
                              <button
                                type="button"
                                title={agentVerified ? "View" : "View & verify"}
                                disabled={
                                  verifyingStep !== null ||
                                  unverifyingStep !== null ||
                                  (canPerformVerify && !agentVerified && !showVerifyButton)
                                }
                                onClick={() => {
                                  setAdminOverrideMode((prev) => prev || isRejectedLike);
                                  setVerifyModalStep(stepNum);
                                }}
                                className={
                                  agentVerified || isFinalDecisionStep
                                    ? "inline-flex cursor-pointer items-center gap-1 rounded-xl border border-slate-900 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
                                    : "inline-flex cursor-pointer items-center gap-1 rounded-xl border border-indigo-600 bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm shadow-indigo-600/20 hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                                }
                              >
                                {agentVerified || isFinalDecisionStep ? (
                                  <Eye className="h-3.5 w-3.5" />
                                ) : (
                                  <CheckCircle className="h-3.5 w-3.5" />
                                )}
                                {agentVerified || isFinalDecisionStep
                                  ? "View"
                                  : !canPerformVerify
                                    ? "View"
                                    : stepRejection?.merchant_resubmitted_at ||
                                        hasPendingForVerificationStep(
                                          verificationData?.pendingResubmissions,
                                          stepNum
                                        ) ||
                                        (stepNum === 4 &&
                                          (step4AnyResubmittedAfterReject(
                                            verificationData?.documents
                                          ) ||
                                            hasPendingForVerificationStep(
                                              verificationData?.pendingResubmissions,
                                              4
                                            )))
                                      ? "Verify again"
                                      : stepRejection
                                        ? "Edit & Approve"
                                        : "View & verify"}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedStep((prev) => (prev === stepNum ? null : stepNum))
                              }
                              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                              aria-label={isExpanded ? "Collapse step" : "Expand step"}
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        {!agentVerified && stepRejection && (
                          <div className="mx-3 mb-2.5 rounded-xl border border-red-100 bg-red-50/70 px-3 py-2 text-[10px] leading-snug text-red-950 sm:mx-4">
                            <p className="font-semibold text-red-900">Rejection record</p>
                            {(() => {
                              const detail = stepRejection.rejection_detail;
                              const fields =
                                detail &&
                                typeof detail === "object" &&
                                !Array.isArray(detail) &&
                                Array.isArray((detail as { rejected_fields?: unknown }).rejected_fields)
                                  ? (
                                      (detail as { rejected_fields: unknown[] }).rejected_fields.filter(
                                        (x): x is string => typeof x === "string" && !!x.trim()
                                      )
                                    )
                                  : [];
                              const labels = labelsForRejectedFields(stepNum, fields);
                              if (labels.length === 0) return null;
                              return (
                                <p>
                                  <span className="text-red-800/75">Fields to fix:</span>{" "}
                                  {labels.join(", ")}
                                </p>
                              );
                            })()}
                            <p>
                              <span className="text-red-800/75">Remarks:</span>{" "}
                              {stepRejection.rejection_reason}
                            </p>
                            <p>
                              <span className="text-red-800/75">Who:</span>{" "}
                              {stepRejection.rejected_by_name ?? "—"} ·{" "}
                              {new Date(stepRejection.rejected_at).toLocaleString()}
                            </p>
                            <p>
                              <span className="text-red-800/75">Email to partner:</span>{" "}
                              {stepRejection.email_sent
                                ? "Sent"
                                : `Not sent${
                                    stepRejection.email_skip_reason
                                      ? ` (${stepRejection.email_skip_reason})`
                                      : ""
                                  }`}
                            </p>
                            {stepRejection.merchant_resubmitted_at ||
                            hasPendingForVerificationStep(
                              verificationData?.pendingResubmissions,
                              stepNum
                            ) ? (
                              <p className="mt-0.5 text-sky-900">
                                <span className="text-sky-800/80">
                                  {stepRejection.merchant_resubmitted_at
                                    ? "Partner dashboard update:"
                                    : "New values staged for review:"}
                                </span>{" "}
                                {stepRejection.merchant_resubmitted_at
                                  ? new Date(stepRejection.merchant_resubmitted_at).toLocaleString()
                                  : "Pending resubmission ready"}
                              </p>
                            ) : (
                              <p className="mt-0.5 text-amber-800/90">
                                Waiting for partner to update this step on the partner portal.
                              </p>
                            )}
                            {stepNum === 3 && stepRejection.rejection_detail != null && (
                              <MenuReferenceRejectionSnapshot detail={stepRejection.rejection_detail} />
                            )}
                          </div>
                        )}

                        {stepEdits[stepNum]?.length > 0 && (
                          <div className="px-4 pb-2 text-center text-[10px] text-slate-500">
                            Edits:{" "}
                            {stepEdits[stepNum].slice(0, 3).map((e) => (
                              <span key={`${e.field_key}-${e.edited_at}`} className="mr-2">
                                {e.field_key} by {e.edited_by_name ?? "—"} (
                                {new Date(e.edited_at).toLocaleString()})
                              </span>
                            ))}
                            {stepEdits[stepNum].length > 3 && (
                              <button
                                type="button"
                                onClick={() => setHistoryModalStep(stepNum)}
                                className="ml-1 cursor-pointer text-[10px] font-medium text-indigo-600 underline-offset-2 hover:underline"
                              >
                                View more ({stepEdits[stepNum].length - 3} more)
                              </button>
                            )}
                          </div>
                        )}

                        {isExpanded && verificationData?.store && (
                          <div className="border-t border-slate-100 bg-slate-50/50 px-3 py-3 sm:px-4">
                            <StepDetailContent
                              stepNum={stepNum}
                              store={verificationData.store}
                              documents={verificationData.documents}
                              menuFiles={stepNum === 3 ? menuMediaFiles : undefined}
                              menuReviewStoreId={store?.id}
                              menuReviewInteractive={canPerformVerifyActions}
                              onMenuMediaUpdated={refetchMenuMedia}
                              operatingHours={verificationData.operatingHours ?? null}
                              onboardingPayments={verificationData.onboardingPayments}
                              agreementAcceptance={verificationData.agreementAcceptance ?? null}
                              bankAccounts={verificationData.bankAccounts}
                              bankAccountsStoreId={store?.id}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {error && <p className="mt-1 text-sm text-red-600">{error}</p>}
            </>
          )}

          {!canVerify && (
            <div className="rounded-2xl border border-slate-200 bg-white px-4 py-5 text-sm text-slate-500 shadow-sm">
              {isDelisted
                ? "This store has been delisted and cannot be re-verified."
                : isApproved && canPerformVerify
                  ? "This store is approved. Open a pending document or verification step to re-verify."
                  : `This store has already been ${isApproved ? "approved" : "rejected"}.`}
            </div>
          )}
        </div>
      )}

      {verifyModalStep != null && canVerify && (
              <section
                className={
                  verifyModalStep === 4
                    ? "space-y-0 pt-0"
                    : "space-y-3 pt-0"
                }
                aria-labelledby="verify-step-panel-title"
              >
                {isApprovedDocReverify && (
                  <p className="text-[11px] leading-relaxed text-amber-900 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-1.5">
                    This store is already approved. Verify only the new or updated licence/document using each
                    card&apos;s <span className="font-semibold">Verify</span> button — no final store approval or
                    &quot;Mark step verified&quot; needed.
                  </p>
                )}
                {approvedPendingStep && (
                  <p className="text-[11px] leading-relaxed text-amber-900 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-1.5">
                    This store is already approved, and this step is still pending. Review the details and mark the
                    step verified. The store stays approved.
                  </p>
                )}
                <div className={verifyModalStep === 4 ? "py-0" : "py-0"}>
                  {stepEditForm ? (
                    <StepDetailContentEditable
                      stepNum={verifyModalStep}
                      form={stepEditForm}
                      onChange={(updates) =>
                        setStepEditForm((prev) => (prev ? { ...prev, ...updates } : null))
                      }
                      editingField={editingField}
                      onStartEdit={handleStartEditField}
                      onSaveField={(fieldKey) => setSaveConfirm({ type: "field", fieldKey })}
                      savingField={savingField}
                      adminOverrideMode={adminOverrideMode}
                      menuFiles={verifyModalStep === 3 ? menuMediaFiles : undefined}
                      storeIdForUpload={store?.id}
                      onMenuUploadComplete={refetchMenuMedia}
                      menuReviewInteractive={canPerformVerifyActions}
                      onMenuMediaUpdated={refetchMenuMedia}
                      storeIdForDocUpload={store?.id}
                      onDocumentsUpdated={() => {}}
                      onDocumentPreview={setDocPreview}
                      operatingHours={verificationData?.operatingHours ?? null}
                      onboardingPayments={verificationData?.onboardingPayments}
                      agreementAcceptance={verificationData?.agreementAcceptance ?? null}
                      bankAccounts={verificationData?.bankAccounts}
                      storeIdForProfileMedia={profileMediaStoreId}
                      profileMediaInteractive={canPerformVerifyActions}
                      canPerformVerify={canPerformVerify}
                      onStep4DocVerified={(docType, documents) => {
                        const step4Verified = !!(
                          stepVerifications[4]?.verified_at ||
                          (stepVerifications as unknown as Record<string, StepVerification>)["4"]
                            ?.verified_at
                        );
                        if (isApproved && step4Verified) {
                          handleApprovedStoreStep4DocVerified(docType, documents);
                          return;
                        }
                        if (!allStep4DocumentsVerified(documents)) return;
                        void (async () => {
                          const ok = await handleVerifyStep(4, adminOverrideMode);
                          if (!ok) return;
                          toast.success("All documents verified — closing Restaurant documents step.", {
                            style: {
                              background: "#ecfdf5",
                              border: "1px solid #a7f3d0",
                              color: "#065f46",
                            },
                          });
                          setStore((prev) => {
                            if (!prev) return prev;
                            const status = (prev.approval_status || "").toUpperCase();
                            if (
                              status === "UNDER_VERIFICATION" ||
                              status === "APPROVED" ||
                              status === "REJECTED"
                            ) {
                              return prev;
                            }
                            return { ...prev, approval_status: "UNDER_VERIFICATION" };
                          });
                          setVerifyModalStep(null);
                          setAdminOverrideMode(false);
                        })();
                      }}
                      onStep4DocRejected={({ steps }) => {
                        if (steps) {
                          setStepVerifications(steps);
                          invalidateMerchantStoresStats();
                        }
                      }}
                      onProfileMediaUpdated={() => {}}
                      onProfileMediaSaved={handleProfileMediaSaved}
                      onOperatingHoursUpdated={() => void refetchOperatingHours()}
                      pendingResubmissions={verificationData?.pendingResubmissions ?? []}
                    />
                  ) : verificationData?.store ? (
                    <p className="text-sm text-gray-500">Loading step data...</p>
                  ) : (
                    <p className="text-sm text-gray-500">Loading step data...</p>
                  )}
                </div>
                {(() => {
                  const step4Documents = (stepEditForm?.documents ??
                    verificationData?.documents ??
                    null) as Record<string, unknown> | null;
                  const showStep4MarkVerified =
                    verifyModalStep === 4 &&
                    !openStepAlreadyVerified &&
                    allStep4DocumentsVerified(step4Documents);
                  return (!isApprovedDocReverify && verifyModalStep !== 4) || showStep4MarkVerified;
                })() && (
                <div className="mt-3 flex flex-nowrap items-center justify-end gap-2 border-t border-slate-200 px-0 py-2.5">
                    <div className="flex flex-wrap items-center justify-end gap-2">
                    {verifyModalStep === 2 && (() => {
                      const savedLat = verificationData?.store?.latitude ?? null;
                      const savedLng = verificationData?.store?.longitude ?? null;
                      const formLat = stepEditForm?.latitude ?? null;
                      const formLng = stepEditForm?.longitude ?? null;
                      const coordsEqual = (a: number | null, b: number | null) =>
                        a === b || (a != null && b != null && Math.abs(a - b) < 1e-9);
                      const locationDirty =
                        !coordsEqual(savedLat, formLat) || !coordsEqual(savedLng, formLng);
                      return locationDirty ? (
                        <button
                          type="button"
                          disabled={savingLocation || verifyingStep !== null}
                          onClick={() => setSaveConfirm({ type: "location" })}
                          className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-600 bg-white px-3 py-2 text-sm font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
                        >
                          {savingLocation ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Save className="h-4 w-4" />
                          )}
                          Save location
                        </button>
                      ) : null;
                    })()}
                    {canPerformVerifyActions &&
                      !(
                        verifyModalStep === 7 &&
                        hasCapturedOnboardingPayment(verificationData?.onboardingPayments)
                      ) &&
                      (verifyModalStep !== 3 || !menuStepAllItemsAccepted(menuMediaFiles)) &&
                      (() => {
                        const stepNum = verifyModalStep;
                        const stepRow =
                          stepNum != null
                            ? stepVerifications[stepNum] ??
                              (stepVerifications as unknown as Record<string, StepVerification>)[
                                String(stepNum)
                              ]
                            : undefined;
                        const partnerResubmitted =
                          !!stepRow?.rejection?.merchant_resubmitted_at ||
                          hasPendingForVerificationStep(
                            verificationData?.pendingResubmissions,
                            stepNum
                          );
                        const openRejection =
                          stepRow?.rejection && !partnerResubmitted ? stepRow.rejection : null;
                        if (openRejection) {
                          return (
                            <span
                              className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-red-200 bg-red-50/80 px-2.5 py-2 text-sm font-medium text-red-400"
                              title={openRejection.rejection_reason || "Step already rejected"}
                            >
                              <XCircle className="h-4 w-4" />
                              Rejected
                            </span>
                          );
                        }
                        return (
                          <button
                            type="button"
                            title={
                              partnerResubmitted
                                ? "Resubmitted details are still wrong — reject again without verifying"
                                : "Reject step — email reason to store"
                            }
                            disabled={verifyingStep !== null || unverifyingStep !== null}
                            onClick={() => {
                              setStepRejectReasonDraft("");
                              setStepRejectFieldsDraft([]);
                              setActionConfirm({ stepNum: verifyModalStep!, action: "reject" });
                            }}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-red-700 shadow-sm hover:border-red-300 hover:bg-red-50 disabled:opacity-50"
                          >
                            <XCircle className="h-4 w-4" />
                            {partnerResubmitted ? "Reject again" : "Reject"}
                          </button>
                        );
                      })()}
                    {canPerformVerifyActions &&
                    !isApprovedDocReverify &&
                    !(
                      verifyModalStep === 7 &&
                      hasCapturedOnboardingPayment(verificationData?.onboardingPayments)
                    ) &&
                    (verifyModalStep !== 3 || menuStepAllItemsAccepted(menuMediaFiles)) &&
                      (verifyModalStep !== 6 || (verificationData?.bankAccounts?.length ?? 0) > 0) &&
                      (() => {
                        const stepNum = verifyModalStep;
                        const stepRow =
                          stepNum != null
                            ? stepVerifications[stepNum] ??
                              (stepVerifications as unknown as Record<string, StepVerification>)[
                                String(stepNum)
                              ]
                            : undefined;
                        const stepVerified = !!stepRow?.verified_at;
                        const partnerResubmitted =
                          !!stepRow?.rejection?.merchant_resubmitted_at ||
                          hasPendingForVerificationStep(
                            verificationData?.pendingResubmissions,
                            stepNum
                          );
                        const openRejection =
                          stepRow?.rejection && !partnerResubmitted ? stepRow.rejection : null;
                        const awaitingResubmit = !!openRejection;

                        if (stepVerified) {
                          return (
                            <span className="inline-flex items-center gap-2 rounded-lg border border-gray-900 bg-gray-900 px-3 py-2 text-sm font-medium text-white">
                              <CheckCircle className="h-4 w-4 text-white" />
                              Verified
                            </span>
                          );
                        }
                        if (awaitingResubmit) {
                          return (
                            <span
                              className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900"
                              title={
                                openRejection?.rejection_reason ||
                                "Waiting for the merchant to resubmit rejected details"
                              }
                            >
                              <Clock className="h-4 w-4 text-amber-700" />
                              Awaiting Corrections
                            </span>
                          );
                        }
                        return (
                          <button
                            type="button"
                            disabled={verifyingStep !== null}
                            onClick={() => void handleModalMarkVerified()}
                            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/20 hover:bg-indigo-700 disabled:opacity-50"
                          >
                            {verifyingStep === verifyModalStep ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <CheckCircle className="h-4 w-4" />
                            )}
                            {partnerResubmitted ? "Verify again" : "Mark as verified"}
                          </button>
                        );
                      })()}
                    {canPerformVerifyActions &&
                      verifyModalStep === 7 &&
                      hasCapturedOnboardingPayment(verificationData?.onboardingPayments) && (
                        <span
                          className="inline-flex items-center gap-2 rounded-lg border border-emerald-600 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900"
                          title="Real onboarding payment was captured — this step is auto-verified"
                        >
                          <CheckCircle className="h-4 w-4 text-emerald-700" />
                          Auto-verified (payment captured)
                        </span>
                      )}
                    </div>
                </div>
                )}
              </section>
      )}

      {canPerformVerify && isRejectedLike && !adminOverrideMode && (
        <div className="mt-3 flex justify-center">
          <button
            type="button"
            onClick={() => {
              setAdminOverrideMode(true);
              setVerifyModalStep(null);
              setExpandedStep(null);
              setError(null);
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
            title="Enable admin override review so steps can be re-verified and the store can be approved again."
          >
            <Pencil className="h-4 w-4" />
            Review rejected store
          </button>
        </div>
      )}

      {/* Final decision modal — Approve / Reject store */}
      {showFinalDecisionModal && finalDecisionAction && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="final-decision-modal-title"
        >
          <div className="relative w-full max-w-md rounded-xl border border-gray-200 bg-white shadow-xl">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 id="final-decision-modal-title" className="text-base font-semibold text-gray-900">
                {finalDecisionAction === "approve" ? "Approve store" : "Reject store"}
              </h2>
              <p className="mt-1 text-sm text-gray-600">
                {finalDecisionAction === "approve"
                  ? "Add a remark for this approval. This email is sent to the store owner."
                  : "Rejection requires a reason. This email is sent to the store owner."}
              </p>
            </div>
            <div className="px-4 py-3 space-y-3">
              {finalDecisionAction === "approve" && (
                <div>
                  <p className="mb-1.5 text-xs font-medium text-gray-500">Recommended messages</p>
                  <div className="space-y-2">
                    {FINAL_APPROVE_REMARK_PRESETS.map((preset) => {
                      const selected = rejectReason.trim() === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setRejectReason(preset)}
                          className={`w-full cursor-pointer rounded-lg border px-3 py-2.5 text-left text-sm leading-snug whitespace-pre-line transition-colors ${
                            selected
                              ? "border-emerald-500 bg-emerald-50 text-emerald-900 ring-1 ring-emerald-500"
                              : "border-gray-200 bg-gray-50 text-gray-700 hover:border-emerald-300 hover:bg-emerald-50/60"
                          }`}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <label className="mb-0.5 block text-xs font-medium text-gray-500">
                  Remark / message to store owner (sent via email)
                </label>
                <textarea
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={
                    finalDecisionAction === "approve"
                      ? "Select the recommended message above, or write your own..."
                      : "Reason for rejection..."
                  }
                  rows={4}
                  className="w-full resize-y rounded border border-gray-300 px-2.5 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 px-4 py-3">
              <button
                type="button"
                onClick={() => {
                  setShowFinalDecisionModal(false);
                  setFinalDecisionAction(null);
                }}
                className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void handleVerify(finalDecisionAction)}
                disabled={actionLoading !== null || !rejectReason.trim()}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed ${
                  finalDecisionAction === "approve"
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : "bg-red-600 hover:bg-red-700"
                }`}
              >
                {actionLoading === finalDecisionAction ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : finalDecisionAction === "approve" ? (
                  <CheckCircle className="h-4 w-4" />
                ) : (
                  <XCircle className="h-4 w-4" />
                )}
                {finalDecisionAction === "approve" ? "Final Approve" : "Reject"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Centralized action confirm modal — Verify / Pending / Reject */}
      {actionConfirm != null && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="action-confirm-title"
        >
          <div
            className={`relative w-full rounded-xl border border-gray-200 bg-white shadow-xl ${
              actionConfirm.action === "reject" ? "max-w-lg" : "max-w-sm"
            }`}
          >
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 id="action-confirm-title" className="text-base font-semibold text-gray-900">
                {actionConfirm.action === "reject"
                  ? `Reject step ${actionConfirm.stepNum}: ${ONBOARDING_STEP_LABELS[actionConfirm.stepNum] ?? `Step ${actionConfirm.stepNum}`}`
                  : `Step ${actionConfirm.stepNum}: ${ONBOARDING_STEP_LABELS[actionConfirm.stepNum] ?? `Step ${actionConfirm.stepNum}`}`}
              </h2>
              {actionConfirm.action === "verify" && (
                <p className="mt-2 text-sm text-gray-600">
                  Open this step to review and mark as verified.
                </p>
              )}
              {actionConfirm.action === "reject" && (
                <p className="mt-2 text-sm text-gray-600">
                  Select what is wrong and enter a <strong>reason for each field</strong>. The store
                  owner receives this by email, and only the selected fields appear on the partner
                  resubmit screen.
                </p>
              )}
            </div>
            {actionConfirm.action === "reject" && (
              <div className="px-4 py-3 border-b border-gray-100 space-y-3 max-h-[60vh] overflow-y-auto">
                {rejectableFieldsForStep(actionConfirm.stepNum).length > 0 ? (
                  <div className="space-y-2">
                    <p className="mb-1 text-xs font-medium text-gray-500">
                      What is incorrect? (select at least one — reason required per field)
                    </p>
                    {rejectableFieldsForStep(actionConfirm.stepNum).map((f) => {
                      const checked = stepRejectFieldsDraft.includes(f.key);
                      return (
                        <div
                          key={f.key}
                          className={`rounded-lg border px-2.5 py-2 ${
                            checked
                              ? "border-rose-300 bg-rose-50"
                              : "border-gray-200 bg-white"
                          }`}
                        >
                          <label className="flex items-center gap-2 text-sm cursor-pointer text-gray-800">
                            <input
                              type="checkbox"
                              className="h-4 w-4 rounded border-gray-300 text-rose-600 focus:ring-rose-500"
                              checked={checked}
                              onChange={() => {
                                setStepRejectFieldsDraft((prev) =>
                                  checked ? prev.filter((k) => k !== f.key) : [...prev, f.key]
                                );
                                if (checked) {
                                  setStepRejectFieldReasonsDraft((prev) => {
                                    const next = { ...prev };
                                    delete next[f.key];
                                    return next;
                                  });
                                }
                              }}
                            />
                            <span className="font-medium">{f.label}</span>
                          </label>
                          {checked ? (
                            <textarea
                              value={stepRejectFieldReasonsDraft[f.key] || ""}
                              onChange={(e) =>
                                setStepRejectFieldReasonsDraft((prev) => ({
                                  ...prev,
                                  [f.key]: e.target.value,
                                }))
                              }
                              placeholder={`Why is ${f.label} incorrect?`}
                              rows={2}
                              className="mt-2 w-full resize-y rounded border border-rose-200 bg-white px-2.5 py-1.5 text-sm focus:border-rose-400 focus:outline-none focus:ring-1 focus:ring-rose-400"
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-500">
                      Reason for rejection (required) — sent to the store by email
                    </label>
                    <textarea
                      value={stepRejectReasonDraft}
                      onChange={(e) => setStepRejectReasonDraft(e.target.value)}
                      placeholder="Explain what the merchant must fix…"
                      rows={4}
                      className="w-full resize-y rounded border border-gray-300 px-2.5 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
              <button
                type="button"
                onClick={() => {
                  setActionConfirm(null);
                  setStepRejectReasonDraft("");
                  setStepRejectFieldsDraft([]);
                  setStepRejectFieldReasonsDraft({});
                }}
                className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              {actionConfirm.action === "verify" ? (
                <button
                  type="button"
                  onClick={() => {
                    setVerifyModalStep(actionConfirm!.stepNum);
                    setActionConfirm(null);
                  }}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                >
                  <CheckCircle className="h-4 w-4" />
                  Open & verify
                </button>
              ) : actionConfirm.action === "reject" ? (
                <button
                  type="button"
                  disabled={
                    unverifyingStep === actionConfirm.stepNum ||
                    (rejectableFieldsForStep(actionConfirm.stepNum).length > 0
                      ? stepRejectFieldsDraft.length === 0 ||
                        stepRejectFieldsDraft.some(
                          (k) => String(stepRejectFieldReasonsDraft[k] || "").trim().length < 3
                        )
                      : stepRejectReasonDraft.trim().length < 3)
                  }
                  onClick={() =>
                    handleSetStepPending(
                      actionConfirm.stepNum,
                      stepRejectReasonDraft,
                      stepRejectFieldsDraft,
                      stepRejectFieldReasonsDraft
                    )
                  }
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {unverifyingStep === actionConfirm.stepNum ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  Send email & reset step
                </button>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Centralized save confirm modal — before any Save (location or field) */}
      {saveConfirm != null && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-confirm-title"
        >
          <div className="relative w-full max-w-sm rounded-xl border border-gray-200 bg-white shadow-xl">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 id="save-confirm-title" className="text-base font-semibold text-gray-900">
                Save changes
              </h2>
              <p className="mt-2 text-sm text-gray-600">Do you want to save these changes now?</p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
              <button
                type="button"
                onClick={() => setSaveConfirm(null)}
                className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingField !== null || savingLocation}
                onClick={async () => {
                  if (saveConfirm.type === "location" && store && stepEditForm && verifyModalStep === 2) {
                    setSavingLocation(true);
                    try {
                      const ok = await saveStepEdits(2);
                      if (ok && stepEditForm) {
                        setVerificationData((prev) =>
                          prev
                            ? {
                                ...prev,
                                store: {
                                  ...prev.store,
                                  latitude: stepEditForm.latitude ?? undefined,
                                  longitude: stepEditForm.longitude ?? undefined,
                                },
                              }
                            : null
                        );
                      }
                    } finally {
                      setSavingLocation(false);
                      setSaveConfirm(null);
                    }
                  } else if (saveConfirm.type === "field" && store && verifyModalStep != null) {
                    await handleSaveField(saveConfirm.fieldKey);
                    setSaveConfirm(null);
                  }
                }}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 4 — full-size document preview */}
      {docPreview != null && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/65 p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="doc-preview-title"
          onClick={() => setDocPreview(null)}
        >
          <div
            className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-gray-100 bg-slate-50 px-4 py-3">
              <h3 id="doc-preview-title" className="truncate text-sm font-semibold text-gray-900">
                {docPreview.title}
              </h3>
              <button
                type="button"
                onClick={() => setDocPreview(null)}
                className="shrink-0 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
              >
                Close
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto bg-gray-100 p-4 lg:flex-row lg:items-start">
              <div className="min-h-0 min-w-0 flex-1">
                {docAttachmentLooksPdf(docPreview.url) ? (
                  <iframe
                    src={resolveAttachmentProxyUrl(docPreview.url)}
                    className="h-[min(78vh,720px)] w-full rounded-lg border border-gray-200 bg-white"
                    title={docPreview.title}
                  />
                ) : (
                  <R2Image
                    src={docPreview.url}
                    alt={docPreview.title}
                    className="mx-auto max-h-[min(78vh,720px)] w-auto max-w-full rounded-lg border border-gray-200 bg-white object-contain shadow-sm"
                  />
                )}
              </div>
              {docPreview.metaLines != null && docPreview.metaLines.length > 0 && (
                <aside className="w-full shrink-0 overflow-auto rounded-lg border border-gray-200 bg-white p-3 shadow-sm lg:max-w-sm">
                  <p className="mb-2 text-xs font-semibold text-gray-800">Document details</p>
                  <dl className="space-y-2 text-xs">
                    {docPreview.metaLines.map((m, mi) => (
                      <div key={`${mi}-${m.label}`} className="border-b border-gray-50 pb-2 last:border-0 last:pb-0">
                        <dt className="text-[10px] font-medium uppercase tracking-wide text-gray-500">{m.label}</dt>
                        <dd className="mt-0.5 break-words text-gray-900">{m.value}</dd>
                      </div>
                    ))}
                  </dl>
                </aside>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit history modal */}
      {historyModalStep != null && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-history-modal-title"
        >
          <div className="relative w-full max-w-2xl rounded-xl border border-gray-200 bg-white shadow-xl">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 id="edit-history-modal-title" className="text-base font-semibold text-gray-900">
                Edit history · Step {historyModalStep}: {ONBOARDING_STEP_LABELS[historyModalStep] ?? `Step ${historyModalStep}`}
              </h2>
              <p className="mt-0.5 text-xs text-gray-500">
                This shows all field changes made during verification for this step.
              </p>
            </div>
            <div className="max-h-[60vh] overflow-y-auto px-4 py-3">
              {stepEdits[historyModalStep]?.length ? (
                <table className="min-w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-[11px] text-gray-500">
                      <th className="px-2 py-1 text-left font-medium">Field</th>
                      <th className="px-2 py-1 text-left font-medium">Old value</th>
                      <th className="px-2 py-1 text-left font-medium">New value</th>
                      <th className="px-2 py-1 text-left font-medium">Edited by</th>
                      <th className="px-2 py-1 text-left font-medium">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stepEdits[historyModalStep].map((e) => (
                      <tr key={`${e.field_key}-${e.edited_at}`} className="border-b border-gray-100 align-top">
                        <td className="px-2 py-1 font-medium text-gray-700">{e.field_key}</td>
                        <td className="px-2 py-1 text-gray-500 max-w-xs break-words">{e.old_value ?? "—"}</td>
                        <td className="px-2 py-1 text-gray-800 max-w-xs break-words">{e.new_value ?? "—"}</td>
                        <td className="px-2 py-1 text-gray-500">{e.edited_by_name ?? "—"}</td>
                        <td className="px-2 py-1 text-gray-500 whitespace-nowrap">
                          {new Date(e.edited_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-xs text-gray-500">No edit history recorded for this step.</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-gray-100 px-4 py-3">
              <button
                type="button"
                onClick={() => setHistoryModalStep(null)}
                className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Floating final decision */}
      {awaitingFinalDecision && verifyModalStep == null ? (
        <div className="fixed bottom-6 right-6 z-[80]">
          {finalDecisionFloatExpanded ? (
            <div className="relative w-[min(100vw-2rem,22rem)] overflow-hidden rounded-2xl border border-slate-300/80 bg-slate-800 shadow-[0_22px_44px_-14px_rgba(15,23,42,0.55)] ring-1 ring-black/10">
              <button
                type="button"
                onClick={() => setFinalDecisionFloatExpanded(false)}
                aria-label="Hide final decision card"
                className="absolute right-2.5 top-2.5 z-10 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
              >
                <X className="h-4 w-4" strokeWidth={2.5} />
              </button>
              <div className="flex flex-col justify-between p-5 text-white">
                <p className="pr-8 pt-0.5 text-[14px] font-semibold leading-[1.35] tracking-tight text-slate-100">
                  This will be the final decision for this merchant.
                </p>
                <div className="mt-3 flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={actionLoading !== null}
                    onClick={() => {
                      setRejectReason("");
                      setFinalDecisionAction("approve");
                      setShowFinalDecisionModal(true);
                    }}
                    className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {actionLoading === "approve" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle className="h-4 w-4 text-white" />
                    )}
                    Final Approve
                  </button>
                  <button
                    type="button"
                    disabled={actionLoading !== null}
                    onClick={() => {
                      setRejectReason("");
                      setFinalDecisionAction("reject");
                      setShowFinalDecisionModal(true);
                    }}
                    className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <XCircle className="h-4 w-4 text-white" />
                    Reject
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setFinalDecisionFloatExpanded(true)}
              className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#14c4a5]/30 bg-[#18d4b3] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_16px_32px_-12px_rgba(24,212,179,0.45)] hover:bg-[#14c4a5]"
            >
              <CheckCircle className="h-4 w-4 text-white" />
              Final decision
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

