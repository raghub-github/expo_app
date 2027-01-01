/**
 * Backend-only lifecycle reminders (subscription, wallet, KYC, inactive users).
 * Never depends on mobile timers or app open.
 */
import { withLock } from "@gatimitra/redis";
import { getSql } from "../../db/client.js";
import { readSetting } from "./db.js";
import { send } from "./notificationService.js";
import {
  MAX_REMINDER_ATTEMPTS,
  claimReminderSend,
  finishReminderSend,
  isReminderLedgerMissing,
  reminderOutcome,
} from "./reminderClaims.js";

const LOCK_KEY = "tick:notification-reminders";
const LOCK_TTL_MS = 55_000;
let timer: NodeJS.Timeout | null = null;

export type ReminderDeps = {
  sql: ReturnType<typeof getSql>;
  send: typeof send;
  now: () => Date;
};

function defaultDeps(): ReminderDeps {
  return { sql: getSql(), send, now: () => new Date() };
}

/** Log a paused reminder type once per process, not once a minute. */
const pausedLogged = new Set<string>();
function logReminderError(kind: string, e: unknown): void {
  if (isReminderLedgerMissing(e)) {
    if (pausedLogged.has(kind)) return;
    pausedLogged.add(kind);
    console.warn(
      `[notifications] ${kind} reminders paused: notification_reminder_sends is missing (migration 0682 not applied)`,
    );
    return;
  }
  console.warn(`[notifications] ${kind} reminder skipped:`, (e as Error).message);
}

/**
 * Claim → send → record one reminder. Returns how many deliveries were queued. A reminder that
 * cannot be claimed (already sent, or being sent elsewhere) is not sent.
 */
async function sendClaimedReminder(
  deps: ReminderDeps,
  args: {
    reminderKey: string;
    templateCode: string;
    recipient: string;
    variables: Record<string, string>;
    target: Parameters<typeof send>[0]["target"];
  },
): Promise<number> {
  const claim = await claimReminderSend(deps.sql, {
    reminderKey: args.reminderKey,
    templateCode: args.templateCode,
    recipient: args.recipient,
  });
  if (claim !== "claimed") return 0;
  const result = await deps.send({
    templateCode: args.templateCode,
    variables: args.variables,
    target: args.target,
    idempotencyKey: args.reminderKey,
  });
  const outcome = reminderOutcome(result);
  await finishReminderSend(deps.sql, args.reminderKey, outcome);
  if (outcome.status === "failed") {
    console.warn(
      `[notifications] reminder send failed template=${args.templateCode} key=${args.reminderKey} error=${outcome.error}`,
    );
  }
  return result.queued;
}

/**
 * Merchant subscription expiry: one reminder per (subscription, expiry date) when an active
 * subscription ends within the next 3 days. Sent to the subscription's store (partner site and
 * merchant app devices); a subscription without a store goes to the parent merchant.
 */
export async function remindMerchantSubscriptions(deps: ReminderDeps = defaultDeps()): Promise<number> {
  const { sql } = deps;
  let sent = 0;
  try {
    const rows = (await sql`
      WITH due AS (
        SELECT
          ms.id::text AS id,
          ms.store_id,
          mp.parent_merchant_id AS merchant_user_id,
          COALESCE(ms.next_billing_date, ms.expiry_date, ms.billing_end_at)::date::text AS expires_on
        FROM public.merchant_subscriptions ms
        LEFT JOIN public.merchant_stores s ON s.id = ms.store_id
        LEFT JOIN public.merchant_parents mp ON mp.id = ms.merchant_id
        WHERE ms.subscription_status = 'ACTIVE'
          AND ms.is_active = true
          AND COALESCE(ms.next_billing_date, ms.expiry_date, ms.billing_end_at)::date
              BETWEEN CURRENT_DATE AND CURRENT_DATE + 3
          AND (
            (ms.store_id IS NOT NULL AND s.id IS NOT NULL AND s.deleted_at IS NULL)
            OR (ms.store_id IS NULL AND mp.parent_merchant_id IS NOT NULL)
          )
      )
      SELECT due.id, due.store_id, due.merchant_user_id, due.expires_on
      FROM due
      WHERE NOT EXISTS (
        SELECT 1 FROM public.notification_reminder_sends r
        WHERE r.reminder_key = 'MERCHANT_SUBSCRIPTION_REMINDER:' || due.id || ':' || due.expires_on
          AND (r.status IN ('claimed', 'sent', 'skipped')
               OR (r.status = 'failed' AND r.attempts >= ${MAX_REMINDER_ATTEMPTS}))
      )
      ORDER BY due.expires_on, due.id
      LIMIT 100
    `) as unknown as Array<{
      id: string;
      store_id: number | string | null;
      merchant_user_id: string | null;
      expires_on: string;
    }>;
    for (const r of rows) {
      const storeId = r.store_id == null ? null : Number(r.store_id);
      const target =
        storeId != null && Number.isFinite(storeId) && storeId > 0
          ? { store_id: storeId }
          : r.merchant_user_id
            ? { user_id: r.merchant_user_id }
            : null;
      if (!target) continue;
      sent += await sendClaimedReminder(deps, {
        reminderKey: `MERCHANT_SUBSCRIPTION_REMINDER:${r.id}:${r.expires_on}`,
        templateCode: "MERCHANT_SUBSCRIPTION_REMINDER",
        recipient: storeId != null ? `store:${storeId}` : `merchant:${r.merchant_user_id}`,
        variables: { expiresOn: `expires on ${r.expires_on}` },
        target,
      });
    }
  } catch (e) {
    logReminderError("subscription", e);
  }
  return sent;
}

async function remindInactiveCustomers(days: number): Promise<number> {
  const sql = getSql();
  let sent = 0;
  try {
    const rows = (await sql`
      SELECT DISTINCT ON (ept.user_id) ept.user_id::text AS user_id
      FROM public.expo_push_tokens ept
      WHERE ept.role = 'customer'
        AND ept.last_seen_at IS NOT NULL
        AND ept.last_seen_at < now() - (${days}::text || ' days')::interval
        AND ept.last_seen_at > now() - interval '90 days'
      ORDER BY ept.user_id, ept.last_seen_at DESC
      LIMIT 50
    `) as unknown as Array<{ user_id: string }>;
    for (const r of rows) {
      const dayKey = new Date().toISOString().slice(0, 10);
      const result = await send({
        templateCode: "CUSTOMER_INACTIVE_REMINDER",
        variables: {},
        target: { user_id: r.user_id },
        idempotencyKey: `CUSTOMER_INACTIVE_REMINDER:${r.user_id}:${dayKey}`,
      });
      sent += result.queued;
    }
  } catch (e) {
    console.warn("[notifications] inactive reminder skipped:", (e as Error).message);
  }
  return sent;
}

/**
 * Low GatiCash balance: one reminder per customer per day while the spendable balance is at least
 * ₹0 and below ₹50. Balance comes from public.customer_wallet (available_balance), the same
 * column checkout spends from.
 */
export async function remindLowWallet(deps: ReminderDeps = defaultDeps()): Promise<number> {
  const { sql } = deps;
  let sent = 0;
  try {
    const dayKey = deps.now().toISOString().slice(0, 10);
    const rows = (await sql`
      WITH low AS (
        SELECT
          c.customer_id AS user_id,
          COALESCE(w.available_balance, w.current_balance - COALESCE(w.locked_amount, 0), 0) AS balance
        FROM public.customer_wallet w
        JOIN public.customers c ON c.id = w.customer_id
        WHERE w.is_active IS NOT FALSE
          AND c.deleted_at IS NULL
          AND c.customer_id IS NOT NULL
          AND btrim(c.customer_id) <> ''
      )
      SELECT low.user_id, low.balance::float AS balance
      FROM low
      WHERE low.balance >= 0 AND low.balance < 50
        AND NOT EXISTS (
          SELECT 1 FROM public.notification_reminder_sends r
          WHERE r.reminder_key = 'CUSTOMER_WALLET_REMINDER:' || low.user_id || ':' || ${dayKey}::text
            AND (r.status IN ('claimed', 'sent', 'skipped')
                 OR (r.status = 'failed' AND r.attempts >= ${MAX_REMINDER_ATTEMPTS}))
        )
      ORDER BY low.user_id
      LIMIT 40
    `) as unknown as Array<{ user_id: string; balance: number }>;
    for (const r of rows) {
      sent += await sendClaimedReminder(deps, {
        reminderKey: `CUSTOMER_WALLET_REMINDER:${r.user_id}:${dayKey}`,
        templateCode: "CUSTOMER_WALLET_REMINDER",
        recipient: r.user_id,
        variables: { balance: Number(r.balance).toFixed(0) },
        target: { user_id: r.user_id },
      });
    }
  } catch (e) {
    logReminderError("wallet", e);
  }
  return sent;
}

async function pollOnce(): Promise<void> {
  const enabled = await readSetting<boolean>("reminders_enabled");
  if (enabled === false) return;

  await withLock(LOCK_KEY, LOCK_TTL_MS, async () => {
    const a = await remindMerchantSubscriptions();
    // Off by default — quiet hours + 1m poller used to concentrate "We miss you"
    // at ~07:00 IST every day. Opt in via inactive_user_reminder_enabled.
    let b = 0;
    const inactiveOn = await readSetting<boolean>("inactive_user_reminder_enabled");
    if (inactiveOn === true) {
      const inactiveDays = (await readSetting<number>("inactive_user_reminder_days")) ?? 14;
      b = await remindInactiveCustomers(inactiveDays);
    }
    // Opt-in: most customer wallets hold under ₹50, so this is a daily push to most customers.
    // It stays off until the low_wallet_reminder_enabled setting is true.
    let c = 0;
    const lowWalletOn = await readSetting<boolean>("low_wallet_reminder_enabled");
    if (lowWalletOn === true) c = await remindLowWallet();
    const { pollAbandonedCartReminders } = await import("./abandonedCartReminder.js");
    const d = await pollAbandonedCartReminders();
    if (a + b + c + d > 0) {
      console.info(
        `[notifications] reminders queued sub=${a} inactive=${b} wallet=${c} abandonedCart=${d}`,
      );
    }
  });
}

export async function startReminderPoller(): Promise<void> {
  if (timer) return;
  // Abandoned-cart needs sub-hour cadence; other reminders are cheap no-ops most ticks.
  const ms = 60 * 1000;
  console.info("[notifications] reminder poller started (1m)");
  void pollOnce().catch((e) => console.error("[notifications] reminder poll error", (e as Error).message));
  timer = setInterval(() => {
    void pollOnce().catch((e) => console.error("[notifications] reminder poll error", (e as Error).message));
  }, ms);
  timer.unref?.();
}

export function stopReminderPoller(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
