"use client";

/**
 * Verification hub — single entry point from the super-admin landing.
 */
import Link from "next/link";
import type { ComponentType } from "react";
import useSWR from "swr";
import { BarChart3, ChevronRight, ShieldCheck, Store, UserCheck } from "lucide-react";
import { useAppPathname } from "@/hooks/useAppSearchParams";
import { VerificationIntroBanner } from "./VerificationIntroBanner";

interface HubOption {
  name: string;
  href: string;
  description: string;
  color: string;
  tint: string;
  Icon: ComponentType<{ className?: string }>;
  countKey?: "rider" | "merchant";
}

const options: HubOption[] = [
  {
    name: "Policy Center",
    href: "/dashboard/super-admin/verification/policies",
    Icon: ShieldCheck,
    description:
      "Switch each document between auto (Cashfree) and manual — per doc, per app, or all at once. Provider kill-switches sit here too.",
    color: "text-emerald-700",
    tint: "bg-emerald-50",
  },
  {
    name: "Analytics report",
    href: "/dashboard/super-admin/verification/analytics",
    Icon: BarChart3,
    description:
      "Requests by rider / merchant / document kind. Success, failure, manual-review counts. Filters + daily trends.",
    color: "text-indigo-700",
    tint: "bg-indigo-50",
  },
  {
    name: "Rider agent queue",
    href: "/dashboard/super-admin/verification/rider-queue",
    Icon: UserCheck,
    description: "Riders whose documents need agent review — take, verify, or reject with notes.",
    color: "text-sky-700",
    tint: "bg-sky-50",
    countKey: "rider",
  },
  {
    name: "Merchant agent queue",
    href: "/dashboard/super-admin/verification/merchant-queue",
    Icon: Store,
    description: "Merchants whose onboarding documents need agent review.",
    color: "text-amber-700",
    tint: "bg-amber-50",
    countKey: "merchant",
  },
];

async function fetchCount(url: string): Promise<number> {
  const res = await fetch(url, { credentials: "include", cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.success === false) throw new Error(String(json?.error || "Queue unavailable"));
  return Array.isArray(json?.rows) ? json.rows.length : 0;
}

function HubCard({
  option,
  isActive,
  count,
}: {
  option: HubOption;
  isActive: boolean;
  count?: number | null;
}) {
  const { Icon } = option;
  return (
    <Link
      href={option.href}
      prefetch
      className={`group flex h-full cursor-pointer items-start gap-3 rounded-xl border bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition duration-200 ease-out hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-[0_10px_24px_rgba(15,23,42,0.08)] ${
        isActive ? "border-blue-400 ring-2 ring-blue-100" : "border-slate-200"
      }`}
    >
      <span
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${option.tint} ${option.color} transition duration-200 group-hover:scale-105`}
      >
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="text-[15px] font-semibold leading-5 text-slate-900">{option.name}</span>
          {option.countKey ? (
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              {count == null ? "…" : `${count} waiting`}
            </span>
          ) : null}
        </span>
        <span className="mt-1 line-clamp-2 block text-xs leading-5 text-slate-500">{option.description}</span>
      </span>
      <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-slate-300 transition duration-200 group-hover:translate-x-0.5 group-hover:text-slate-500" />
    </Link>
  );
}

export default function VerificationHubPage() {
  const pathname = useAppPathname();
  const rider = useSWR("rider-queue-count", () =>
    fetchCount("/api/super-admin/verification/queue?subjectType=rider")
  );
  const merchant = useSWR("merchant-queue-count", () =>
    fetchCount("/api/super-admin/verification/queue?subjectType=merchant_store")
  );

  return (
    <div className="w-full max-w-full space-y-4 overflow-x-hidden">
      <VerificationIntroBanner>
        Cashfree auto-verify, manual fallback, and agent review. Policy Center controls auto vs manual. Rider and merchant queues list documents that still need an agent.
      </VerificationIntroBanner>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {options.map((opt) => (
          <HubCard
            key={opt.name}
            option={opt}
            isActive={pathname === opt.href}
            count={opt.countKey === "rider" ? rider.data : opt.countKey === "merchant" ? merchant.data : undefined}
          />
        ))}
      </div>
    </div>
  );
}
