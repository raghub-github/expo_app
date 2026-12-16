import { assertStoreAccess, storeAccessDeniedResponse } from '@/lib/auth/assert-store-access';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { roundMoney, computeMerchantWithdrawalBuckets } from '@/lib/wallet-types';
import { withRouteTimeout, RouteTimeoutError } from '@/lib/route-timeout';
import { backfillMissingDeliveredOrderCredits, backfillMissingCancelledOrderLedger } from '@/lib/backfill-merchant-wallet-credits';
import { latestRunningBalanceFromLedgerRows } from '@/lib/merchant-wallet-ledger-display';
import { fetchMerchantWalletFromEngine } from '@/lib/merchant-withdrawal-engine-client';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co";
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "placeholder-service-role-key";

function getDb() {
  return createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function resolveStoreInternalId(db: ReturnType<typeof getDb>, storeId: string): Promise<number | null> {
  const { data, error } = await db
    .from('merchant_stores')
    .select('id')
    .eq('store_id', storeId)
    .single();
  if (error || !data) return null;
  return data.id as number;
}

async function readMerchantPayoutAmountLimits(
  db: ReturnType<typeof getDb>
): Promise<{ minAmount: number; maxAmount: number }> {
  const fallback = { minAmount: 100, maxAmount: 100_000 };
  try {
    const { data, error } = await db
      .from('payment_payout_rules')
      .select('min_payout_amount, max_payout_amount')
      .eq('party_type', 'MERCHANT')
      .eq('is_active', true)
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return fallback;
    const min = Number(data.min_payout_amount);
    const max = Number(data.max_payout_amount);
    return {
      minAmount: Number.isFinite(min) && min > 0 ? min : fallback.minAmount,
      maxAmount: Number.isFinite(max) && max > 0 ? max : fallback.maxAmount,
    };
  } catch {
    return fallback;
  }
}

/**
 * GET /api/merchant/wallet?storeId=GMMC1015
 * Returns wallet summary (V2) for the store: all balance buckets,
 * lifetime totals, today/yesterday earnings, pending withdrawals.
 */
export async function GET(req: NextRequest) {
  try {
    return await withRouteTimeout('merchant.wallet.get', 15_000, async () => {
    const storeId = req.nextUrl.searchParams.get('storeId') ?? req.nextUrl.searchParams.get('store_id');
    const reconcile = req.nextUrl.searchParams.get('reconcile') === '1';
    const lite = req.nextUrl.searchParams.get('lite') !== '0';
    if (!storeId?.trim()) {
      return NextResponse.json({ error: 'storeId is required' }, { status: 400 });
    }
    const storeAccess = await assertStoreAccess(storeId.trim());
    if (!storeAccess.ok) return storeAccessDeniedResponse(storeAccess);

    const db = getDb();
    const merchantStoreId = await resolveStoreInternalId(db, storeId.trim());
    if (merchantStoreId === null) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 });
    }

    const engineWallet = await fetchMerchantWalletFromEngine(merchantStoreId, { lite, reconcile });
    if (engineWallet) {
      const summary = { ...engineWallet };
      delete summary.success;
      return NextResponse.json({
        success: true,
        store_id: storeId,
        ...summary,
      });
    }

    // Backfill runs in the background — never block the read path (scheduled worker also heals drift).
    void (async () => {
      try {
        await backfillMissingDeliveredOrderCredits(db, merchantStoreId);
        await backfillMissingCancelledOrderLedger(db, merchantStoreId);
      } catch (backfillErr) {
        console.warn('[merchant/wallet] backfill skipped/failed:', (backfillErr as Error).message);
      }
    })();

    // V2 select includes locked_balance + lifetime columns. Older prod DBs may
    // not have those columns yet — Postgres returns code 42703 (undefined_column)
    // and PostgREST surfaces it as PGRST204. Fall back to V1 column set and
    // default the missing V2 fields to 0 so the route never 500s on schema drift.
    let wallet: Record<string, unknown> | null = null;
    let walletError: { code?: string; message?: string } | null = null;
    {
      const v2 = await db
        .from('merchant_wallet')
        .select(`
          id, available_balance, pending_balance, hold_balance, reserve_balance,
          locked_balance, pending_settlement, lifetime_credit, lifetime_debit,
          total_earned, total_withdrawn, total_penalty, total_commission_deducted, status,
          settlement_paused, frozen_reason, frozen_at
        `)
        .eq('merchant_store_id', merchantStoreId)
        .single();
      const schemaDrift =
        v2.error?.code === '42703' ||
        v2.error?.code === 'PGRST204' ||
        (v2.error?.message ?? '').includes('does not exist');
      if (schemaDrift) {
        console.warn(
          '[merchant/wallet] V2 columns missing in prod DB, falling back to V1 select:',
          v2.error?.message
        );
        const v1 = await db
          .from('merchant_wallet')
          .select(`
            id, available_balance, pending_balance, hold_balance, reserve_balance,
            total_earned, total_withdrawn, status
          `)
          .eq('merchant_store_id', merchantStoreId)
          .single();
        wallet = (v1.data as Record<string, unknown> | null) ?? null;
        walletError = v1.error ?? null;
      } else {
        wallet = (v2.data as Record<string, unknown> | null) ?? null;
        walletError = v2.error ?? null;
      }
    }

    if (walletError && walletError.code !== 'PGRST116') {
      console.error('[merchant/wallet]', walletError);
      return NextResponse.json({ error: 'Failed to load wallet' }, { status: 500 });
    }

    let walletId: number;
    let available_balance = 0;
    let pending_balance = 0;
    let hold_balance = 0;
    let reserve_balance = 0;
    let locked_balance = 0;
    let pending_settlement = 0;
    let lifetime_credit = 0;
    let lifetime_debit = 0;
    let total_earned = 0;
    let total_withdrawn = 0;
    let total_penalty = 0;
    let total_commission_deducted = 0;
    let status = 'ACTIVE';
    let settlement_paused = false;
    let freezeReason: string | null = null;
    let frozenAt: string | null = null;

    if (wallet) {
      walletId = wallet.id as number;
      available_balance = Number(wallet.available_balance ?? 0);
      pending_balance = Number(wallet.pending_balance ?? 0);
      hold_balance = Number(wallet.hold_balance ?? 0);
      reserve_balance = Number(wallet.reserve_balance ?? 0);
      pending_settlement = Number(wallet.pending_settlement ?? 0);
      lifetime_credit = Number(wallet.lifetime_credit ?? 0);
      lifetime_debit = Number(wallet.lifetime_debit ?? 0);
      total_earned = Number(wallet.total_earned ?? 0);
      total_withdrawn = Number(wallet.total_withdrawn ?? 0);
      total_penalty = Number(wallet.total_penalty ?? 0);
      total_commission_deducted = Number(wallet.total_commission_deducted ?? 0);
      status = (wallet.status as string) ?? 'ACTIVE';
      settlement_paused = Boolean(wallet.settlement_paused);
      freezeReason = typeof wallet.frozen_reason === 'string' && wallet.frozen_reason.trim()
        ? wallet.frozen_reason.trim()
        : null;
      frozenAt = wallet.frozen_at ? String(wallet.frozen_at) : null;
    } else {
      const { data: newId, error: rpcError } = await db.rpc('get_or_create_merchant_wallet', {
        p_merchant_store_id: merchantStoreId,
      });
      if (rpcError || newId == null) {
        return NextResponse.json({ error: 'Wallet not found and could not be created' }, { status: 404 });
      }
      walletId = newId as number;
      const { data: newWallet } = await db.from('merchant_wallet').select('*').eq('id', walletId).single();
      if (newWallet) {
        available_balance = Number(newWallet.available_balance ?? 0);
        pending_balance = Number(newWallet.pending_balance ?? 0);
        hold_balance = Number(newWallet.hold_balance ?? 0);
        reserve_balance = Number(newWallet.reserve_balance ?? 0);
        pending_settlement = Number(newWallet.pending_settlement ?? 0);
        lifetime_credit = Number(newWallet.lifetime_credit ?? 0);
        lifetime_debit = Number(newWallet.lifetime_debit ?? 0);
        total_earned = Number(newWallet.total_earned ?? 0);
        total_withdrawn = Number(newWallet.total_withdrawn ?? 0);
        total_penalty = Number(newWallet.total_penalty ?? 0);
        total_commission_deducted = Number(newWallet.total_commission_deducted ?? 0);
        status = (newWallet.status as string) ?? 'ACTIVE';
        settlement_paused = Boolean(newWallet.settlement_paused);
        freezeReason = typeof newWallet.frozen_reason === 'string' && newWallet.frozen_reason.trim()
          ? newWallet.frozen_reason.trim()
          : null;
        frozenAt = newWallet.frozen_at ? String(newWallet.frozen_at) : null;
      }
    }

    if (reconcile) {
      const storedAvailableBeforeLedger = available_balance;

      const { data: balanceLedgerRows } = await db
        .from('merchant_wallet_ledger')
        .select('id, balance_type, balance_after, amount, direction, created_at, metadata')
        .eq('wallet_id', walletId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(5000);

      const ledgerRunningBalance = latestRunningBalanceFromLedgerRows(
        (balanceLedgerRows ?? []).map((row) => ({
          id: Number(row.id),
          balance_type: row.balance_type as string | null,
          balance_after: row.balance_after != null ? Number(row.balance_after) : null,
          amount: row.amount != null ? Number(row.amount) : null,
          direction: row.direction as string | null,
          created_at: row.created_at as string,
          metadata: row.metadata as Record<string, unknown> | null,
        }))
      );

      if ((balanceLedgerRows ?? []).length > 0) {
        available_balance = ledgerRunningBalance;
      }
      locked_balance = 0;

      if (
        (balanceLedgerRows ?? []).length > 0 &&
        Math.abs(storedAvailableBeforeLedger - ledgerRunningBalance) >= 0.01
      ) {
        try {
          const { client: sql } = await import('@/lib/drizzle');
          await sql`
            UPDATE merchant_wallet
            SET available_balance = ${ledgerRunningBalance},
                updated_at = NOW()
            WHERE id = ${walletId}
          `;
        } catch (syncErr) {
          console.warn('[merchant/wallet] sync available from ledger:', syncErr);
        }
      }
    }

    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const todayEnd = new Date(todayStart);
    todayEnd.setUTCDate(todayEnd.getUTCDate() + 1);
    const yesterdayStart = new Date(todayStart);
    yesterdayStart.setUTCDate(yesterdayStart.getUTCDate() - 1);

    let today_earning = 0;
    let yesterday_earning = 0;
    let pending_withdrawal_total = 0;
    let in_process_withdrawal_total = 0;

    const earningsPromise = db
      .from('merchant_wallet_ledger')
      .select('amount, created_at, category')
      .eq('wallet_id', walletId)
      .eq('direction', 'CREDIT')
      .in('category', ['ORDER_EARNING', 'ORDER_ADJUSTMENT'])
      .gte('created_at', yesterdayStart.toISOString())
      .lt('created_at', todayEnd.toISOString());

    const payoutsPromise = db
      .from('merchant_payout_requests')
      .select('net_payout_amount, status')
      .eq('wallet_id', walletId)
      .in('status', ['PENDING', 'APPROVED', 'PROCESSING']);

    const [{ data: ledgerRows }, { data: payoutRows }] = await Promise.all([
      earningsPromise,
      payoutsPromise,
    ]);

    (ledgerRows || []).forEach((row) => {
      const amt = Number(row.amount ?? 0);
      const at = row.created_at ? new Date(row.created_at as string) : null;
      if (!at) return;
      if (at >= todayStart && at < todayEnd) today_earning += amt;
      else if (at >= yesterdayStart && at < todayStart) yesterday_earning += amt;
    });

    if (payoutRows) {
      payoutRows.forEach((row) => {
        const amt = Number(row.net_payout_amount ?? 0);
        const st = String(row.status ?? '').toUpperCase();
        if (st === 'PENDING') pending_withdrawal_total += amt;
        else if (st === 'APPROVED' || st === 'PROCESSING') in_process_withdrawal_total += amt;
      });
    }

    const buckets = computeMerchantWithdrawalBuckets({
      available_balance,
      hold_balance,
      pending_withdrawal_total,
      in_process_withdrawal_total,
    });
    const withdrawable_balance = buckets.withdrawable_balance;
    pending_withdrawal_total = buckets.pending_withdrawal_total;
    in_process_withdrawal_total = buckets.in_process_withdrawal_total;
    const total_balance = roundMoney(available_balance + hold_balance + pending_balance);

    if (!lite && total_earned <= 0) {
      const { data: earningRows } = await db
        .from('merchant_wallet_ledger')
        .select('amount')
        .eq('wallet_id', walletId)
        .eq('direction', 'CREDIT')
        .in('category', ['ORDER_EARNING', 'ORDER_ADJUSTMENT'])
        .limit(5000);
      total_earned = roundMoney(
        (earningRows ?? []).reduce((s, row) => s + Number(row.amount ?? 0), 0)
      );
    }

    const payoutLimits = await readMerchantPayoutAmountLimits(db);

    return NextResponse.json({
      success: true,
      wallet_id: walletId,
      store_id: storeId,
      available_balance: roundMoney(available_balance),
      pending_balance: roundMoney(pending_balance),
      hold_balance: roundMoney(hold_balance),
      reserve_balance: roundMoney(reserve_balance),
      locked_balance: 0,
      pending_settlement: roundMoney(pending_settlement),
      lifetime_credit: roundMoney(lifetime_credit),
      lifetime_debit: roundMoney(lifetime_debit),
      total_earned: roundMoney(total_earned),
      total_withdrawn: roundMoney(total_withdrawn),
      total_penalty: roundMoney(total_penalty),
      total_commission_deducted: roundMoney(total_commission_deducted),
      status,
      today_earning: roundMoney(today_earning),
      yesterday_earning: roundMoney(yesterday_earning),
      pending_withdrawal_total: roundMoney(pending_withdrawal_total),
      in_process_withdrawal_total: roundMoney(in_process_withdrawal_total),
      locked_settlement_total: 0,
      withdrawable_balance,
      total_balance,
      settlement_paused,
      isFrozen: String(status).toUpperCase() === 'FROZEN',
      freezeReason: String(status).toUpperCase() === 'FROZEN' ? freezeReason : null,
      frozenAt: String(status).toUpperCase() === 'FROZEN' ? frozenAt : null,
      min_withdrawal_amount: payoutLimits.minAmount,
      max_withdrawal_amount: payoutLimits.maxAmount,
    });
    });
  } catch (e) {
    if (e instanceof RouteTimeoutError) {
      console.warn('[merchant/wallet] timeout after', e.ms, 'ms');
      return NextResponse.json({ error: 'timeout' }, { status: 504 });
    }
    console.error('[merchant/wallet]', e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
