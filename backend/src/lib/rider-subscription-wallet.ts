/**
 * Wallet-based GMitra Max subscription: debits, negative balance cap, dispatch restriction.
 */

import { eq } from "drizzle-orm";
import { getDb, getSql } from "../db/client.js";
import { riderWallet } from "../db/schema.js";
import { splitWalletNegativeBalance } from "./rider-wallet-balance-split.js";

export const MAX_SUBSCRIPTION_NEGATIVE_BALANCE = 35;
export const SUBSCRIPTION_INCOME_FREEZE_DAYS = 3;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Postgres rows may return timestamptz as string depending on driver/config. */
function parseDbDate(value: unknown): Date | null {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const raw = String(value).trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toIsoTimestamp(value: unknown): string | null {
  return parseDbDate(value)?.toISOString() ?? null;
}

export type RiderSubscriptionDuesSnapshot = {
  walletBalance: number;
  subscriptionWalletNegative: number;
  penaltyWalletNegative: number;
  duesOutstanding: number;
  totalDue: number;
  dispatchBlocked: boolean;
  penaltyStreakDays: number;
  lastIncomeAt: string | null;
};

export type RiderSubscriptionAlertBanner = {
  visible: boolean;
  variant: "warning" | "restricted";
  reasonCode:
    | "none"
    | "negative_wallet"
    | "dues_outstanding"
    | "negative_limit"
    | "dispatch_blocked";
  title: string;
  subtitle: string;
  totalDue: number;
  payableNow: number;
  payButtonLabel: string;
  canPayFromWallet: boolean;
  walletBalance: number;
  duesOutstanding: number;
  dispatchBlocked: boolean;
  negativeLimit: number;
  incomeFreezeDays: number;
  penaltyStreakDays: number;
};

function formatInr(amount: number): string {
  return amount.toLocaleString("en-IN", {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function todayIstDateStr(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function yesterdayIstDateStr(): string {
  const d = new Date(`${todayIstDateStr()}T12:00:00+05:30`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export function buildRiderSubscriptionAlertBanner(
  snapshot: RiderSubscriptionDuesSnapshot
): RiderSubscriptionAlertBanner {
  const base = {
    visible: false as const,
    variant: "warning" as const,
    reasonCode: "none" as const,
    title: "",
    subtitle: "",
    totalDue: snapshot.totalDue,
    payableNow: 0,
    payButtonLabel: "",
    canPayFromWallet: false,
    walletBalance: snapshot.walletBalance,
    duesOutstanding: snapshot.duesOutstanding,
    dispatchBlocked: snapshot.dispatchBlocked,
    negativeLimit: MAX_SUBSCRIPTION_NEGATIVE_BALANCE,
    incomeFreezeDays: SUBSCRIPTION_INCOME_FREEZE_DAYS,
    penaltyStreakDays: snapshot.penaltyStreakDays,
  };

  const {
    walletBalance,
    subscriptionWalletNegative,
    duesOutstanding,
    totalDue,
    dispatchBlocked,
    penaltyStreakDays,
  } = snapshot;
  if (totalDue <= 0 && !dispatchBlocked && subscriptionWalletNegative <= 0 && duesOutstanding <= 0) {
    return base;
  }

  const payableNow =
    walletBalance > 0 ? round2(Math.min(walletBalance, totalDue)) : 0;
  const payButtonLabel =
    totalDue > 0 ? `Pay ₹${formatInr(totalDue)}` : "Pay Now";

  if (dispatchBlocked) {
    const dayLabel = Math.max(penaltyStreakDays, 1);
    let subtitle: string;
    if (payableNow > 0) {
      subtitle = `Day ${dayLabel} — duty stopped for unpaid subscription dues of ₹${formatInr(totalDue)}. Clear ₹${formatInr(payableNow)} from wallet to go online.`;
    } else if (duesOutstanding > 0) {
      subtitle = `Day ${dayLabel} — ₹${formatInr(duesOutstanding)} subscription fee could not be deducted (wallet empty). Clear ₹${formatInr(totalDue)} to go online.`;
    } else if (subscriptionWalletNegative >= MAX_SUBSCRIPTION_NEGATIVE_BALANCE) {
      subtitle = `Day ${dayLabel} — subscription wallet at −₹${formatInr(subscriptionWalletNegative)}. Clear ₹${formatInr(totalDue)} to receive orders again.`;
    } else {
      subtitle = `Day ${dayLabel} — clear ₹${formatInr(totalDue)} subscription dues to resume receiving orders.`;
    }

    return {
      ...base,
      visible: true,
      variant: "restricted",
      reasonCode: "dispatch_blocked",
      title: "Duty Stop Due to Subscription Penalty",
      subtitle,
      totalDue,
      payableNow,
      payButtonLabel,
      canPayFromWallet: payableNow > 0,
      dispatchBlocked: true,
    };
  }

  const hasSubscriptionPenalty = totalDue > 0 || subscriptionWalletNegative > 0 || duesOutstanding > 0;

  if (subscriptionWalletNegative >= MAX_SUBSCRIPTION_NEGATIVE_BALANCE) {
    return {
      ...base,
      visible: true,
      variant: "warning",
      reasonCode: "negative_limit",
      title: "Subscription Penalty Due",
      subtitle: `Subscription balance −₹${formatInr(subscriptionWalletNegative)} (day ${Math.max(penaltyStreakDays, 1)} of ${SUBSCRIPTION_INCOME_FREEZE_DAYS}). Total due ₹${formatInr(totalDue)}.`,
      totalDue,
      payableNow,
      payButtonLabel,
      canPayFromWallet: payableNow > 0,
    };
  }

  if (subscriptionWalletNegative > 0) {
    const dayLabel = Math.max(penaltyStreakDays, 1);
    const subtitle =
      duesOutstanding > 0
        ? `Day ${dayLabel} — subscription wallet −₹${formatInr(subscriptionWalletNegative)} · Outstanding ₹${formatInr(duesOutstanding)} · Total ₹${formatInr(totalDue)}.`
        : `Day ${dayLabel} — subscription wallet −₹${formatInr(subscriptionWalletNegative)}. Total due ₹${formatInr(totalDue)}.`;

    return {
      ...base,
      visible: true,
      variant: "warning",
      reasonCode: "negative_wallet",
      title: "Subscription Penalty Due",
      subtitle,
      totalDue,
      payableNow,
      payButtonLabel,
      canPayFromWallet: payableNow > 0,
    };
  }

  if (duesOutstanding > 0) {
    const dayLabel = Math.max(penaltyStreakDays, 1);
    const subtitle =
      payableNow > 0
        ? `Day ${dayLabel} — ₹${formatInr(duesOutstanding)} subscription dues pending. Clear ₹${formatInr(payableNow)} from wallet (total due ₹${formatInr(totalDue)}).`
        : `Day ${dayLabel} — ₹${formatInr(duesOutstanding)} could not be deducted (wallet empty). Total due ₹${formatInr(totalDue)}.`;
    return {
      ...base,
      visible: true,
      variant: "warning",
      reasonCode: "dues_outstanding",
      title: "Subscription Penalty Due",
      subtitle,
      totalDue,
      payableNow,
      payButtonLabel,
      canPayFromWallet: payableNow > 0,
    };
  }

  if (hasSubscriptionPenalty && totalDue > 0) {
    return {
      ...base,
      visible: true,
      variant: "warning",
      reasonCode: "dues_outstanding",
      title: "Subscription Penalty Due",
      subtitle: `Total subscription due ₹${formatInr(totalDue)}.`,
      totalDue,
      payableNow,
      payButtonLabel,
      canPayFromWallet: payableNow > 0,
    };
  }

  return base;
}

export async function readRiderWalletBalance(riderId: number): Promise<number> {
  const sql = getSql();
  await sql`
    INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at)
    VALUES (${riderId}, 0, NOW())
    ON CONFLICT (rider_id) DO NOTHING
  `;
  const rows = await sql`
    SELECT COALESCE(total_balance, 0) AS bal
    FROM rider_wallet
    WHERE rider_id = ${riderId}
    LIMIT 1
  `;
  return round2(Number((rows[0] as { bal?: unknown })?.bal ?? 0));
}

async function readRiderDuesMeta(riderId: number): Promise<{
  duesOutstanding: number;
  dispatchBlocked: boolean;
  lastIncomeAt: Date | null;
  penaltyStreakDays: number;
  penaltyLastDate: string | null;
}> {
  const sql = getSql();
  try {
    const rows = await sql`
      SELECT
        COALESCE(subscription_dues_outstanding, 0) AS dues_outstanding,
        COALESCE(subscription_dispatch_blocked, FALSE) AS dispatch_blocked,
        last_rider_income_at,
        COALESCE(subscription_penalty_streak_days, 0) AS penalty_streak_days,
        subscription_penalty_last_date::text AS penalty_last_date
      FROM riders
      WHERE id = ${riderId}
      LIMIT 1
    `;
    const row = rows[0] as {
      dues_outstanding?: unknown;
      dispatch_blocked?: unknown;
      last_rider_income_at?: Date | null;
      penalty_streak_days?: unknown;
      penalty_last_date?: string | null;
    } | undefined;
    return {
      duesOutstanding: round2(Number(row?.dues_outstanding ?? 0)),
      dispatchBlocked: Boolean(row?.dispatch_blocked),
      lastIncomeAt: parseDbDate(row?.last_rider_income_at),
      penaltyStreakDays: Number(row?.penalty_streak_days ?? 0),
      penaltyLastDate: row?.penalty_last_date?.slice(0, 10) ?? null,
    };
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
    return {
      duesOutstanding: 0,
      dispatchBlocked: false,
      lastIncomeAt: null,
      penaltyStreakDays: 0,
      penaltyLastDate: null,
    };
  }
}

export async function bumpSubscriptionPenaltyStreak(riderId: number): Promise<number> {
  const sql = getSql();
  const today = todayIstDateStr();
  const yesterday = yesterdayIstDateStr();
  try {
    const meta = await readRiderDuesMeta(riderId);
    if (meta.penaltyLastDate === today) return meta.penaltyStreakDays;

    const next =
      meta.penaltyLastDate === yesterday ? Math.max(1, meta.penaltyStreakDays + 1) : 1;

    await sql`
      UPDATE riders
      SET
        subscription_penalty_streak_days = ${next},
        subscription_penalty_last_date = ${today}::date,
        updated_at = NOW()
      WHERE id = ${riderId}
    `;
    return next;
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
    return 0;
  }
}

async function resetSubscriptionPenaltyStreak(riderId: number): Promise<void> {
  const sql = getSql();
  try {
    await sql`
      UPDATE riders
      SET
        subscription_penalty_streak_days = 0,
        subscription_penalty_last_date = NULL,
        updated_at = NOW()
      WHERE id = ${riderId}
    `;
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
  }
}

export async function forceRiderOffDutyForSubscriptionPenalty(riderId: number): Promise<void> {
  const { desc, eq } = await import("drizzle-orm");
  const { getDb } = await import("../db/client.js");
  const { dutyLogs } = await import("../db/schema.js");
  const { recordRiderDutyLog } = await import("./rider-duty-log.service.js");

  const db = getDb();
  const latest = await db
    .select({ status: dutyLogs.status })
    .from(dutyLogs)
    .where(eq(dutyLogs.riderId, riderId))
    .orderBy(desc(dutyLogs.timestamp))
    .limit(1);

  if (latest[0]?.status !== "ON") return;

  await recordRiderDutyLog({
    riderId,
    status: "AUTO_OFF",
    serviceTypes: [],
    source: "system",
    metadata: { reason: "subscription_dispatch_blocked" },
  });
}

export function computeTotalSubscriptionDue(
  subscriptionWalletNegative: number,
  duesOutstanding: number
): number {
  return round2(duesOutstanding + Math.max(0, subscriptionWalletNegative));
}

async function readRiderWalletRowForSplit(riderId: number) {
  const db = getDb();
  const [wallet] = await db
    .select()
    .from(riderWallet)
    .where(eq(riderWallet.riderId, riderId))
    .limit(1);
  return wallet ?? null;
}

async function loadRiderSubscriptionDuesSnapshot(
  riderId: number
): Promise<RiderSubscriptionDuesSnapshot> {
  const [walletBalance, meta, walletRow] = await Promise.all([
    readRiderWalletBalance(riderId),
    readRiderDuesMeta(riderId),
    readRiderWalletRowForSplit(riderId),
  ]);
  const split = splitWalletNegativeBalance(walletBalance, walletRow, {
    subscriptionDuesOutstanding: meta.duesOutstanding,
  });
  return {
    walletBalance,
    subscriptionWalletNegative: split.subscriptionNegative,
    penaltyWalletNegative: split.penaltyNegative,
    duesOutstanding: meta.duesOutstanding,
    totalDue: computeTotalSubscriptionDue(
      split.subscriptionNegative,
      meta.duesOutstanding
    ),
    dispatchBlocked: meta.dispatchBlocked,
    penaltyStreakDays: meta.penaltyStreakDays,
    lastIncomeAt: toIsoTimestamp(meta.lastIncomeAt),
  };
}

export async function getRiderSubscriptionDuesSnapshot(
  riderId: number,
  opts?: { autoSettle?: boolean }
): Promise<RiderSubscriptionDuesSnapshot & { alertBanner: RiderSubscriptionAlertBanner }> {
  if (opts?.autoSettle !== false) {
    await autoSettleSubscriptionDuesFromEarnings(riderId);
  }
  await refreshRiderSubscriptionDispatchBlock(riderId);
  const snapshot = await loadRiderSubscriptionDuesSnapshot(riderId);
  return {
    ...snapshot,
    alertBanner: buildRiderSubscriptionAlertBanner(snapshot),
  };
}

export async function isRiderSubscriptionDispatchBlocked(riderId: number): Promise<boolean> {
  await autoSettleSubscriptionDuesFromEarnings(riderId);
  await refreshRiderSubscriptionDispatchBlock(riderId);
  const meta = await readRiderDuesMeta(riderId);
  return meta.dispatchBlocked;
}

/** Flag-only check for accept hot path — no wallet settle / block refresh. */
export async function isRiderSubscriptionDispatchBlockedReadOnly(
  riderId: number
): Promise<boolean> {
  const meta = await readRiderDuesMeta(riderId);
  return meta.dispatchBlocked;
}

/** One observed step of a subscription wallet posting (test diagnostics). */
export type WalletPostingEvent = {
  phase: "locked" | "duplicate" | "posted" | "corrected" | "retry" | "failed";
  /** "debit" keeps the trigger's debit; "none" (ledger-only) restores the balance by design. */
  effect: "debit" | "none";
  riderId: number;
  ref: string;
  /** 1 for the first attempt; higher after a deadlock or serialization retry. */
  attempt: number;
  /** Postgres transaction id (txid_current) of the posting. */
  txid?: string;
  isolation?: string;
  /** Time spent waiting for the wallet row lock. */
  waitedMs?: number;
  balanceBefore?: number;
  expected?: number;
  actual?: number;
  code?: string;
  message?: string;
  at: number;
};

let walletPostingObserver: ((event: WalletPostingEvent) => void) | null = null;

/**
 * Test diagnostics only. While an observer is set, each posting runs one extra
 * query (transaction id and isolation level) and reports its steps. Never set in
 * application code; with no observer nothing extra runs.
 */
export function __setWalletPostingObserver(fn: ((event: WalletPostingEvent) => void) | null): void {
  walletPostingObserver = fn;
}

type SubscriptionFeePosting = {
  riderId: number;
  amount: number;
  ref: string;
  description: string;
  metadata?: Record<string, unknown>;
  walletEffect: "debit" | "none";
};

type SubscriptionFeePostingResult = { balanceBefore: number; balanceAfter: number; duplicate: boolean };

/**
 * Postgres ends one transaction of a deadlock (40P01) or a serialization
 * conflict (40001) and rolls it back, so nothing of that attempt was saved.
 * A posting can be chosen even when it only waits behind two other
 * transactions that deadlock on the same wallet row.
 */
const RETRYABLE_POSTING_CODES = new Set(["40P01", "40001"]);
/** Base delay before each retry; a random amount up to the same again is added. */
const POSTING_RETRY_DELAYS_MS = [50, 200] as const;

function postgresErrorCode(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return String(e?.code ?? e?.cause?.code ?? "");
}

/**
 * Posts one subscription_fee wallet_ledger row with the rider's wallet row
 * locked (F-32), the same pattern as the settlement engine: no other wallet
 * change can land between reading the balance and checking it, and a reference
 * that is already posted is not posted again.
 *
 * The wallet trigger applies the debit inside this transaction. `walletEffect`
 * "debit" keeps it (and applies it if the trigger did not); "none" restores the
 * locked balance, for rows that record a payment made outside the wallet.
 * The ledger stores positive amounts; entry_type determines credit vs debit.
 *
 * A deadlock or serialization failure is retried up to twice. Each attempt is a
 * new transaction that checks the reference again under the lock, so a retry
 * can never post twice. Lock timeouts and other errors are not retried here.
 */
async function postSubscriptionFeeEntry(input: SubscriptionFeePosting): Promise<SubscriptionFeePostingResult> {
  const observe = walletPostingObserver;
  for (let attempt = 1; ; attempt++) {
    const state: { txid?: string } = {};
    try {
      return await postSubscriptionFeeEntryOnce(input, observe, attempt, state);
    } catch (err) {
      const code = postgresErrorCode(err);
      const baseDelay = POSTING_RETRY_DELAYS_MS[attempt - 1];
      const retry = RETRYABLE_POSTING_CODES.has(code) && baseDelay !== undefined;
      observe?.({
        phase: retry ? "retry" : "failed",
        effect: input.walletEffect,
        riderId: input.riderId,
        ref: input.ref,
        attempt,
        txid: state.txid,
        code,
        message: String((err as { message?: unknown })?.message ?? err),
        at: Date.now(),
      });
      if (!retry) throw err;
      await new Promise((resolve) => setTimeout(resolve, baseDelay + Math.floor(Math.random() * baseDelay)));
    }
  }
}

async function postSubscriptionFeeEntryOnce(
  input: SubscriptionFeePosting,
  observe: ((event: WalletPostingEvent) => void) | null,
  attempt: number,
  state: { txid?: string }
): Promise<SubscriptionFeePostingResult> {
  const sql = getSql();
  const storedAmount = round2(Math.abs(input.amount));
  const base = { effect: input.walletEffect, riderId: input.riderId, ref: input.ref, attempt };
  return sql.begin(async (tx) => {
    const startedAt = Date.now();
    await tx`
      INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at)
      VALUES (${input.riderId}, 0, NOW())
      ON CONFLICT (rider_id) DO NOTHING
    `;
    const locked = await tx`
      SELECT COALESCE(total_balance, 0) AS bal
      FROM rider_wallet
      WHERE rider_id = ${input.riderId}
      FOR UPDATE
    `;
    const balanceBefore = round2(Number((locked[0] as { bal?: unknown })?.bal ?? 0));
    if (observe) {
      const [d] = await tx`
        SELECT txid_current()::text AS txid, current_setting('transaction_isolation') AS iso
      `;
      state.txid = String((d as { txid?: unknown })?.txid ?? "");
      observe({
        ...base,
        phase: "locked",
        txid: state.txid,
        isolation: String((d as { iso?: unknown })?.iso ?? ""),
        waitedMs: Date.now() - startedAt,
        balanceBefore,
        at: Date.now(),
      });
    }

    // A separate statement, after the lock: in READ COMMITTED it sees every
    // posting committed while this one waited. Folded into the locking SELECT
    // (as a sub-select) it would read the snapshot taken before the wait and
    // could miss a duplicate committed in between.
    const dup = await tx`
      SELECT 1 FROM wallet_ledger
      WHERE rider_id = ${input.riderId} AND ref = ${input.ref}
      LIMIT 1
    `;
    if (dup.length > 0 || storedAmount <= 0) {
      if (dup.length > 0) observe?.({ ...base, phase: "duplicate", txid: state.txid, at: Date.now() });
      return { balanceBefore, balanceAfter: balanceBefore, duplicate: dup.length > 0 };
    }

    const expected =
      input.walletEffect === "debit" ? round2(balanceBefore - storedAmount) : balanceBefore;
    const ledgerBalance = expected >= 0 ? expected.toFixed(2) : null;

    await tx`
      INSERT INTO wallet_ledger (
        rider_id,
        entry_type,
        amount,
        balance,
        service_type,
        ref,
        ref_type,
        description,
        metadata,
        performed_by_type
      ) VALUES (
        ${input.riderId},
        'subscription_fee',
        ${storedAmount.toFixed(2)},
        ${ledgerBalance},
        NULL,
        ${input.ref},
        'subscription',
        ${input.description},
        ${JSON.stringify(input.metadata ?? {})}::text::jsonb,
        'system'
      )
    `;

    const after = await tx`
      SELECT COALESCE(total_balance, 0) AS bal FROM rider_wallet WHERE rider_id = ${input.riderId}
    `;
    const actual = round2(Number((after[0] as { bal?: unknown })?.bal ?? 0));
    if (Math.abs(actual - expected) > 0.009) {
      // Safe only because the row is locked: nothing else changed it since the read.
      await tx`
        UPDATE rider_wallet
        SET total_balance = ${expected.toFixed(2)}, last_updated_at = NOW()
        WHERE rider_id = ${input.riderId}
      `;
      observe?.({ ...base, phase: "corrected", txid: state.txid, balanceBefore, expected, actual, at: Date.now() });
    }
    observe?.({ ...base, phase: "posted", txid: state.txid, balanceBefore, expected, actual, at: Date.now() });
    return { balanceBefore, balanceAfter: expected, duplicate: false };
  });
}

/** Visible ledger row without changing wallet (trigger debit is reverted). */
export async function recordSubscriptionFeeLedgerOnly(args: {
  riderId: number;
  amount: number;
  ref: string;
  description: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const amount = round2(args.amount);
  if (amount <= 0) return;
  await postSubscriptionFeeEntry({
    riderId: args.riderId,
    amount,
    ref: args.ref,
    description: args.description,
    metadata: { ...args.metadata, ledgerOnly: true },
    walletEffect: "none",
  });
}

/** Debit subscription fee from wallet, allowing balance down to -₹35; excess accrues as outstanding. */
export async function debitRiderSubscriptionFee(args: {
  riderId: number;
  amount: number;
  ref: string;
  description: string;
  metadata?: Record<string, unknown>;
}): Promise<{
  debited: number;
  addedToOutstanding: number;
  balanceAfter: number;
  /** the reference was already posted (earlier or concurrent call); nothing charged now */
  duplicate: boolean;
}> {
  const amount = round2(args.amount);
  if (amount <= 0) {
    const balanceAfter = await readRiderWalletBalance(args.riderId);
    return { debited: 0, addedToOutstanding: 0, balanceAfter, duplicate: false };
  }

  const sql = getSql();

  // Single source of truth: the subscription fee FULLY debits the main wallet
  // (no −₹35 cap). The wallet balance alone reflects everything owed, so
  // `subscription_dues_outstanding` is never accrued — riders clear the whole
  // amount by bringing the wallet back to ₹0. (Legacy split kept below only to
  // drain any pre-fold outstanding value; new debits never add to it.)
  const posted = await postSubscriptionFeeEntry({
    riderId: args.riderId,
    amount,
    ref: args.ref,
    description: args.description,
    metadata: args.metadata,
    walletEffect: "debit",
  });
  if (posted.duplicate) {
    return { debited: 0, addedToOutstanding: 0, balanceAfter: posted.balanceAfter, duplicate: true };
  }

  const debited = amount;
  const addedToOutstanding = 0;
  const balanceAfter = posted.balanceAfter;

  if (addedToOutstanding > 0) {
    await recordSubscriptionFeeLedgerOnly({
      riderId: args.riderId,
      amount: addedToOutstanding,
      ref: `${args.ref}:dues`,
      description: `${args.description} (added to subscription dues)`,
      metadata: {
        ...args.metadata,
        accruedOutstanding: addedToOutstanding,
      },
    });

    try {
      await sql`
        UPDATE riders
        SET
          subscription_dues_outstanding = COALESCE(subscription_dues_outstanding, 0) + ${addedToOutstanding},
          updated_at = NOW()
        WHERE id = ${args.riderId}
      `;
    } catch (err: unknown) {
      if ((err as { code?: string })?.code !== "42703") throw err;
    }
  }

  // The charge is committed. The steps below only keep the penalty streak and the
  // dispatch block up to date; a failure in them (a lock or statement timeout, a busy
  // pool) must not report the charge as failed: the caller would not activate what was
  // paid for, and a purchase retried with a new reference would be charged again. The
  // dispatch block is derived again by the periodic restriction check.
  await afterChargeStep(args, "penalty_streak", async () => {
    if (debited > 0 || addedToOutstanding > 0 || balanceAfter < 0) {
      await bumpSubscriptionPenaltyStreak(args.riderId);
    }
  });
  await afterChargeStep(args, "dispatch_block", () => refreshRiderSubscriptionDispatchBlock(args.riderId));
  return { debited, addedToOutstanding, balanceAfter, duplicate: false };
}

/** Runs a step that follows a committed charge; a failure is logged, never thrown. */
async function afterChargeStep(
  charge: { riderId: number; ref: string },
  step: "penalty_streak" | "dispatch_block",
  run: () => Promise<void>
): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.warn("[subscription_fee] charge saved; a follow-up step failed", {
      riderId: charge.riderId,
      ref: charge.ref,
      step,
      code: postgresErrorCode(err) || undefined,
      message: String((err as { message?: unknown })?.message ?? err).slice(0, 200),
    });
  }
}

export async function touchRiderIncomeTimestamp(riderId: number): Promise<void> {
  const sql = getSql();
  try {
    await sql`
      UPDATE riders
      SET last_rider_income_at = NOW(), updated_at = NOW()
      WHERE id = ${riderId}
    `;
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
  }
  await refreshRiderSubscriptionDispatchBlock(riderId);
}

function incomeStale(lastIncomeAt: Date | null, now = new Date()): boolean {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - SUBSCRIPTION_INCOME_FREEZE_DAYS);
  if (!lastIncomeAt) return true;
  return lastIncomeAt.getTime() < cutoff.getTime();
}

export async function refreshRiderSubscriptionDispatchBlock(riderId: number): Promise<void> {
  const sql = getSql();
  const [balance, meta] = await Promise.all([
    readRiderWalletBalance(riderId),
    readRiderDuesMeta(riderId),
  ]);

  const walletRow = await readRiderWalletRowForSplit(riderId);
  const split = splitWalletNegativeBalance(balance, walletRow, {
    subscriptionDuesOutstanding: meta.duesOutstanding,
  });
  const totalDue = computeTotalSubscriptionDue(split.subscriptionNegative, meta.duesOutstanding);
  const hasSubscriptionDue = totalDue > 0 || split.subscriptionNegative > 0 || meta.duesOutstanding > 0;

  const shouldBlock =
    hasSubscriptionDue &&
    meta.penaltyStreakDays >= SUBSCRIPTION_INCOME_FREEZE_DAYS &&
    balance <= 0;

  try {
    if (shouldBlock && !meta.dispatchBlocked) {
      await sql`
        UPDATE riders
        SET
          subscription_dispatch_blocked = TRUE,
          subscription_dispatch_blocked_at = NOW(),
          updated_at = NOW()
        WHERE id = ${riderId}
      `;
      await forceRiderOffDutyForSubscriptionPenalty(riderId);
      return;
    }

    if (!shouldBlock && (meta.dispatchBlocked || totalDue <= 0)) {
      if (totalDue <= 0) {
        await resetSubscriptionPenaltyStreak(riderId);
      }
      await sql`
        UPDATE riders
        SET
          subscription_dispatch_blocked = FALSE,
          subscription_dispatch_blocked_at = NULL,
          subscription_dues_outstanding = CASE WHEN ${totalDue} <= 0 THEN 0 ELSE subscription_dues_outstanding END,
          updated_at = NOW()
        WHERE id = ${riderId}
      `;
      return;
    }

    if (shouldBlock && meta.dispatchBlocked) {
      await forceRiderOffDutyForSubscriptionPenalty(riderId);
    }
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
  }
}

export async function payRiderSubscriptionDues(riderId: number): Promise<{
  ok: boolean;
  paidAmount: number;
  totalDueBefore: number;
  totalDueAfter: number;
  needEarnings?: boolean;
  error?: string;
}> {
  const snapshot = await loadRiderSubscriptionDuesSnapshot(riderId);
  const totalDueBefore = snapshot.totalDue;
  if (totalDueBefore <= 0) {
    await refreshRiderSubscriptionDispatchBlock(riderId);
    return { ok: true, paidAmount: 0, totalDueBefore: 0, totalDueAfter: 0 };
  }

  const balance = snapshot.walletBalance;
  if (balance <= 0) {
    return {
      ok: false,
      paidAmount: 0,
      totalDueBefore,
      totalDueAfter: totalDueBefore,
      needEarnings: true,
      error: "insufficient_wallet_balance",
    };
  }

  const sql = getSql();
  const payAmount = round2(Math.min(balance, totalDueBefore));

  await postSubscriptionFeeEntry({
    riderId,
    amount: payAmount,
    ref: `subscription_dues_pay:${Date.now()}`,
    description: "Subscription dues payment",
    metadata: { totalDueBefore, settlement: true },
    walletEffect: "debit",
  });

  const meta = await readRiderDuesMeta(riderId);
  if (meta.duesOutstanding > 0) {
    const clearOutstanding = round2(Math.min(payAmount, meta.duesOutstanding));
    if (clearOutstanding > 0) {
      try {
        await sql`
          UPDATE riders
          SET
            subscription_dues_outstanding = GREATEST(0, COALESCE(subscription_dues_outstanding, 0) - ${clearOutstanding}),
            updated_at = NOW()
          WHERE id = ${riderId}
        `;
      } catch (err: unknown) {
        if ((err as { code?: string })?.code !== "42703") throw err;
      }
    }
  }

  await refreshRiderSubscriptionDispatchBlock(riderId);
  const after = await loadRiderSubscriptionDuesSnapshot(riderId);
  return {
    ok: true,
    paidAmount: payAmount,
    totalDueBefore,
    totalDueAfter: after.totalDue,
  };
}

/** After any wallet credit (earnings / tips / incentives), settle subscription dues. */
export async function autoSettleSubscriptionDuesFromEarnings(riderId: number): Promise<void> {
  const snapshot = await loadRiderSubscriptionDuesSnapshot(riderId);
  if (snapshot.totalDue <= 0) return;
  if (snapshot.walletBalance <= 0) return;
  await payRiderSubscriptionDues(riderId);
}

export async function evaluateAllRiderSubscriptionRestrictions(): Promise<{
  evaluated: number;
  blocked: number;
}> {
  const sql = getSql();
  let rows: { id: number }[];
  try {
    rows = await sql`
      SELECT id
      FROM riders
      WHERE COALESCE(subscription_dues_outstanding, 0) > 0
         OR COALESCE(subscription_dispatch_blocked, FALSE) = TRUE
         OR EXISTS (
           SELECT 1 FROM rider_subscriptions rs
           WHERE rs.rider_id = riders.id
             AND rs.status = 'active'
             AND rs.auto_wallet_deduction = TRUE
             AND rs.end_date > NOW()
         )
    `;
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
    rows = await sql`
      SELECT DISTINCT rs.rider_id AS id
      FROM rider_subscriptions rs
      WHERE rs.status = 'active'
        AND rs.auto_wallet_deduction = TRUE
        AND rs.end_date > NOW()
    `;
  }

  let blocked = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const riderId = Number(row.id);
    await refreshRiderSubscriptionDispatchBlock(riderId);
    if (await isRiderSubscriptionDispatchBlocked(riderId)) blocked += 1;
  }
  return { evaluated: Array.isArray(rows) ? rows.length : 0, blocked };
}

export function formatSubscriptionWalletError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/invalid input value for enum.*subscription_fee/i.test(msg)) {
    return "Subscription wallet is not configured. Run database migrations 0316 and 0317.";
  }
  if (/wallet_ledger_balance_non_negative|wallet_ledger_amount_non_negative/i.test(msg)) {
    return "Wallet ledger constraints need update. Run database migration 0317.";
  }
  return msg;
}
