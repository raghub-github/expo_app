"use client";

import React, { useMemo, useRef, useState } from "react";
import { Loader2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { useMerchantStoreDocumentRequirements } from "@/hooks/useMerchantStoreDocumentRequirements";
import { useMerchantDocVerificationModes } from "@/hooks/useMerchantDocVerificationModes";
import { LaterAddDocVerifyPanel } from "@/components/verification/LaterAddDocVerifyPanel";
import {
  MERCHANT_LEGAL_DOC_LABELS,
  MERCHANT_LEGAL_DOC_PREFIXES,
  applicableLegalDocPrefixes,
  legalDocExpiryKey,
  legalDocHasData,
  legalDocNumberKey,
  legalDocUrlKey,
  listMissingLegalDocs,
  merchantDocRequiresExpiry,
  type MerchantLegalDocPrefix,
} from "@/lib/merchants/merchant-missing-legal-docs";
import {
  isElectronicVerifyMode,
  laterAddNumberFormatError,
  modeForLegalDocPrefix,
  normalizeLaterAddNumber,
  uploadAllowedForVerifyMode,
  type MerchantDocVerifyState,
} from "@/lib/merchants/merchant-doc-verify-mode";

type Props = {
  open: boolean;
  storeId: number;
  storeType?: string | null;
  documents: Record<string, unknown> | null;
  initialPrefix?: MerchantLegalDocPrefix | null;
  onClose: () => void;
  onUploaded: () => void;
};

function AdminUploadLegalDocumentForm({
  storeId,
  storeType,
  documents,
  initialPrefix,
  onClose,
  onUploaded,
}: Omit<Props, "open">) {
  const { docs, loaded } = useMerchantStoreDocumentRequirements(storeType);
  const modes = useMerchantDocVerificationModes();
  const [localDocs, setLocalDocs] = useState<Record<string, unknown>>(documents ?? {});
  const missing = useMemo(
    () =>
      listMissingLegalDocs({
        documents: localDocs,
        catalog: loaded ? docs : null,
        storeType,
      }),
    [localDocs, docs, loaded, storeType]
  );
  const applicable = useMemo(
    () => applicableLegalDocPrefixes(loaded ? docs : null, storeType),
    [docs, loaded, storeType]
  );
  const options = useMemo(() => {
    const seen = new Set<MerchantLegalDocPrefix>();
    const out: MerchantLegalDocPrefix[] = [];
    for (const prefix of [...missing.map((m) => m.prefix), ...applicable, ...MERCHANT_LEGAL_DOC_PREFIXES]) {
      if (seen.has(prefix)) continue;
      if (modeForLegalDocPrefix(prefix, modes) === "disabled") continue;
      seen.add(prefix);
      out.push(prefix);
    }
    return out;
  }, [applicable, missing, modes]);

  const startPrefix =
    initialPrefix && options.includes(initialPrefix) ? initialPrefix : options[0] ?? "gst";
  const [prefix, setPrefix] = useState<MerchantLegalDocPrefix>(startPrefix);
  const [number, setNumber] = useState(String(localDocs?.[legalDocNumberKey(startPrefix)] ?? ""));
  const [expiry, setExpiry] = useState(
    String(localDocs?.[legalDocExpiryKey(startPrefix)] ?? "").slice(0, 10)
  );
  const [file, setFile] = useState<File | null>(null);
  const [backFile, setBackFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [verifyState, setVerifyState] = useState<MerchantDocVerifyState>("idle");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const backRef = useRef<HTMLInputElement | null>(null);

  const needsExpiry = merchantDocRequiresExpiry(prefix);
  const alreadyOnFile = legalDocHasData(localDocs, prefix);
  const mode = modeForLegalDocPrefix(prefix, modes);
  const electronic = isElectronicVerifyMode(mode);
  const showUpload = uploadAllowedForVerifyMode(mode, verifyState) && verifyState !== "verified";

  const changePrefix = (next: MerchantLegalDocPrefix) => {
    setPrefix(next);
    setNumber(String(localDocs?.[legalDocNumberKey(next)] ?? ""));
    setExpiry(String(localDocs?.[legalDocExpiryKey(next)] ?? "").slice(0, 10));
    setFile(null);
    setBackFile(null);
    setVerifyState("idle");
  };

  const submit = async () => {
    const trimmed = number.trim();
    if (verifyState === "verified") {
      onUploaded();
      onClose();
      return;
    }
    if (electronic && !showUpload) {
      toast.error(`Verify the ${MERCHANT_LEGAL_DOC_LABELS[prefix]} first`);
      return;
    }
    if (!trimmed && !file) {
      toast.error("Enter a document number or choose a file");
      return;
    }
    if (needsExpiry && !expiry && (file || trimmed)) {
      toast.error("Expiry date is required for this document");
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, string | null> = {};
      if (trimmed) payload[legalDocNumberKey(prefix)] = trimmed;
      if (needsExpiry) payload[legalDocExpiryKey(prefix)] = expiry || null;
      if (Object.keys(payload).length > 0) {
        const patchRes = await fetch(`/api/merchant/stores/${storeId}/documents`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const patchData = await patchRes.json().catch(() => ({}));
        if (!patchRes.ok || !patchData?.success) {
          toast.error(typeof patchData?.error === "string" ? patchData.error : "Could not save document");
          return;
        }
      }
      const uploadOne = async (chosen: File, side?: "front" | "back") => {
        const form = new FormData();
        form.append("file", chosen);
        form.append("docType", prefix);
        if (prefix === "aadhaar") form.append("side", side === "back" ? "back" : "front");
        const res = await fetch(`/api/merchant/stores/${storeId}/documents/upload`, {
          method: "POST",
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
          throw new Error(typeof data?.error === "string" ? data.error : "Document upload failed");
        }
      };
      if (file) await uploadOne(file, prefix === "aadhaar" ? "front" : undefined);
      if (prefix === "aadhaar" && backFile) await uploadOne(backFile, "back");
      toast.success(`${MERCHANT_LEGAL_DOC_LABELS[prefix]} saved`);
      onUploaded();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload document");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Upload legal document</h2>
            <p className="text-xs text-gray-500">Add a skipped document using the same verify or upload rules as onboarding.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-gray-500 hover:bg-gray-100" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3 px-4 py-4">
          <label className="block text-xs font-medium text-gray-700">
            Document type
            <select
              value={prefix}
              onChange={(e) => changePrefix(e.target.value as MerchantLegalDocPrefix)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-2 text-sm"
            >
              {options.map((p) => (
                <option key={p} value={p}>
                  {MERCHANT_LEGAL_DOC_LABELS[p]}
                  {legalDocHasData(localDocs, p) ? "" : " · not submitted"}
                </option>
              ))}
            </select>
          </label>
          {alreadyOnFile ? (
            <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
              This document is already on file. Saving will update it for re-verification.
            </p>
          ) : (
            <p className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
              This document was skipped or optional during onboarding.
            </p>
          )}
          <label className="block text-xs font-medium text-gray-700">
            Document number
            <input
              type="text"
              value={number}
              onChange={(e) => setNumber(normalizeLaterAddNumber(prefix, e.target.value))}
              className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-2 text-sm"
            />
            {electronic && number.trim() && laterAddNumberFormatError(prefix, number) ? (
              <span className="mt-1 block text-[11px] font-normal text-rose-600">
                {laterAddNumberFormatError(prefix, number)}
              </span>
            ) : null}
          </label>
          {needsExpiry ? (
            <label className="block text-xs font-medium text-gray-700">
              Expiry date
              <input
                type="date"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-2 text-sm"
              />
            </label>
          ) : null}
          {electronic ? (
            <LaterAddDocVerifyPanel
              storeId={storeId}
              prefix={prefix}
              label={MERCHANT_LEGAL_DOC_LABELS[prefix]}
              number={number}
              mode={mode}
              documents={localDocs}
              onDocumentsChange={(next) => {
                setLocalDocs(next);
                onUploaded();
              }}
              onStateChange={setVerifyState}
            />
          ) : null}
          {showUpload ? (
            <div>
              <p className="text-xs font-medium text-gray-700">{prefix === "aadhaar" ? "Front file" : "File"}</p>
              <input
                ref={fileRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.pdf,image/*,application/pdf"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="mt-1 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
              >
                <Upload className="h-3.5 w-3.5" />
                {file ? file.name : localDocs?.[legalDocUrlKey(prefix)] ? "Replace file" : "Choose file"}
              </button>
            </div>
          ) : null}
          {prefix === "aadhaar" && showUpload ? (
            <div>
              <p className="text-xs font-medium text-gray-700">Back file</p>
              <input
                ref={backRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.pdf,image/*,application/pdf"
                className="hidden"
                onChange={(e) => setBackFile(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => backRef.current?.click()}
                className="mt-1 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
              >
                <Upload className="h-3.5 w-3.5" />
                {backFile ? backFile.name : "Choose back file"}
              </button>
            </div>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-100 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {verifyState === "verified" ? "Done" : "Save document"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function AdminUploadLegalDocumentModal({ open, ...rest }: Props) {
  if (!open) return null;
  return <AdminUploadLegalDocumentForm {...rest} />;
}
