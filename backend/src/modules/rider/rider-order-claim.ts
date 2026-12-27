/**
 * The atomic rider claim of a food or parcel order: one conditional UPDATE on orders_core, used by
 * acceptFoodOrderForRider and acceptParcelOrderForRider (rider.orders.service.ts) inside their
 * accept transaction. The UPDATE sets the rider only while the order is still unassigned and still
 * claimable, so another rider's claim or a cancellation that commits first leaves it matching no
 * row, and the caller answers 409.
 *
 *   - food: orders_core.rider_id IS NULL, order_type food, and the orders_food row is not
 *     cancelled and its order_status is one of the dispatchable statuses of the configured accept
 *     flow (the accept pre-check's rule, evaluated again atomically with the claim);
 *   - parcel: orders_core.rider_id IS NULL and current_status is one of
 *     PARCEL_CLAIMABLE_CURRENT_STATUSES (the pre-check's statuses).
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { ordersCore } from "../../db/schema.js";

/** Parcel current_status values a rider may claim (pre-check and the atomic claim). */
export const PARCEL_CLAIMABLE_CURRENT_STATUSES = [
  "SEARCHING_RIDER",
  "PLACED",
  "CREATED",
  "READY_FOR_PICKUP",
] as const;

/** A drizzle database or transaction (PgTransaction extends PgDatabase). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ClaimDb = PgDatabase<PgQueryResultHKT, any, any>;

export type FoodClaimInput = {
  orderCoreId: number;
  riderId: number;
  /** order_status values the configured food accept flow dispatches (never empty in practice). */
  dispatchableStatuses: readonly string[];
  /** orders_core.current_status after the claim. */
  currentStatus: string;
  now: Date;
};

export type ParcelClaimInput = { orderCoreId: number; riderId: number; now: Date };

/** The food claim statement, unexecuted (tests read its SQL with `.toSQL()`). */
export function foodClaimStatement(db: ClaimDb, input: FoodClaimInput) {
  return db
    .update(ordersCore)
    .set({
      riderId: input.riderId,
      status: "accepted",
      currentStatus: input.currentStatus,
      actualPickupTime: null,
      updatedAt: input.now,
    })
    .where(
      and(
        eq(ordersCore.id, input.orderCoreId),
        isNull(ordersCore.riderId),
        eq(ordersCore.orderType, "food"),
        // W11-01: the pre-check's availability rule, re-evaluated atomically with the claim, so a
        // cancellation that commits between the pre-check and this UPDATE is never overwritten.
        sql`EXISTS (
          SELECT 1 FROM orders_food claim_f
          WHERE claim_f.order_id = orders_core.id
            AND claim_f.cancelled_at IS NULL
            AND claim_f.order_status IN ${[...input.dispatchableStatuses]}
        )`
      )
    )
    .returning({ id: ordersCore.id, orderId: ordersCore.orderId });
}

/**
 * Claims a food order for the rider. Returns the claimed row, or null when the order is no longer
 * claimable (already assigned, cancelled, or outside the dispatchable statuses). An empty status
 * list claims nothing (the accept pre-check, which filters on the same list, finds no order then).
 */
export async function claimFoodOrderForRider(
  db: ClaimDb,
  input: FoodClaimInput
): Promise<{ id: number; orderId: string | null } | null> {
  if (input.dispatchableStatuses.length === 0) return null;
  const [row] = await foodClaimStatement(db, input);
  return row ?? null;
}

/** The parcel claim statement, unexecuted. */
export function parcelClaimStatement(db: ClaimDb, input: ParcelClaimInput) {
  return db
    .update(ordersCore)
    .set({
      riderId: input.riderId,
      status: "accepted",
      currentStatus: "RIDER_ASSIGNED",
      updatedAt: input.now,
    })
    .where(
      and(
        eq(ordersCore.id, input.orderCoreId),
        isNull(ordersCore.riderId),
        // W11-01: same statuses as the pre-check, checked atomically with the claim (a
        // cancellation committed in between must not be overwritten).
        inArray(ordersCore.currentStatus, [...PARCEL_CLAIMABLE_CURRENT_STATUSES])
      )
    )
    .returning({ id: ordersCore.id });
}

/** Claims a parcel order for the rider. Returns the claimed row, or null when not claimable. */
export async function claimParcelOrderForRider(
  db: ClaimDb,
  input: ParcelClaimInput
): Promise<{ id: number } | null> {
  const [row] = await parcelClaimStatement(db, input);
  return row ?? null;
}
