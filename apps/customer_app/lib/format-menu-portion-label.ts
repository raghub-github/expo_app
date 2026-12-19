import { formatMenuSize } from "./menu-size-preset";

/** Strip trailing .00 from quantity labels already baked into names: "(1.00 plate)" → "(1 plate)". */
function stripTrailingZerosInLabel(label: string): string {
  return label.replace(/(\d+)\.0+\b/g, "$1");
}

/** "(7 inches)" / "(  7 inches )" → "( 7 inches )" — one space inside each bracket. */
function spacedQtyBrackets(label: string): string {
  return label.replace(/\(\s*([^)]+?)\s*\)/g, "( $1 )");
}

/** e.g. "Regular", "1500-1700 ml", "500 ml", "1 piece". */
export function formatMenuPortionLabel(
  sizeValue?: string | number | null,
  sizeUnit?: string | null,
  sizePreset?: string | null
): string | null {
  const portion = formatMenuSize(sizePreset, sizeValue, sizeUnit);
  return portion ? stripTrailingZerosInLabel(portion) : null;
}

/** GatiMitra-style: "Half ( 500 ml )", "Regular", "Coke ( 250 ml )". */
export function formatMenuOptionDisplayName(
  name: string,
  sizeValue?: string | null,
  sizeUnit?: string | null,
  sizePreset?: string | null
): string {
  const base = spacedQtyBrackets(stripTrailingZerosInLabel(String(name ?? "").trim()));
  const portion = formatMenuPortionLabel(sizeValue, sizeUnit, sizePreset);
  if (!portion) return base;
  if (!base) return portion;
  const portionLower = portion.toLowerCase();
  if (base.toLowerCase().includes(portionLower)) return base;
  if (/\(\s*[^)]+\s*\)\s*$/.test(base)) return base;
  return `${base} ( ${portion} )`;
}
