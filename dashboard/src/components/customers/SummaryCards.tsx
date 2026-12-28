"use client";

import React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Users, UtensilsCrossed, Package, Car } from "lucide-react";
import { queryKeys } from "@/lib/queryKeys";
import { fetchUsersByState } from "@/components/customers/CustomerUsersByStateClient";

interface SummaryCardsProps {
  allUsers: number;
  foodUsers: number;
  parcelUsers: number;
  personUsers: number;
  loading?: boolean;
}

const CARD =
  "rounded-lg border border-slate-200 bg-white px-4 py-3";

export const SummaryCards = React.memo(function SummaryCards({
  allUsers,
  foodUsers,
  parcelUsers,
  personUsers,
  loading = false,
}: SummaryCardsProps) {
  const queryClient = useQueryClient();
  const cards: Array<{
    title: string;
    value: number;
    icon: typeof Users;
    color: string;
    bgColor: string;
    textColor: string;
    href?: string;
    hint?: string;
  }> = [
    {
      title: "All Users",
      value: allUsers,
      icon: Users,
      color: "bg-blue-500",
      bgColor: "bg-blue-50",
      textColor: "text-blue-600",
      href: "/dashboard/customers/users-by-state",
      hint: "View users by state / UT",
    },
    {
      title: "Food Users",
      value: foodUsers,
      icon: UtensilsCrossed,
      color: "bg-orange-500",
      bgColor: "bg-orange-50",
      textColor: "text-orange-600",
    },
    {
      title: "Parcel Users",
      value: parcelUsers,
      icon: Package,
      color: "bg-purple-500",
      bgColor: "bg-purple-50",
      textColor: "text-purple-600",
    },
    {
      title: "Person Users",
      value: personUsers,
      icon: Car,
      color: "bg-green-500",
      bgColor: "bg-green-50",
      textColor: "text-green-600",
    },
  ];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
      {cards.map((card) => {
        const Icon = card.icon;
        const body = (
          <div className="flex items-center justify-between h-full">
            <div className="flex-1">
              <p className="text-xs font-medium text-slate-500">{card.title}</p>
              <p className="mt-1 text-2xl font-semibold text-slate-900">
                {loading ? (
                  <span className="inline-block h-7 w-12 animate-pulse rounded bg-slate-100" />
                ) : (
                  card.value.toLocaleString()
                )}
              </p>
              {card.hint ? (
                <p className="mt-0.5 text-[11px] text-slate-400">{card.hint}</p>
              ) : null}
            </div>
            <Icon className="h-4 w-4 shrink-0 text-slate-400" />
          </div>
        );

        const className = `${CARD} ${
          card.href
            ? "cursor-pointer hover:border-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
            : ""
        }`;

        if (card.href) {
          return (
            <Link
              key={card.title}
              href={card.href}
              className={className}
              aria-label={`${card.title} — ${card.hint ?? "Open details"}`}
              onMouseEnter={() => {
                void queryClient.prefetchQuery({
                  queryKey: queryKeys.customers.usersByState(),
                  queryFn: fetchUsersByState,
                  staleTime: 60_000,
                });
              }}
            >
              {body}
            </Link>
          );
        }

        return (
          <div key={card.title} className={className}>
            {body}
          </div>
        );
      })}
    </div>
  );
});
