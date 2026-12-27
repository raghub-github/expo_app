/**
 * Which commission prices the item options sheet (GET .../menu/items/:itemId/full-config
 * and the rank 13 batch route).
 *
 * MENU_FULL_CONFIG_COMMISSION:
 *   - unset or anything else: "display" - the previous behaviour, kept until the owner
 *     confirms the change (question Q2 in docs/redis-integration/WAVE3_DISCOVERY.md §9).
 *     The display resolver is poll-based, so for a short time after a commission change
 *     the options sheet can price with the old percent while the menu uses the new one.
 *   - "menu": the authoritative percent the menu itself uses (getMenuPriceInputs), so
 *     item and menu prices always agree.
 */
import { resolveStoreCommission } from "../commission/commission.resolver.js";

export type FullConfigCommissionSource = "display" | "menu";

export function fullConfigCommissionSource(): FullConfigCommissionSource {
  return (process.env.MENU_FULL_CONFIG_COMMISSION ?? "").trim().toLowerCase() === "menu" ? "menu" : "display";
}

/** Commission percent for the options sheet; `menuPercent` is the menu's own (authoritative) value. */
export async function fullConfigCommissionPercent(storePk: number, menuPercent: number): Promise<number> {
  if (fullConfigCommissionSource() === "menu") return menuPercent;
  const commission = await resolveStoreCommission(storePk);
  return commission.percent;
}
