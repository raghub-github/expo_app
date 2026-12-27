/**
 * Customer subscription plans (GMitra Plus) — managed from Super Admin.
 */

import { eq } from "drizzle-orm";
import { getSql, getDb } from "../../db/client.js";
import { customers } from "../../db/schema.js";
import { getEnv } from "../../config/env.js";
import {
  createRazorpayOrder,
  fetchRazorpayOrder,
  verifyRazorpaySignature,
} from "../../services/payment/razorpayService.js";
import { priceWithGst } from "../rider/rider-subscription.service.js";
import {
  applyCustomerSubscriptionToBilling,
  type SubscriptionBillingAdjustmentInput,
  type SubscriptionDeliveryBenefit,
} from "./customer-subscription-billing.js";
import {
  computeSubscriptionDeliveryBenefit,
  isSubscriptionDeliveryBenefitEligible,
  type SubscriptionDeliveryPricingContext,
} from "./subscriptionDeliveryPricing.js";
import type { BillingResult } from "../billing/types.js";
import { isSubscriptionOptInTruthy } from "../../lib/customer-subscription-refund-allocation.js";
import { reconcileActiveSubscriptionsForRefundedOrders } from "./customer-subscription-refund.service.js";
import { isTransientDbError } from "../../lib/db/is-transient-db-error.js";
import { cachedPublicConfig, PUBLIC_CONFIG_TTL_MS, publicConfigKeys } from "../../lib/public-config-cache.js";

export type CustomerBillingCycle = "weekly" | "monthly" | "yearly";

type PlanRow = {
  id: number;
  code: string;
  name: string;
  description: string | null;
  badge_text: string | null;
  badge_color: string | null;
  headline: string | null;
  cta_label: string | null;
  display_order: number;
  default_billing_cycle: CustomerBillingCycle | null;
  is_active: boolean;
  is_featured: boolean;
  free_delivery_enabled: boolean;
  max_free_delivery_radius_km: number;
  discount_percentage: number | null;
  cashback_enabled: boolean;
  cashback_percentage: number | null;
  priority_support: boolean;
};

function cycleLabel(cycle: string): string {
  switch (cycle) {
    case "weekly":
      return "week";
    case "monthly":
      return "month";
    case "yearly":
      return "year";
    default:
      return cycle.replace(/_/g, " ");
  }
}

function toIsoTimestamp(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const raw = value.trim();
    if (!raw) return "";
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    const parsed = new Date(ms);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return "";
}

function addBillingPeriod(start: Date, cycle: CustomerBillingCycle): Date {
  const end = new Date(start);
  switch (cycle) {
    case "weekly":
      end.setDate(end.getDate() + 7);
      break;
    case "monthly":
      end.setMonth(end.getMonth() + 1);
      break;
    case "yearly":
      end.setFullYear(end.getFullYear() + 1);
      break;
    default:
      end.setMonth(end.getMonth() + 1);
  }
  return end;
}

async function loadPlanBenefits(sql: ReturnType<typeof getSql>, planId: number) {
  const rows = await sql`
    SELECT benefit_key, benefit_value, display_label, display_order
    FROM subscription_plan_benefits
    WHERE plan_id = ${planId}
    ORDER BY display_order ASC, id ASC
  `;
  const seen = new Set<string>();
  return (Array.isArray(rows) ? rows : [])
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        key: String(row.benefit_key ?? ""),
        value: String(row.benefit_value ?? ""),
        label: row.display_label != null ? String(row.display_label) : String(row.benefit_key ?? ""),
      };
    })
    .filter((b) => {
      const labelKey = b.label.trim().toLowerCase();
      if (!labelKey || seen.has(labelKey)) return false;
      seen.add(labelKey);
      return true;
    });
}

async function loadPlanPrices(sql: ReturnType<typeof getSql>, planId: number, activeOnly: boolean) {
  let rows: Record<string, unknown>[];
  try {
    rows = activeOnly
      ? await sql`
          SELECT id, billing_cycle, amount, gst_percent, is_active
          FROM subscription_plan_prices
          WHERE plan_id = ${planId} AND is_active = true
          ORDER BY
            CASE billing_cycle
              WHEN 'weekly' THEN 1
              WHEN 'monthly' THEN 2
              WHEN 'yearly' THEN 3
              ELSE 4
            END
        `
      : await sql`
          SELECT id, billing_cycle, amount, gst_percent, is_active
          FROM subscription_plan_prices
          WHERE plan_id = ${planId}
          ORDER BY
            CASE billing_cycle
              WHEN 'weekly' THEN 1
              WHEN 'monthly' THEN 2
              WHEN 'yearly' THEN 3
              ELSE 4
            END
        `;
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
    rows = activeOnly
      ? await sql`
          SELECT id, billing_cycle, amount, is_active
          FROM subscription_plan_prices
          WHERE plan_id = ${planId} AND is_active = true
          ORDER BY id ASC
        `
      : await sql`
          SELECT id, billing_cycle, amount, is_active
          FROM subscription_plan_prices
          WHERE plan_id = ${planId}
          ORDER BY id ASC
        `;
  }

  return (Array.isArray(rows) ? rows : []).map((r) => {
    const row = r as Record<string, unknown>;
    const subtotal = Number(row.amount ?? 0);
    const gstPercent = row.gst_percent != null ? Number(row.gst_percent) : 18;
    const gst = priceWithGst(subtotal, gstPercent);
    const cycle = String(row.billing_cycle);
    return {
      id: Number(row.id),
      billingCycle: cycle,
      amount: subtotal,
      gstPercent: gst.gstPercent,
      gstAmount: gst.gstAmount,
      totalAmount: gst.total,
      totalPaise: gst.totalPaise,
      cycleLabel: cycleLabel(cycle),
      isActive: row.is_active !== false,
    };
  });
}

function mapCustomerPlan(
  plan: PlanRow,
  benefits: Awaited<ReturnType<typeof loadPlanBenefits>>,
  prices: Awaited<ReturnType<typeof loadPlanPrices>>
) {
  const defaultCycle = (plan.default_billing_cycle ?? prices[0]?.billingCycle ?? "monthly") as string;
  const featuredPrice =
    prices.find((p) => p.billingCycle === defaultCycle) ?? prices[0] ?? null;

  return {
    id: plan.id,
    code: plan.code,
    planName: plan.name,
    name: plan.name,
    description: plan.description,
    badgeText: plan.badge_text,
    badgeColor: plan.badge_color ?? "#059669",
    headline: plan.headline,
    ctaLabel: plan.cta_label ?? "Subscribe",
    displayOrder: plan.display_order,
    isActive: plan.is_active,
    isFeatured: plan.is_featured,
    defaultBillingCycle: defaultCycle,
    freeDeliveryEnabled: plan.free_delivery_enabled,
    maxFreeDeliveryRadiusKm: Number(plan.max_free_delivery_radius_km ?? 7),
    discountPercentage: plan.discount_percentage != null ? Number(plan.discount_percentage) : null,
    cashbackEnabled: plan.cashback_enabled,
    cashbackPercentage: plan.cashback_percentage != null ? Number(plan.cashback_percentage) : null,
    prioritySupport: plan.priority_support,
    benefits: benefits.map((b) => b.label),
    benefitDetails: benefits,
    prices,
    featuredPrice: featuredPrice
      ? {
          billingCycle: featuredPrice.billingCycle,
          cycleLabel: featuredPrice.cycleLabel,
          subtotal: featuredPrice.amount,
          gstPercent: featuredPrice.gstPercent,
          gstAmount: featuredPrice.gstAmount,
          total: featuredPrice.totalAmount,
          totalPaise: featuredPrice.totalPaise,
        }
      : null,
  };
}

async function loadCustomerPlanRow(sql: ReturnType<typeof getSql>, planId: number): Promise<PlanRow | null> {
  try {
    const rows = await sql`
      SELECT
        id, code, name, description, badge_text, badge_color, headline, cta_label,
        display_order, default_billing_cycle, is_active, is_featured,
        free_delivery_enabled, max_free_delivery_radius_km,
        discount_percentage, cashback_enabled, cashback_percentage, priority_support
      FROM subscription_plans
      WHERE id = ${planId}
        AND plan_audience = 'CUSTOMER'
      LIMIT 1
    `;
    const row = (Array.isArray(rows) ? rows[0] : null) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      code: String(row.code ?? ""),
      name: String(row.name ?? ""),
      description: row.description != null ? String(row.description) : null,
      badge_text: row.badge_text != null ? String(row.badge_text) : null,
      badge_color: row.badge_color != null ? String(row.badge_color) : null,
      headline: row.headline != null ? String(row.headline) : null,
      cta_label: row.cta_label != null ? String(row.cta_label) : null,
      display_order: Number(row.display_order ?? 0),
      default_billing_cycle: row.default_billing_cycle
        ? (String(row.default_billing_cycle) as CustomerBillingCycle)
        : null,
      is_active: row.is_active !== false,
      is_featured: row.is_featured === true,
      free_delivery_enabled: row.free_delivery_enabled === true,
      max_free_delivery_radius_km: Number(row.max_free_delivery_radius_km ?? 7),
      discount_percentage: row.discount_percentage != null ? Number(row.discount_percentage) : null,
      cashback_enabled: row.cashback_enabled === true,
      cashback_percentage: row.cashback_percentage != null ? Number(row.cashback_percentage) : null,
      priority_support: row.priority_support === true,
    };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "42703" || code === "42P01") return null;
    throw err;
  }
}

/**
 * Customer plans for display. The active list (home, membership screens) is the
 * same for everyone and is cached for 30 s (`public-config-cache.ts`); checkout
 * never uses it — `loadCheckoutPrice` reads the price from the database.
 */
export async function listCustomerSubscriptionPlans(activeOnly = false) {
  if (!activeOnly) return loadCustomerSubscriptionPlans(false);
  return cachedPublicConfig(publicConfigKeys.activeCustomerPlans(), PUBLIC_CONFIG_TTL_MS.subscriptionPlans, () =>
    loadCustomerSubscriptionPlans(true),
  );
}

async function loadCustomerSubscriptionPlans(activeOnly: boolean) {
  const sql = getSql();
  try {
    const plans = activeOnly
      ? await sql`
          SELECT id
          FROM subscription_plans
          WHERE plan_audience = 'CUSTOMER' AND is_active = true
          ORDER BY is_featured DESC, display_order ASC, id ASC
        `
      : await sql`
          SELECT id
          FROM subscription_plans
          WHERE plan_audience = 'CUSTOMER'
          ORDER BY is_featured DESC, display_order ASC, id ASC
        `;

    const result = [];
    for (const p of Array.isArray(plans) ? plans : []) {
      const planId = Number((p as { id: number }).id);
      const plan = await loadCustomerPlanRow(sql, planId);
      if (!plan) continue;
      if (activeOnly && !plan.is_active) continue;
      const [benefits, prices] = await Promise.all([
        loadPlanBenefits(sql, planId),
        loadPlanPrices(sql, planId, activeOnly),
      ]);
      if (activeOnly && prices.length === 0) continue;
      result.push(mapCustomerPlan(plan, benefits, prices));
    }
    return { ok: true as const, plans: result };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "42P01" || code === "42703") {
      return { ok: true as const, plans: [] };
    }
    throw err;
  }
}

export async function getActiveCustomerSubscription(customerId: number) {
  const sql = getSql();
  try {
    await reconcileActiveSubscriptionsForRefundedOrders(customerId, sql);
  } catch (err) {
    if (isTransientDbError(err)) {
      console.warn(
        "[customer-subscription] reconcile skipped (transient DB):",
        (err as { code?: string })?.code ?? (err as Error)?.message
      );
    } else {
      console.error("[customer-subscription] reconcile refunded-order subscriptions failed:", err);
    }
  }
  try {
    const rows = await sql`
      SELECT
        cs.id,
        cs.plan_id,
        cs.billing_cycle,
        cs.status,
        cs.starts_at,
        cs.expires_at,
        cs.amount_paid,
        p.code,
        p.name,
        p.free_delivery_enabled,
        p.max_free_delivery_radius_km,
        p.discount_percentage,
        p.cashback_enabled,
        p.cashback_percentage,
        p.priority_support,
        p.badge_text,
        p.headline,
        p.description
      FROM customer_subscriptions cs
      JOIN subscription_plans p ON p.id = cs.plan_id
      WHERE cs.customer_id = ${customerId}
        AND cs.status = 'active'
        AND cs.expires_at > NOW()
        AND p.plan_audience = 'CUSTOMER'
      ORDER BY cs.created_at DESC
      LIMIT 1
    `;
    const row = (Array.isArray(rows) ? rows[0] : null) as Record<string, unknown> | undefined;
    if (!row) {
      const latestRows = await sql`
        SELECT
          cs.id,
          cs.plan_id,
          cs.billing_cycle,
          cs.status,
          cs.starts_at,
          cs.expires_at,
          cs.amount_paid,
          p.code,
          p.name,
          p.headline,
          p.description,
          p.badge_text,
          p.free_delivery_enabled,
          p.max_free_delivery_radius_km,
          p.discount_percentage,
          p.cashback_enabled,
          p.cashback_percentage,
          p.priority_support
        FROM customer_subscriptions cs
        JOIN subscription_plans p ON p.id = cs.plan_id
        WHERE cs.customer_id = ${customerId}
          AND p.plan_audience = 'CUSTOMER'
        ORDER BY cs.expires_at DESC NULLS LAST, cs.created_at DESC
        LIMIT 1
      `;
      const latest = (Array.isArray(latestRows) ? latestRows[0] : null) as
        | Record<string, unknown>
        | undefined;
      if (!latest || latest.expires_at == null) {
        return { ok: true as const, active: false, subscription: null, plan: null };
      }
      const latestStatus = String(latest.status ?? "").trim().toLowerCase();
      const latestExpiresMs = new Date(toIsoTimestamp(latest.expires_at)).getTime();
      const ended =
        !Number.isFinite(latestExpiresMs) ||
        latestExpiresMs <= Date.now() ||
        latestStatus === "expired" ||
        latestStatus === "cancelled" ||
        latestStatus === "canceled" ||
        latestStatus === "refunded";
      // A future date on a non-active row is not a membership. Don't surface it
      // as a countdown next to "Join".
      if (!ended) {
        return { ok: true as const, active: false, subscription: null, plan: null };
      }
      const latestBenefits = await loadPlanBenefits(sql, Number(latest.plan_id));
      return {
        ok: true as const,
        active: false,
        subscription: {
          id: Number(latest.id),
          planId: Number(latest.plan_id),
          planName: String(latest.name ?? ""),
          planCode: String(latest.code ?? ""),
          billingCycle: String(latest.billing_cycle ?? ""),
          status: String(latest.status ?? ""),
          startsAt: toIsoTimestamp(latest.starts_at),
          expiresAt: toIsoTimestamp(latest.expires_at),
          amountPaid: latest.amount_paid != null ? Number(latest.amount_paid) : null,
        },
        plan: {
          planId: Number(latest.plan_id),
          planName: String(latest.name ?? ""),
          badgeText: latest.badge_text != null ? String(latest.badge_text) : null,
          headline: latest.headline != null ? String(latest.headline) : null,
          description: latest.description != null ? String(latest.description) : null,
          freeDeliveryEnabled: latest.free_delivery_enabled === true,
          maxFreeDeliveryRadiusKm: Number(latest.max_free_delivery_radius_km ?? 7),
          discountPercentage: latest.discount_percentage != null ? Number(latest.discount_percentage) : null,
          cashbackEnabled: latest.cashback_enabled === true,
          cashbackPercentage: latest.cashback_percentage != null ? Number(latest.cashback_percentage) : null,
          prioritySupport: latest.priority_support === true,
          benefits: latestBenefits.map((b) => b.label),
        },
      };
    }

    const [benefits] = await Promise.all([loadPlanBenefits(sql, Number(row.plan_id))]);

    return {
      ok: true as const,
      active: true,
      subscription: {
        id: Number(row.id),
        planId: Number(row.plan_id),
        planName: String(row.name ?? ""),
        planCode: String(row.code ?? ""),
        billingCycle: String(row.billing_cycle ?? ""),
        status: String(row.status ?? "active"),
        startsAt: toIsoTimestamp(row.starts_at),
        expiresAt: toIsoTimestamp(row.expires_at),
        amountPaid: row.amount_paid != null ? Number(row.amount_paid) : null,
      },
      plan: {
        planId: Number(row.plan_id),
        planName: String(row.name ?? ""),
        badgeText: row.badge_text != null ? String(row.badge_text) : null,
        headline: row.headline != null ? String(row.headline) : null,
        description: row.description != null ? String(row.description) : null,
        freeDeliveryEnabled: row.free_delivery_enabled === true,
        maxFreeDeliveryRadiusKm: Number(row.max_free_delivery_radius_km ?? 7),
        discountPercentage: row.discount_percentage != null ? Number(row.discount_percentage) : null,
        cashbackEnabled: row.cashback_enabled === true,
        cashbackPercentage: row.cashback_percentage != null ? Number(row.cashback_percentage) : null,
        prioritySupport: row.priority_support === true,
        benefits: benefits.map((b) => b.label),
      },
    };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "42P01" || code === "42703") {
      return { ok: true as const, active: false, subscription: null, plan: null };
    }
    throw err;
  }
}

export type SubscriptionBenefitContext = {
  planId: number;
  planName: string;
  freeDeliveryEnabled: boolean;
  maxFreeDeliveryRadiusKm: number;
  isNewOptIn: boolean;
};

/** Resolve which plan benefits apply at checkout (active sub or new opt-in). */
export async function resolveCustomerSubscriptionBenefits(args: {
  customerId: number;
  subscriptionOptIn?: boolean;
  subscriptionPlanId?: number;
  subscriptionBillingCycle?: CustomerBillingCycle;
}): Promise<SubscriptionBenefitContext | null> {
  const active = await getActiveCustomerSubscription(args.customerId);
  if (active.active && active.plan) {
    return {
      planId: active.plan.planId,
      planName: active.plan.planName,
      freeDeliveryEnabled: active.plan.freeDeliveryEnabled,
      maxFreeDeliveryRadiusKm: active.plan.maxFreeDeliveryRadiusKm,
      isNewOptIn: false,
    };
  }

  if (args.subscriptionOptIn !== true || !args.subscriptionPlanId) return null;

  const sql = getSql();
  const plan = await loadCustomerPlanRow(sql, args.subscriptionPlanId);
  if (!plan || !plan.is_active) return null;

  if (args.subscriptionBillingCycle) {
    const prices = await loadPlanPrices(sql, plan.id, true);
    const hasCycle = prices.some((p) => p.billingCycle === args.subscriptionBillingCycle);
    if (!hasCycle) return null;
  }

  return {
    planId: plan.id,
    planName: plan.name,
    freeDeliveryEnabled: plan.free_delivery_enabled,
    maxFreeDeliveryRadiusKm: Number(plan.max_free_delivery_radius_km ?? 7),
    isNewOptIn: true,
  };
}

export function isFreeDeliveryEligible(args: {
  freeDeliveryEnabled: boolean;
  maxFreeDeliveryRadiusKm: number;
  distanceKm: number | null;
  isSelfPickup?: boolean;
}): boolean {
  if (args.isSelfPickup) return false;
  if (!args.freeDeliveryEnabled) return false;
  if (args.distanceKm == null || !Number.isFinite(args.distanceKm)) return false;
  return args.distanceKm <= args.maxFreeDeliveryRadiusKm;
}

/** Billing / checkout-offers: membership benefits stack with one platform or store promo. */
export type CustomerSubscriptionBillingContext = {
  hasSubscriptionBenefits: boolean;
  /** Full waiver — distance within membership free-delivery radius. */
  freeDeliveryEligible: boolean;
  /** Any membership delivery benefit (full or partial beyond radius). */
  subscriptionDeliveryBenefitEligible: boolean;
  /** Unlocks SUBSCRIPTION_BENEFIT platform offers for active members and checkout opt-in. */
  effectiveSubscriptionOptIn: boolean;
  planId: number;
  planName: string;
  freeDeliveryEnabled: boolean;
  maxFreeDeliveryRadiusKm: number;
};

export async function resolveCustomerSubscriptionBillingContext(args: {
  customerId: number;
  distanceKm: number | null;
  isSelfPickup?: boolean;
  subscriptionOptIn?: boolean;
  subscriptionPlanId?: number;
}): Promise<CustomerSubscriptionBillingContext | null> {
  const benefits = await resolveCustomerSubscriptionBenefits({
    customerId: args.customerId,
    subscriptionOptIn: args.subscriptionOptIn,
    subscriptionPlanId: args.subscriptionPlanId,
  });
  if (!benefits) return null;

  const subscriptionDeliveryBenefitEligible = isSubscriptionDeliveryBenefitEligible({
    freeDeliveryEnabled: benefits.freeDeliveryEnabled,
    distanceKm: args.distanceKm,
    isSelfPickup: args.isSelfPickup,
  });

  return {
    hasSubscriptionBenefits: true,
    freeDeliveryEligible: isFreeDeliveryEligible({
      freeDeliveryEnabled: benefits.freeDeliveryEnabled,
      maxFreeDeliveryRadiusKm: benefits.maxFreeDeliveryRadiusKm,
      distanceKm: args.distanceKm,
      isSelfPickup: args.isSelfPickup,
    }),
    subscriptionDeliveryBenefitEligible,
    effectiveSubscriptionOptIn: args.subscriptionOptIn === true || !benefits.isNewOptIn,
    planId: benefits.planId,
    planName: benefits.planName,
    freeDeliveryEnabled: benefits.freeDeliveryEnabled,
    maxFreeDeliveryRadiusKm: benefits.maxFreeDeliveryRadiusKm,
  };
}

/** Preview upsell savings for a plan the customer has not joined yet. */
export async function resolveSubscriptionPlanDeliveryPreview(
  subscriptionPlanId?: number | null
): Promise<SubscriptionBenefitContext | null> {
  if (subscriptionPlanId == null || subscriptionPlanId <= 0) return null;
  const sql = getSql();
  const plan = await loadCustomerPlanRow(sql, subscriptionPlanId);
  if (!plan || !plan.is_active) return null;
  return {
    planId: plan.id,
    planName: plan.name,
    freeDeliveryEnabled: plan.free_delivery_enabled,
    maxFreeDeliveryRadiusKm: Number(plan.max_free_delivery_radius_km ?? 7),
    isNewOptIn: true,
  };
}

export function computeSubscriptionDeliveryBenefitPreview(args: {
  distanceKm: number | null;
  coveredRadiusKm: number;
  freeDeliveryEnabled: boolean;
  fullDeliveryFeeInr: number;
  isSelfPickup?: boolean;
  deliveryPricing?: SubscriptionDeliveryPricingContext | null;
}): SubscriptionDeliveryBenefit | null {
  if (
    !isSubscriptionDeliveryBenefitEligible({
      freeDeliveryEnabled: args.freeDeliveryEnabled,
      distanceKm: args.distanceKm,
      isSelfPickup: args.isSelfPickup,
    })
  ) {
    return null;
  }
  return computeSubscriptionDeliveryBenefit({
    distanceKm: args.distanceKm!,
    coveredRadiusKm: args.coveredRadiusKm,
    fullDeliveryFeeInr: args.fullDeliveryFeeInr,
    pricing: args.deliveryPricing,
  });
}

async function loadCheckoutPrice(
  sql: ReturnType<typeof getSql>,
  planId: number,
  billingCycle: CustomerBillingCycle
) {
  const rows = await sql`
    SELECT pr.id, pr.billing_cycle, pr.amount, pr.gst_percent, p.name
    FROM subscription_plan_prices pr
    JOIN subscription_plans p ON p.id = pr.plan_id
    WHERE pr.plan_id = ${planId}
      AND pr.billing_cycle = ${billingCycle}::public.subscription_billing_cycle
      AND pr.is_active = true
      AND p.is_active = true
      AND p.plan_audience = 'CUSTOMER'
    LIMIT 1
  `;
  const r = (Array.isArray(rows) ? rows[0] : null) as Record<string, unknown> | undefined;
  if (!r) return null;
  const subtotal = Number(r.amount ?? 0);
  const gstPercent = r.gst_percent != null ? Number(r.gst_percent) : 18;
  const gst = priceWithGst(subtotal, gstPercent);
  return {
    priceId: Number(r.id),
    billingCycle,
    subtotal,
    gstPercent: gst.gstPercent,
    gstAmount: gst.gstAmount,
    total: gst.total,
    planName: String(r.name ?? "Subscription"),
  };
}

export async function applyCustomerSubscriptionBillingAdjustments(args: {
  customerId: number;
  billing: BillingResult;
  distanceKm: number | null;
  isSelfPickup?: boolean;
  subscriptionOptIn?: boolean;
  subscriptionPlanId?: number;
  subscriptionBillingCycle?: CustomerBillingCycle;
  deliveryPricing?: SubscriptionDeliveryPricingContext | null;
}): Promise<BillingResult> {
  const benefits = await resolveCustomerSubscriptionBenefits({
    customerId: args.customerId,
    subscriptionOptIn: args.subscriptionOptIn,
    subscriptionPlanId: args.subscriptionPlanId,
    subscriptionBillingCycle: args.subscriptionBillingCycle,
  });
  if (!benefits) return args.billing;

  let subscriptionCharge: SubscriptionBillingAdjustmentInput["subscriptionCharge"] = null;
  if (
    benefits.isNewOptIn &&
    args.subscriptionOptIn === true &&
    args.subscriptionPlanId &&
    args.subscriptionBillingCycle
  ) {
    const sql = getSql();
    const price = await loadCheckoutPrice(sql, args.subscriptionPlanId, args.subscriptionBillingCycle);
    if (price && price.subtotal >= 0) {
      subscriptionCharge = {
        subtotal: price.subtotal,
        gstAmount: price.gstAmount,
        gstPercent: price.gstPercent,
        label: `${price.planName} (${price.billingCycle.replace(/_/g, " ")})`,
      };
    }
  }

  return applyCustomerSubscriptionToBilling(args.billing, {
    planId: benefits.planId,
    planName: benefits.planName,
    freeDeliveryEnabled: benefits.freeDeliveryEnabled,
    maxFreeDeliveryRadiusKm: benefits.maxFreeDeliveryRadiusKm,
    distanceKm: args.distanceKm,
    deliveryPricing: args.deliveryPricing,
    subscriptionCharge,
  });
}

async function upsertCustomerSubscription(args: {
  sql: ReturnType<typeof getSql>;
  customerId: number;
  planId: number;
  priceId: number | null;
  billingCycle: CustomerBillingCycle;
  amountPaid: number;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  sourceOrderId?: string | null;
}) {
  const now = new Date();
  const expiresAt = addBillingPeriod(now, args.billingCycle);

  const paymentId = args.razorpayPaymentId?.trim() || null;
  const result = await args.sql.begin(async (tx) => {
    if (paymentId) {
      // Client verify, webhook and reconciler can all deliver the same payment at
      // once. A transaction-scoped lock (safe through the transaction pooler)
      // makes the second caller wait and then see the first caller's row.
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`customer_subscription:${paymentId}`}))`;
      const existing = await tx`
        SELECT id
        FROM customer_subscriptions
        WHERE razorpay_payment_id = ${paymentId}
        ORDER BY id DESC
        LIMIT 1
      `;
      const existingId = Number((existing[0] as { id?: number } | undefined)?.id);
      if (Number.isFinite(existingId) && existingId > 0) {
        // One payment buys one membership period. A replayed verify / webhook
        // must not touch the row: re-activating or re-extending it would hand
        // out a free period after expiry, or revive a refunded membership.
        return { id: existingId, created: false };
      }
    }

    if (paymentId) {
      await tx`
        UPDATE customer_subscriptions
        SET status = 'expired', updated_at = NOW()
        WHERE customer_id = ${args.customerId}
          AND status = 'active'
          AND expires_at > NOW()
          AND razorpay_payment_id IS DISTINCT FROM ${paymentId}
      `;
    } else {
      await tx`
        UPDATE customer_subscriptions
        SET status = 'expired', updated_at = NOW()
        WHERE customer_id = ${args.customerId}
          AND status = 'active'
          AND expires_at > NOW()
      `;
    }

    const inserted = await tx`
      INSERT INTO customer_subscriptions (
        customer_id, plan_id, price_id, billing_cycle,
        starts_at, expires_at, status, amount_paid,
        razorpay_order_id, razorpay_payment_id, source_order_id
      ) VALUES (
        ${args.customerId}, ${args.planId}, ${args.priceId},
        ${args.billingCycle}::public.subscription_billing_cycle,
        ${now.toISOString()}, ${expiresAt.toISOString()},
        'active', ${args.amountPaid},
        ${args.razorpayOrderId ?? null}, ${paymentId},
        ${args.sourceOrderId ?? null}
      )
      RETURNING id
    `;
    return { id: Number((inserted[0] as { id: number }).id), created: true };
  });

  if (result.created) {
    const db = getDb();
    await db
      .update(customers)
      .set({ gmitraPlusActive: true })
      .where(eq(customers.id, args.customerId));
  }

  return result.id;
}

export async function activateCustomerSubscriptionFromCheckout(args: {
  customerId: number;
  planId: number;
  billingCycle: CustomerBillingCycle;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  sourceOrderId?: string | null;
}) {
  const sql = getSql();
  const plan = await loadCustomerPlanRow(sql, args.planId);
  if (!plan || !plan.is_active) {
    return { ok: false as const, status: 400, error: "Invalid or inactive subscription plan" };
  }

  const price = await loadCheckoutPrice(sql, args.planId, args.billingCycle);
  if (!price) {
    return { ok: false as const, status: 400, error: "Plan price not found for billing cycle" };
  }

  const subId = await upsertCustomerSubscription({
    sql,
    customerId: args.customerId,
    planId: args.planId,
    priceId: price.priceId,
    billingCycle: args.billingCycle,
    amountPaid: price.total,
    razorpayOrderId: args.razorpayOrderId ?? null,
    razorpayPaymentId: args.razorpayPaymentId ?? null,
    sourceOrderId: args.sourceOrderId ?? null,
  });

  return { ok: true as const, subscriptionId: subId };
}

export async function createCustomerSubscriptionPaymentOrder(args: {
  customerId: number;
  planId: number;
  billingCycle: CustomerBillingCycle;
}) {
  const sql = getSql();
  const plan = await loadCustomerPlanRow(sql, args.planId);
  if (!plan || !plan.is_active) {
    return { ok: false as const, status: 404, error: "Plan not found" };
  }

  const active = await getActiveCustomerSubscription(args.customerId);
  if (active.active && active.subscription?.planId === args.planId) {
    return { ok: false as const, status: 400, error: "Already subscribed to this plan" };
  }

  const price = await loadCheckoutPrice(sql, args.planId, args.billingCycle);
  if (!price) {
    return { ok: false as const, status: 404, error: "Plan price not found" };
  }

  if (price.total <= 0) {
    const subId = await upsertCustomerSubscription({
      sql,
      customerId: args.customerId,
      planId: args.planId,
      priceId: price.priceId,
      billingCycle: args.billingCycle,
      amountPaid: 0,
    });
    return { ok: true as const, skipPayment: true, subscriptionId: subId, billingCycle: args.billingCycle };
  }

  const env = getEnv();
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return { ok: false as const, status: 503, error: "Payment gateway not configured" };
  }

  const receipt = `csub_${args.customerId}_${args.planId}_${Date.now()}`.slice(0, 40);
  const subNotes = {
    type: "customer_subscription",
    customer_id: String(args.customerId),
    plan_id: String(args.planId),
    price_id: String(price.priceId),
    billing_cycle: args.billingCycle,
    gst_percent: String(price.gstPercent),
  };
  const order = await createRazorpayOrder({
    amount: Math.round(price.total * 100),
    currency: "INR",
    receipt,
    notes: subNotes,
  });
  // Durable anchor so a captured subscription payment is recoverable by the
  // webhook/reconciler if the client verify callback is lost.
  const { logAnchoredPaymentInitiated } = await import("../../lib/payment/anchored-payment-recovery.js");
  await logAnchoredPaymentInitiated({
    flow: "customer_subscription",
    razorpayOrderId: order.id,
    amountPaise: Math.round(price.total * 100),
    notes: subNotes,
  });

  return {
    ok: true as const,
    skipPayment: false,
    orderId: order.id,
    keyId: env.RAZORPAY_KEY_ID,
    amount: Math.round(price.total * 100),
    subtotalPaise: Math.round(price.subtotal * 100),
    gstAmountPaise: Math.round(price.gstAmount * 100),
    gstPercent: price.gstPercent,
    currency: "INR",
    billingCycle: args.billingCycle,
    plan: {
      id: args.planId,
      name: price.planName,
      subtotal: price.subtotal,
      gstAmount: price.gstAmount,
      total: price.total,
      billingCycle: args.billingCycle,
    },
  };
}

type SubscriptionOrderTerms = {
  customerId: number;
  planId: number;
  billingCycle: string;
  amountPaise: number | null;
};

/**
 * What a Razorpay order was created for, read only from server-written sources:
 * the PAYMENT_ATTEMPT_INITIATED anchor logged at create-order, else the order's
 * own notes on Razorpay. `null` means it is not a customer-membership order.
 */
async function loadSubscriptionOrderTerms(
  sql: ReturnType<typeof getSql>,
  razorpayOrderId: string
): Promise<SubscriptionOrderTerms | null | "unreachable"> {
  const anchors = await sql<Array<{ amount_paise: number | string | null; payload: unknown }>>`
    SELECT amount_paise, payload
    FROM payment_events
    WHERE razorpay_order_id = ${razorpayOrderId}
      AND event_type = 'PAYMENT_ATTEMPT_INITIATED'
    ORDER BY created_at DESC
    LIMIT 1
  `;
  const anchor = anchors[0];
  if (anchor) {
    let payload: Record<string, unknown> = {};
    if (typeof anchor.payload === "string") {
      try {
        payload = JSON.parse(anchor.payload) as Record<string, unknown>;
      } catch {
        payload = {};
      }
    } else if (anchor.payload && typeof anchor.payload === "object") {
      payload = anchor.payload as Record<string, unknown>;
    }
    if (String(payload.flow ?? "") !== "customer_subscription") return null;
    return {
      customerId: Number(payload.customer_id),
      planId: Number(payload.plan_id),
      billingCycle: String(payload.billing_cycle ?? ""),
      amountPaise: anchor.amount_paise != null ? Number(anchor.amount_paise) : null,
    };
  }

  let order: Awaited<ReturnType<typeof fetchRazorpayOrder>>;
  try {
    order = await fetchRazorpayOrder(razorpayOrderId);
  } catch {
    return "unreachable";
  }
  if (order.notes.type !== "customer_subscription") return null;
  return {
    customerId: Number(order.notes.customer_id),
    planId: Number(order.notes.plan_id),
    billingCycle: String(order.notes.billing_cycle ?? ""),
    amountPaise: Number.isFinite(order.amount) && order.amount > 0 ? order.amount : null,
  };
}

export async function verifyCustomerSubscriptionPayment(args: {
  customerId: number;
  planId: number;
  billingCycle: CustomerBillingCycle;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  /**
   * The webhook / reconciler pass the Razorpay order's own notes (server-set),
   * so customer/plan/cycle are already the order's terms. Client calls are not.
   */
  trustedOrderNotes?: boolean;
}) {
  const allowSimulated =
    process.env.NODE_ENV !== "production" && args.razorpaySignature === "simulated_signature";

  if (
    !allowSimulated &&
    !verifyRazorpaySignature(args.razorpayOrderId, args.razorpayPaymentId, args.razorpaySignature)
  ) {
    return { ok: false as const, status: 400, error: "Invalid payment signature" };
  }

  const sql = getSql();

  // The signature only proves "this payment belongs to this order". The client
  // sends plan + cycle separately, so bind them to what the order was created
  // for — otherwise a signature from any cheaper order (a ₹1 wallet top-up, a
  // weekly plan) could activate a yearly membership.
  let paidAmount: number | null = null;
  if (!args.trustedOrderNotes && !allowSimulated) {
    const terms = await loadSubscriptionOrderTerms(sql, args.razorpayOrderId.trim());
    if (terms === "unreachable") {
      return {
        ok: false as const,
        status: 503,
        error:
          "We couldn't confirm this payment yet. If money was deducted, your membership will activate automatically in a few minutes.",
      };
    }
    if (
      !terms ||
      terms.customerId !== args.customerId ||
      terms.planId !== args.planId ||
      terms.billingCycle !== args.billingCycle
    ) {
      return { ok: false as const, status: 400, error: "This payment does not match the selected membership." };
    }
    if (terms.amountPaise != null && terms.amountPaise > 0) paidAmount = terms.amountPaise / 100;
  }

  const price = await loadCheckoutPrice(sql, args.planId, args.billingCycle);
  if (!price) {
    return { ok: false as const, status: 404, error: "Plan price not found" };
  }

  const subId = await upsertCustomerSubscription({
    sql,
    customerId: args.customerId,
    planId: args.planId,
    priceId: price.priceId,
    billingCycle: args.billingCycle,
    amountPaid: paidAmount ?? price.total,
    razorpayOrderId: args.razorpayOrderId,
    razorpayPaymentId: args.razorpayPaymentId,
  });

  return { ok: true as const, subscriptionId: subId, success: true };
}

export async function maybeActivateSubscriptionFromOrderMetadata(args: {
  customerId: number;
  checkoutMetadata: Record<string, unknown> | null | undefined;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  sourceOrderId?: string | null;
}) {
  const meta = args.checkoutMetadata;
  if (!meta || !isSubscriptionOptInTruthy(meta)) return { activated: false as const };

  const planId = Number(meta.subscriptionPlanId);
  const billingCycle = String(meta.subscriptionBillingCycle ?? "") as CustomerBillingCycle;
  if (!Number.isFinite(planId) || planId <= 0) return { activated: false as const };
  if (!["weekly", "monthly", "yearly"].includes(billingCycle)) {
    return { activated: false as const };
  }

  const result = await activateCustomerSubscriptionFromCheckout({
    customerId: args.customerId,
    planId,
    billingCycle,
    razorpayOrderId: args.razorpayOrderId ?? null,
    razorpayPaymentId: args.razorpayPaymentId ?? null,
    sourceOrderId: args.sourceOrderId ?? null,
  });

  return { activated: result.ok, subscriptionId: result.ok ? result.subscriptionId : undefined };
}
