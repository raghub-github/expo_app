import { assertCoreOrderAccess, storeAccessDeniedResponse } from '@/lib/auth/assert-store-access';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import {
  autoPrintOrderRefusal,
  kotEngineServesStore,
  type AutoPrintRefusal,
  type KotEngineState,
} from '@/lib/kot-print/auto-print-claim';

/**
 * POST /api/food-orders/kot-auto-print/claim  { order_id: orders_core.id }
 *
 * Called by the Auto Print KOT watcher before it prints. Answers { claimed: true } to
 * exactly one caller per order: the print counter on the order's pickup token moves
 * 0 → 1 in one conditional UPDATE, so a second tab, another device, the Merchant App
 * or an earlier manual print makes every other claim answer { claimed: false }.
 * The claim is recorded in order_kot_print_events like a manual print.
 */

function getServiceClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Missing Supabase env');
  }
  return createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function refused(reason: AutoPrintRefusal) {
  return NextResponse.json({ claimed: false, reason });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { order_id?: unknown };
  const orderId = Number(body.order_id);
  if (!Number.isInteger(orderId) || orderId < 1) {
    return NextResponse.json({ error: 'invalid_order_id' }, { status: 400 });
  }
  const storeAccess = await assertCoreOrderAccess(orderId);
  if (!storeAccess.ok) return storeAccessDeniedResponse(storeAccess);
  if (storeAccess.isPlatformStaff) return refused('platform_staff');
  const storeId = storeAccess.storeIdNum;

  try {
    const db = getServiceClient();
    const nowMs = Date.now();

    const { data: settings, error: settingsError } = await db
      .from('merchant_store_settings')
      .select('kot_auto_print')
      .eq('store_id', storeId)
      .maybeSingle();
    if (settingsError) throw settingsError;
    if ((settings as { kot_auto_print?: boolean } | null)?.kot_auto_print !== true) {
      return refused('auto_print_off');
    }

    const { data: engine } = await db
      .from('kot_print_engine_state')
      .select('last_sweep_at, store_ids')
      .maybeSingle();
    if (kotEngineServesStore((engine ?? null) as KotEngineState, storeId, nowMs)) {
      return refused('engine_active');
    }

    const { data: food, error: foodError } = await db
      .from('orders_food')
      .select('order_status, cancelled_at, accepted_at, created_at')
      .eq('order_id', orderId)
      .eq('merchant_store_id', storeId)
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (foodError) throw foodError;
    const refusal = autoPrintOrderRefusal(food, nowMs);
    if (refusal) return refused(refusal);

    const stamp = new Date(nowMs).toISOString();
    const { data: won, error: claimError } = await db
      .from('order_pickup_tokens')
      .update({ kot_print_count: 1, last_kot_printed_at: stamp, updated_at: stamp })
      .eq('order_id', orderId)
      .eq('kot_print_count', 0)
      .select('id, kot_number, kot_version');
    if (claimError) throw claimError;
    const token = Array.isArray(won) ? won[0] : null;
    if (!token?.id) {
      const { data: existing } = await db
        .from('order_pickup_tokens')
        .select('id')
        .eq('order_id', orderId)
        .maybeSingle();
      return refused(existing?.id ? 'already_printed' : 'no_token');
    }

    const { error: eventError } = await db.from('order_kot_print_events').insert({
      order_id: orderId,
      store_id: storeId,
      token_id: token.id,
      kot_number: token.kot_number ?? null,
      printed_by: 'partner_site_auto',
      print_channel: 'auto_browser',
      kot_version: Number(token.kot_version ?? 1) || 1,
    });
    if (eventError) console.warn('[kot-auto-print] claim event not recorded:', eventError.message);

    return NextResponse.json({ claimed: true, kot_number: token.kot_number ?? null });
  } catch (err) {
    console.warn('[kot-auto-print] claim failed:', err instanceof Error ? err.message : err);
    // Fail closed: no claim, no print. The merchant can still print from the order.
    return NextResponse.json({ claimed: false, reason: 'error' }, { status: 503 });
  }
}
