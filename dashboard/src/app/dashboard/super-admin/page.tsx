"use client";

import { useAppPathname } from "@/hooks/useAppSearchParams";
import React from "react";
import Link from "next/link";
import {
  BellRing,
  Bike,
  Calculator,
  ChevronRight,
  CreditCard,
  FileText,
  FolderGit2,
  Gift,
  Image,
  IndianRupee,
  LayoutGrid,
  ListOrdered,
  ListX,
  MapPin,
  Percent,
  Shield,
  ShieldCheck,
  TimerReset,
  Truck,
  UnlockKeyhole,
  Users,
} from "lucide-react";

interface AdminOption {
  name: string;
  href: string;
  description: string;
  color: string;
  tint: string;
  Icon: React.ComponentType<{ className?: string }>;
}

const adminOptions: AdminOption[] = [
  {
    name: "Users",
    href: "/dashboard/users",
    Icon: Users,
    description: "Manage system users, create IDs, and assign roles",
    color: "text-blue-600",
    tint: "bg-blue-50",
  },
  {
    name: "Payments",
    href: "/dashboard/payments",
    Icon: CreditCard,
    description: "Manage rider and merchant withdrawals and payments",
    color: "text-green-600",
    tint: "bg-green-50",
  },
  {
    name: "Notifications v2",
    href: "/dashboard/super-admin/notifications",
    Icon: BellRing,
    description: "Templates, campaigns, scheduled, history, analytics — the enterprise notification centre",
    color: "text-teal-700",
    tint: "bg-teal-50",
  },
  {
    name: "Subscription Plans",
    href: "/dashboard/offers",
    Icon: Gift,
    description: "Manage subscription plans for merchants, users, and riders",
    color: "text-purple-600",
    tint: "bg-purple-50",
  },
  {
    name: "Menu item locks",
    href: "/dashboard/super-admin/menu-item-locks",
    Icon: UnlockKeyhole,
    description: "Unlock plan-locked menu items per store when merchants exceed subscription limits",
    color: "text-orange-700",
    tint: "bg-orange-50",
  },
  {
    name: "Ticket settings",
    href: "/dashboard/super-admin/ticket-settings",
    Icon: FolderGit2,
    description: "Manage ticket groups, tags, and reference data",
    color: "text-indigo-600",
    tint: "bg-indigo-50",
  },
  {
    name: "Categories",
    href: "/dashboard/super-admin/customer-app-categories",
    Icon: LayoutGrid,
    description: "Manage customer app categories",
    color: "text-cyan-600",
    tint: "bg-cyan-50",
  },
  {
    name: "App images",
    href: "/dashboard/super-admin/app-images",
    Icon: Image,
    description: "Upload & manage static images for Customer, Rider & Merchant apps",
    color: "text-sky-700",
    tint: "bg-sky-50",
  },
  {
    name: "Order acceptance",
    href: "/dashboard/super-admin/order-acceptance",
    Icon: TimerReset,
    description: "Acceptance window + incoming sound per store",
    color: "text-slate-700",
    tint: "bg-slate-100",
  },
  {
    name: "Financial rule engine",
    href: "/dashboard/super-admin/rule-engine",
    Icon: Shield,
    description: "Cancellation, refund, penalty, settlement & dispute rules (centralized)",
    color: "text-indigo-700",
    tint: "bg-indigo-50",
  },
  {
    name: "Cancellation reasons",
    href: "/dashboard/super-admin/cancellation-reasons",
    Icon: ListX,
    description: "Manage order cancellation and refund rejection options by attribute",
    color: "text-red-700",
    tint: "bg-red-50",
  },
  {
    name: "Rider vehicle types",
    href: "/dashboard/super-admin/rider-onboarding-vehicle-types",
    Icon: Bike,
    description: "Manage rider onboarding vehicle options, icons, flows, and document rules",
    color: "text-teal-700",
    tint: "bg-teal-50",
  },
  {
    name: "RX / MX Documents type",
    href: "/dashboard/super-admin/rider-onboarding-document-types",
    Icon: FileText,
    description: "Rider (RX) and merchant (MX) onboarding document types per store type.",
    color: "text-sky-700",
    tint: "bg-sky-50",
  },
  {
    name: "Rider assignment controls",
    href: "/dashboard/super-admin/rider-assignment-controls",
    Icon: MapPin,
    description:
      "Assignment limits, geo-fenced milestones, and dispatch wave settings (food / parcel / ride)",
    color: "text-indigo-700",
    tint: "bg-indigo-50",
  },
  {
    name: "Food store ranking",
    href: "/dashboard/super-admin/store-ranking",
    Icon: ListOrdered,
    description:
      "Tune how the customer app orders food stores (weights, penalties, boosts, windows) with a live location preview.",
    color: "text-teal-700",
    tint: "bg-teal-50",
  },
  {
    name: "Real-time tracking & geo-scoping",
    href: "/dashboard/super-admin/tracking-config",
    Icon: MapPin,
    description: "Tracking interval, geo-engine thresholds & rule toggles",
    color: "text-teal-700",
    tint: "bg-teal-50",
  },
  {
    name: "Geo-engine violations",
    href: "/dashboard/super-admin/tracking-violations",
    Icon: MapPin,
    description:
      "Review no-movement / route-deviation / wrong-direction violations (penalize / dismiss)",
    color: "text-rose-700",
    tint: "bg-rose-50",
  },
  {
    name: "Hot Zone Engine",
    href: "/dashboard/super-admin/hot-zones",
    Icon: MapPin,
    description:
      "Demand/supply pressure zones (H3) — tune thresholds & inspect why each zone is hot",
    color: "text-orange-700",
    tint: "bg-orange-50",
  },
  {
    name: "Billing rules",
    href: "/dashboard/super-admin/billing",
    Icon: Calculator,
    description: "Rule-based pricing & billing simulator",
    color: "text-amber-700",
    tint: "bg-amber-50",
  },
  {
    name: "Delivery rate cards",
    href: "/dashboard/super-admin/delivery-rate-cards",
    Icon: Truck,
    description: "Delivery pricing engine",
    color: "text-rose-700",
    tint: "bg-rose-50",
  },
  {
    name: "Offers & coupons",
    href: "/dashboard/super-admin/offers-coupons",
    Icon: Gift,
    description: "Manage offers and coupon codes",
    color: "text-fuchsia-700",
    tint: "bg-fuchsia-50",
  },
  {
    name: "Referral & Rewards",
    href: "/dashboard/super-admin/referral-rewards",
    Icon: Gift,
    description: "Customer GatiCash + rider wallet milestones, caps, fraud & live config",
    color: "text-teal-700",
    tint: "bg-teal-50",
  },
  {
    name: "Geo & pincodes",
    href: "/dashboard/super-admin/geo",
    Icon: MapPin,
    description: "Geo hierarchy, delivery slabs & fallback rates",
    color: "text-teal-700",
    tint: "bg-teal-50",
  },
  {
    name: "Onboarding fee & Mx Agreement",
    href: "/dashboard/super-admin/store-onboarding-fee",
    Icon: IndianRupee,
    description: "Onboarding fee, commission config & merchant agreement",
    color: "text-violet-600",
    tint: "bg-violet-50",
  },
  {
    name: "Commission engine",
    href: "/dashboard/super-admin/commission",
    Icon: Percent,
    description: "Default %, plan benefits, per-store overrides, audit log",
    color: "text-violet-700",
    tint: "bg-violet-50",
  },
  {
    name: "Ride billing & wallet",
    href: "/dashboard/super-admin/ride-billing-wallet",
    Icon: Calculator,
    description:
      "Ride settlement engine, cash toggle, negative-wallet thresholds & policy audit trail",
    color: "text-amber-700",
    tint: "bg-amber-50",
  },
  {
    name: "Verification",
    href: "/dashboard/super-admin/verification",
    Icon: ShieldCheck,
    description: "Auto/manual policy controls, verification analytics, and rider + merchant agent queues.",
    color: "text-emerald-700",
    tint: "bg-emerald-50",
  },
];

const AdminCard = React.memo(function AdminCard({
  option,
  isActive,
}: {
  option: AdminOption;
  isActive: boolean;
}) {
  const { Icon } = option;

  return (
    <Link
      href={option.href}
      prefetch
      className={`group flex h-full cursor-pointer items-start gap-3 rounded-xl border bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition duration-200 ease-out hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-[0_10px_24px_rgba(15,23,42,0.08)] active:translate-y-0 active:scale-[0.99] ${
        isActive ? "border-blue-400 ring-2 ring-blue-100" : "border-slate-200"
      }`}
    >
      <span
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${option.tint} ${option.color} transition duration-200 group-hover:scale-105`}
      >
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold leading-5 text-slate-900">{option.name}</span>
        <span className="mt-1 line-clamp-2 block text-xs leading-5 text-slate-500">
          {option.description}
        </span>
      </span>
      <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-slate-300 transition duration-200 group-hover:translate-x-0.5 group-hover:text-slate-500" />
    </Link>
  );
});

const AdminGrid = React.memo(function AdminGrid() {
  const pathname = useAppPathname();

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {adminOptions.map((option) => (
        <AdminCard key={option.name} option={option} isActive={pathname === option.href} />
      ))}
    </div>
  );
});

export default function SuperAdminPage() {
  return (
    <div className="w-full max-w-full overflow-x-hidden">
      <AdminGrid />
    </div>
  );
}
