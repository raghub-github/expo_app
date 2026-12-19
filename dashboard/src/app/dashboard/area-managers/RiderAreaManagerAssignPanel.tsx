"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, UserPlus } from "lucide-react";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";

type AssignmentFilter = "all" | "assigned" | "unassigned";

type AssignableManager = {
  id: number;
  fullName: string | null;
  email: string | null;
  mobile: string | null;
  city: string | null;
  managerType: string;
  systemUserId: string | null;
  primaryRole: string | null;
};

type RiderAssignment = {
  id: number;
  name: string | null;
  mobile: string;
  city: string | null;
  status: string;
  areaManagerId: number | null;
  areaManagerName: string | null;
  areaManagerCode: string | null;
  areaManagerRole: string | null;
  areaManagerMobile: string | null;
};

type AssignmentResponse = {
  success: boolean;
  error?: string;
  data?: {
    items: RiderAssignment[];
    assignedCount: number;
    totalCount: number;
    managers: AssignableManager[];
  };
};

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(handle);
  }, [value, delay]);
  return debounced;
}

function managerLabel(am: AssignableManager) {
  const name = am.fullName?.trim() || "Unnamed";
  const id = am.systemUserId?.trim() || `AM ${am.id}`;
  const role = (am.primaryRole ?? "").toUpperCase() === "SUPER_ADMIN" ? "Super Admin" : am.managerType === "RIDER" ? "Rider" : "Merchant";
  const place = am.city?.trim();
  return [id, name, role, place].filter(Boolean).join(" · ");
}

export function RiderAreaManagerAssignPanel() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [assignment, setAssignment] = useState<AssignmentFilter>("all");
  const [savingId, setSavingId] = useState<number | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(search, 400);

  const { data, isFetching, error } = useQuery<AssignmentResponse>({
    queryKey: ["area-managers", "rider-assignments", debouncedSearch, assignment],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
      if (assignment !== "all") params.set("assignment", assignment);
      const res = await fetch(`/api/area-manager/rider-assignments?${params}`, {
        credentials: "include",
      });
      const json = (await res.json()) as AssignmentResponse;
      if (!res.ok || !json?.success) {
        throw new Error(json?.error ?? "Failed to load riders");
      }
      return json;
    },
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    placeholderData: (prev) => prev,
  });

  const items = data?.data?.items ?? [];
  const managers = data?.data?.managers ?? [];
  const assignedCount = data?.data?.assignedCount ?? 0;
  const totalCount = data?.data?.totalCount ?? 0;

  async function assign(riderId: number, areaManagerId: number | null) {
    setSavingId(riderId);
    setRowError(null);
    try {
      const res = await fetch("/api/area-manager/rider-assignments", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ riderId, areaManagerId }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setRowError(json?.error ?? "Could not update assignment");
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["area-managers", "rider-assignments"] });
    } catch {
      setRowError("Could not update assignment");
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-gray-900">Assign a team leader</p>
          <p className="mt-0.5 text-xs text-gray-500">
            The rider sees this person on Connect with Team Leader and can call or WhatsApp them.
            {totalCount > 0 ? ` ${assignedCount} of ${totalCount} riders assigned.` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5">
            {(
              [
                ["all", "All"],
                ["unassigned", "Unassigned"],
                ["assigned", "Assigned"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setAssignment(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md ${
                  assignment === key ? "bg-white text-gray-900 shadow-sm" : "text-gray-600"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              placeholder="Search rider name, phone, city"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-gray-300 py-1.5 pl-8 pr-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>
      </div>

      {rowError ? <p className="text-sm text-red-600">{rowError}</p> : null}
      {managers.length === 0 && !isFetching ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          No active area managers to assign. Add an area manager first, then come back here.
        </p>
      ) : null}

      {isFetching && !data ? (
        <div className="flex justify-center py-8">
          <LoadingSpinner />
        </div>
      ) : error ? (
        <p className="text-sm text-red-600">
          {error instanceof Error ? error.message : "Failed to load riders"}
        </p>
      ) : items.length === 0 ? (
        <p className="py-4 text-sm text-gray-500">No riders found.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead>
              <tr>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                  Rider
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                  Phone
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                  City
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                  Status
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                  Area manager
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {items.map((rider) => (
                <tr key={rider.id}>
                  <td className="whitespace-nowrap px-3 py-2 text-sm text-gray-900">
                    <div className="font-medium">{rider.name?.trim() || "—"}</div>
                    <div className="text-xs text-gray-500">GMR{rider.id}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-sm text-gray-600">{rider.mobile}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-sm text-gray-600">{rider.city || "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-800">
                      {rider.status}
                    </span>
                  </td>
                  <td className="min-w-[240px] px-3 py-2">
                    <select
                      aria-label={`Area manager for ${rider.name || `GMR${rider.id}`}`}
                      disabled={savingId === rider.id || managers.length === 0}
                      value={rider.areaManagerId ?? ""}
                      onChange={(e) => {
                        const next = e.target.value ? Number(e.target.value) : null;
                        void assign(rider.id, next);
                      }}
                      className="w-full max-w-md rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
                    >
                      <option value="">Unassigned</option>
                      {managers.map((am) => (
                        <option key={am.id} value={am.id}>
                          {managerLabel(am)}
                          {am.mobile ? "" : " · no phone"}
                        </option>
                      ))}
                    </select>
                    {rider.areaManagerId ? (
                      <p className="mt-1 text-[11px] text-gray-500">
                        Area manager ID {rider.areaManagerCode || rider.areaManagerId}
                        {rider.areaManagerRole?.toUpperCase() === "SUPER_ADMIN" ? " · Super Admin" : ""}
                        {rider.areaManagerName ? ` · ${rider.areaManagerName}` : ""}
                      </p>
                    ) : null}
                    {rider.areaManagerId && !rider.areaManagerMobile ? (
                      <p className="mt-1 text-[11px] text-amber-700">
                        {rider.areaManagerName || "This manager"} has no phone, so the rider cannot call them.
                      </p>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function AssignRiderAreaManagerButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-purple-600 bg-white px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50"
      >
        <UserPlus className="h-4 w-4" />
        Assign Rider area manager
      </button>
      {open ? (
        <div
          className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="assign-rider-am-title"
          onClick={() => setOpen(false)}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="my-8 w-full max-w-5xl rounded-2xl bg-white p-5 shadow-xl"
          >
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 id="assign-rider-am-title" className="text-lg font-semibold text-gray-900">
                Assign Rider area manager
              </h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100"
              >
                Close
              </button>
            </div>
            <RiderAreaManagerAssignPanel />
          </div>
        </div>
      ) : null}
    </>
  );
}
