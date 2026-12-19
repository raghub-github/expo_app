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

function blankToNull(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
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

/** Customer-app style: "Veg Momo Platter ( 8 Pieces )". */
export function formatMenuItemNameWithPortion(
  name: string,
  sizePreset?: unknown,
  sizeValue?: string | number | null,
  sizeUnit?: string | null
): string {
  const base = String(name ?? "").trim();
  const portion = formatMenuSize(sizePreset, sizeValue, sizeUnit);
  if (!portion) return base;
  if (!base) return portion;
  if (base.toLowerCase().includes(portion.toLowerCase())) return base;
  if (/\(\s*[^)]+\s*\)\s*$/.test(base)) return base;
  return `${base} ( ${portion} )`;
}

/** Split trailing "( 8 Pieces )" / "(2 Pc)" off the item title. */
export function splitTrailingPortionFromName(name: string): {
  title: string;
  portionFromName: string | null;
} {
  const raw = String(name ?? "").trim();
  if (!raw) return { title: "Item", portionFromName: null };
  const m = raw.match(/^(.*?)\s*\(\s*([^)]+?)\s*\)\s*$/);
  if (!m) return { title: raw, portionFromName: null };
  const title = m[1]?.trim() || raw;
  const portionFromName = m[2]?.trim() || null;
  if (!portionFromName) return { title: raw, portionFromName: null };
  return { title, portionFromName };
}

/** Title without portion + separate portion label for a second-line UI. */
export function resolveMenuItemTitleAndPortion(
  name: string,
  sizePreset?: unknown,
  sizeValue?: string | number | null,
  sizeUnit?: string | null
): { title: string; portion: string | null } {
  const { title, portionFromName } = splitTrailingPortionFromName(name);
  const menuPortion = formatMenuSize(sizePreset, sizeValue, sizeUnit);
  if (menuPortion) return { title, portion: menuPortion };
  if (portionFromName) return { title, portion: portionFromName };
  return { title, portion: null };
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
