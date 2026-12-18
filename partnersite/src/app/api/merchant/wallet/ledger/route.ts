import { assertStoreAccess, storeAccessDeniedResponse } from '@/lib/auth/assert-store-access';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { WALLET_CONSTANTS } from '@/lib/wallet-types';
import { backfillMissingDeliveredOrderCredits, backfillMissingCancelledOrderLedger, repairErroneousZeroCompensationCancellationDebits } from '@/lib/backfill-merchant-wallet-credits';
import {
  applyWithdrawableBalanceToLedgerEntries,
  buildWithdrawableBalanceByLedgerId,
} from '@/lib/merchant-wallet-ledger-display';
import { enrichLedgerWithPgTransactionIds } from '@/lib/enrich-ledger-pg-transaction-id';
import { enrichMerchantLedgerDescriptions } from '@/lib/enrich-merchant-ledger-descriptions';
import { mergeCancellationLedgerEntries } from '@/lib/merge-cancellation-ledger-entries';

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

/**
 * GET /api/merchant/wallet/ledger?storeId=GMMC1015&from=&to=&direction=&category=&search=&limit=50&offset=0
 * Returns paginated V2 ledger entries (includes balance_before, gst, commission, tds, order_id, status).
 */
export async function GET(req: NextRequest) {
  try {
    const storeId = req.nextUrl.searchParams.get('storeId') ?? req.nextUrl.searchParams.get('store_id');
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

    void (async () => {
      try {
        await backfillMissingDeliveredOrderCredits(db, merchantStoreId);
        await backfillMissingCancelledOrderLedger(db, merchantStoreId);
        await repairErroneousZeroCompensationCancellationDebits(merchantStoreId);
      } catch (backfillErr) {
        console.warn('[merchant/wallet/ledger] backfill:', backfillErr);
      }
    })();

    const { data: wallet } = await db
      .from('merchant_wallet')
      .select('id')
      .eq('merchant_store_id', merchantStoreId)
      .single();

    if (!wallet) {
      return NextResponse.json({
        success: true,
        entries: [],
        total: 0,
        limit: WALLET_CONSTANTS.DEFAULT_LEDGER_PAGE_SIZE,
        offset: 0,
      });
    }

    const walletId = wallet.id as number;

    void (async () => {
      try {
        const { repairCancellationLedgerWithdrawableMetadata } = await import(
          '@/lib/backfill-merchant-wallet-credits'
        );
        await repairCancellationLedgerWithdrawableMetadata(db, walletId);
      } catch (repairErr) {
        console.warn('[merchant/wallet/ledger] repair withdrawable metadata:', repairErr);
      }
    })();
    const from = req.nextUrl.searchParams.get('from');
    const to = req.nextUrl.searchParams.get('to');
    const direction = req.nextUrl.searchParams.get('direction');
    const category = req.nextUrl.searchParams.get('category');
    const search = req.nextUrl.searchParams.get('search')?.trim();
    const limit = Math.min(WALLET_CONSTANTS.MAX_LEDGER_PAGE_SIZE, Math.max(1, parseInt(req.nextUrl.searchParams.get('limit') ?? String(WALLET_CONSTANTS.DEFAULT_LEDGER_PAGE_SIZE), 10) || WALLET_CONSTANTS.DEFAULT_LEDGER_PAGE_SIZE));
    const offset = Math.max(0, parseInt(req.nextUrl.searchParams.get('offset') ?? '0', 10) || 0);

    let query = db
      .from('merchant_wallet_ledger')
      .select(
        'id, direction, category, balance_type, amount, balance_before, balance_after, reference_type, reference_id, reference_extra, description, metadata, status, order_id, gst_amount, commission_amount, tds_amount, created_at',
        { count: 'exact' }
      )
      .eq('wallet_id', walletId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (from) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
        query = query.gte('created_at', `${from}T00:00:00.000Z`);
      } else {
        const fromDate = new Date(from);
        if (!Number.isNaN(fromDate.getTime())) {
          query = query.gte('created_at', fromDate.toISOString());
        }
      }
    }
    if (to) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
        const toEnd = new Date(to + 'T23:59:59.999Z');
        query = query.lte('created_at', toEnd.toISOString());
      } else {
        const toDate = new Date(to);
        if (!Number.isNaN(toDate.getTime())) {
          query = query.lte('created_at', toDate.toISOString());
        }
      }
    }
    if (direction === 'CREDIT' || direction === 'DEBIT') {
      query = query.eq('direction', direction);
    }
    if (category === 'WITHDRAWAL') {
      // Merchant "Withdrawal" filter includes the AVAILABLE debit created at request time.
      query = query.in('category', ['WITHDRAWAL', 'HOLD_LOCK']);
    } else if (category) {
      query = query.eq('category', category);
    }
    if (search) {
      const safe = String(search).replace(/'/g, "''").slice(0, 200);
      query = query.or(`description.ilike.%${safe}%,reference_extra.ilike.%${safe}%`);
    }

    const { data: entries, error, count } = await query;

    if (error) {
      console.error('[merchant/wallet/ledger]', error);
      return NextResponse.json({ error: 'Failed to load ledger' }, { status: 500 });
    }

    const list = (entries || []).map((row) => ({
      id: row.id,
      direction: row.direction,
      category: row.category,
      balance_type: row.balance_type,
      amount: Number(row.amount),
      balance_before: row.balance_before != null ? Number(row.balance_before) : null,
      balance_after: Number(row.balance_after),
      reference_type: row.reference_type,
      reference_id: row.reference_id,
      reference_extra: row.reference_extra,
      description: row.description,
      metadata: row.metadata,
      status: row.status ?? 'COMPLETED',
      order_id: row.order_id ?? null,
      gst_amount: row.gst_amount != null ? Number(row.gst_amount) : null,
      commission_amount: row.commission_amount != null ? Number(row.commission_amount) : null,
      tds_amount: row.tds_amount != null ? Number(row.tds_amount) : null,
      created_at: row.created_at,
      formatted_order_id: null as string | null,
      table_id: null as string | null,
    }));

    const orderRefs = list.filter((e) => e.reference_type === 'ORDER' && e.reference_id != null);

    // Older ADMIN manual credit/debit rows only stored wallet_credit_request_id —
    // pull order_id from the original adjustment request metadata.
    const creditRequestIds = [
      ...new Set(
        list
          .map((e) => Number((e.metadata as Record<string, unknown> | null)?.wallet_credit_request_id))
          .filter((id) => Number.isFinite(id) && id > 0)
      ),
    ];
    const orderIdByCreditRequest = new Map<number, number>();
    if (creditRequestIds.length > 0) {
      const { data: creditReqs } = await db
        .from('merchant_wallet_credit_requests')
        .select('id, metadata')
        .in('id', creditRequestIds);
      for (const req of creditReqs || []) {
        const meta = (req.metadata ?? null) as Record<string, unknown> | null;
        const oid = Number(meta?.order_id ?? meta?.orders_core_id);
        if (Number.isFinite(oid) && oid > 0) {
          orderIdByCreditRequest.set(Number(req.id), oid);
        }
      }
    }

    const metaCoreIds = [
      ...new Set(
        list
          .map((e) => {
            const meta = (e.metadata as Record<string, unknown> | null) ?? null;
            const fromOrdersCore = Number(meta?.orders_core_id);
            if (Number.isFinite(fromOrdersCore) && fromOrdersCore > 0) return fromOrdersCore;
            const fromOrderId = Number(meta?.order_id);
            if (Number.isFinite(fromOrderId) && fromOrderId > 0) return fromOrderId;
            const fromReq = orderIdByCreditRequest.get(Number(meta?.wallet_credit_request_id));
            if (fromReq != null) return fromReq;
            return NaN;
          })
          .filter((id) => Number.isFinite(id) && id > 0)
      ),
    ];
    if (
      orderRefs.length > 0 ||
      metaCoreIds.length > 0 ||
      list.some((e) => Number(e.order_id) > 0) ||
      orderIdByCreditRequest.size > 0
    ) {
      const foodIds = [...new Set(orderRefs.map((e) => Number(e.reference_id!)).filter((id) => Number.isFinite(id) && id > 0))];
      const { data: foodRows } = foodIds.length
        ? await db.from('orders_food').select('id, order_id').in('id', foodIds)
        : { data: [] as { id: number; order_id: number }[] };
      const foodMap = new Map((foodRows || []).map((f: { id: number; order_id: number }) => [f.id, f.order_id]));
      const orderIds = [
        ...new Set([
          ...(foodRows || []).map((f: { order_id: number }) => f.order_id),
          ...metaCoreIds,
          ...list
            .map((e) => Number(e.order_id))
            .filter((id) => Number.isFinite(id) && id > 0),
        ]),
      ];
      let orderMeta: { id: number; order_id: string | null; formatted_order_id: string | null }[] = [];
      if (orderIds.length > 0) {
        const { data: coreRows } = await db
          .from('orders_core')
          .select('id, order_id, formatted_order_id')
          .in('id', orderIds);
        orderMeta = (coreRows || []) as {
          id: number;
          order_id: string | null;
          formatted_order_id: string | null;
        }[];

        // Also resolve by public formatted id when stored value is the GMF suffix
        // (e.g. request metadata.order_id = 100041 for GMF100041).
        const foundIds = new Set(orderMeta.map((o) => o.id));
        const missing = orderIds.filter((id) => !foundIds.has(id));
        if (missing.length > 0) {
          const orFilters = missing
            .flatMap((id) => [`formatted_order_id.eq.GMF${id}`, `formatted_order_id.eq.GM${id}`])
            .join(',');
          const { data: byFmt } = await db
            .from('orders_core')
            .select('id, order_id, formatted_order_id')
            .or(orFilters);
          for (const row of (byFmt || []) as {
            id: number;
            order_id: string | null;
            formatted_order_id: string | null;
          }[]) {
            if (!foundIds.has(row.id)) {
              orderMeta.push(row);
              foundIds.add(row.id);
            }
          }
        }
        if (!orderMeta.length) {
          const { data: ordRows } = await db
            .from('orders')
            .select('id, order_id, formatted_order_id')
            .in('id', orderIds);
          orderMeta = (ordRows || []) as {
            id: number;
            order_id: string | null;
            formatted_order_id: string | null;
          }[];
        }
      }
      const orderMetaMap = new Map(
        orderMeta.map((o) => [
          o.id,
          o.formatted_order_id?.trim() || o.order_id?.trim() || null,
        ])
      );
      // Map numeric suffixes (100041) → public id when core PK differs
      const suffixToPublic = new Map<string, { coreId: number; publicId: string }>();
      for (const o of orderMeta) {
        const publicId = (o.formatted_order_id?.trim() || o.order_id?.trim() || '').replace(/^#/, '');
        if (!publicId) continue;
        const digits = publicId.replace(/\D/g, '');
        if (digits) suffixToPublic.set(digits, { coreId: o.id, publicId });
        suffixToPublic.set(String(o.id), { coreId: o.id, publicId });
      }
      const resolvePublicOrderId = (entry: (typeof list)[number]): string | null => {
        const meta = (entry.metadata ?? null) as Record<string, unknown> | null;
        const fromMeta = String(meta?.formatted_order_id ?? '').trim().replace(/^#/, '');
        if (fromMeta && !/^\d+$/.test(fromMeta)) return fromMeta;

        const foodCore = entry.reference_id != null ? foodMap.get(Number(entry.reference_id)) : undefined;
        const fromReq = orderIdByCreditRequest.get(Number(meta?.wallet_credit_request_id));
        const metaCore =
          Number.isFinite(Number(meta?.orders_core_id)) && Number(meta?.orders_core_id) > 0
            ? Number(meta?.orders_core_id)
            : Number.isFinite(Number(meta?.order_id)) && Number(meta?.order_id) > 0
              ? Number(meta?.order_id)
              : fromReq ?? null;
        const coreId =
          foodCore ??
          metaCore ??
          (Number.isFinite(Number(entry.order_id)) && Number(entry.order_id) > 0
            ? Number(entry.order_id)
            : null);
        if (coreId != null) {
          const mapped = orderMetaMap.get(coreId);
          if (mapped) {
            entry.order_id = coreId;
            return mapped.replace(/^#/, '');
          }
          const viaSuffix = suffixToPublic.get(String(coreId));
          if (viaSuffix) {
            entry.order_id = viaSuffix.coreId;
            return viaSuffix.publicId.replace(/^#/, '');
          }
        }
        return null;
      };

      for (const e of list) {
        const meta = (e.metadata as Record<string, unknown> | null) ?? null;
        const ref = String(e.reference_type ?? '').toUpperCase();
        const hasLink =
          ref === 'ORDER' ||
          Number(e.order_id) > 0 ||
          !!meta?.formatted_order_id ||
          !!meta?.orders_core_id ||
          !!meta?.order_id ||
          !!meta?.wallet_credit_request_id;
        if (!hasLink) continue;
        const publicId = resolvePublicOrderId(e);
        if (publicId) {
          e.formatted_order_id = publicId;
          if (e.description) {
            e.description = e.description.replace(/Order #\d+/i, `Order ${publicId}`);
          }
        }
      }
    }

    const { data: bucketRows } = await db
      .from('merchant_wallet_ledger')
      .select('id, balance_type, balance_after, amount, direction, created_at, metadata')
      .eq('wallet_id', walletId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(5000);

    const withdrawableById = buildWithdrawableBalanceByLedgerId(
      (bucketRows ?? []).map((row) => ({
        id: row.id as number,
        balance_type: row.balance_type as string | null,
        balance_after: row.balance_after != null ? Number(row.balance_after) : null,
        amount: row.amount != null ? Number(row.amount) : null,
        direction: row.direction as string | null,
        created_at: row.created_at as string,
        metadata: row.metadata as Record<string, unknown> | null,
      }))
    );

    const enrichedList = applyWithdrawableBalanceToLedgerEntries(list, withdrawableById);

    const holdLedgerIds = enrichedList
      .filter((e) => String(e.category ?? '').toUpperCase() === 'HOLD_LOCK')
      .map((e) => e.id);
    if (holdLedgerIds.length > 0) {
      const { data: payoutRows } = await db
        .from('merchant_payout_requests')
        .select('id, hold_ledger_id, status')
        .in('hold_ledger_id', holdLedgerIds);
      const payoutIds = (payoutRows ?? []).map((p: { id: number }) => Number(p.id));
      const holdReasonByPayoutId = new Map<number, string>();
      if (payoutIds.length > 0) {
        const { data: approvalRows } = await db
          .from('payment_payout_approvals')
          .select('payout_request_id, approval_notes')
          .eq('payout_type', 'MERCHANT')
          .in('payout_request_id', payoutIds);
        for (const a of approvalRows ?? []) {
          const notes = String((a as { approval_notes?: string | null }).approval_notes ?? '').trim();
          if (notes) {
            holdReasonByPayoutId.set(
              Number((a as { payout_request_id: number }).payout_request_id),
              notes,
            );
          }
        }
      }
      const payoutByHoldId = new Map(
        (payoutRows ?? []).map((p: { id: number; hold_ledger_id: number; status: string }) => [
          Number(p.hold_ledger_id),
          { id: Number(p.id), status: String(p.status ?? '') },
        ])
      );
      for (const entry of enrichedList) {
        const linked = payoutByHoldId.get(entry.id);
        if (!linked) continue;
        const holdReason = holdReasonByPayoutId.get(linked.id);
        entry.metadata = {
          ...(entry.metadata ?? {}),
          payout_request_id: linked.id,
          payout_status: linked.status,
          ...(holdReason ? { hold_reason: holdReason } : {}),
        };
        if (entry.reference_id == null || Number(entry.reference_id) <= 0) {
          entry.reference_id = linked.id;
        }
      }
    }

    const withPgIds = await enrichLedgerWithPgTransactionIds(db, enrichedList);
    const withDescriptions = await enrichMerchantLedgerDescriptions(db, withPgIds);
    const { entries: mergedEntries } = mergeCancellationLedgerEntries(withDescriptions);

    return NextResponse.json({
      success: true,
      entries: mergedEntries,
      total: count ?? list.length,
      limit,
      offset,
    });
  } catch (e) {
    console.error('[merchant/wallet/ledger]', e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
