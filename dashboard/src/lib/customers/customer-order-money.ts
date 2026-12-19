/**
 * Customer list/detail money: Spent is cash actually received (captured / paid /
 * cash collected). Failed, pending, and uncaptured amounts stay out. Refunded is
 * the settled refund total for that customer.
 */

import { sql, type SQL } from "drizzle-orm";

/** Joins that resolve capture + checkout payment for one orders_core row (`oc`). */
export const customerOrderMoneyJoins: SQL = sql`
  LEFT JOIN LATERAL (
    SELECT op.amount
    FROM orders_core_payments op
    WHERE (
        (oc.order_id IS NOT NULL AND op.order_id = oc.order_id)
        OR (oc.formatted_order_id IS NOT NULL AND op.order_id = oc.formatted_order_id)
        OR op.order_id = oc.id::text
      )
      AND UPPER(COALESCE(op.payment_status, '')) IN (
        'PAID', 'CAPTURED', 'SUCCESS', 'COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED'
      )
    ORDER BY op.paid_at DESC NULLS LAST, op.id DESC
    LIMIT 1
  ) captured ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      po.grand_total,
      po.gati_cash_applied,
      po.payment_state
    FROM pending_orders po
    WHERE po.customer_id = oc.customer_id
      AND po.finalized_order_id IS NOT NULL
      AND BTRIM(po.finalized_order_id) <> ''
      AND (
        po.finalized_order_id = oc.order_id
        OR po.finalized_order_id = oc.formatted_order_id
        OR po.finalized_order_id = oc.id::text
      )
    ORDER BY po.updated_at DESC NULLS LAST, po.id DESC
    LIMIT 1
  ) checkout ON TRUE
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(r.refund_amount), 0)::numeric AS refunded
    FROM order_refunds r
    WHERE r.order_id = oc.id
      AND UPPER(COALESCE(r.execution_status, '')) IS DISTINCT FROM 'FAILED'
      AND LOWER(COALESCE(r.refund_status, '')) NOT IN ('failed', 'cancelled', 'rejected')
      AND NOT (
        UPPER(COALESCE(r.execution_status, '')) IN ('NOOP', 'COMPLETED')
        AND COALESCE(r.refund_amount, 0) > 0.005
        AND COALESCE(r.customer_wallet_ledger_id, 0) <= 0
        AND NULLIF(BTRIM(COALESCE(r.razorpay_refund_id, '')), '') IS NULL
      )
      AND (
        UPPER(COALESCE(r.execution_status, '')) IN ('COMPLETED', 'PROCESSING', 'NOOP')
        OR (
          LOWER(COALESCE(r.refund_status, '')) IN ('completed', 'processing', 'refunded')
          AND (
            COALESCE(r.refund_amount, 0) <= 0.005
            OR COALESCE(r.customer_wallet_ledger_id, 0) > 0
            OR NULLIF(BTRIM(COALESCE(r.razorpay_refund_id, '')), '') IS NOT NULL
          )
        )
      )
  ) refunds ON TRUE
`;

const gatiCashSql: SQL = sql`
  GREATEST(
    COALESCE(checkout.gati_cash_applied, 0),
    CASE
      WHEN (oc.billing_snapshot->'checkoutAdjustments'->>'gatiCashApplied') ~ '^[0-9]+(\\.[0-9]+)?$'
      THEN (oc.billing_snapshot->'checkoutAdjustments'->>'gatiCashApplied')::numeric
      ELSE 0
    END,
    0
  )
`;

const checkoutPaidSql: SQL = sql`
  LOWER(COALESCE(checkout.payment_state, '')) IN ('paid', 'finalized', 'refunded', 'refund_pending')
`;

const orderPaidSql: SQL = sql`
  LOWER(COALESCE(oc.payment_status::text, '')) IN (
    'completed', 'paid', 'captured', 'refunded', 'partially_refunded'
  )
`;

const cashCollectedSql: SQL = sql`
  LOWER(COALESCE(oc.payment_method::text, '')) IN ('cash', 'cod')
  AND UPPER(REPLACE(COALESCE(oc.current_status, ''), ' ', '_')) IN ('DELIVERED', 'COMPLETED', 'COMPLETE')
  AND LOWER(COALESCE(oc.payment_status::text, '')) NOT IN ('failed', 'cancelled')
`;

/** True when this order's money was actually received. */
export const customerOrderReceivedSql: SQL = sql`
  (
    captured.amount IS NOT NULL
    OR ${checkoutPaidSql}
    OR ${orderPaidSql}
    OR (${cashCollectedSql})
  )
  AND NOT (
    LOWER(COALESCE(oc.payment_status::text, '')) IN ('failed', 'cancelled')
    AND captured.amount IS NULL
    AND NOT (${checkoutPaidSql})
  )
`;

/**
 * Amount the customer actually paid on this order (gateway/cash + GatiCash).
 * Zero when payment failed, is still pending, or was never captured.
 */
export const customerOrderCapturedAmountSql: SQL = sql`
  CASE
    WHEN ${customerOrderReceivedSql} THEN
      GREATEST(
        COALESCE(captured.amount, 0),
        COALESCE(
          CASE WHEN ${checkoutPaidSql} THEN checkout.grand_total END,
          oc.grand_total,
          oc.fare_amount,
          oc.item_total,
          0
        ) + ${gatiCashSql},
        0
      )
    ELSE 0
  END
`;

/** Settled refund amount for this order. */
export const customerOrderRefundedAmountSql: SQL = sql`
  COALESCE(refunds.refunded, 0)
`;
