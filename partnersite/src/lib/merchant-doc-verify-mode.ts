export type MerchantDocVerifyMode = 'manual' | 'auto' | 'hybrid' | 'disabled';
export type MerchantDocVerifyState = 'idle' | 'verifying' | 'verified' | 'failed' | 'manual';

export function isElectronicVerifyMode(mode: string): boolean {
  return mode === 'auto' || mode === 'hybrid';
}

export function uploadAllowedForVerifyMode(mode: string, state: MerchantDocVerifyState): boolean {
  if (!isElectronicVerifyMode(mode)) return true;
  return state === 'manual' || state === 'failed';
}

export function electronicDocKindForPrefix(prefix: string): 'pan' | 'gstin' | 'aadhaar' | null {
  if (prefix === 'pan') return 'pan';
  if (prefix === 'gst') return 'gstin';
  if (prefix === 'aadhaar') return 'aadhaar';
  return null;
}

export function modeForLegalDocPrefix(
  prefix: string,
  modes: Record<string, string>
): MerchantDocVerifyMode {
  if (prefix === 'pan') return asMode(modes.pan);
  if (prefix === 'gst') return asMode(modes.gstin);
  if (prefix === 'aadhaar') return asMode(modes.aadhaar_digilocker || modes.aadhaar);
  return 'manual';
}

function asMode(raw: string | undefined): MerchantDocVerifyMode {
  if (raw === 'auto' || raw === 'hybrid' || raw === 'disabled' || raw === 'manual') return raw;
  return 'manual';
}

export function normalizeLaterAddNumber(prefix: string, value: string): string {
  if (prefix === 'pan') return value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10);
  if (prefix === 'gst') return value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 15);
  if (prefix === 'aadhaar') return value.replace(/\D/g, '').slice(0, 12);
  return value;
}

export function laterAddNumberFormatError(prefix: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    if (prefix === 'pan' || prefix === 'gst' || prefix === 'aadhaar') {
      return prefix === 'aadhaar'
        ? 'Enter the 12-digit Aadhaar number'
        : prefix === 'gst'
          ? 'Enter the 15-character GSTIN'
          : 'Enter the 10-character PAN';
    }
    return 'Enter the document number';
  }
  if (prefix === 'pan') {
    return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(trimmed.replace(/\s/g, '').toUpperCase())
      ? ''
      : 'Invalid PAN. Format: 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F)';
  }
  if (prefix === 'gst') {
    const s = trimmed.replace(/\s/g, '').toUpperCase();
    if (s.length !== 15) {
      return `GSTIN must be 15 characters. Currently ${s.length}.`;
    }
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(s)) {
      return 'Invalid GSTIN. Use 2 digit state + 5 letter PAN + 4 digits + 1 letter + entity + Z + 1 char. Letters and digits cannot be swapped (for example O vs 0).';
    }
    return '';
  }
  if (prefix === 'aadhaar') {
    return /^\d{12}$/.test(trimmed.replace(/\s/g, ''))
      ? ''
      : 'Invalid Aadhaar. Must be exactly 12 digits';
  }
  return '';
}

export function friendlyLaterAddVerifyError(prefix: string, error: string): string {
  const raw = error.trim();
  if (prefix === 'gst' && /doesn't exist|does not exist|invalid gstin/i.test(raw)) {
    return 'This GSTIN was not found. Check that it matches the PAN inside the GSTIN, then retry or upload the certificate.';
  }
  return raw || 'Document could not be verified.';
}

export function partnerDigilockerRedirectUrl(): string {
  if (typeof window === 'undefined') {
    return 'https://partner.gatimitra.com/auth/digilocker-return';
  }
  try {
    const u = new URL('/auth/digilocker-return', window.location.origin);
    u.protocol = 'https:';
    u.searchParams.set('return', window.location.href);
    return u.toString();
  } catch {
    return 'https://partner.gatimitra.com/auth/digilocker-return';
  }
}
