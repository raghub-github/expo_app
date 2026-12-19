"use client";

import dynamic from "next/dynamic";
import { StoreDashboardSkeleton } from "./StoreDashboardSkeleton";

const StoreFullDashboard = dynamic(
  () => import("./StoreFullDashboard").then((mod) => mod.StoreFullDashboard),
  {
    ssr: true,
    loading: () => <StoreDashboardSkeleton />,
  }
);

export function StoreDashboardClient({ storeId }: { storeId: string }) {
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
      <StoreFullDashboard storeId={storeId} />
    </div>
  );
}
