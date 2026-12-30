'use client';

import {
  useQuery,
  useMutation,
  useQueryClient,
  useInfiniteQuery,
  keepPreviousData,
} from '@tanstack/react-query';
import { merchantKeys } from '@/lib/query-keys';
import { mapPayoutSettlementApiResponse } from '@/lib/merchant-payout-utils';
import { isValidPartnerStoreId } from '@/lib/partner-store-id-shared';
import { readDashboardWalletCache, writeDashboardWalletCache, clearDashboardWalletCache } from '@/lib/partner-dashboard-cache';
import { applyPartnerWalletFreezeOverlay } from '@/lib/merchant-wallet-freeze-overlay';
import { usePartnerMerchantQueriesEnabled } from '@/context/MerchantSessionContext';
import {
  waitForPartnerSessionBackgroundRefresh,
} from '@/lib/auth/partner-session-focus-gate';
import { useHydrated } from '@/hooks/useHydrated';
import { fetchPartnerApi } from '@/lib/partner-fetch';
import {
  readStoreOperationsCache,
  writeStoreOperationsCache,
} from '@/lib/partner-store-operations-cache';
import type { LedgerEntry } from '@/lib/wallet-types';

export type { LedgerEntry };
export interface WalletSummary {
  available_balance: number;
  locked_balance?: number;
  withdrawable_balance?: number;
  pending_balance: number;
  hold_balance?: number;
  locked_settlement_total?: number;
  total_balance?: number;
  settlement_paused?: boolean;
  today_earning: number;
  yesterday_earning: number;
  total_earned: number;
  total_withdrawn: number;
  pending_withdrawal_total: number;
  in_process_withdrawal_total: number;
  status?: string;
  isFrozen?: boolean;
  freezeReason?: string | null;
  frozenAt?: string | null;
  held_balance?: number;
  pending_withdrawal?: number;
  processing_withdrawal?: number;
  paid_amount?: number;
  failed_amount?: number;
  withdrawal_allowed?: boolean;
  /** From Threshold (`payment_payout_rules`) via wallet engine */
  min_withdrawal_amount?: number;
  max_withdrawal_amount?: number;
}

export type WalletAnalyticsPeriod = 'week' | 'month' | 'quarter';

export interface WalletAnalyticsPoint {
  date: string;
  label: string;
  earnings: number;
  withdrawals: number;
}

export interface WalletAnalytics {
  period: WalletAnalyticsPeriod;
  series: WalletAnalyticsPoint[];
  period_total_earnings: number;
  period_total_withdrawals: number;
  period_transaction_count: number;
  total_earned: number;
  total_withdrawn: number;
}

export interface PayoutSummary {
  paid: number;
  in_process: number;
  pending: number;
  failed: number;
  total: number;
}

export interface PayoutRequestRow {
  id: number;
  amount: number;
  net_payout_amount: number;
  status: string;
  requested_at: string;
  completed_at: string | null;
  utr_reference: string | null;
  failure_reason: string | null;
}

export interface PayoutRequestsResponse {
  summary: PayoutSummary;
  recent: PayoutRequestRow[];
}

export interface LedgerResponse {
  entries: LedgerEntry[];
  total: number;
}

export interface BankAccount {
  id: number;
  account_holder_name: string;
  account_number: string | null;
  account_number_masked: string | null;
  ifsc_code: string;
  bank_name: string;
  branch_name: string | null;
  account_type: string | null;
  is_verified: boolean;
  verification_status: string | null;
  bank_proof_type: string | null;
  bank_proof_file_url: string | null;
  upi_qr_screenshot_url: string | null;
  created_at: string | null;
  updated_at: string | null;
  upi_id: string | null;
  is_primary: boolean;
  is_active: boolean;
  is_disabled: boolean;
  payout_method: string;
}

export interface SelfDeliveryRider {
  id: number;
  rider_name: string;
  rider_mobile: string;
  rider_email?: string | null;
  vehicle_number?: string | null;
  is_primary?: boolean;
  is_active: boolean;
  has_active_orders: boolean;
}

export interface StoreOperationsData {
  operational_status: string;
  opens_at?: string | null;
  today_date?: string;
  today_slots?: { start: string; end: string }[];
  configured_today_slots?: { start: string; end: string }[];
  active_slot?: { start: string; end: string } | null;
  schedule_phase?: 'OFF_DAY' | 'BREAK' | 'WITHIN_SLOT' | 'OUTSIDE_HOURS' | 'NO_HOURS';
  schedule_status_label?: string;
  within_operating_hours?: boolean;
  last_toggled_by_email?: string | null;
  last_toggle_type?: string | null;
  last_toggled_by_name?: string | null;
  last_toggled_by_id?: string | number | null;
  restriction_type?: string | null;
  within_hours_but_restricted?: boolean;
  last_toggled_at?: string | null;
  block_auto_open?: boolean;
  is_today_scheduled_closed?: boolean;
  auto_open_from_schedule?: boolean;
  schedule_end_prompt_active?: boolean;
  schedule_end_prompt_expires_at?: string | null;
  next_schedule_transition_at?: string | null;
  countdown_at?: string | null;
  countdown_kind?: string | null;
  countdown_wall_label?: string | null;
  close_reason?: string | null;
  unavailable_reason?: string | null;
  is_delisted?: boolean;
  delisted_at?: string | null;
  manual_close_until?: string | null;
  license_blocked?: boolean;
  approval_status?: string | null;
  scheduled_time_offs?: Array<{
    id: number;
    reason: string | null;
    starts_at: string;
    ends_at: string;
    status: string;
    phase: 'active' | 'upcoming';
  }>;
  active_rush?: {
    is_active: true;
    remaining_minutes: number;
    marked_from: string | null;
  } | null;
}

export interface StoreSettingsData {
  self_delivery?: boolean;
}

// ---------- Fetchers ----------
async function fetchWallet(storeId: string, options?: { lite?: boolean }): Promise<WalletSummary> {
  await waitForPartnerSessionBackgroundRefresh();
  const lite = options?.lite !== false;
  const res = await fetchPartnerApi(
    `/api/merchant/wallet?storeId=${encodeURIComponent(storeId)}${lite ? '&lite=1' : '&lite=0'}`,
    { credentials: 'include' },
  );
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  const mapped: WalletSummary = {
    available_balance: data.available_balance ?? 0,
    locked_balance: 0,
    withdrawable_balance: data.withdrawable_balance ?? data.available_balance ?? 0,
    pending_balance: data.pending_balance ?? 0,
    hold_balance: data.hold_balance ?? 0,
    locked_settlement_total: 0,
    total_balance: data.total_balance,
    settlement_paused: data.settlement_paused === true,
    today_earning: data.today_earning ?? 0,
    yesterday_earning: data.yesterday_earning ?? 0,
    total_earned: data.total_earned ?? 0,
    total_withdrawn: data.total_withdrawn ?? 0,
    pending_withdrawal_total: data.pending_withdrawal_total ?? data.pending_withdrawal ?? 0,
    in_process_withdrawal_total: data.in_process_withdrawal_total ?? data.processing_withdrawal ?? 0,
    status: data.status,
    isFrozen: data.isFrozen === true || data.is_frozen === true || String(data.status ?? "").toUpperCase() === "FROZEN",
    freezeReason: data.freezeReason ?? null,
    frozenAt: data.frozenAt ?? null,
    held_balance: data.held_balance ?? data.hold_balance ?? 0,
    pending_withdrawal: data.pending_withdrawal ?? data.pending_withdrawal_total ?? 0,
    processing_withdrawal: data.processing_withdrawal ?? data.in_process_withdrawal_total ?? 0,
    paid_amount: data.paid_amount ?? data.total_withdrawn ?? 0,
    failed_amount: data.failed_amount ?? 0,
    withdrawal_allowed: data.withdrawal_allowed !== false && !(data.isFrozen === true || data.is_frozen === true),
    min_withdrawal_amount:
      Number.isFinite(Number(data.min_withdrawal_amount)) && Number(data.min_withdrawal_amount) > 0
        ? Number(data.min_withdrawal_amount)
        : undefined,
    max_withdrawal_amount:
      Number.isFinite(Number(data.max_withdrawal_amount)) && Number(data.max_withdrawal_amount) > 0
        ? Number(data.max_withdrawal_amount)
        : undefined,
  };
  return applyPartnerWalletFreezeOverlay(storeId, mapped);
}

async function fetchWalletAnalytics(
  storeId: string,
  period: WalletAnalyticsPeriod
): Promise<WalletAnalytics> {
  const res = await fetch(
    `/api/merchant/wallet/analytics?storeId=${encodeURIComponent(storeId)}&period=${period}`
  );
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error ?? 'Failed to load wallet analytics');
  return {
    period: (data.period as WalletAnalyticsPeriod) ?? period,
    series: Array.isArray(data.series) ? data.series : [],
    period_total_earnings: data.period_total_earnings ?? 0,
    period_total_withdrawals: data.period_total_withdrawals ?? 0,
    period_transaction_count: data.period_transaction_count ?? 0,
    total_earned: data.total_earned ?? 0,
    total_withdrawn: data.total_withdrawn ?? 0,
  };
}

async function fetchPayoutRequests(
  storeId: string,
  limit = 5
): Promise<PayoutRequestsResponse> {
  const res = await fetch(
    `/api/merchant/payout-requests?storeId=${encodeURIComponent(storeId)}&limit=${limit}`
  );
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error ?? 'Failed to load payouts');
  return {
    summary: data.summary ?? { paid: 0, in_process: 0, pending: 0, failed: 0, total: 0 },
    recent: Array.isArray(data.recent) ? data.recent : [],
  };
}

async function fetchLedger(
  storeId: string,
  params: { limit: number; offset: number; from?: string; to?: string; direction?: string; category?: string; search?: string }
): Promise<LedgerResponse> {
  const search = new URLSearchParams({ storeId, limit: String(params.limit), offset: String(params.offset) });
  if (params.from) search.set('from', params.from);
  if (params.to) search.set('to', params.to);
  if (params.direction && params.direction !== 'all') search.set('direction', params.direction);
  if (params.category) search.set('category', params.category);
  if (params.search?.trim()) search.set('search', params.search.trim());
  const res = await fetch(`/api/merchant/wallet/ledger?${search}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return { entries: data.entries ?? [], total: data.total ?? 0 };
}

export async function fetchPayoutSettlement(
  storeId: string,
  from: Date,
  to: Date,
  opts?: { cycleId?: number | null },
): Promise<import('@/lib/merchant-payout-utils').PayoutSettlementSummary> {
  const params = new URLSearchParams({
    storeId,
    from: from.toISOString(),
    to: to.toISOString(),
  });
  if (opts?.cycleId != null && opts.cycleId > 0) {
    params.set('cycleId', String(opts.cycleId));
  }
  const res = await fetch(`/api/merchant/wallet/payout-settlement?${params}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return mapPayoutSettlementApiResponse((data.settlement ?? {}) as Record<string, unknown>);
}

export async function fetchPayoutCycles(
  storeId: string,
  limit = 50,
): Promise<
  Array<{
    id: number;
    status: 'OPEN' | 'CLOSED';
    close_reason: string | null;
    period_start: string;
    period_end: string | null;
    payout_request_id: number | null;
    net_payout: number;
    estimated_payout: number;
    order_count: number;
    settlement: Record<string, unknown> | null;
  }>
> {
  const params = new URLSearchParams({ storeId, limit: String(limit) });
  const res = await fetch(`/api/merchant/wallet/payout-cycles?${params}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return (data.cycles ?? []) as Array<{
    id: number;
    status: 'OPEN' | 'CLOSED';
    close_reason: string | null;
    period_start: string;
    period_end: string | null;
    payout_request_id: number | null;
    net_payout: number;
    estimated_payout: number;
    order_count: number;
    settlement: Record<string, unknown> | null;
  }>;
}

async function fetchBankAccounts(storeId: string): Promise<BankAccount[]> {
  const res = await fetch(`/api/merchant/bank-accounts?storeId=${encodeURIComponent(storeId)}`);
  const data = await res.json();
  if (!data.success || !Array.isArray(data.accounts)) return [];
  return data.accounts.map((a: Record<string, unknown>) => ({
    id: a.id as number,
    account_holder_name: a.account_holder_name as string,
    account_number: (a.account_number as string) ?? null,
    account_number_masked: (a.account_number_masked as string) ?? null,
    ifsc_code: a.ifsc_code as string,
    bank_name: a.bank_name as string,
    branch_name: (a.branch_name as string) ?? null,
    account_type: (a.account_type as string) ?? null,
    is_verified: !!a.is_verified,
    verification_status: (a.verification_status as string) ?? null,
    bank_proof_type: (a.bank_proof_type as string) ?? null,
    bank_proof_file_url: (a.bank_proof_file_url as string) ?? null,
    upi_qr_screenshot_url: (a.upi_qr_screenshot_url as string) ?? null,
    created_at: (a.created_at as string) ?? null,
    updated_at: (a.updated_at as string) ?? null,
    upi_id: (a.upi_id as string) ?? null,
    is_primary: !!a.is_primary,
    is_active: !!a.is_active,
    is_disabled: !!a.is_disabled,
    payout_method: (a.payout_method as string) ?? 'bank',
  }));
}

const STORE_OPS_STALE_MS = 15 * 1000;
const storeOpsInflight = new Map<string, Promise<StoreOperationsData>>();

export async function fetchStoreOperations(storeId: string): Promise<StoreOperationsData> {
  const existing = storeOpsInflight.get(storeId);
  if (existing) return existing;
  const pending = (async () => {
    const url = `/api/store-operations?store_id=${encodeURIComponent(storeId)}`;
    const res = await fetchPartnerApi(url, {
      credentials: 'include',
      cache: 'no-store',
    });
    let data: StoreOperationsData & { error?: string };
    try {
      data = (await res.json()) as StoreOperationsData & { error?: string };
    } catch {
      throw new Error('Network error — could not load store operations');
    }
    if (!res.ok) throw new Error(data.error ?? 'Failed to fetch store operations');
    writeStoreOperationsCache(storeId, data);
    return data;
  })().finally(() => {
    if (storeOpsInflight.get(storeId) === pending) storeOpsInflight.delete(storeId);
  });
  storeOpsInflight.set(storeId, pending);
  return pending;
}

async function fetchStoreSettings(storeId: string): Promise<StoreSettingsData> {
  await waitForPartnerSessionBackgroundRefresh();
  const res = await fetch(`/api/merchant/store-settings?storeId=${encodeURIComponent(storeId)}`, {
    credentials: 'include',
  });
  let data: StoreSettingsData & { error?: string };
  try {
    data = (await res.json()) as StoreSettingsData & { error?: string };
  } catch {
    throw new Error('Network error — could not load store settings');
  }
  if (!res.ok) throw new Error(data.error ?? 'Failed to fetch store settings');
  return data;
}

export async function fetchSelfDeliveryRiders(storeId: string): Promise<SelfDeliveryRider[]> {
  await waitForPartnerSessionBackgroundRefresh();
  const res = await fetch(`/api/merchant/self-delivery-riders?storeId=${encodeURIComponent(storeId)}`, {
    credentials: 'include',
  });
  const data = await res.json();
  if (!res.ok || !Array.isArray(data.riders)) return [];
  return data.riders.map((r: Record<string, unknown>) => ({
    id: r.id as number,
    rider_name: String(r.rider_name ?? ''),
    rider_mobile: String(r.rider_mobile ?? ''),
    rider_email: typeof r.rider_email === 'string' ? r.rider_email : null,
    vehicle_number: typeof r.vehicle_number === 'string' ? r.vehicle_number : null,
    is_primary: r.is_primary === true,
    is_active: r.is_active !== false,
    has_active_orders: !!r.has_active_orders,
  }));
}

// ---------- Hooks ----------

/** Wallet summary; shared cache between dashboard and payments. */
export function useMerchantWallet(
  storeId: string | null,
  options?: { enabled?: boolean; lite?: boolean; live?: boolean },
) {
  const authReady = usePartnerMerchantQueriesEnabled(storeId);
  const enabled = (options?.enabled ?? true) && authReady;
  const lite = options?.lite !== false;
  const hydrated = useHydrated();
  // Read cache even while auth gate is closed so placeholder paints instantly.
  const cached = hydrated && storeId ? readDashboardWalletCache(storeId) : null;
  return useQuery({
    queryKey: [...merchantKeys.wallet(storeId ?? ''), lite ? 'lite' : 'full'],
    queryFn: async () => {
      const data = await fetchWallet(storeId!, { lite });
      writeDashboardWalletCache(storeId!, data);
      return data;
    },
    enabled,
    staleTime: 15 * 1000,
    gcTime: 5 * 60 * 1000,
    placeholderData: cached
      ? applyPartnerWalletFreezeOverlay(storeId!, cached)
      : keepPreviousData,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    refetchInterval: options?.live ? 2000 : false,
  });
}

export function useMerchantWalletAnalytics(
  storeId: string | null,
  period: WalletAnalyticsPeriod,
  options?: { enabled?: boolean }
) {
  const enabled =
    (options?.enabled ?? true) && !!storeId && isValidPartnerStoreId(storeId);
  return useQuery({
    queryKey: merchantKeys.walletAnalytics(storeId ?? '', period),
    queryFn: () => fetchWalletAnalytics(storeId!, period),
    enabled,
    staleTime: 30 * 1000,
    refetchOnMount: 'always',
  });
}

export function useMerchantPayoutRequests(
  storeId: string | null,
  limit = 5,
  options?: { enabled?: boolean; live?: boolean }
) {
  const enabled =
    (options?.enabled ?? true) && !!storeId && isValidPartnerStoreId(storeId);
  return useQuery({
    queryKey: merchantKeys.payoutRequests(storeId ?? '', limit),
    queryFn: () => fetchPayoutRequests(storeId!, limit),
    enabled,
    staleTime: options?.live ? 0 : 45 * 1000,
    refetchInterval: options?.live ? 3000 : false,
    refetchOnWindowFocus: true,
  });
}

/** Payout cycle settlement summary (ledger SSOT); cached per store + period/cycle. */
export function usePayoutSettlement(
  storeId: string | null,
  periodStart: Date | null,
  periodEnd: Date | null,
  options?: { enabled?: boolean; cycleId?: number | null },
) {
  const from = periodStart?.toISOString() ?? '';
  const to = periodEnd?.toISOString() ?? '';
  const cycleId = options?.cycleId ?? null;
  const enabled =
    (options?.enabled ?? true) &&
    !!storeId &&
    isValidPartnerStoreId(storeId) &&
    ((!!from && !!to && !!periodStart && !!periodEnd) || (cycleId != null && cycleId > 0));
  return useQuery({
    queryKey: merchantKeys.payoutSettlement(storeId ?? '', from, to, cycleId),
    queryFn: () =>
      fetchPayoutSettlement(storeId!, periodStart ?? new Date(0), periodEnd ?? new Date(), {
        cycleId,
      }),
    enabled,
    staleTime: 60 * 1000,
  });
}

export function usePayoutCycles(storeId: string | null, options?: { enabled?: boolean; limit?: number }) {
  const enabled = (options?.enabled ?? true) && !!storeId && isValidPartnerStoreId(storeId);
  return useQuery({
    queryKey: ['merchant', 'payout-cycles', storeId ?? '', options?.limit ?? 50],
    queryFn: () => fetchPayoutCycles(storeId!, options?.limit ?? 50),
    enabled,
    staleTime: 45 * 1000,
  });
}

/** Paginated ledger with filters; keepPreviousData for smooth pagination. */
export function useMerchantLedger(
  storeId: string | null,
  params: { limit: number; offset: number; from?: string; to?: string; direction?: string; category?: string; search?: string },
  options?: { enabled?: boolean; live?: boolean }
) {
  const enabled = (options?.enabled ?? true) && !!storeId && isValidPartnerStoreId(storeId);
  return useQuery({
    queryKey: merchantKeys.ledger(storeId ?? '', params),
    queryFn: () => fetchLedger(storeId!, params),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: options?.live ? 0 : 30 * 1000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: options?.live ? 3000 : false,
  });
}

/** Bank accounts; refetch when withdrawal/bank section is opened. */
export function useMerchantBankAccounts(storeId: string | null, options?: { enabled?: boolean }) {
  const enabled = (options?.enabled ?? true) && !!storeId && isValidPartnerStoreId(storeId);
  return useQuery({
    queryKey: merchantKeys.bankAccounts(storeId ?? ''),
    queryFn: () => fetchBankAccounts(storeId!),
    enabled,
  });
}

/** Store open/closed, slots, last toggled; used by dashboard. */
export function useStoreOperations(
  storeId: string | null,
  options?: { enabled?: boolean; refetchInterval?: number | false }
) {
  const enabled = (options?.enabled ?? true) && !!storeId;
  const hydrated = useHydrated();
  const cached = hydrated && storeId ? readStoreOperationsCache(storeId) : null;
  return useQuery({
    queryKey: merchantKeys.storeOperations(storeId ?? ''),
    queryFn: () => fetchStoreOperations(storeId!),
    enabled,
    // Live open/close must pick up schedule boundaries within seconds, not minutes.
    staleTime: STORE_OPS_STALE_MS,
    gcTime: 20 * 60 * 1000,
    placeholderData: cached ?? keepPreviousData,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchInterval: options?.refetchInterval ?? false,
  });
}

/** Self-delivery toggle; used by dashboard. */
export function useStoreSettings(storeId: string | null, options?: { enabled?: boolean }) {
  const authReady = usePartnerMerchantQueriesEnabled(storeId);
  const enabled = (options?.enabled ?? true) && authReady;
  return useQuery({
    queryKey: merchantKeys.storeSettings(storeId ?? ''),
    queryFn: () => fetchStoreSettings(storeId!),
    enabled,
    staleTime: 15 * 1000,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
  });
}

/** Self-delivery riders for the active outlet. */
export function useSelfDeliveryRiders(storeId: string | null, options?: { enabled?: boolean }) {
  const authReady = usePartnerMerchantQueriesEnabled(storeId);
  const enabled = (options?.enabled ?? true) && authReady;
  return useQuery({
    queryKey: merchantKeys.selfDeliveryRiders(storeId ?? ''),
    queryFn: () => fetchSelfDeliveryRiders(storeId!),
    enabled,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: false,
  });
}

// ---------- Mutations with cache invalidation ----------

export function usePayoutRequestMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { storeId: string; amount: number; bank_account_id: number }) => {
      const res = await fetch('/api/merchant/payout-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        const reason = typeof data.freezeReason === 'string' ? data.freezeReason.trim() : '';
        throw new Error(
          data.code === 'WALLET_FROZEN'
            ? reason
              ? `Withdrawals are currently disabled. Reason: ${reason}`
              : data.error ?? 'Withdrawals are currently disabled.'
            : data.error ?? 'Withdrawal request failed',
        );
      }
      if (!data.success) throw new Error(data.error ?? 'Withdrawal request failed');
      return data;
    },
    onSuccess: (_, variables) => {
      clearDashboardWalletCache(variables.storeId);
      queryClient.invalidateQueries({ queryKey: merchantKeys.wallet(variables.storeId) });
      queryClient.invalidateQueries({ queryKey: [...merchantKeys.all, 'ledger', variables.storeId] });
      queryClient.invalidateQueries({
        queryKey: [...merchantKeys.all, 'wallet-analytics', variables.storeId],
      });
      queryClient.invalidateQueries({
        queryKey: [...merchantKeys.all, 'payout-requests', variables.storeId],
      });
    },
  });
}

export function useInvalidateMerchantWallet() {
  const queryClient = useQueryClient();
  return (storeId: string) => {
    queryClient.invalidateQueries({ queryKey: merchantKeys.wallet(storeId) });
  };
}

export function useInvalidateMerchantLedger() {
  const queryClient = useQueryClient();
  return (storeId: string) => {
    queryClient.invalidateQueries({ queryKey: [...merchantKeys.all, 'ledger', storeId] });
  };
}

export function useInvalidateBankAccounts() {
  const queryClient = useQueryClient();
  return (storeId: string) => {
    queryClient.invalidateQueries({ queryKey: merchantKeys.bankAccounts(storeId) });
  };
}

export function useInvalidateStoreOperations() {
  const queryClient = useQueryClient();
  return (storeId: string) => {
    queryClient.invalidateQueries({ queryKey: merchantKeys.storeOperations(storeId) });
  };
}

export function useInvalidateSelfDeliveryRiders() {
  const queryClient = useQueryClient();
  return (storeId: string) => {
    queryClient.invalidateQueries({ queryKey: merchantKeys.selfDeliveryRiders(storeId) });
  };
}

export function useInvalidateStoreSettings() {
  const queryClient = useQueryClient();
  return (storeId: string) => {
    queryClient.invalidateQueries({ queryKey: merchantKeys.storeSettings(storeId) });
  };
}
