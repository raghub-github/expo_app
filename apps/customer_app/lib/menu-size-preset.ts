/**
 * Optional size labels for menu items, variants, and add-on options.
 * NULL / MANUAL keeps existing numeric size + unit behavior.
 */

export const SIZE_PRESET_VALUES = ["REGULAR", "STANDARD", "PREMIUM"] as const;
export type SizePreset = (typeof SIZE_PRESET_VALUES)[number];
export type SizeMode = "MANUAL" | SizePreset;

const PRESET_SET = new Set<string>(SIZE_PRESET_VALUES);

const PRESET_LABEL: Record<SizePreset, string> = {
  REGULAR: "Regular",
  STANDARD: "Standard",
  PREMIUM: "Premium",
};

export function parseSizePreset(value: unknown): SizePreset | null {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (PRESET_SET.has(upper)) return upper as SizePreset;
  const lower = raw.toLowerCase();
  if (lower === "regular") return "REGULAR";
  if (lower === "standard") return "STANDARD";
  if (lower === "premium") return "PREMIUM";
  return null;
}

export function sizePresetLabel(preset: SizePreset | null | undefined): string | null {
  if (!preset) return null;
  return PRESET_LABEL[preset] ?? null;
}

export function sizeModeFromPreset(preset: unknown): SizeMode {
  return parseSizePreset(preset) ?? "MANUAL";
}

/** "1.00" → "1", "250.50" → "250.5", non-numeric kept as-is. */
function formatSizeValue(value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
  return String(parseFloat(n.toFixed(6)));
}

function formatPieceCount(value: string, unitLower: string): string | null {
  if (unitLower !== "piece" && unitLower !== "pieces" && unitLower !== "pc" && unitLower !== "pcs") {
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const count = Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : n;
  const label = Math.abs(count) === 1 ? "Piece" : "Pieces";
  return `${formatSizeValue(String(count))} ${label}`;
}

function blankToNull(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

/** Prefer preset label; otherwise size + unit (legacy). */
export function formatMenuSize(
  sizePreset?: unknown,
  sizeValue?: string | number | null,
  sizeUnit?: string | null
): string | null {
  const label = sizePresetLabel(parseSizePreset(sizePreset));
  if (label) return label;
  const v = sizeValue != null ? String(sizeValue).trim() : "";
  const u = sizeUnit != null ? String(sizeUnit).trim() : "";
  if (v && u) {
    const uLower = u.toLowerCase();
    const pieceLabel = formatPieceCount(v, uLower);
    if (pieceLabel) return pieceLabel;
    if (v.toLowerCase().endsWith(uLower)) {
      const numericPart = v.slice(0, v.length - u.length).trim();
      const compact = formatSizeValue(numericPart || v);
      return numericPart ? `${compact}${u}` : compact;
    }
    return `${formatSizeValue(v)} ${u}`;
  }
  if (v) return formatSizeValue(v);
  if (u) return u;
  return null;
}

export type NormalizedSizeWrite = {
  size_preset: SizePreset | null;
  size_value: string | null;
  size_unit: string | null;
};

/**
 * When a preset is selected, clear manual size/unit so data is unambiguous.
 * MANUAL / null keeps the provided size + unit.
 */
export function normalizeSizeWrite(input: {
  size_preset?: unknown;
  size_value?: unknown;
  size_unit?: unknown;
}): NormalizedSizeWrite {
  const preset = parseSizePreset(input.size_preset);
  if (preset) {
    return { size_preset: preset, size_value: null, size_unit: null };
  }
  return {
    size_preset: null,
    size_value: blankToNull(input.size_value),
    size_unit: blankToNull(input.size_unit),
  };
}

export function numericSizeOrNull(value: string | null): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
