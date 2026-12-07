/**
 * Customer subscription plans — fetched from Super Admin managed backend.
 */

import api from "./api";
import {
  resolveSubscriptionExpiryIso,
  formatSubscriptionExpiryLabel,
  formatSubscriptionExpiryCountdown,
  toIsoTimestampString,
} from "@/lib/subscriptionExpiry";

export type SubscriptionPlanPrice = {
  id: number;
  billingCycle: string;
  amount: number;
  gstPercent: number;
  gstAmount: number;
  totalAmount: number;
  cycleLabel: string;
  isActive?: boolean;
};

export type SubscriptionPlan = {
  id: number;
  code: string;
  planName: string;
  name: string;
  description: string | null;
  badgeText: string | null;
  badgeColor: string | null;
  headline: string | null;
  ctaLabel: string;
  isActive: boolean;
  isFeatured: boolean;
  defaultBillingCycle: string;
  freeDeliveryEnabled: boolean;
  maxFreeDeliveryRadiusKm: number;
  discountPercentage: number | null;
  cashbackEnabled: boolean;
  cashbackPercentage: number | null;
  prioritySupport: boolean;
  benefits: string[];
  prices: SubscriptionPlanPrice[];
  featuredPrice: {
    billingCycle: string;
    cycleLabel: string;
    subtotal: number;
    gstPercent: number;
    gstAmount: number;
    total: number;
  } | null;
};

export type CurrentSubscription = {
  active: boolean;
  subscription: {
    id: number;
    planId: number;
    planName: string;
    planCode: string;
    billingCycle: string;
    status: string;
    startsAt: string;
    expiresAt: string;
    amountPaid: number | null;
  } | null;
  plan: {
    planId: number;
    planName: string;
    badgeText: string | null;
    headline?: string | null;
    description?: string | null;
    freeDeliveryEnabled: boolean;
    maxFreeDeliveryRadiusKm: number;
    discountPercentage: number | null;
    cashbackEnabled: boolean;
    cashbackPercentage: number | null;
    prioritySupport: boolean;
    benefits: string[];
  } | null;
};

export async function fetchActiveSubscriptionPlans(): Promise<SubscriptionPlan[]> {
  const res = await api.get<{ success: boolean; plans: SubscriptionPlan[] }>(
    "/v1/subscription-plans/active",
    { headers: { "X-Silent-Error": "1" } }
  );
  return res.data.plans ?? [];
}

export async function fetchCurrentSubscription(): Promise<CurrentSubscription> {
  const res = await api.get<CurrentSubscription & { subscription?: Record<string, unknown> | null }>(
    "/v1/subscription/current",
    { headers: { "X-Silent-Error": "1" } }
  );
  const data = res.data;
  const rawSub = data.subscription as Record<string, unknown> | null;
  if (!rawSub) return data;

  const expiresIso = resolveSubscriptionExpiryIso(rawSub);
  const startsIso = toIsoTimestampString(rawSub.startsAt ?? rawSub.starts_at);

  return {
    ...data,
    subscription: {
      id: Number(rawSub.id),
      planId: Number(rawSub.planId ?? rawSub.plan_id),
      planName: String(rawSub.planName ?? rawSub.plan_name ?? rawSub.name ?? ""),
      planCode: String(rawSub.planCode ?? rawSub.plan_code ?? rawSub.code ?? ""),
      billingCycle: String(rawSub.billingCycle ?? rawSub.billing_cycle ?? ""),
      status: String(rawSub.status ?? "active"),
      startsAt: startsIso,
      expiresAt: expiresIso ?? "",
      amountPaid: rawSub.amountPaid != null ? Number(rawSub.amountPaid) : rawSub.amount_paid != null ? Number(rawSub.amount_paid) : null,
    },
  };
}

export { formatSubscriptionExpiryLabel, formatSubscriptionExpiryCountdown };

export type SubscriptionCheckoutStart = {
  skipPayment: boolean;
  subscriptionId?: number;
  orderId?: string;
  keyId?: string;
  amount?: number;
  billingCycle: string;
  planName?: string;
};

export async function startCustomerSubscriptionCheckout(input: {
  planId: number;
  billingCycle: "weekly" | "monthly" | "yearly";
}): Promise<SubscriptionCheckoutStart> {
  const { data } = await api.post<{
    success: boolean;
    skipPayment?: boolean;
    subscriptionId?: number;
    orderId?: string;
    keyId?: string;
    amount?: number;
    billingCycle?: string;
    plan?: { name?: string };
    error?: string;
  }>("/v1/subscription/subscribe", input);
  if (!data.success) {
    throw new Error(data.error || "Could not start membership payment");
  }
  return {
    skipPayment: data.skipPayment === true,
    subscriptionId: data.subscriptionId,
    orderId: data.orderId,
    keyId: data.keyId,
    amount: data.amount,
    billingCycle: data.billingCycle || input.billingCycle,
    planName: data.plan?.name,
  };
}

export async function verifyCustomerSubscriptionCheckout(input: {
  planId: number;
  billingCycle: "weekly" | "monthly" | "yearly";
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}): Promise<void> {
  const { data } = await api.post<{ success: boolean; error?: string }>(
    "/v1/subscription/verify-payment",
    input
  );
  if (!data.success) {
    throw new Error(data.error || "Could not confirm membership payment");
  }
}

export function formatPlanPriceLine(price: SubscriptionPlanPrice): string {
  return `₹${Math.round(price.amount)} for 1 ${price.cycleLabel}`;
}

export function pickCheckoutPlan(plans: SubscriptionPlan[]): SubscriptionPlan | null {
  if (plans.length === 0) return null;
  return plans.find((p) => p.isFeatured) ?? plans[0] ?? null;
}

export function pickDefaultPrice(plan: SubscriptionPlan): SubscriptionPlanPrice | null {
  const cycle = plan.defaultBillingCycle;
  return (
    plan.prices.find((p) => p.billingCycle === cycle && p.isActive !== false) ??
    plan.prices.find((p) => p.isActive !== false) ??
    plan.prices[0] ??
    null
  );
}

export function buildAddPlanCopy(plan: SubscriptionPlan, price: SubscriptionPlanPrice | null): string {
  if (!price) return `Add ${plan.planName}`;
  return `Add ${plan.planName} at ${formatPlanPriceLine(price)}`;
}
