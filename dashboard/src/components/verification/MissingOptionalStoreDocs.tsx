"use client";

import React, { useMemo, useRef, useState } from "react";
import { FilePlus2, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { useMerchantStoreDocumentRequirements } from "@/hooks/useMerchantStoreDocumentRequirements";
import { useMerchantDocVerificationModes } from "@/hooks/useMerchantDocVerificationModes";
import { LaterAddDocVerifyPanel } from "@/components/verification/LaterAddDocVerifyPanel";
import {
  legalDocExpiryKey,
  legalDocNumberKey,
  legalDocUrlKey,
  listMissingLegalDocs,
  merchantDocRequiresExpiry,
  type MerchantLegalDocPrefix,
} from "@/lib/merchants/merchant-missing-legal-docs";
import {
  isElectronicVerifyMode,
  modeForLegalDocPrefix,
  normalizeLaterAddNumber,
  uploadAllowedForVerifyMode,
  type MerchantDocVerifyState,
} from "@/lib/merchants/merchant-doc-verify-mode";

type Props = {
  storeId: number;
  storeType?: string | null;
  documents: Record<string, unknown>;
  onDocumentsChange: (next: Record<string, unknown>) => void;
};

function MissingDocCard({
  storeId,
  prefix,
  label,
  optional,
  mode,
  documents,
  onDocumentsChange,
}: {
  storeId: number;
  prefix: MerchantLegalDocPrefix;
  label: string;
  optional: boolean;
  mode: ReturnType<typeof modeForLegalDocPrefix>;
  documents: Record<string, unknown>;
  onDocumentsChange: (next: Record<string, unknown>) => void;
}) {
  const numberKey = legalDocNumberKey(prefix);
  const urlKey = legalDocUrlKey(prefix);
  const expiryKey = legalDocExpiryKey(prefix);
  const [number, setNumber] = useState(String(documents[numberKey] ?? ""));
  const [expiry, setExpiry] = useState(String(documents[expiryKey] ?? "").slice(0, 10));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [aadhaarBackUploading, setAadhaarBackUploading] = useState(false);
  const [verifyState, setVerifyState] = useState<MerchantDocVerifyState>("idle");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const backFileRef = useRef<HTMLInputElement | null>(null);
  const needsExpiry = merchantDocRequiresExpiry(prefix);
  const electronic = isElectronicVerifyMode(mode);
  const showUpload = uploadAllowedForVerifyMode(mode, verifyState) && verifyState !== "verified";

  const persistDetails = async () => {
    const trimmed = number.trim();
    if (!trimmed) {
      toast.error(`Enter the ${label} number first`);
      return false;
    }
    if (needsExpiry && !expiry) {
      toast.error(`Enter the ${label} expiry date`);
      return false;
    }
    setSaving(true);
    try {
      const payload: Record<string, string | null> = {
        [numberKey]: trimmed,
      };
      if (needsExpiry) payload[expiryKey] = expiry || null;
      const res = await fetch(`/api/merchant/stores/${storeId}/documents`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(typeof data?.error === "string" ? data.error : "Could not save document details");
        return false;
      }
      onDocumentsChange({
        ...documents,
        [numberKey]: trimmed.toUpperCase(),
        ...(needsExpiry ? { [expiryKey]: expiry || null } : {}),
        [`${prefix}_is_verified`]: false,
      });
      toast.success(`${label} details saved`);
      return true;
    } catch {
      toast.error("Could not save document details");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const uploadFile = async (file: File, side?: "front" | "back") => {
    const setBusy = side === "back" ? setAadhaarBackUploading : setUploading;
    setBusy(true);
    try {
      if (side !== "back") {
        const trimmed = number.trim();
        if (trimmed || (needsExpiry && expiry)) {
          const payload: Record<string, string | null> = {};
          if (trimmed) payload[numberKey] = trimmed;
          if (needsExpiry && expiry) payload[expiryKey] = expiry;
          if (Object.keys(payload).length > 0) {
            await fetch(`/api/merchant/stores/${storeId}/documents`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
          }
        }
      }
      const form = new FormData();
      form.append("file", file);
      form.append("docType", prefix);
      if (prefix === "aadhaar") form.append("side", side === "back" ? "back" : "front");
      const res = await fetch(`/api/merchant/stores/${storeId}/documents/upload`, {
        method: "POST",
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        toast.error(typeof data?.error === "string" ? data.error : "Document upload failed");
        return;
      }
      const url = typeof data.url === "string" ? data.url : null;
      const next: Record<string, unknown> = {
        ...documents,
        [`${prefix}_is_verified`]: false,
        [`${prefix}_rejection_reason`]: null,
      };
      if (number.trim()) next[numberKey] = number.trim().toUpperCase();
      if (needsExpiry && expiry) next[expiryKey] = expiry;
      if (prefix === "aadhaar" && side === "back" && url) {
        const meta =
          next.aadhaar_document_metadata && typeof next.aadhaar_document_metadata === "object"
            ? { ...(next.aadhaar_document_metadata as Record<string, unknown>) }
            : {};
        next.aadhaar_document_metadata = { ...meta, back_url: url };
      } else if (url) {
        next[urlKey] = url;
      }
      onDocumentsChange(next);
      toast.success(`${label} uploaded`);
    } catch {
      toast.error("Document upload failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
            {optional ? "Optional · skipped" : "Not submitted"}
          </p>
          <h3 className="mt-0.5 text-base font-semibold text-slate-900">{label}</h3>
          <p className="mt-1 text-[12px] text-slate-500">
            {optional
              ? "This document was optional or skipped during onboarding. Add it now if needed."
              : "This document was not submitted during onboarding. Add it if the store can provide it now."}
          </p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            {label} number
          </span>
          <input
            type="text"
            value={number}
            onChange={(e) => setNumber(normalizeLaterAddNumber(prefix, e.target.value))}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </label>
        {needsExpiry ? (
          <label className="block">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Expiry date
            </span>
            <input
              type="date"
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </label>
        ) : null}
      </div>
      {electronic ? (
        <LaterAddDocVerifyPanel
          storeId={storeId}
          prefix={prefix}
          label={label}
          number={number}
          mode={mode}
          documents={documents}
          onDocumentsChange={onDocumentsChange}
          onStateChange={setVerifyState}
        />
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {!electronic || showUpload ? (
          <button
            type="button"
            onClick={() => void persistDetails()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[12px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Save details
          </button>
        ) : null}
        <input
          ref={fileRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,.pdf,image/*,application/pdf"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void uploadFile(file, prefix === "aadhaar" ? "front" : undefined);
          }}
        />
        {showUpload ? (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
          >
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {prefix === "aadhaar" ? "Upload front" : "Upload file"}
          </button>
        ) : null}
        {prefix === "aadhaar" && showUpload ? (
          <>
            <input
              ref={backFileRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.pdf,image/*,application/pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void uploadFile(file, "back");
              }}
            />
            <button
              type="button"
              onClick={() => backFileRef.current?.click()}
              disabled={aadhaarBackUploading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
            >
              {aadhaarBackUploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              Upload back
            </button>
          </>
        ) : null}
      </div>
    </article>
  );
}

export function MissingOptionalStoreDocs({
  storeId,
  storeType,
  documents,
  onDocumentsChange,
}: Props) {
  const { docs, loaded } = useMerchantStoreDocumentRequirements(storeType);
  const modes = useMerchantDocVerificationModes();
  const missing = useMemo(
    () =>
      listMissingLegalDocs({
        documents,
        catalog: loaded ? docs : null,
        storeType,
      }).filter((item) => modeForLegalDocPrefix(item.prefix, modes) !== "disabled"),
    [documents, docs, loaded, storeType, modes]
  );

  if (missing.length === 0) return null;

  return (
    <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-[0_8px_30px_rgba(15,23,42,0.04)] sm:p-5">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
          <FilePlus2 className="h-4 w-4" aria-hidden />
        </span>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
            Add later
          </p>
          <h2 className="text-base font-semibold text-slate-900">
            Optional or skipped documents
          </h2>
          <p className="mt-0.5 text-[12px] text-slate-500">
            Add any document the store skipped during onboarding. PAN, GST and Aadhaar follow the same
            manual, auto, or hybrid verification used at signup.
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3">
        {missing.map((item) => (
          <MissingDocCard
            key={item.prefix}
            storeId={storeId}
            prefix={item.prefix}
            label={item.label}
            optional={item.optional}
            mode={modeForLegalDocPrefix(item.prefix, modes)}
            documents={documents}
            onDocumentsChange={onDocumentsChange}
          />
        ))}
      </div>
    </section>
  );
}
