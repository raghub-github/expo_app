"use client";

import React, { useState, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import {
  Store,
  Package,
  MapPin,
  UserCheck,
  UserX,
  Clock,
  Activity,
  Building2,
  Building,
  Search,
  Plus,
} from "lucide-react";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { useAppSearchParams } from "@/hooks/useAppSearchParams";
import type { AreaManagerListItem } from "@/store/api/areaManagerApi";
import { AssignRiderAreaManagerButton } from "@/app/dashboard/area-managers/RiderAreaManagerAssignPanel";
import { RegisterRiderButton } from "@/app/dashboard/area-managers/RegisterRiderButton";

const CARD_MIN_HEIGHT = "min-h-[110px]";
const brokenRiderPhotos = new Set<string>();
const riderPhotoChecks = new Map<string, Promise<boolean>>();
const BROKEN_PHOTO_STORE = "gm-broken-rider-photos";

function photoWasBroken(src: string): boolean {
  if (brokenRiderPhotos.has(src)) return true;
  try {
    const raw = sessionStorage.getItem(BROKEN_PHOTO_STORE);
    const parsed = raw ? (JSON.parse(raw) as string[]) : [];
    if (Array.isArray(parsed) && parsed.includes(src)) {
      brokenRiderPhotos.add(src);
      return true;
    }
  } catch {
    /* session storage can be blocked */
  }
  return false;
}

function rememberBrokenPhoto(src: string) {
  brokenRiderPhotos.add(src);
  try {
    const raw = sessionStorage.getItem(BROKEN_PHOTO_STORE);
    const parsed = raw ? (JSON.parse(raw) as string[]) : [];
    const next = Array.isArray(parsed) ? parsed.filter((item) => item !== src) : [];
    next.push(src);
    sessionStorage.setItem(BROKEN_PHOTO_STORE, JSON.stringify(next.slice(-80)));
  } catch {
    /* session storage can be blocked */
  }
}

function riderPhotoExists(src: string): Promise<boolean> {
  const existing = riderPhotoChecks.get(src);
  if (existing) return existing;
  const check = fetch(src, { credentials: "include", cache: "force-cache" })
    .then((res) => res.ok)
    .catch(() => false)
    .then((ok) => {
      if (!ok) rememberBrokenPhoto(src);
      return ok;
    });
  riderPhotoChecks.set(src, check);
  return check;
}

function RiderPhoto({
  src,
  name,
  onOpen,
}: {
  src: string | null;
  name: string;
  onOpen: (src: string) => void;
}) {
  const [failed, setFailed] = useState(() => !src || photoWasBroken(src));
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!src || photoWasBroken(src)) {
      setFailed(true);
      setReady(false);
      return;
    }
    let cancelled = false;
    void riderPhotoExists(src).then((ok) => {
      if (cancelled) return;
      if (!ok) {
        setFailed(true);
        setReady(false);
      } else {
        setFailed(false);
        setReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [src]);

  if (!src || failed || !ready) {
    return (
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gray-100 text-xs font-semibold text-gray-600">
        {(name.trim() || "R").slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(src)}
      className="h-10 w-10 shrink-0 cursor-pointer overflow-hidden rounded-full border border-gray-200"
      aria-label={`View photo of ${name}`}
    >
      <img
        src={src}
        alt=""
        className="h-full w-full object-cover"
        onError={() => {
          rememberBrokenPhoto(src);
          setFailed(true);
          setReady(false);
        }}
      />
    </button>
  );
}

interface MerchantMetrics {
  managerType: "MERCHANT";
  isSuperAdmin?: boolean;
  canMerchant?: boolean;
  canRider?: boolean;
  stores: { total: number; verified: number; pending: number; rejected: number; active: number };
  parents: { total: number };
  children: { total: number };
}

interface RiderMetrics {
  managerType: "RIDER";
  isSuperAdmin?: boolean;
  canMerchant?: boolean;
  canRider?: boolean;
  riders: { total: number; active: number; inactive: number; blocked: number };
  availability: { online: number; busy: number; offline: number };
  riderShortageAlerts: Array<{
    localityCode: string | null;
    totalRiders: number;
    activeRiders: number;
    online: number;
    busy: number;
    offline: number;
    isZeroCoverage: boolean;
    isLowAvailability: boolean;
  }>;
}

type MetricsData = MerchantMetrics | RiderMetrics;

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(handle);
  }, [value, delay]);
  return debounced;
}

const AreaManagerRow = React.memo(function AreaManagerRow({ am }: { am: AreaManagerListItem }) {
  return (
    <tr>
      <td className="px-3 py-2 text-sm text-gray-900 whitespace-nowrap">
        <div>{am.fullName ?? "—"}</div>
        <div className="text-xs text-gray-500">{am.systemUserId?.trim() || `AM ${am.id}`}</div>
      </td>
      <td className="px-3 py-2 text-sm text-gray-600 whitespace-nowrap">
        {am.email ?? "—"}
      </td>
      <td className="px-3 py-2 text-sm text-gray-600 whitespace-nowrap">
        {am.city ?? "—"}
      </td>
      <td className="px-3 py-2 text-sm text-gray-600 whitespace-nowrap">
        {[am.areaCode, am.localityCode].filter(Boolean).join(" / ") || "—"}
      </td>
      <td className="px-3 py-2 whitespace-nowrap">
        <span
          className={`inline-flex px-2 py-0.5 text-xs font-medium rounded-full ${
            am.status === "ACTIVE"
              ? "bg-green-100 text-green-800"
              : "bg-gray-100 text-gray-800"
          }`}
        >
          {am.status}
        </span>
      </td>
    </tr>
  );
});

function isSuperAdminRow(am: AreaManagerListItem) {
  return (am.primaryRole ?? "").toUpperCase() === "SUPER_ADMIN";
}

function AreaManagerTable({ rows }: { rows: AreaManagerListItem[] }) {
  if (rows.length === 0) {
    return <p className="py-3 text-sm text-gray-500">None in this group.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-gray-200">
        <thead>
          <tr>
            <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Name</th>
            <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Email</th>
            <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">City</th>
            <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Area / Locality</th>
            <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-200 bg-white">
          {rows.map((am) => (
            <AreaManagerRow key={am.id} am={am} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SuperAdminAreaManagerList({
  managerType,
  embedded = false,
}: {
  managerType: "MERCHANT" | "RIDER";
  embedded?: boolean;
}) {
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 400);
  const groupLabel = managerType === "MERCHANT" ? "Merchant area managers" : "Rider area managers";

  const { data: counts } = useQuery<{
    success: boolean;
    data?: { merchant: number; rider: number };
  }>({
    queryKey: ["area-managers", "counts"],
    queryFn: async () => {
      const res = await fetch("/api/area-manager/list/counts", { credentials: "include" });
      const json = await res.json();
      return json;
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    placeholderData: (prev) => prev,
  });

  const { data: merchantListData, isFetching: listLoading } = useQuery<{
    success: boolean;
    data?: { items: AreaManagerListItem[] };
  }>({
    queryKey: ["area-managers", "list", managerType],
    queryFn: async () => {
      const res = await fetch(
        `/api/area-manager/list?type=${managerType}&includeSuperAdmins=1&limit=100`,
        { credentials: "include" }
      );
      const json = await res.json();
      return json;
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    placeholderData: (prev) => prev,
  });

  const list: AreaManagerListItem[] = merchantListData?.data?.items ?? [];

  const searchLower = debouncedSearch.trim().toLowerCase();
  const filteredList = useMemo(
    () =>
      searchLower
        ? list.filter(
            (am) =>
              (am.fullName ?? "").toLowerCase().includes(searchLower) ||
              (am.email ?? "").toLowerCase().includes(searchLower) ||
              (am.systemUserId ?? "").toLowerCase().includes(searchLower) ||
              (am.city ?? "").toLowerCase().includes(searchLower) ||
              (am.areaCode ?? "").toLowerCase().includes(searchLower) ||
              (am.localityCode ?? "").toLowerCase().includes(searchLower)
          )
        : list,
    [list, searchLower]
  );
  const superAdmins = filteredList.filter(isSuperAdminRow);
  const typedManagers = filteredList.filter(
    (am) => !isSuperAdminRow(am) && am.managerType === managerType
  );

  return (
    <div className={embedded ? "space-y-4 px-4 py-4" : "rounded-lg border border-gray-200 bg-white p-4 space-y-4"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {embedded ? <span className="text-sm text-gray-500">{groupLabel}</span> : (
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-gray-700">Area managers</span>
          {counts?.data && (
            <span className="text-sm text-gray-500">
              {managerType === "MERCHANT" ? "Merchant" : "Rider"}:{" "}
              <span className="font-medium text-gray-700">
                {managerType === "MERCHANT" ? counts.data.merchant : counts.data.rider}
              </span>
            </span>
          )}
        </div>
        )}
        <div className="relative w-full sm:w-56">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
          <input
            type="search"
            placeholder="Search by name, email, city..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
          />
        </div>
      </div>
      {listLoading ? (
        <div className="flex justify-center py-8 table-container min-h-[250px]">
          <LoadingSpinner />
        </div>
      ) : list.length === 0 ? (
        <p className="text-sm text-gray-500 py-4">No area managers found.</p>
      ) : filteredList.length === 0 ? (
        <p className="text-sm text-gray-500 py-4">
          No matches for &quot;{debouncedSearch.trim()}&quot;.
        </p>
      ) : (
        <div className="space-y-6">
          <section>
            <h3 className="mb-2 text-sm font-semibold text-purple-800">
              Super admins <span className="font-normal text-gray-500">({superAdmins.length})</span>
            </h3>
            <AreaManagerTable rows={superAdmins} />
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold text-gray-900">
              {groupLabel} <span className="font-normal text-gray-500">({typedManagers.length})</span>
            </h3>
            <AreaManagerTable rows={typedManagers} />
          </section>
        </div>
      )}
    </div>
  );
}

function StatCard({
  title,
  value,
  icon: Icon,
  href,
  subtitle,
  compact = false,
  bgColor = "bg-white",
  iconBgColor = "bg-gray-100",
  iconColor = "text-gray-600",
  textColor = "text-gray-900",
}: {
  title: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  href?: string;
  subtitle?: string;
  compact?: boolean;
  bgColor?: string;
  iconBgColor?: string;
  iconColor?: string;
  textColor?: string;
}) {
  const content = (
    <div
      className={`rounded-lg border border-gray-200 ${bgColor} h-full flex flex-col ${
        compact ? "p-3" : "p-6"
      } ${CARD_MIN_HEIGHT} transition-all duration-200`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex-1 min-w-0">
          <p className={`font-medium text-gray-600 mb-0.5 ${compact ? "text-xs" : "text-sm"}`}>
            {title}
          </p>
          <p className={`am-num font-bold ${textColor} ${compact ? "text-xl" : "text-3xl"}`}>
            {value}
          </p>
          {subtitle != null && (
            <p className={`mt-0.5 text-gray-500 ${compact ? "text-[10px]" : "text-xs"}`}>
              {subtitle}
            </p>
          )}
        </div>
        <div className={`rounded-md ${iconBgColor} flex-shrink-0 ${compact ? "p-1.5" : "p-2"}`}>
          <Icon className={`${iconColor} ${compact ? "h-4 w-4" : "h-5 w-5"}`} />
        </div>
      </div>
    </div>
  );
  if (href) {
    return (
      <Link href={href} className="block transition hover:shadow-md">
        {content}
      </Link>
    );
  }
  return content;
}

function ActiveRidersPanel({
  activeCount,
  onlineCount,
  allZones = false,
  includeAreaManagers = false,
}: {
  activeCount: number;
  onlineCount: number;
  allZones?: boolean;
  includeAreaManagers?: boolean;
}) {
  const queryClient = useQueryClient();
  const [riderList, setRiderList] = useState<"managers" | "active" | "pending" | "review">(
    includeAreaManagers ? "managers" : "active"
  );
  const showPending = riderList !== "active";
  type RiderListItem = {
    id: number;
    name: string | null;
    mobile: string;
    localityCode: string | null;
    availabilityStatus: string;
    onboardingStage: string;
    kycStatus: string;
    status: string;
    selfieUrl: string | null;
    dutyOffReason: string | null;
    dutyOffNote: string | null;
  };
  const underVerification = (rider: { onboardingStage: string; kycStatus: string }) =>
    rider.kycStatus === "REJECTED" || rider.onboardingStage === "APPROVAL" || rider.kycStatus === "REVIEW";
  const activeQuery = useQuery<{ success: boolean; data?: { items: RiderListItem[] } }>({
    queryKey: ["area-managers", "active-riders", "active"],
    queryFn: async () => {
      const res = await fetch("/api/area-manager/riders?status=ACTIVE&limit=50", { credentials: "include" });
      return res.json();
    },
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const pendingQuery = useQuery<{ success: boolean; data?: { items: RiderListItem[] } }>({
    queryKey: ["area-managers", "active-riders", "pending"],
    queryFn: async () => {
      const res = await fetch("/api/area-manager/riders?pendingOnboarding=1&limit=50", { credentials: "include" });
      return res.json();
    },
    staleTime: 8_000,
    refetchInterval: 8_000,
    refetchOnWindowFocus: true,
  });
  const { data: managerCounts } = useQuery<{
    success: boolean;
    data?: { merchant: number; rider: number };
  }>({
    queryKey: ["area-managers", "counts"],
    queryFn: async () => {
      const res = await fetch("/api/area-manager/list/counts", { credentials: "include" });
      return res.json();
    },
    enabled: includeAreaManagers,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const managerCount = managerCounts?.data?.rider ?? 0;
  const onboardingItems = pendingQuery.data?.data?.items ?? [];
  const pendingCount = onboardingItems.filter((rider) => !underVerification(rider)).length;
  const reviewCount = onboardingItems.filter(underVerification).length;
  const fetchedItems = showPending ? onboardingItems : (activeQuery.data?.data?.items ?? []);
  const isFetching = showPending ? pendingQuery.isFetching : activeQuery.isFetching;
  const items =
    riderList === "review"
      ? fetchedItems.filter(underVerification)
      : riderList === "pending"
        ? fetchedItems.filter((rider) => !underVerification(rider))
        : fetchedItems;
  const [dutyOffId, setDutyOffId] = useState<number | null>(null);
  const [photo, setPhoto] = useState<{ src: string; name: string } | null>(null);
  const [continueRequest, setContinueRequest] = useState<{
    id: number;
    mobile: string;
    name: string | null;
    token: number;
  } | null>(null);
  const [dutyOff, setDutyOff] = useState<{ id: number; name: string } | null>(null);
  const [dutyReason, setDutyReason] = useState("");
  const [dutyNote, setDutyNote] = useState("");

  const dutyReasons = [
    { id: "not_responding", label: "Not responding" },
    { id: "vehicle_issue", label: "Vehicle issue" },
    { id: "documents_pending", label: "Documents pending" },
    { id: "misconduct", label: "Misconduct" },
    { id: "shift_ended", label: "Shift ended" },
    { id: "other", label: "Other" },
  ];

  function openDutyOff(rider: { id: number; name: string | null }) {
    setDutyOff({ id: rider.id, name: rider.name?.trim() || `GMR${rider.id}` });
    setDutyReason("");
    setDutyNote("");
  }

  async function turnDutyOff() {
    if (!dutyOff || !dutyReason) return;
    const riderId = dutyOff.id;
    setDutyOffId(riderId);
    try {
      const res = await fetch(`/api/area-manager/riders/${riderId}/duty`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          on: false,
          reason: dutyReason,
          note: dutyReason === "other" ? dutyNote.trim() : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) return;
      setDutyOff(null);
      await queryClient.invalidateQueries({ queryKey: ["area-managers"] });
    } finally {
      setDutyOffId(null);
    }
  }

  return (
    <section className="rounded-lg border border-gray-200 bg-white [&>div:first-child]:-mb-px">
      <div className="sticky top-0 z-30 flex flex-wrap items-end justify-between gap-3 rounded-t-lg border border-gray-200 bg-white px-4 py-3 shadow-[0_1px_0_0_#fff]">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">
            {riderList === "managers"
              ? "Area managers"
              : riderList === "review"
                ? "Under verification"
                : riderList === "pending"
                  ? "Pending onboarding"
                  : "Active Log"}
          </h3>
          <p className="mt-0.5 text-xs text-gray-500">
            {riderList === "managers"
              ? `${managerCount} rider area manager${managerCount === 1 ? "" : "s"}`
              : riderList === "review"
              ? `${items.length} rider${items.length === 1 ? "" : "s"} under verification${allZones ? "" : " for this area manager"}`
              : riderList === "pending"
                ? `${items.length} rider${items.length === 1 ? "" : "s"} pending onboarding${allZones ? "" : " for this area manager"}`
                : `${activeCount} currently active${allZones ? "" : " for this area manager"}${onlineCount > 0 ? ` · ${onlineCount} online now` : ""}`}
          </p>
        </div>
        <div className="inline-flex rounded-md bg-gray-100 p-1 text-sm font-medium">
          {includeAreaManagers ? (
          <button
            type="button"
            onClick={() => setRiderList("managers")}
            className={`inline-flex cursor-pointer items-center rounded px-3 py-1.5 ${riderList === "managers" ? "bg-white text-gray-900 shadow" : "text-gray-600"}`}
          >
            Area managers
            <span className={`ml-1.5 rounded px-1.5 py-0.5 text-xs ${riderList === "managers" ? "bg-gray-100 text-gray-800" : "bg-white text-gray-600"}`}>
              {managerCount}
            </span>
          </button>
          ) : null}
          <button
            type="button"
            onClick={() => setRiderList("active")}
            className={`inline-flex cursor-pointer items-center rounded px-3 py-1.5 ${riderList === "active" ? "bg-white text-gray-900 shadow" : "text-gray-600"}`}
          >
            Active Log
            <span className={`ml-1.5 rounded px-1.5 py-0.5 text-xs ${riderList === "active" ? "bg-gray-100 text-gray-800" : "bg-white text-gray-600"}`}>
              {activeCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setRiderList("pending")}
            className={`inline-flex cursor-pointer items-center rounded px-3 py-1.5 ${riderList === "pending" ? "bg-purple-600 text-white shadow" : "text-gray-600"}`}
          >
            Pending Onboarding
            <span className={`ml-1.5 rounded px-1.5 py-0.5 text-xs ${riderList === "pending" ? "bg-white/20 text-white" : "bg-white text-gray-600"}`}>
              {pendingCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setRiderList("review")}
            className={`inline-flex cursor-pointer items-center rounded px-3 py-1.5 ${riderList === "review" ? "bg-purple-600 text-white shadow" : "text-gray-600"}`}
          >
            Under verification
            <span className={`ml-1.5 rounded px-1.5 py-0.5 text-xs ${riderList === "review" ? "bg-white/20 text-white" : "bg-white text-gray-600"}`}>
              {reviewCount}
            </span>
          </button>
        </div>
      </div>
      {riderList === "managers" ? (
        <SuperAdminAreaManagerList managerType="RIDER" embedded />
      ) : isFetching && items.length === 0 ? (
        <div className="flex justify-center py-8">
          <LoadingSpinner />
        </div>
      ) : items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-gray-500">
          {riderList === "review"
            ? "No riders are under verification."
            : riderList === "pending"
              ? "No riders are pending onboarding."
              : allZones
                ? "No active riders available."
                : "No active riders available in your area."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead>
              <tr>
                <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Rider</th>
                <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Phone</th>
                <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Locality</th>
                <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                  {showPending ? "Stage" : "Now"}
                </th>
                {showPending ? (
                  <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Onboarding</th>
                ) : (
                  <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Duty</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {items.map((rider) => (
                <tr key={rider.id}>
                  <td className="whitespace-nowrap px-4 py-2.5 text-sm text-gray-900">
                    <div className="flex items-center gap-3">
                      <RiderPhoto
                        src={rider.selfieUrl}
                        name={rider.name?.trim() || `GMR${rider.id}`}
                        onOpen={(photoSrc) =>
                          setPhoto({ src: photoSrc, name: rider.name?.trim() || `GMR${rider.id}` })
                        }
                      />
                      <div>
                        <div className="font-medium">{rider.name?.trim() || "—"}</div>
                        <div className="text-xs text-gray-500">GMR{rider.id}</div>
                      </div>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-sm text-gray-600">{rider.mobile}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-sm text-gray-600">{rider.localityCode || "—"}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-800">
                      {showPending
                        ? rider.kycStatus === "REJECTED"
                          ? "Rejected"
                          : rider.onboardingStage === "APPROVAL" || rider.kycStatus === "REVIEW"
                            ? "Under review"
                            : rider.onboardingStage === "MOBILE_VERIFIED"
                              ? "Mobile verified"
                              : rider.onboardingStage === "KYC"
                                ? "KYC"
                                : rider.onboardingStage === "PAYMENT"
                                  ? "Payment"
                                  : rider.onboardingStage || "Pending"
                        : rider.availabilityStatus === "BUSY"
                          ? "ON THE WAY"
                          : rider.availabilityStatus === "ONLINE"
                            ? "WAITING"
                            : "OFFLINE"}
                    </span>
                  </td>
                  {showPending ? (
                  <td className="whitespace-nowrap px-4 py-2.5">
                    {rider.kycStatus === "REJECTED" || rider.onboardingStage === "APPROVAL" || rider.kycStatus === "REVIEW" ? (
                      <div className="flex items-center gap-2">
                        <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${rider.kycStatus === "REJECTED" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}>
                          {rider.kycStatus === "REJECTED" ? "Rejected" : "Under review"}
                        </span>
                        {rider.kycStatus === "REJECTED" ? (
                          <button
                            type="button"
                            onClick={() =>
                              setContinueRequest({
                                id: rider.id,
                                mobile: rider.mobile,
                                name: rider.name,
                                token: Date.now(),
                              })
                            }
                            className="inline-flex cursor-pointer rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-purple-700"
                          >
                            Complete onboarding
                          </button>
                        ) : null}
                      </div>
                    ) : (
                    <button
                      type="button"
                      onClick={() =>
                        setContinueRequest({
                          id: rider.id,
                          mobile: rider.mobile,
                          name: rider.name,
                          token: Date.now(),
                        })
                      }
                      className="inline-flex cursor-pointer rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-purple-700"
                    >
                      Complete onboarding
                    </button>
                    )}
                  </td>
                  ) : (
                  <td className="whitespace-nowrap px-4 py-2.5">
                    {(() => {
                      const reasonLabel =
                        rider.availabilityStatus === "OFFLINE"
                          ? rider.dutyOffReason === "other" && rider.dutyOffNote
                            ? rider.dutyOffNote
                            : dutyReasons.find((reason) => reason.id === rider.dutyOffReason)?.label
                          : null;
                      return (
                        <div className="flex flex-col items-start gap-1.5">
                          {reasonLabel ? (
                            <span className="relative rounded-full bg-rose-50 px-2.5 py-1 text-[11px] font-medium leading-none text-rose-700">
                              {reasonLabel}
                              <span className="absolute -bottom-1 left-3 h-2 w-2 rotate-45 rounded-[2px] bg-rose-50" />
                            </span>
                          ) : null}
                          <button
                            type="button"
                            role="switch"
                            aria-checked={rider.availabilityStatus === "ONLINE" || rider.availabilityStatus === "BUSY"}
                            aria-label={`Duty for ${rider.name || `GMR${rider.id}`}`}
                            disabled={
                              dutyOffId === rider.id ||
                              (rider.availabilityStatus !== "ONLINE" && rider.availabilityStatus !== "BUSY")
                            }
                            onClick={() => openDutyOff(rider)}
                            className={`relative h-6 w-11 rounded-full transition ${
                              rider.availabilityStatus === "ONLINE" || rider.availabilityStatus === "BUSY"
                                ? "bg-green-500"
                                : "bg-gray-300"
                            } disabled:opacity-60`}
                          >
                            <span
                              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow ${
                                rider.availabilityStatus === "ONLINE" || rider.availabilityStatus === "BUSY"
                                  ? "left-5"
                                  : "left-0.5"
                              }`}
                            />
                          </button>
                        </div>
                      );
                    })()}
                  </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <RegisterRiderButton hideTrigger continueRequest={continueRequest} />
      {dutyOff ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Turn duty off">
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-gray-900">Turn duty off</h3>
            <p className="mt-1 text-sm text-gray-600">
              {dutyOff.name} will go offline. Select a reason.
            </p>
            <div className="mt-4 space-y-2">
              {dutyReasons.map((reason) => (
                <label key={reason.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-800">
                  <input
                    type="radio"
                    name="duty-off-reason"
                    value={reason.id}
                    checked={dutyReason === reason.id}
                    onChange={() => setDutyReason(reason.id)}
                  />
                  {reason.label}
                </label>
              ))}
            </div>
            {dutyReason === "other" ? (
              <textarea
                value={dutyNote}
                onChange={(event) => setDutyNote(event.target.value.slice(0, 200))}
                placeholder="Write the reason"
                rows={3}
                className="mt-3 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900"
              />
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDutyOff(null)}
                disabled={dutyOffId === dutyOff.id}
                className="rounded-lg px-3 py-2 text-sm font-medium text-gray-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void turnDutyOff()}
                disabled={!dutyReason || (dutyReason === "other" && !dutyNote.trim()) || dutyOffId === dutyOff.id}
                className="rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {dutyOffId === dutyOff.id ? "Turning off…" : "Turn off"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {photo ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={photo.name}
          onClick={() => setPhoto(null)}
        >
          <div onClick={(event) => event.stopPropagation()} className="max-w-lg">
            <img src={photo.src} alt={photo.name} className="max-h-[80vh] w-full rounded-xl object-contain" />
            <p className="mt-2 text-center text-sm font-medium text-white">{photo.name}</p>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function AreaManagerDashboardClient() {
  const queryClient = useQueryClient();
  const searchParams = useAppSearchParams();
  const requestedView = searchParams.get("amView") === "rider" ? "RIDER" : "MERCHANT";

  const {
    data,
    isLoading,
    error,
  } = useQuery<{
    success: boolean;
    data?: MetricsData;
  }>({
    queryKey: ["area-managers", "metrics", requestedView],
    queryFn: async () => {
      const res = await fetch(`/api/area-manager/metrics?view=${requestedView}`, {
        credentials: "include",
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error ?? "Failed to load metrics");
      }
      return json;
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    placeholderData: (prev) => prev,
  });

  // Preload manager lists only for super admin to avoid 403 calls for scoped roles.
  useEffect(() => {
    const metrics = data?.data;
    if (!metrics || metrics.managerType !== "MERCHANT" || !metrics.isSuperAdmin) return;
    queryClient.prefetchQuery({
      queryKey: ["area-managers", "merchant"],
      queryFn: async () => {
        const res = await fetch("/api/area-manager/list?type=MERCHANT", {
          credentials: "include",
        });
        return res.json();
      },
      staleTime: 5 * 60 * 1000,
    });
  }, [queryClient, data?.data]);

  if (
    (isLoading && !data) ||
    (data?.data?.canMerchant &&
      data?.data?.canRider &&
      data.data.managerType !== requestedView)
  ) {
    return (
      <div className="flex items-center justify-center py-12">
        <LoadingSpinner />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4">
        <p className="text-sm font-medium text-red-800">
          {error instanceof Error ? error.message : String(error)}
        </p>      </div>
    );
  }

  if (!data?.data) {
    return (
      <div className="rounded-lg border border-gray-200 bg-white p-6">
        <p className="text-gray-500">No metrics available.</p>
      </div>
    );
  }

  const metrics = data.data;

  if (metrics.managerType === "MERCHANT") {
    const merchantData = metrics as MerchantMetrics;
    const isSuperAdmin = !!merchantData.isSuperAdmin;

    const cardsGrid = (
      <div
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
      >
        <StatCard
          title="Parent Stores"
          value={merchantData.parents.total}
          icon={Building2}
          href="/dashboard/area-managers/stores?filter=parent"
          compact
          bgColor="bg-white"
          iconBgColor="bg-gray-100"
          iconColor="text-gray-600"
          textColor="text-gray-900"
        />
        <StatCard
          title="Child Stores"
          value={merchantData.children.total}
          icon={Building}
          href="/dashboard/area-managers/stores?filter=child"
          compact
          bgColor="bg-white"
          iconBgColor="bg-gray-100"
          iconColor="text-gray-600"
          textColor="text-gray-900"
        />
        <StatCard
          title="Verified Stores"
          value={merchantData.stores.verified}
          icon={UserCheck}
          href="/dashboard/area-managers/stores?status=VERIFIED"
          compact
          bgColor="bg-white"
          iconBgColor="bg-gray-100"
          iconColor="text-gray-600"
          textColor="text-gray-900"
        />
        <StatCard
          title="Rejected Stores"
          value={merchantData.stores.rejected}
          icon={UserX}
          href="/dashboard/area-managers/stores?status=REJECTED"
          compact
          bgColor="bg-white"
          iconBgColor="bg-gray-100"
          iconColor="text-gray-600"
          textColor="text-gray-900"
        />
        <StatCard
          title="Pending Stores"
          value={merchantData.stores.pending}
          icon={Clock}
          href="/dashboard/area-managers/stores?status=PENDING"
          compact
          bgColor="bg-white"
          iconBgColor="bg-gray-100"
          iconColor="text-gray-600"
          textColor="text-gray-900"
        />
        <StatCard
          title="Active Stores"
          value={merchantData.stores.active}
          icon={Activity}
          href="/dashboard/area-managers/stores"
          compact
          bgColor="bg-white"
          iconBgColor="bg-gray-100"
          iconColor="text-gray-600"
          textColor="text-gray-900"
        />
      </div>
    );

    return (
      <div className="am-dash space-y-5">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Link
            href={`/dashboard/area-managers/stores/register-parent?returnTo=${encodeURIComponent("/dashboard/area-managers/stores?filter=parent")}`}
            className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-purple-600 bg-white px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50"
          >
            <Plus className="h-4 w-4" />
            Register Parent
          </Link>
        </div>
        {cardsGrid}
        {isSuperAdmin && (
          <SuperAdminAreaManagerList managerType="MERCHANT" />
        )}
      </div>
    );
  }

  const riderData = data.data as RiderMetrics;
  if (riderData.isSuperAdmin) {
    return (
      <div className="am-dash space-y-5">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <AssignRiderAreaManagerButton />
            <RegisterRiderButton />
          </div>
        </div>
        <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          <StatCard
            title="Total Riders"
            value={riderData.riders.total}
            icon={Package}
            href="/dashboard/area-managers/riders"
            compact
          />
          <StatCard
            title="Active Riders"
            value={riderData.riders.active}
            icon={UserCheck}
            href="/dashboard/area-managers/riders?status=ACTIVE"
            compact
          />
          <StatCard
            title="Inactive Riders"
            value={riderData.riders.inactive}
            icon={UserX}
            href="/dashboard/area-managers/riders?status=INACTIVE"
            compact
          />
          <StatCard
            title="Blocked Riders"
            value={riderData.riders.blocked}
            icon={UserX}
            href="/dashboard/area-managers/riders?status=BLOCKED"
            compact
          />
          <StatCard
            title="Online"
            value={riderData.availability.online}
            icon={Activity}
            href="/dashboard/rx"
            compact
          />
          <StatCard
            title="Offline"
            value={riderData.availability.offline}
            icon={MapPin}
            href="/dashboard/rx"
            compact
          />
        </div>
        <ActiveRidersPanel
          activeCount={riderData.riders.active}
          onlineCount={riderData.availability.online}
          allZones
          includeAreaManagers
        />
      </div>
    );
  }

  return (
    <div className="am-dash space-y-5">
      <div className="flex flex-wrap items-center justify-end gap-3">
        <RegisterRiderButton />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        <StatCard title="Total Riders" value={riderData.riders.total} icon={Package} href="/dashboard/area-managers/riders" compact />
        <StatCard title="Active Riders" value={riderData.riders.active} icon={UserCheck} href="/dashboard/area-managers/riders?status=ACTIVE" compact />
        <StatCard title="Inactive Riders" value={riderData.riders.inactive} icon={UserX} href="/dashboard/area-managers/riders?status=INACTIVE" compact />
        <StatCard title="Blocked Riders" value={riderData.riders.blocked} icon={UserX} href="/dashboard/area-managers/riders?status=BLOCKED" compact />
        <StatCard title="Online" value={riderData.availability.online} icon={Activity} href="/dashboard/area-managers/riders?status=ACTIVE" compact />
        <StatCard title="Offline" value={riderData.availability.offline} icon={MapPin} href="/dashboard/area-managers/riders" compact />
      </div>
      <ActiveRidersPanel activeCount={riderData.riders.active} onlineCount={riderData.availability.online} />
    </div>
  );
}
