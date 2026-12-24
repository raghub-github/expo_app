"use client";

import React from "react";
import Link from "next/link";
import {
  UserPlus,
  UserMinus,
  Repeat,
  CheckCircle,
  XCircle,
  Ban,
  AlertTriangle,
  Trash2,
} from "lucide-react";

interface UserCategoryCardsProps {
  newUsers: number;
  oldUsers: number;
  repeatedUsers: number;
  activeUsers: number;
  inactiveUsers: number;
  suspendedUsers: number;
  fraudUsers: number;
  deletionRequestsPending?: number;
  loading?: boolean;
}

const CARD = "rounded-lg border border-slate-200 bg-white px-4 py-3";

export const UserCategoryCards = React.memo(function UserCategoryCards({
  newUsers,
  oldUsers,
  repeatedUsers,
  activeUsers,
  inactiveUsers,
  suspendedUsers,
  fraudUsers,
  deletionRequestsPending = 0,
  loading = false,
}: UserCategoryCardsProps) {
  const categories = [
    {
      title: "New Users",
      description: "Last 30 days",
      value: newUsers,
      icon: UserPlus,
      tone: "border-emerald-100 bg-emerald-50/70",
      iconClass: "text-emerald-600",
    },
    {
      title: "Old Users",
      description: "30+ days old",
      value: oldUsers,
      icon: UserMinus,
      tone: "",
      iconClass: "text-slate-400",
    },
    {
      title: "Repeated Users",
      description: "2+ orders",
      value: repeatedUsers,
      icon: Repeat,
      tone: "",
      iconClass: "text-slate-400",
    },
    {
      title: "Active Users",
      description: "Account active",
      value: activeUsers,
      icon: CheckCircle,
      tone: "border-green-100 bg-green-50/70",
      iconClass: "text-green-600",
    },
    {
      title: "Inactive Users",
      description: "Account inactive",
      value: inactiveUsers,
      icon: XCircle,
      tone: "border-amber-100 bg-amber-50/70",
      iconClass: "text-amber-600",
    },
    {
      title: "Suspended Users",
      description: "Account suspended",
      value: suspendedUsers,
      icon: Ban,
      tone: "border-red-100 bg-red-50/70",
      iconClass: "text-red-600",
    },
    {
      title: "Fraud Users",
      description: "High/Critical risk",
      value: fraudUsers,
      icon: AlertTriangle,
      tone: "border-rose-100 bg-rose-50/70",
      iconClass: "text-rose-600",
    },
    {
      title: "Account Deletion Requests",
      description: "Pending review",
      value: deletionRequestsPending,
      icon: Trash2,
      tone: "border-orange-100 bg-orange-50/70",
      iconClass: "text-orange-600",
      href: "/dashboard/customers/deletion-requests",
    },
  ] as const;

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
      {categories.map((category) => {
        const Icon = category.icon;
        const href = "href" in category ? category.href : undefined;
        const inner = (
          <div className="flex items-start justify-between h-full">
            <div className="flex-1">
              <p className="text-xs font-medium text-slate-500">{category.title}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">{category.description}</p>
              <p className="mt-1 text-2xl font-semibold text-slate-900">
                {loading ? (
                  <span className="inline-block h-7 w-10 animate-pulse rounded bg-slate-100" />
                ) : (
                  category.value.toLocaleString()
                )}
              </p>
            </div>
            <Icon className={`h-4 w-4 shrink-0 ${category.iconClass}`} />
          </div>
        );

        if (href) {
          return (
            <Link
              key={category.title}
              href={href}
              className={`${CARD} ${category.tone} block hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400`}
            >
              {inner}
            </Link>
          );
        }

        return (
          <div
            key={category.title}
            className={`${CARD} ${category.tone}`}
          >
            {inner}
          </div>
        );
      })}
    </div>
  );
});
