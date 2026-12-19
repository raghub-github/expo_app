import { supabaseAdmin } from "@/lib/supabase/server";
import { resolvePartnerPipeline } from "@/lib/partner-orders-unify";
import {
  extractItemsArray,
  normalizeOrderItems,
  parseMerchantBillingBreakdown,
} from "@/lib/orderLineItems";
import { computeOrderItemQuantityCount } from "@/lib/merchantOrderFoodActions";
import { merchantFundedDiscountFromBilling, annotateMerchantItemsWithItemOffers, parseBillingSnapshot } from "@/lib/merchant-billing-discount";
import { merchantBillPartsFromItems, syncMerchantOrderLineDisplayAmounts } from "@/lib/merchant-order-item-display";
import {
  applyMerchantBaseToOrderItems,
  loadSnapshotsByOrderTexts,
  merchantMenuRupee,
} from "@/lib/merchant-visible-pricing";
import {
  loadCoreDbItemsByOrderTextIds,
  resolvePartnerOrderItems,
} from "@/lib/partnerFoodOrderItems";
import type { OrdersFoodRow } from "@/lib/types/food-orders";
import { parseMerchantInstructionsList } from "@/lib/merchant-order-instructions";
import {
  getRiderSelfieViewUrl,
  resolveRiderSelfieFromStored,
} from "@/lib/rider-selfie-url";
import { loadMerchantRiderUniformByOrderCoreIds } from "@/lib/merchant-food-orders/rider-uniform-feedback";
import { loadCustomerRiderUniformByOrderCoreIds } from "@/lib/merchant-food-orders/customer-post-delivery-feedback";

type CoreRow = Record<string, unknown>;
type FoodRow = Record<string, unknown>;

export type LoadStoreFoodOrdersOptions = {
  limit?: number;
  status?: string | null;
  ordersFoodId?: number;
  ordersCoreId?: number;
  formattedOrderId?: string | null;
  /** Skip heavy enrichment (customer counts, item snapshots, rider selfie DB lookups). */
  lightweight?: boolean;
};

function getDb() {
  if (!supabaseAdmin) throw new Error("Supabase admin client not configured");
  return supabaseAdmin;
}

export async function loadMerchantStoreFoodOrders(
  merchantStoreInternalId: number,
  options: LoadStoreFoodOrdersOptions = {},
): Promise<OrdersFoodRow[]> {
  const db = getDb();
  const limit = Math.min(options.limit ?? 200, 500);
  const status = options.status ?? null;
  const ordersFoodId = options.ordersFoodId ?? NaN;
  const ordersCoreId = options.ordersCoreId ?? NaN;
  const formattedOrderId = (options.formattedOrderId ?? "").trim();
  const lightweight = options.lightweight === true;

  const storeNameRow = await db
    .from("merchant_stores")
    .select("store_name")
    .eq("id", merchantStoreInternalId)
    .single();
  const defaultStoreName = (storeNameRow.data as { store_name?: string } | null)?.store_name ?? null;

    let coreRows: CoreRow[] = [];
    let foodByCoreId = new Map<number, FoodRow>();

    if (Number.isFinite(ordersFoodId)) {
      const { data: foodOne, error: foodErr } = await db.from('orders_food').select('*').eq('id', ordersFoodId).single();
      if (foodErr || !foodOne) {
        throw new Error("Order not found");
      }
      const f = foodOne as FoodRow;
      if (f.merchant_store_id != null && Number(f.merchant_store_id) !== merchantStoreInternalId) {
        const corePkCheck = Number(f.order_id);
        const { data: coreOwner } = await db
          .from("orders_core")
          .select("merchant_store_id")
          .eq("id", corePkCheck)
          .maybeSingle();
        if (!coreOwner || Number((coreOwner as { merchant_store_id?: number }).merchant_store_id) !== merchantStoreInternalId) {
          throw new Error("Store mismatch");
        }
      } else if (f.merchant_store_id == null) {
        const corePkCheck = Number(f.order_id);
        const { data: coreOwner } = await db
          .from("orders_core")
          .select("merchant_store_id")
          .eq("id", corePkCheck)
          .maybeSingle();
        if (!coreOwner || Number((coreOwner as { merchant_store_id?: number }).merchant_store_id) !== merchantStoreInternalId) {
          throw new Error("Store mismatch");
        }
      }
      const corePk = Number(f.order_id);
      const { data: coreOne } = await db.from('orders_core').select('*').eq('id', corePk).single();
      if (!coreOne) {
        throw new Error("Core order not found");
      }
      coreRows = [coreOne as CoreRow];
      foodByCoreId = new Map([[corePk, f]]);
    } else if (Number.isFinite(ordersCoreId)) {
      const { data: coreOne, error: cErr } = await db.from('orders_core').select('*').eq('id', ordersCoreId).single();
      if (cErr || !coreOne) {
        throw new Error("Order not found");
      }
      if (Number((coreOne as CoreRow).merchant_store_id) !== merchantStoreInternalId) {
        throw new Error("Store mismatch");
      }
      coreRows = [coreOne as CoreRow];
      const { data: foodOne } = await db
        .from('orders_food')
        .select('*')
        .eq('order_id', ordersCoreId)
        .maybeSingle();
      foodByCoreId = new Map();
      if (foodOne) foodByCoreId.set(ordersCoreId, foodOne as FoodRow);
    } else if (formattedOrderId) {
      const { data: coreOne } = await db
        .from('orders_core')
        .select('*')
        .eq('merchant_store_id', merchantStoreInternalId)
        .eq('formatted_order_id', formattedOrderId)
        .maybeSingle();
      if (coreOne) {
        const corePk = Number((coreOne as CoreRow).id);
        coreRows = [coreOne as CoreRow];
        const { data: foodOne } = await db
          .from('orders_food')
          .select('*')
          .eq('order_id', corePk)
          .maybeSingle();
        foodByCoreId = new Map();
        if (foodOne) foodByCoreId.set(corePk, foodOne as FoodRow);
      } else {
        const { data: foodOne, error: foodErr } = await db
          .from('orders_food')
          .select('*')
          .eq('merchant_store_id', merchantStoreInternalId)
          .eq('formatted_order_id', formattedOrderId)
          .maybeSingle();
        if (foodErr || !foodOne) {
          throw new Error("Order not found");
        }
        const f = foodOne as FoodRow;
        const corePk = Number(f.order_id);
        const { data: coreFromFood } = await db
          .from('orders_core')
          .select('*')
          .eq('id', corePk)
          .single();
        if (!coreFromFood) {
          throw new Error("Core order not found");
        }
        coreRows = [coreFromFood as CoreRow];
        foodByCoreId = new Map([[corePk, f]]);
      }
    } else {
      let q = db
        .from('orders_core')
        .select('*')
        .eq('merchant_store_id', merchantStoreInternalId)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (status) {
        if (status === 'all') {
          /* no filter */
        } else if (status === 'active') {
          q = q.in('status', ['assigned', 'accepted', 'reached_store', 'picked_up', 'in_transit']);
        } else {
          q = q.eq('status', status);
        }
      }

      const { data: cores, error: cErr } = await q;
      if (cErr) {
        console.error('[food-orders GET] orders_core:', cErr);
        throw new Error(cErr.message);
      }
      coreRows = (cores || []) as CoreRow[];

      const coreIds = coreRows.map((c) => Number(c.id)).filter((n) => Number.isFinite(n));
      foodByCoreId = new Map();
      if (coreIds.length > 0) {
        const { data: foods } = await db.from('orders_food').select('*').in('order_id', coreIds);
        for (const fr of foods || []) {
          const fk = Number((fr as FoodRow).order_id);
          if (Number.isFinite(fk)) foodByCoreId.set(fk, fr as FoodRow);
        }
      }
    }

    if (lightweight) {
      return coreRows.map((core) => {
        const coreId = Number(core.id);
        const food = foodByCoreId.get(coreId) ?? null;
        const coreStatus = String(core.status ?? "assigned");
        const currentSt = (core.current_status as string | null) ?? null;
        const riderPickedUpAt = (food?.rider_picked_up_at as string | null) ?? null;
        const uiStatus = resolvePartnerPipeline(
          food ? (food.order_status as string | null) : null,
          coreStatus,
          currentSt,
          riderPickedUpAt
        );
        const rawItems =
          food != null &&
          food.items != null &&
          Array.isArray(food.items) &&
          (food.items as unknown[]).length > 0
            ? food.items
            : core.items != null && extractItemsArray(core.items).length > 0
              ? core.items
              : [];
        const items = normalizeOrderItems(rawItems);

        return {
          ...(food || {}),
          id: food != null ? Number(food.id) : coreId,
          core_only: food == null,
          orders_food_row_id: food != null ? Number(food.id) : null,
          core_order_id: coreId,
          core_status: coreStatus,
          current_status: currentSt,
          order_id: coreId,
          merchant_store_id: Number(core.merchant_store_id),
          restaurant_name: (food?.restaurant_name as string | null) ?? defaultStoreName,
          formatted_order_id:
            (core.formatted_order_id as string) ?? (food?.formatted_order_id as string) ?? null,
          is_bulk_order: Boolean((core as Record<string, unknown>).is_bulk_order),
          order_status: uiStatus,
          created_at: String(food?.created_at ?? core.created_at),
          updated_at: String(food?.updated_at ?? core.updated_at),
          merchant_response_deadline_at:
            (food?.merchant_acceptance_deadline_at as string | null | undefined) ?? null,
          merchant_response_timeout_seconds:
            food?.merchant_acceptance_window_seconds != null
              ? Number(food.merchant_acceptance_window_seconds)
              : null,
          items,
        } as OrdersFoodRow;
      });
    }

    const customerIds = [
      ...new Set(coreRows.map((c) => c.customer_id).filter((x) => x != null).map((x) => Number(x))),
    ];
    const customerById = new Map<
      number,
      {
        full_name?: string | null;
        primary_mobile?: string | null;
        trust_score?: unknown;
        fraud_score?: unknown;
        risk_flag?: unknown;
      }
    >();
    if (customerIds.length > 0) {
      const { data: custs } = await db
        .from('customers')
        .select('id, full_name, primary_mobile, trust_score, fraud_score, risk_flag')
        .in('id', customerIds);
      for (const c of custs || []) {
        const row = c as {
          id: number;
          full_name?: string | null;
          primary_mobile?: string | null;
          trust_score?: unknown;
          fraud_score?: unknown;
          risk_flag?: unknown;
        };
        customerById.set(row.id, {
          full_name: row.full_name,
          primary_mobile: row.primary_mobile,
          trust_score: row.trust_score,
          fraud_score: row.fraud_score,
          risk_flag: row.risk_flag,
        });
      }
    }

    const customerOrderCountById = new Map<number, number>();
    const customerPlatformCountById = new Map<number, number>();
    if (customerIds.length > 0) {
      await Promise.all(
        customerIds.map(async (cid) => {
          try {
            const [{ count: storeCount }, { count: platformCount }] = await Promise.all([
              db
                .from('orders_core')
                .select('id', { count: 'exact', head: true })
                .eq('merchant_store_id', merchantStoreInternalId)
                .eq('customer_id', cid),
              db
                .from('orders_core')
                .select('id', { count: 'exact', head: true })
                .eq('customer_id', cid),
            ]);
            customerOrderCountById.set(cid, typeof storeCount === 'number' ? storeCount : 0);
            customerPlatformCountById.set(cid, typeof platformCount === 'number' ? platformCount : 0);
          } catch {
            customerOrderCountById.set(cid, 0);
            customerPlatformCountById.set(cid, 0);
          }
        })
      );
    }

    const storeOrdinalByKey = new Map<string, number>();
    const platformOrdinalByKey = new Map<string, number>();
    await Promise.all(
      coreRows
        .filter((c) => c.customer_id != null && c.created_at)
        .map(async (core) => {
          const cid = Number(core.customer_id);
          const createdAt = String(core.created_at);
          const storeKey = `s:${cid}:${createdAt}`;
          const platformKey = `p:${cid}:${createdAt}`;
          if (!storeOrdinalByKey.has(storeKey)) {
            try {
              const { count } = await db
                .from('orders_core')
                .select('id', { count: 'exact', head: true })
                .eq('merchant_store_id', merchantStoreInternalId)
                .eq('customer_id', cid)
                .lte('created_at', createdAt);
              storeOrdinalByKey.set(storeKey, typeof count === 'number' ? count : 0);
            } catch {
              storeOrdinalByKey.set(storeKey, 0);
            }
          }
          if (!platformOrdinalByKey.has(platformKey)) {
            try {
              const { count } = await db
                .from('orders_core')
                .select('id', { count: 'exact', head: true })
                .eq('customer_id', cid)
                .lte('created_at', createdAt);
              platformOrdinalByKey.set(platformKey, typeof count === 'number' ? count : 0);
            } catch {
              platformOrdinalByKey.set(platformKey, 0);
            }
          }
        })
    );

    const orderIdTexts = [
      ...new Set(
        coreRows
          .map((c) => String(c.order_id ?? '').trim())
          .filter((s) => s.length > 0)
      ),
    ];
    const rawItemsByOrderTextId = await loadCoreDbItemsByOrderTextIds(db, orderIdTexts);

    const snapshotsByOrderText = await loadSnapshotsByOrderTexts(
      db,
      orderIdTexts,
      merchantStoreInternalId
    );

    const riderIds = [
      ...new Set(coreRows.map((c) => c.rider_id).filter((x) => x != null).map((x) => Number(x))),
    ];
    const riderById = new Map<number, Record<string, unknown>>();
    const riderSelfieById = new Map<number, string | null>();
    if (riderIds.length > 0) {
      const { data: riders } = await db
        .from('riders')
        .select('id, name, mobile, selfie_url, status, city, lat, lon')
        .in('id', riderIds);
      for (const r of riders || []) {
        riderById.set(Number((r as { id: number }).id), r as Record<string, unknown>);
      }
      await Promise.all(
        riderIds.map(async (id) => {
          try {
            riderSelfieById.set(id, await getRiderSelfieViewUrl(id));
          } catch {
            const raw = (riderById.get(id) as { selfie_url?: string | null } | undefined)?.selfie_url;
            riderSelfieById.set(id, resolveRiderSelfieFromStored(raw));
          }
        })
      );
    }

    const coreIds = coreRows.map((c) => Number(c.id)).filter((id) => Number.isFinite(id));
    const uniformByCoreId = await loadMerchantRiderUniformByOrderCoreIds(db, coreIds);
    const customerUniformByCoreId = await loadCustomerRiderUniformByOrderCoreIds(db, coreIds);

    const pickupTokenByCoreId = new Map<
      number,
      { token: string | null; kot_number: string | null }
    >();
    if (coreIds.length > 0) {
      try {
        const { data: toks } = await db
          .from("order_pickup_tokens")
          .select("order_id, token, kot_number")
          .in("order_id", coreIds);
        for (const t of toks || []) {
          const row = t as {
            order_id: number;
            token: string | null;
            kot_number: string | null;
          };
          const oid = Number(row.order_id);
          if (!Number.isFinite(oid)) continue;
          pickupTokenByCoreId.set(oid, {
            token: row.token != null ? String(row.token) : null,
            kot_number: row.kot_number != null ? String(row.kot_number) : null,
          });
        }
      } catch (tokErr) {
        console.warn("[loadMerchantStoreFoodOrders] order_pickup_tokens:", tokErr);
      }
    }

    const ordersWithDetails = await Promise.all(
      coreRows.map(async (core) => {
        const coreId = Number(core.id);
        const food = foodByCoreId.get(coreId) ?? null;
        const coreStatus = String(core.status ?? 'assigned');
        const currentSt = (core.current_status as string | null) ?? null;
        const riderPickedUpAt = (food?.rider_picked_up_at as string | null) ?? null;
        const uiStatus = resolvePartnerPipeline(
          food ? (food.order_status as string | null) : null,
          coreStatus,
          currentSt,
          riderPickedUpAt
        );

        let items = resolvePartnerOrderItems(core, food, rawItemsByOrderTextId);
        const textOrderId = String(core.order_id ?? '').trim();
        const snaps = textOrderId ? snapshotsByOrderText.get(textOrderId) ?? [] : [];
        const allCtmFrozen =
          items.length > 0 && items.every((it) => it.ctmFromSnapshot === true);

        if (!allCtmFrozen) {
          const { items: merchantMapped } = applyMerchantBaseToOrderItems(
            items.map((it) => ({
              ...it,
              qty: it.quantity,
              price: it.total,
              total: it.total,
              base_amount: it.baseAmount,
              baseAmount: it.baseAmount,
              customizations_total: it.customizationsTotal,
              customizationsTotal: it.customizationsTotal,
              customization_lines: it.customizationLines,
              customizationLines: it.customizationLines,
            })),
            snaps
          );
          items = items.map((it, i) => {
            const m = merchantMapped[i];
            if (!m) return it;
            const qty = Math.max(1, it.quantity || 1);
            const lineTotal = Number(m.total ?? m.price ?? it.total);
            const oldBase =
              Number(it.baseAmount) > 0.005
                ? Number(it.baseAmount)
                : Number(it.capturedBaseAmount) > 0.005
                  ? Number(it.capturedBaseAmount)
                  : 0;
            const oldCust =
              Number(it.customizationsTotal) > 0.005
                ? Number(it.customizationsTotal)
                : Number(it.capturedAddonAmount) > 0.005
                  ? Number(it.capturedAddonAmount)
                  : 0;
            const oldLine =
              oldBase + oldCust > 0.005 ? oldBase + oldCust : Number(it.total) || lineTotal;
            const factor = oldLine > 0.005 ? lineTotal / oldLine : 1;
            const newBase = merchantMenuRupee(oldBase * factor);
            const newCust = merchantMenuRupee(oldCust * factor);
            const finalLine = merchantMenuRupee(newBase + newCust) || lineTotal;
            return {
              ...it,
              baseAmount: newBase > 0.005 ? newBase : it.baseAmount,
              customizationsTotal: newCust > 0.005 ? newCust : it.customizationsTotal,
              capturedBaseAmount:
                it.capturedBaseAmount != null
                  ? merchantMenuRupee(Number(it.capturedBaseAmount) * factor)
                  : undefined,
              capturedAddonAmount:
                it.capturedAddonAmount != null
                  ? merchantMenuRupee(Number(it.capturedAddonAmount) * factor)
                  : undefined,
              customizationLines: it.customizationLines?.map((l) => ({
                ...l,
                amount: merchantMenuRupee((Number(l.amount) || 0) * factor),
              })),
              total: finalLine,
              price: finalLine / qty,
            };
          });
        } else {
          // Merchant-app / partnersite parity: frozen CTM lines display net CTM.
          items = items.map((it) => {
            const qty = Math.max(1, it.quantity || 1);
            const gross = Number(it.catalogLineTotal ?? it.total) || 0;
            const net = Number(it.netLineTotal ?? gross) || gross;
            return {
              ...it,
              total: net,
              price: net / qty,
            };
          });
        }

        const billingSnapEarly = parseBillingSnapshot(core.billing_snapshot);
        if (!allCtmFrozen) {
          type AnnotatedLine = {
            catalog_line_total?: number;
            net_line_total?: number;
            offer_discount?: number;
            offer_label?: string | null;
            is_item_promo?: boolean;
            applied_offer_type?: string | null;
          };
          const annotated = annotateMerchantItemsWithItemOffers(
            items.map((it) => ({
              price: Number(it.total) || Number(it.price) || 0,
              menu_item_id: it.menuItemId ?? null,
              name: it.name,
              offer_label: it.offerLabel ?? null,
              offer_discount: it.offerDiscount,
              catalog_line_total: it.catalogLineTotal,
              net_line_total: it.netLineTotal,
              is_item_promo: it.isItemPromo,
              applied_offer_type: it.appliedOfferType ?? null,
            })),
            billingSnapEarly
          ) as AnnotatedLine[];
          // Keep merchant-mapped `total`/`price` (partnersite food-orders parity).
          // Annotation only attaches catalog/net/offer metadata for strike-through UI.
          items = items.map((it, i) => {
            const a = annotated[i];
            if (!a) return it;
            return {
              ...it,
              catalogLineTotal: a.catalog_line_total,
              netLineTotal: a.net_line_total,
              offerDiscount: a.offer_discount,
              offerLabel: a.offer_label,
              isItemPromo: a.is_item_promo,
              appliedOfferType: a.applied_offer_type ?? it.appliedOfferType,
            };
          });
        } else {
          items = syncMerchantOrderLineDisplayAmounts(items);
        }

        const riderId = core.rider_id != null ? Number(core.rider_id) : null;
        const riderDetails = riderId != null ? riderById.get(riderId) ?? null : null;

        const custId = core.customer_id != null ? Number(core.customer_id) : null;
        const cust = custId != null ? customerById.get(custId) : null;
        const customerScores =
          cust != null
            ? {
                trust_score: cust.trust_score as number | null | undefined,
                fraud_score: cust.fraud_score as number | null | undefined,
                risk_flag: cust.risk_flag as string | null | undefined,
              }
            : null;

        const foodTotalRaw = food != null ? food.food_items_total_value : null;
        const coreGrandRaw = core.grand_total ?? core.item_total;
        const pricingTotal =
          foodTotalRaw != null && foodTotalRaw !== ''
            ? Number(foodTotalRaw)
            : coreGrandRaw != null && coreGrandRaw !== ''
              ? Number(coreGrandRaw)
              : null;
        const customerPricing = parseMerchantBillingBreakdown(core, pricingTotal);
        const billingSnap = billingSnapEarly;
        const merchantDiscount = merchantFundedDiscountFromBilling(billingSnap);
        const merchantSubtotal = items.reduce((s, it) => s + (Number(it.total) || 0), 0);
        const ctmNetSum = items.reduce(
          (s, it) => s + (Number(it.netLineTotal ?? it.total) || 0),
          0
        );
        const precisionFromCore = Math.max(
          0,
          Number((core as { merchant_precision_discount?: unknown }).merchant_precision_discount) || 0
        );
        const resolvedDisc = allCtmFrozen ? precisionFromCore : merchantDiscount;
        const resolvedTotal = allCtmFrozen
          ? Math.max(0, ctmNetSum - 0 + (customerPricing.packaging || 0))
          : 0;
        const frozenCtm = Number((core as { total_ctm?: unknown }).total_ctm);
        const bill = merchantBillPartsFromItems(items, {
          subtotal: merchantSubtotal,
          packaging: customerPricing.packaging,
          discount: resolvedDisc,
          total: Number.isFinite(frozenCtm) && frozenCtm > 0 ? frozenCtm : resolvedTotal,
        });
        const pricing = {
          subtotal: bill.itemsSubtotal,
          packaging: bill.packaging,
          taxes: 0,
          discount: resolvedDisc,
          total: bill.total,
        };
        const displayItemCount = computeOrderItemQuantityCount({
          items,
          food_items_count: food?.food_items_count != null ? Number(food.food_items_count) : null,
        });

        const merged = {
          ...(food || {}),
          id: food != null ? Number(food.id) : coreId,
          core_only: food == null,
          orders_food_row_id: food != null ? Number(food.id) : null,
          core_order_id: coreId,
          core_status: coreStatus,
          current_status: currentSt,
          order_type: core.order_type,
          order_id: coreId,
          merchant_store_id: Number(core.merchant_store_id),
          merchant_parent_id: core.merchant_parent_id != null ? Number(core.merchant_parent_id) : null,
          restaurant_name: (food?.restaurant_name as string | null) ?? defaultStoreName,
          restaurant_phone: (food?.restaurant_phone as string | null) ?? null,
          preparation_time_minutes:
            food?.preparation_time_minutes != null ? Number(food.preparation_time_minutes) : null,
          prep_ready_by_at:
            (food?.prep_ready_by_at as string | null) ??
            ((core as Record<string, unknown>).prep_ready_by_at as string | null) ??
            null,
          prep_time_source: (food?.prep_time_source as string | null) ?? null,
          prep_delay_minutes:
            food?.prep_delay_minutes != null ? Number(food.prep_delay_minutes) : 0,
          prepared_late_minutes:
            food?.prepared_late_minutes != null ? Number(food.prepared_late_minutes) : null,
          estimated_delivery_time: (core.estimated_delivery_time as string | null) ?? null,
          food_items_count: displayItemCount,
          display_item_count: displayItemCount,
          food_items_total_value: bill.total,
          customer_paid_total: pricingTotal ?? customerPricing.total,
          total_ctm:
            core.total_ctm != null && core.total_ctm !== ''
              ? Number(core.total_ctm)
              : bill.total,
          merchant_precision_discount: precisionFromCore,
          requires_utensils: food?.requires_utensils ?? null,
          is_fragile: food?.is_fragile ?? false,
          is_high_value: food?.is_high_value ?? false,
          veg_non_veg: food?.veg_non_veg ?? null,
          delivery_instructions: (food?.delivery_instructions as string | null) ?? null,
          merchant_instructions_list: parseMerchantInstructionsList(
            food?.merchant_instructions_list ??
              (core as Record<string, unknown>).merchant_instructions_list
          ),
          customer_id: custId,
          customer_name:
            (food?.customer_name as string | null) ??
            cust?.full_name ??
            ((core as Record<string, unknown>).customer_name as string | null) ??
            ((core as Record<string, unknown>).order_for_name as string | null) ??
            ((core as Record<string, unknown>).contact_person_name as string | null) ??
            null,
          customer_phone: (food?.customer_phone as string | null) ?? cust?.primary_mobile ?? null,
          customer_email: (food?.customer_email as string | null) ?? null,
          customer_order_count: custId != null ? customerOrderCountById.get(custId) ?? null : null,
          customer_platform_order_count:
            custId != null ? customerPlatformCountById.get(custId) ?? null : null,
          customer_store_order_ordinal:
            custId != null && core.created_at
              ? storeOrdinalByKey.get(`s:${custId}:${String(core.created_at)}`) ?? null
              : null,
          customer_platform_order_ordinal:
            custId != null && core.created_at
              ? platformOrdinalByKey.get(`p:${custId}:${String(core.created_at)}`) ?? null
              : null,
          merchant_rider_in_uniform: uniformByCoreId.get(coreId) ?? null,
          customer_packaging_feedback:
            (food?.customer_packaging_feedback as string | null) ?? null,
          customer_rider_in_uniform: customerUniformByCoreId.get(coreId) ?? null,
          rider_id: riderId,
          rider_name: (riderDetails?.name as string | null) ?? (food?.rider_name as string | null) ?? null,
          rider_phone: (riderDetails?.mobile as string | null) ?? (food?.rider_phone as string | null) ?? null,
          rider_details: riderDetails
            ? {
                id: Number(riderDetails.id),
                name: riderDetails.name as string,
                mobile: riderDetails.mobile as string,
                selfie_url:
                  (riderId != null ? riderSelfieById.get(riderId) : null) ??
                  resolveRiderSelfieFromStored(riderDetails.selfie_url as string | null),
                status: riderDetails.status as string | undefined,
                city: riderDetails.city as string | null,
                lat: riderDetails.lat != null ? Number(riderDetails.lat) : null,
                lon: riderDetails.lon != null ? Number(riderDetails.lon) : null,
              }
            : null,
          drop_address_raw: (core.drop_address_raw as string) ?? null,
          drop_address_normalized: (core.drop_address_normalized as string) ?? null,
          distance_km:
            core.distance_km != null && core.distance_km !== ''
              ? Number(core.distance_km)
              : null,
          eta_seconds:
            core.eta_seconds != null && core.eta_seconds !== ''
              ? Number(core.eta_seconds)
              : null,
          formatted_order_id: (core.formatted_order_id as string) ?? (food?.formatted_order_id as string) ?? null,
          is_bulk_order: Boolean((core as Record<string, unknown>).is_bulk_order),
          merchant_response_deadline_at:
            (food?.merchant_acceptance_deadline_at as string | null | undefined) ?? null,
          merchant_response_timeout_seconds:
            food?.merchant_acceptance_window_seconds != null
              ? Number(food.merchant_acceptance_window_seconds)
              : null,
          order_status: uiStatus,
          accepted_at: (food?.accepted_at as string | null) ?? null,
          preparing_at: (food?.preparing_at as string | null) ?? null,
          prepared_at: (food?.prepared_at as string | null) ?? null,
          dispatched_at: (food?.dispatched_at as string | null) ?? null,
          delivered_at: (food?.delivered_at as string | null) ?? null,
          cancelled_at: (food?.cancelled_at as string | null) ?? (core.cancelled_at as string | null) ?? null,
          rejected_reason: (food?.rejected_reason as string | null) ?? null,
          accepted_by_label: (food?.accepted_by_label as string | null) ?? null,
          acceptance_source: (food?.acceptance_source as string | null) ?? null,
          cancelled_by_label: (food?.cancelled_by_label as string | null) ?? null,
          cancelled_by: (food?.cancelled_by as string | null) ?? (core.cancelled_by as string | null) ?? null,
          cancelled_by_type: (food?.cancelled_by_type as string | null) ?? (core.cancelled_by_type as string | null) ?? null,
          cancellation_details: food?.cancellation_details ?? core.cancellation_details ?? null,
          pickup_otp:
            (food?.pickup_otp as string | null) ??
            ((core as Record<string, unknown>).pickup_otp as string | null) ??
            null,
          pickup_token: pickupTokenByCoreId.get(coreId)?.token ?? null,
          kot_number: pickupTokenByCoreId.get(coreId)?.kot_number ?? null,
          payment_method:
            ((core as Record<string, unknown>).payment_method as string | null) ??
            (food?.payment_method as string | null) ??
            null,
          delivery_type:
            ((core as Record<string, unknown>).delivery_type as string | null) ??
            (food?.delivery_type as string | null) ??
            null,
          created_at: String(food?.created_at ?? core.created_at),
          updated_at: String(food?.updated_at ?? core.updated_at),
          items,
          item_total: core.item_total != null ? Number(core.item_total) : null,
          addon_total: core.addon_total != null ? Number(core.addon_total) : null,
          grand_total: core.grand_total != null ? Number(core.grand_total) : null,
          pricing,
          customer_scores: customerScores,
        };

        return merged;
      })
    );


  return ordersWithDetails as unknown as OrdersFoodRow[];
}
