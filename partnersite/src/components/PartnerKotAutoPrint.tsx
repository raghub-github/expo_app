'use client';

import { useEffect, useRef } from 'react';
import { printClaimedOrderKot } from '@/components/orders/GatiMitraOrderPrintKOT';
import type { OrdersFoodRow } from '@/hooks/useFoodOrders';
import {
  isValidPartnerStoreId,
  readPartnerSelectedStoreId,
  usePartnerSelectedStore,
} from '@/lib/partner-selected-store';
import { useMerchantSession } from '@/context/MerchantSessionContext';
import { fetchPartnerApi } from '@/lib/partner-fetch';
import { ticketsToPrint } from '@/lib/kot-print/auto-print-tickets';
import type { KotHtmlTicket } from '@gatimitra/kot-print';

const SETTINGS_POLL_MS = 30_000;
const ORDERS_POLL_MS = 8_000;
const KITCHEN = new Set(['ACCEPTED', 'PREPARING']);
/** A claim answered "try again" (no token yet / server busy) is retried this many times. */
const MAX_CLAIM_TRIES = 3;

function coreOrderId(order: OrdersFoodRow): number | null {
  const id = Number(order.core_order_id ?? order.order_id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function isKitchenOrder(order: OrdersFoodRow): boolean {
  const status = String(order.current_status ?? order.order_status ?? '').toUpperCase();
  return KITCHEN.has(status) && !order.cancelled_at;
}

type ClaimAnswer = { claimed?: boolean; reason?: string };

/**
 * Auto Print KOT (Store settings → Operations). While the partner site is open in a
 * visible tab and the store's setting is on, every order accepted from now on gets its
 * tickets (merchant and/or kitchen, as the store chose) printed through this browser.
 *
 * A website cannot print without the browser's own print window. Chrome skips that window only
 * when it was started for printing (--kiosk-printing; the steps are in Store settings).
 *
 * Each order prints on one device only: before printing, the server claims the print
 * (/api/food-orders/kot-auto-print/claim). Another tab, another browser, the Merchant
 * App or an earlier manual print makes the claim fail and nothing is printed twice.
 * Orders already in the kitchen when the page opens are not printed, and none while the
 * server KOT engine prints for the store.
 */
export function PartnerKotAutoPrint({ restaurantId }: { restaurantId?: string }) {
  const merchantSession = useMerchantSession();
  const { storeId, ready } = usePartnerSelectedStore(restaurantId);
  const seenRef = useRef<Set<number>>(new Set());
  const triesRef = useRef<Map<number, number>>(new Map());
  const primedRef = useRef(false);
  const busyRef = useRef(false);
  const enabledRef = useRef(false);
  const widthRef = useRef<58 | 80>(80);
  const ticketsRef = useRef<KotHtmlTicket[]>(['MERCHANT', 'KITCHEN']);
  const sessionReady =
    !!merchantSession && !merchantSession.isLoading && merchantSession.isAuthenticated;

  useEffect(() => {
    seenRef.current = new Set();
    triesRef.current = new Map();
    primedRef.current = false;
    enabledRef.current = false;
  }, [storeId]);

  useEffect(() => {
    if (!sessionReady || !ready) return;
    const sid = storeId || readPartnerSelectedStoreId(restaurantId);
    if (!isValidPartnerStoreId(sid)) return;

    let cancelled = false;

    const loadFlag = async () => {
      if (cancelled || document.hidden) return;
      try {
        const res = await fetch(
          `/api/merchant/store-settings?storeId=${encodeURIComponent(sid)}&lite=kot`,
          { credentials: 'include', cache: 'no-store' }
        );
        if (cancelled) return;
        if (res.status === 401 || res.status === 403) {
          enabledRef.current = false;
          return;
        }
        const settings = (await res.json().catch(() => ({}))) as {
          kot_auto_print?: boolean;
          thermal_printer_width_mm?: number;
          kot_merchant_ticket?: boolean;
          kot_kitchen_ticket?: boolean;
          can_auto_print?: boolean;
        };
        if (!res.ok) return;
        const enabled = settings.kot_auto_print === true && settings.can_auto_print !== false;
        if (!enabled) {
          // Turning it back on later must not print the orders accepted meanwhile.
          primedRef.current = false;
          seenRef.current = new Set();
          triesRef.current = new Map();
        }
        enabledRef.current = enabled;
        widthRef.current = settings.thermal_printer_width_mm === 58 ? 58 : 80;
        ticketsRef.current = ticketsToPrint(settings);
      } catch {
        /* next poll retries */
      }
    };

    const claim = async (orderId: number): Promise<'print' | 'skip' | 'retry'> => {
      try {
        const res = await fetch('/api/food-orders/kot-auto-print/claim', {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ order_id: orderId }),
        });
        const answer = (await res.json().catch(() => ({}))) as ClaimAnswer;
        if (answer.claimed === true) return 'print';
        if (answer.reason === 'no_token' || answer.reason === 'error' || res.status >= 500) return 'retry';
        return 'skip';
      } catch {
        return 'retry';
      }
    };

    const printNewKitchenOrders = async () => {
      if (cancelled || document.hidden || busyRef.current || !enabledRef.current) return;
      busyRef.current = true;
      try {
        const res = await fetchPartnerApi(
          `/api/food-orders?store_id=${encodeURIComponent(sid)}&limit=40&skip_compensation=1&skip_heavy_enrich=1`,
          { credentials: 'include', cache: 'no-store' }
        );
        const payload = (await res.json().catch(() => ({}))) as { orders?: OrdersFoodRow[] };
        if (!res.ok || cancelled || !enabledRef.current) return;
        const kitchen = (Array.isArray(payload.orders) ? payload.orders : []).filter(isKitchenOrder);

        if (!primedRef.current) {
          for (const order of kitchen) {
            const id = coreOrderId(order);
            if (id) seenRef.current.add(id);
          }
          primedRef.current = true;
          return;
        }

        for (const order of kitchen) {
          const id = coreOrderId(order);
          if (!id || seenRef.current.has(id)) continue;
          if (cancelled || document.hidden || !enabledRef.current) return;
          const outcome = await claim(id);
          if (outcome === 'retry') {
            const tries = (triesRef.current.get(id) ?? 0) + 1;
            triesRef.current.set(id, tries);
            if (tries >= MAX_CLAIM_TRIES) seenRef.current.add(id);
            continue;
          }
          seenRef.current.add(id);
          triesRef.current.delete(id);
          if (outcome === 'print') {
            // One print window at a time: the next order is claimed after this one closes.
            await printClaimedOrderKot(
              order,
              {
                storeName: order.restaurant_name ?? null,
                storePhone: order.restaurant_phone ?? null,
                thermalPrinterWidthMm: widthRef.current,
              },
              ticketsRef.current
            );
          }
        }
      } catch {
        /* next poll retries */
      } finally {
        busyRef.current = false;
      }
    };

    const tick = async () => {
      await loadFlag();
      await printNewKitchenOrders();
    };

    void tick();
    const settingsTimer = window.setInterval(() => void loadFlag(), SETTINGS_POLL_MS);
    const ordersTimer = window.setInterval(() => void printNewKitchenOrders(), ORDERS_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void tick();
    };
    const onSettings = () => void tick();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('partner-store-settings-changed', onSettings);
    return () => {
      cancelled = true;
      window.clearInterval(settingsTimer);
      window.clearInterval(ordersTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('partner-store-settings-changed', onSettings);
    };
  }, [sessionReady, ready, storeId, restaurantId]);

  return null;
}
