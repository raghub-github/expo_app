'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, UtensilsCrossed, X } from 'lucide-react';
import { toast } from 'sonner';
import type { OrdersFoodRow } from '@/lib/types/food-orders';
import { orderItemCategoryPath, type NormalizedOrderLineItem } from '@/lib/orderLineItems';
import { merchantItemCatalogAndNet } from '@/lib/merchant-order-item-display';
import { formatMenuSize } from '@/lib/menu-size-preset';

export type OrderLineItem = NonNullable<OrdersFoodRow['items']>[number] | NormalizedOrderLineItem;

function VegMark({ vegNonveg }: { vegNonveg?: string | null }) {
  const t = (vegNonveg ?? '').toLowerCase();
  const isVeg = t.includes('veg') && !t.includes('non');
  const isNonVeg = t.includes('non') || t === 'non_veg';
  if (!isVeg && !isNonVeg) {
    return <span className="inline-block h-4 w-4 shrink-0 rounded border border-gray-300" aria-hidden />;
  }
  return (
    <span
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
        isVeg ? 'border-green-600' : 'border-red-600'
      }`}
    >
      <span className={`h-2 w-2 rounded-full ${isVeg ? 'bg-green-600' : 'bg-red-600'}`} />
    </span>
  );
}

type MenuDetail = {
  id: number;
  item_id: string;
  item_name: string;
  item_description: string | null;
  item_image_url: string | null;
  food_type: string | null;
  in_stock: boolean | null;
  category_name: string | null;
  subcategory_name?: string | null;
  size_preset?: string | null;
  item_size_value?: string | number | null;
  item_size_unit?: string | null;
};

function portionFromName(name: string): string | null {
  const m = name.trim().match(/\(\s*([^)]+?)\s*\)\s*$/);
  return m?.[1]?.trim() || null;
}

export type OrderItemDetailModalProps = {
  open: boolean;
  onClose: () => void;
  item: OrderLineItem | null;
  storeId?: string | number | null;
};

function lineDisplayPrice(item: OrderLineItem): number {
  const { net } = merchantItemCatalogAndNet(item as NormalizedOrderLineItem);
  if (net > 0) return Math.round(net);
  const total = Number(item.total) || 0;
  if (total > 0) return Math.round(total);
  return Math.round(Number(item.price) || 0);
}

export function OrderItemDetailModal({
  open,
  onClose,
  item,
  storeId,
}: OrderItemDetailModalProps) {
  const [loading, setLoading] = useState(false);
  const [menu, setMenu] = useState<MenuDetail | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [stockSaving, setStockSaving] = useState(false);
  const resolvedStoreId =
    storeId != null && String(storeId).trim() !== '' ? String(storeId).trim() : null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !item) {
      setMenu(null);
      setImageFailed(false);
      return;
    }
    setImageFailed(false);
    const menuItemId = item.menuItemId;
    if (!resolvedStoreId || menuItemId == null || !Number.isFinite(Number(menuItemId))) {
      setMenu(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void fetch(
      `/api/merchant/stores/${encodeURIComponent(resolvedStoreId)}/order-line-item-menu?menuItemId=${Number(menuItemId)}`,
      { credentials: 'include' }
    )
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        setMenu(res.ok && data.item ? (data.item as MenuDetail) : null);
      })
      .catch(() => {
        if (!cancelled) setMenu(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, item, resolvedStoreId]);

  const toggleStock = useCallback(
    async (nextInStock: boolean) => {
      if (!resolvedStoreId || menu?.id == null) {
        toast.message('Stock', { description: 'This item is not linked to your menu.' });
        return;
      }
      setStockSaving(true);
      try {
        const res = await fetch(
          `/api/merchant/stores/${encodeURIComponent(resolvedStoreId)}/menu/items/${menu.id}/stock`,
          {
            method: 'PATCH',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ in_stock: nextInStock }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          toast.error((data as { error?: string }).error || 'Could not update stock');
          return;
        }
        setMenu((prev) => (prev ? { ...prev, in_stock: nextInStock } : prev));
        toast.success(nextInStock ? 'Marked in stock' : 'Marked out of stock');
      } catch {
        toast.error('Could not update stock');
      } finally {
        setStockSaving(false);
      }
    },
    [resolvedStoreId, menu?.id]
  );

  if (!open || !item || typeof document === 'undefined') return null;

  const displayName = menu?.item_name?.trim() || item.name || 'Item';
  const displayPrice = lineDisplayPrice(item);
  const description = menu?.item_description?.trim() || item.description?.trim() || null;
  const imageUrl = menu?.item_image_url || item.imageUrl || null;
  const foodType = menu?.food_type ?? item.vegNonveg ?? null;
  const categoryPath =
    orderItemCategoryPath({
      categoryName: menu?.category_name || item.categoryName,
      subcategoryName: menu?.subcategory_name || item.subcategoryName,
    }) || orderItemCategoryPath(item);
  const inStock = menu?.in_stock !== false;
  const variant = String(item.variantName ?? item.variantTag ?? '').trim();
  const portion =
    formatMenuSize(menu?.size_preset, menu?.item_size_value, menu?.item_size_unit) ||
    portionFromName(item.name || '') ||
    portionFromName(displayName);

  return createPortal(
    <div className="fixed inset-0 z-[2700] flex justify-end" role="presentation">
      <button
        type="button"
        className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
        aria-label="Close"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="order-item-modal-title"
        className="relative flex h-dvh w-full max-w-md flex-col border-l border-gray-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-gray-100 px-5 py-4">
          <h2 id="order-item-modal-title" className="text-[17px] font-bold text-gray-900">
            Item details
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex h-[280px] w-full items-center justify-center bg-[#F3F4F6]">
            {loading ? (
              <Loader2 className="animate-spin text-gray-400" size={28} />
            ) : imageUrl && !imageFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={imageUrl}
                alt=""
                className="h-full w-full object-contain"
                onError={() => setImageFailed(true)}
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-gray-400">
                <UtensilsCrossed size={32} />
                <p className="text-[13px]">{imageUrl ? 'Image not available' : 'No photo on menu yet'}</p>
              </div>
            )}
          </div>

          <div className="px-5 pb-3 pt-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <VegMark vegNonveg={foodType} />
                <div className="min-w-0">
                  <p className="text-base font-bold leading-[22px] text-gray-900">{displayName}</p>
                  {categoryPath ? (
                    <p className="mt-1 truncate text-xs font-semibold leading-4 text-gray-400">
                      {categoryPath}
                    </p>
                  ) : null}
                  {portion ? (
                    <p className="mt-[3px] truncate text-[11px] font-medium leading-[14px] text-[#64748B]">
                      {portion}
                    </p>
                  ) : null}
                </div>
              </div>
              <p className="shrink-0 pt-px text-base font-bold tabular-nums text-gray-900">
                ₹{displayPrice}
              </p>
            </div>

            {variant ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <span className="rounded-full bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800">
                  {variant}
                </span>
              </div>
            ) : null}

            <div className="mt-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                Description
              </p>
              <p className={`mt-1 text-sm leading-relaxed ${description ? 'text-gray-600' : 'text-rose-400'}`}>
                {description || 'No description added'}
              </p>
            </div>
          </div>
        </div>

        {menu?.id != null ? (
          <div className="border-t border-gray-100 px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-semibold text-gray-900">Item in stock</span>
              <button
                type="button"
                role="switch"
                aria-checked={inStock}
                disabled={stockSaving}
                onClick={() => void toggleStock(!inStock)}
                className={`relative inline-flex h-7 w-12 shrink-0 rounded-full transition-colors ${
                  inStock ? 'bg-emerald-500' : 'bg-gray-300'
                } ${stockSaving ? 'opacity-60' : ''}`}
              >
                <span
                  className={`mt-1 inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                    inStock ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            <p className="mt-2 text-[11px] leading-snug text-gray-500">
              Note: Marking the item out of stock will not affect this or any live order. Once done,
              the item will not be available for future orders.
            </p>
          </div>
        ) : item.menuItemId == null ? (
          <div className="border-t border-gray-100 px-5 py-4">
            <p className="text-xs text-gray-500">
              This item is not linked to your menu — stock cannot be updated here.
            </p>
          </div>
        ) : null}
      </aside>
    </div>,
    document.body
  );
}
