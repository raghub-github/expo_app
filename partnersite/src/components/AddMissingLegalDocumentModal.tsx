'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import type { MerchantDocumentPrefix } from '@/lib/merchantLicenseExpiry';
import {
  PARTNER_ADDABLE_DOC_LABELS,
  partnerDocRequiresExpiry,
} from '@/lib/merchant-missing-legal-docs';
import {
  electronicDocKindForPrefix,
  isElectronicVerifyMode,
  friendlyLaterAddVerifyError,
  laterAddNumberFormatError,
  modeForLegalDocPrefix,
  normalizeLaterAddNumber,
  partnerDigilockerRedirectUrl,
  uploadAllowedForVerifyMode,
  type MerchantDocVerifyState,
} from '@/lib/merchant-doc-verify-mode';
import {
  navigateDigilockerPopup,
  openDigilockerLoadingPopup,
} from '@/components/onboarding/DigilockerConsentSheet';

type Props = {
  open: boolean;
  storeId: string;
  prefix: MerchantDocumentPrefix | null;
  onClose: () => void;
  onUploaded: () => void | Promise<void>;
};

export function AddMissingLegalDocumentModal({
  open,
  storeId,
  prefix,
  onClose,
  onUploaded,
}: Props) {
  const [number, setNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [backFile, setBackFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [modes, setModes] = useState<Record<string, string>>({});
  const [verifyState, setVerifyState] = useState<MerchantDocVerifyState>('idle');
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const backRef = useRef<HTMLInputElement | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    if (!open) return;
    fetch('/api/onboarding/verification-modes', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        if (d?.modes && typeof d.modes === 'object') setModes(d.modes as Record<string, string>);
      })
      .catch(() => {});
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [open]);

  if (!open || !prefix) return null;

  const label = PARTNER_ADDABLE_DOC_LABELS[prefix];
  const needsExpiry = partnerDocRequiresExpiry(prefix);
  const mode = modeForLegalDocPrefix(prefix, modes);
  const electronic = isElectronicVerifyMode(mode);
  const docKind = electronicDocKindForPrefix(prefix);
  const showUpload = uploadAllowedForVerifyMode(mode, verifyState) && verifyState !== 'verified';

  const uploadOne = async (chosen: File, side?: 'front' | 'back') => {
    const form = new FormData();
    form.append('storeId', storeId);
    form.append('docType', prefix);
    form.append('file', chosen);
    if (number.trim()) form.append('document_number', number.trim());
    if (expiry) form.append('expiry_date', expiry);
    if (prefix === 'aadhaar') form.append('side', side === 'back' ? 'back' : 'front');
    form.append('first_upload', '1');
    const res = await fetch('/api/merchant/store-documents/upload', {
      method: 'POST',
      body: form,
      credentials: 'include',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data?.error === 'string' ? data.error : 'Document upload failed');
    }
  };

  const finishVerified = async () => {
    setVerifyState('verified');
    toast.success(`${label} verified`);
    await onUploaded();
  };

  const startAadhaarPoll = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    const startedAt = Date.now();
    const tick = async () => {
      const res = await fetch(
        `/api/onboarding/verify-document/status?storeId=${encodeURIComponent(storeId)}&docKind=aadhaar`,
        { credentials: 'include' }
      );
      const data = await res.json().catch(() => ({}));
      if (!data?.verified) return;
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
      if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
      popupRef.current = null;
      await finishVerified();
    };
    void tick();
    pollRef.current = setInterval(() => {
      if (Date.now() - startedAt > 3 * 60_000) {
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = null;
        setVerifyState('failed');
        setVerifyError('DigiLocker verification timed out. You can upload images instead.');
        return;
      }
      void tick();
    }, 2_500);
  };

  const verifyNow = async () => {
    if (!docKind) return;
    const formatError = laterAddNumberFormatError(prefix, number);
    if (formatError) {
      toast.error(formatError);
      return;
    }
    setVerifyState('verifying');
    setVerifyError(null);
    try {
      if (docKind === 'aadhaar') popupRef.current = openDigilockerLoadingPopup();
      const body: Record<string, unknown> = { storeId, docKind };
      if (docKind === 'pan') body.pan = number.trim().toUpperCase();
      if (docKind === 'gstin') body.gstin = number.trim().toUpperCase();
      if (docKind === 'aadhaar') body.redirectUrl = partnerDigilockerRedirectUrl();
      const res = await fetch('/api/onboarding/verify-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.outcome === 'verified') {
        if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
        popupRef.current = null;
        await finishVerified();
        return;
      }
      if (data?.outcome === 'digilocker' && data?.url) {
        popupRef.current = navigateDigilockerPopup(popupRef.current, String(data.url));
        startAadhaarPoll();
        return;
      }
      if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
      popupRef.current = null;
      if (data?.outcome === 'manual') {
        setVerifyState('manual');
        toast.message(`${label} queued for manual verification. Upload the file if you have it.`);
        return;
      }
      const err = friendlyLaterAddVerifyError(prefix, String(data?.error || 'Document could not be verified.'));
      setVerifyState('failed');
      setVerifyError(err);
      toast.error(err);
    } catch {
      if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
      popupRef.current = null;
      setVerifyState('failed');
      setVerifyError('Verification service is temporarily unavailable.');
      toast.error('Verification failed');
    }
  };

  const submit = async () => {
    if (verifyState === 'verified') {
      onClose();
      return;
    }
    if (electronic && !showUpload) {
      toast.error(`Verify the ${label} first`);
      return;
    }
    if (!number.trim()) {
      toast.error(`Enter the ${label} number`);
      return;
    }
    if (!file) {
      toast.error('Choose a document file');
      return;
    }
    if (needsExpiry && !expiry) {
      toast.error('Expiry date is required');
      return;
    }
    setSaving(true);
    try {
      await uploadOne(file, prefix === 'aadhaar' ? 'front' : undefined);
      if (prefix === 'aadhaar' && backFile) await uploadOne(backFile, 'back');
      toast.success(`${label} uploaded. GatiMitra will verify it.`);
      await onUploaded();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Document upload failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Add {label}</h2>
            <p className="text-xs text-gray-500">
              This document was optional or skipped during onboarding. Use the same verify or upload rules as signup.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-gray-500 hover:bg-gray-100" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3 px-4 py-4">
          <label className="block text-xs font-medium text-gray-700">
            Document number
            <input
              type="text"
              value={number}
              onChange={(e) => {
                setNumber(normalizeLaterAddNumber(prefix, e.target.value));
                setVerifyState('idle');
                setVerifyError(null);
              }}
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
          {electronic && docKind ? (
            <div className="space-y-2">
              {verifyState !== 'verified' ? (
                <button
                  type="button"
                  onClick={() => void verifyNow()}
                  disabled={verifyState === 'verifying' || !!laterAddNumberFormatError(prefix, number)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {verifyState === 'verifying' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {verifyState === 'verifying'
                    ? docKind === 'aadhaar'
                      ? 'Starting DigiLocker…'
                      : 'Verifying…'
                    : docKind === 'gstin'
                      ? 'Verify GSTIN'
                      : docKind === 'aadhaar'
                        ? 'Verify with DigiLocker'
                        : 'Verify PAN'}
                </button>
              ) : (
                <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
                  {label} verified automatically
                </p>
              )}
              {verifyState === 'failed' ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {verifyError || `${label} verification failed.`} You can upload the document instead.
                </p>
              ) : null}
              {mode === 'hybrid' && verifyState === 'idle' ? (
                <p className="text-xs text-slate-500">
                  Verify the number first. File upload appears if automatic verification fails.
                </p>
              ) : null}
            </div>
          ) : null}
          {showUpload ? (
            <div>
              <p className="text-xs font-medium text-gray-700">{prefix === 'aadhaar' ? 'Front file' : 'File'}</p>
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
                {file ? file.name : 'Choose file'}
              </button>
            </div>
          ) : null}
          {prefix === 'aadhaar' && showUpload ? (
            <div>
              <p className="text-xs font-medium text-gray-700">Back file (optional)</p>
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
                {backFile ? backFile.name : 'Choose back file'}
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
            disabled={saving || verifyState === 'verifying'}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {verifyState === 'verified' ? 'Done' : showUpload ? 'Upload' : 'Verify to continue'}
          </button>
        </div>
      </div>
    </div>
  );
}
