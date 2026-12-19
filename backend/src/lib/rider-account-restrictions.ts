/**
 * Rider account restriction snapshot — mirrors riders dashboard block logic.
 */

import { and, desc, eq, or, sql } from "drizzle-orm";
import { getDb, getSql } from "../db/client.js";
import {
  blacklistHistory,
  dutyLogs,
  riderNegativeWalletBlocks,
  riderPenalties,
  riderWallet,
  riders,
} from "../db/schema.js";
import { recordRiderDutyLog } from "./rider-duty-log.service.js";
import { NEGATIVE_WALLET_THRESHOLD } from "./rider-negative-wallet-blocks.js";
import { splitWalletNegativeBalance } from "./rider-wallet-balance-split.js";
import {
  DEFAULT_WALLET_ACTIVE_FLOOR,
  evaluateWalletFloor,
  neutralMinBalanceStatus,
  resolveWalletBlockState,
  type RiderMinBalanceStatus,
  type WalletFloorStatus,
} from "./rider-wallet-min-balance.js";
import { loadRideWalletPolicy } from "../modules/rides/settlement/rideSettlement.repository.js";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type RiderAccountRestrictions = {
  accountRestricted: boolean;
  accountRestrictedReason:
    | "none"
    | "service_blacklist"
    | "all_services_blacklist"
    | "blocked_status";
  globalWalletBlock: boolean;
  negativeWalletBlocks: Array<{ serviceType: string; reason: string }>;
  blacklistBlockedServices: string[];
  allServicesBlacklisted: boolean;
  penaltyDue: number;
  penaltyDutyStopped: boolean;
  /** Latest active penalty copy. Sound/UI only — does not create a penalty. */
  penaltyEventId: string | null;
  penaltyTitle: string | null;
  penaltyFormattedOrderId: string | null;
  /**
   * Retired positive-minimum rule — always the neutral "off" status. Kept only so
   * installed apps that read it keep parsing (they show nothing for it).
   */
  walletMinBalance: RiderMinBalanceStatus;
  /** THE wallet rule: active while balance > floor (Super Admin, default −₹200). */
  walletFloor: WalletFloorStatus;
};

/**
 * Stored block rows are a cache of the last wallet event; when the live balance
 * has already lifted them (recharge with no sync since), ask the wallet engine to
 * recompute — at most once a minute per rider, never on the request path.
 */
const lastWalletResyncAt = new Map<number, number>();
const WALLET_RESYNC_MIN_INTERVAL_MS = 60_000;

function scheduleWalletBlockResync(riderId: number): void {
  const now = Date.now();
  const last = lastWalletResyncAt.get(riderId) ?? 0;
  if (now - last < WALLET_RESYNC_MIN_INTERVAL_MS) return;
  lastWalletResyncAt.set(riderId, now);
  if (lastWalletResyncAt.size > 5_000) {
    for (const [id, at] of lastWalletResyncAt) {
      if (now - at > WALLET_RESYNC_MIN_INTERVAL_MS) lastWalletResyncAt.delete(id);
    }
  }
  setImmediate(() => {
    void import("./rider-negative-wallet-blocks.js")
      .then((m) => m.syncNegativeWalletBlocks(riderId))
      .catch((err) => console.warn("[rider-account-restrictions] wallet resync failed", riderId, err));
  });
}

function normServiceType(s: string): string {
  const x = (s || "").toLowerCase().trim();
  if (x === "ride" || x === "person_ride") return "person_ride";
  if (x === "food" || x === "parcel" || x === "all") return x;
  return x;
}

const ALL_DISPATCH_SERVICES = ["food", "parcel", "person_ride"] as const;

/**
 * Whether a wallet penalty should force the rider fully OFF duty.
 *
 * This mirrors the Super-Admin-configured thresholds by keying off the
 * *threshold-based blocks* that `syncNegativeWalletBlocks` writes
 * (`ride_wallet_config` → serviceNegativeThreshold / globalBlockThreshold),
 * NOT off "balance is negative". A penalty that leaves the balance negative but
 * BELOW the configured block threshold produces no block, so it must NOT stop
 * duty or flip the toggle off — the rider keeps working and pays it down. Duty
 * is stopped only when the penalty has blocked EVERY dispatch service (all three
 * per-service blocks) or triggered the global-emergency block. A partial block
 * (e.g. only food) leaves the rider ON for the remaining services — that
 * trimming is handled by the eligible-services computation, not here.
 */
export function penaltyFullyStopsDuty(input: {
  blockedStatus: boolean;
  hasGlobalEmergencyBlock: boolean;
  penaltyBlockedServiceTypes: Iterable<string>;
}): boolean {
  if (input.blockedStatus) return false; // account-level block owns this case
  if (input.hasGlobalEmergencyBlock) return true;
  const blocked = new Set(
    Array.from(input.penaltyBlockedServiceTypes, (s) => normServiceType(String(s)))
  );
  return ALL_DISPATCH_SERVICES.every((s) => blocked.has(s));
}

export function normalizeBlockedServiceList(
  services: string[] | null | undefined
): Array<"food" | "parcel" | "person_ride"> {
  const out = new Set<"food" | "parcel" | "person_ride">();
  for (const raw of services ?? []) {
    const norm = normServiceType(raw);
    if (norm === "food" || norm === "parcel" || norm === "person_ride") {
      out.add(norm);
    }
  }
  return [...out];
}

async function readActiveBlacklist(riderId: number) {
  const db = getDb();
  const now = new Date();
  const rows = await db
    .select()
    .from(blacklistHistory)
    .where(eq(blacklistHistory.riderId, riderId))
    .orderBy(desc(blacklistHistory.createdAt));

  const isActiveBan = (entry: {
    banned: boolean;
    isPermanent: boolean;
    expiresAt: Date | null;
  }) =>
    entry.banned &&
    (entry.isPermanent || !entry.expiresAt || new Date(entry.expiresAt) > now);

  const getEffectiveForSlot = (serviceTypes: string[]) => {
    const candidate = rows.find((e) =>
      serviceTypes.includes(normServiceType((e.serviceType as string) || "all"))
    );
    if (!candidate) return null;
    const active = isActiveBan(candidate);
    return {
      ...candidate,
      isBanned: active,
    };
  };

  const effectiveAll = getEffectiveForSlot(["all"]);
  const effectiveFood = getEffectiveForSlot(["food", "all"]);
  const effectiveParcel = getEffectiveForSlot(["parcel", "all"]);
  const effectivePersonRide = getEffectiveForSlot(["person_ride", "all"]);

  const foodBanned = effectiveFood?.isBanned ?? false;
  const parcelBanned = effectiveParcel?.isBanned ?? false;
  const personRideBanned = effectivePersonRide?.isBanned ?? false;

  const blockedServices: string[] = [];
  if (foodBanned) blockedServices.push("food");
  if (parcelBanned) blockedServices.push("parcel");
  if (personRideBanned) blockedServices.push("person_ride");

  return {
    allBanned: effectiveAll?.isBanned ?? false,
    foodBanned,
    parcelBanned,
    personRideBanned,
    blockedServices,
    allServicesBlacklisted: foodBanned && parcelBanned && personRideBanned,
  };
}

/**
 * Cancellation-rate auto-blocks (rider_cancellation_service_blocks): presence = blocked for
 * that service. Rule-governed — lifted only by re-evaluation, never manually. Merged into the
 * dispatch block set exactly like the negative-wallet auto-blocks.
 */
async function readCancellationServiceBlocks(riderId: number): Promise<string[]> {
  const pg = getSql();
  try {
    const rows = await pg`
      SELECT service_type
      FROM rider_cancellation_service_blocks
      WHERE rider_id = ${riderId}
    `;
    return (rows as unknown as { service_type: string }[]).map((r) => r.service_type);
  } catch (err: unknown) {
    // Table not migrated yet — fail open (no cancellation blocks).
    if ((err as { code?: string })?.code === "42P01") return [];
    console.warn("[rider-account-restrictions] cancellation blocks read failed", err);
    return [];
  }
}

async function readSubscriptionDuesOutstanding(riderId: number): Promise<number> {
  const pg = getSql();
  try {
    const rows = await pg`
      SELECT COALESCE(subscription_dues_outstanding, 0) AS dues
      FROM riders
      WHERE id = ${riderId}
      LIMIT 1
    `;
    return round2(Number((rows[0] as { dues?: unknown })?.dues ?? 0));
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
    return 0;
  }
}

async function readActivePenaltyTotal(riderId: number): Promise<number> {
  const db = getDb();
  try {
    const [row] = await db
      .select({
        total: sql<string>`COALESCE(SUM(${riderPenalties.amount}::numeric), 0)`,
      })
      .from(riderPenalties)
      .where(
        and(
          eq(riderPenalties.riderId, riderId),
          or(eq(riderPenalties.status, "active"), eq(riderPenalties.status, "applied"))
        )
      );
    return round2(Number(row?.total ?? 0));
  } catch {
    return 0;
  }
}

function walletPenaltiesColumnSum(
  wallet: { penaltiesFood?: string | number | null; penaltiesParcel?: string | number | null; penaltiesPersonRide?: string | number | null } | null | undefined
): number {
  if (!wallet) return 0;
  const n = (v: string | number | null | undefined) => {
    const x = Number(v ?? 0);
    return Number.isFinite(x) ? x : 0;
  };
  return round2(n(wallet.penaltiesFood) + n(wallet.penaltiesParcel) + n(wallet.penaltiesPersonRide));
}

function resolvePenaltyDue(input: {
  totalBalance: number;
  splitPenaltyNegative: number;
  splitSubscriptionNegative: number;
  activePenaltyTotal: number;
  walletPenaltiesSum: number;
  hasServicePenaltyBlocks: boolean;
  blockedServiceCount: number;
}): number {
  const {
    totalBalance,
    splitPenaltyNegative,
    splitSubscriptionNegative,
    activePenaltyTotal,
    walletPenaltiesSum,
    hasServicePenaltyBlocks,
    blockedServiceCount,
  } = input;

  let penaltyDue = splitPenaltyNegative;

  if (penaltyDue <= 0 && activePenaltyTotal > 0) {
    penaltyDue = activePenaltyTotal;
  }

  if (penaltyDue <= 0 && walletPenaltiesSum > 0) {
    penaltyDue =
      totalBalance < 0
        ? round2(Math.min(walletPenaltiesSum, -totalBalance - splitSubscriptionNegative))
        : walletPenaltiesSum;
  }

  if (penaltyDue <= 0 && totalBalance < 0 && splitSubscriptionNegative <= 0 && activePenaltyTotal <= 0) {
    penaltyDue = 0;
  }

  if (penaltyDue <= 0 && totalBalance < 0 && activePenaltyTotal > 0) {
    penaltyDue = round2(
      Math.min(activePenaltyTotal, Math.max(0, -totalBalance - splitSubscriptionNegative))
    );
  }

  if (penaltyDue <= 0 && hasServicePenaltyBlocks && blockedServiceCount > 0) {
    penaltyDue = round2(blockedServiceCount * NEGATIVE_WALLET_THRESHOLD);
  }

  return round2(Math.max(0, penaltyDue));
}

function resolveWalletBlockedServices(input: {
  globalWalletBlock: boolean;
  hasGlobalEmergencyBlock: boolean;
  negativeWalletBlocks: Array<{ serviceType: string; reason: string }>;
}): Array<"food" | "parcel" | "person_ride"> {
  const { globalWalletBlock, hasGlobalEmergencyBlock, negativeWalletBlocks } = input;

  if (globalWalletBlock || hasGlobalEmergencyBlock) {
    return ["food", "parcel", "person_ride"];
  }

  return normalizeBlockedServiceList(
    negativeWalletBlocks
      .filter((b) => b.reason === "negative_wallet" || b.reason === "global_emergency")
      .map((b) => b.serviceType)
  );
}

function mergeBlockedServices(
  ...lists: Array<Array<string | null | undefined> | null | undefined>
): Array<"food" | "parcel" | "person_ride"> {
  const flat: string[] = [];
  for (const list of lists) {
    for (const item of list ?? []) {
      if (item != null && item !== "") flat.push(item);
    }
  }
  return normalizeBlockedServiceList(flat);
}

export async function getRiderAccountRestrictions(
  riderId: number
): Promise<RiderAccountRestrictions> {
  const db = getDb();

  const [[rider], [wallet], blockRows, blacklist, subscriptionDuesOutstanding, activePenaltyTotal, cancellationBlockedServices] =
    await Promise.all([
      db.select({ status: riders.status }).from(riders).where(eq(riders.id, riderId)).limit(1),
      db.select().from(riderWallet).where(eq(riderWallet.riderId, riderId)).limit(1),
      db
        .select({
          serviceType: riderNegativeWalletBlocks.serviceType,
          reason: riderNegativeWalletBlocks.reason,
        })
        .from(riderNegativeWalletBlocks)
        .where(eq(riderNegativeWalletBlocks.riderId, riderId)),
      readActiveBlacklist(riderId),
      readSubscriptionDuesOutstanding(riderId),
      readActivePenaltyTotal(riderId),
      readCancellationServiceBlocks(riderId),
    ]);

  const totalBalance = round2(Number(wallet?.totalBalance ?? 0));
  const policy = await loadRideWalletPolicy().catch(() => null);
  const floor = policy?.globalBlockThreshold ?? DEFAULT_WALLET_ACTIVE_FLOOR;
  const walletFloor = evaluateWalletFloor({ balance: totalBalance, floor });
  const walletMinBalance = neutralMinBalanceStatus(totalBalance);
  const walletPenaltiesSum = walletPenaltiesColumnSum(wallet ?? null);
  const split = splitWalletNegativeBalance(totalBalance, wallet ?? null, {
    subscriptionDuesOutstanding,
    activePenaltyTotal,
  });
  // Live decision from the balance + the configured floor. Stored rows the
  // balance has already lifted are ignored here and cleaned up in the background.
  const blockState = resolveWalletBlockState({
    balance: totalBalance,
    floor,
    autoUnblockOnZero: policy?.autoUnblockOnZero,
    storedBlocks: blockRows.map((row: { serviceType: string; reason: string }) => ({
      serviceType: row.serviceType,
      reason: row.reason,
    })),
  });
  if (blockState.staleRows) scheduleWalletBlockResync(riderId);
  const globalWalletBlock = blockState.globalBlocked;
  const negativeWalletBlocks = blockState.effectiveBlocks;

  const riderStatus = rider?.status ?? "INACTIVE";
  const blockedStatus = riderStatus === "BLOCKED" || riderStatus === "BANNED";

  const hasGlobalEmergencyBlock = negativeWalletBlocks.some(
    (b: { reason: string }) => b.reason === "global_emergency"
  );
  const servicePenaltyBlocks = negativeWalletBlocks.filter(
    (b: { reason: string }) => b.reason === "negative_wallet"
  );
  const hasServicePenaltyBlocks =
    servicePenaltyBlocks.length > 0 || hasGlobalEmergencyBlock;

  const walletBlockedServices = resolveWalletBlockedServices({
    globalWalletBlock,
    hasGlobalEmergencyBlock,
    negativeWalletBlocks,
  });

  let accountRestrictedReason: RiderAccountRestrictions["accountRestrictedReason"] = "none";
  let blacklistBlockedServices = mergeBlockedServices(
    blacklist.blockedServices,
    walletBlockedServices,
    cancellationBlockedServices
  );
  let allServicesBlacklisted =
    blacklistBlockedServices.length >= 3 ||
    globalWalletBlock ||
    hasGlobalEmergencyBlock ||
    blacklist.allServicesBlacklisted;

  if (blockedStatus) {
    accountRestrictedReason = "blocked_status";
    blacklistBlockedServices = ["food", "parcel", "person_ride"];
    allServicesBlacklisted = true;
  } else if (globalWalletBlock || hasGlobalEmergencyBlock) {
    accountRestrictedReason = "all_services_blacklist";
    blacklistBlockedServices = ["food", "parcel", "person_ride"];
    allServicesBlacklisted = true;
  } else if (blacklistBlockedServices.length > 0) {
    accountRestrictedReason = allServicesBlacklisted
      ? "all_services_blacklist"
      : "service_blacklist";
  }

  const accountRestricted = blockedStatus || blacklistBlockedServices.length > 0;

  const penaltyDue = resolvePenaltyDue({
    totalBalance,
    splitPenaltyNegative: split.penaltyNegative,
    splitSubscriptionNegative: split.subscriptionNegative,
    activePenaltyTotal,
    walletPenaltiesSum,
    hasServicePenaltyBlocks,
    blockedServiceCount: Math.max(servicePenaltyBlocks.length, hasGlobalEmergencyBlock ? 1 : 0),
  });

  // Positive wallet: penalties absorb from earnings — no pay banner / duty stop for penalty.
  const payablePenaltyDue = totalBalance < 0 ? penaltyDue : 0;

  // Duty is stopped by a penalty ONLY when it crossed the Super-Admin threshold and
  // fully blocked dispatch (all services / global emergency) — never merely because
  // the balance dipped negative below the threshold. A sub-threshold penalty keeps the
  // rider ON (and just shows a "pay it down" banner via penaltyDue). See
  // penaltyFullyStopsDuty. This is what stops the toggle flicking OFF on a small penalty
  // or when an order-time debit briefly makes the balance negative.
  const penaltyDutyStopped = penaltyFullyStopsDuty({
    blockedStatus,
    hasGlobalEmergencyBlock,
    penaltyBlockedServiceTypes: servicePenaltyBlocks.map((b) => b.serviceType),
  });

  const penaltyNotice = await readLatestPenaltyNotice(riderId);

  return {
    accountRestricted,
    accountRestrictedReason,
    globalWalletBlock,
    negativeWalletBlocks,
    blacklistBlockedServices,
    allServicesBlacklisted,
    penaltyDue: payablePenaltyDue,
    penaltyDutyStopped,
    penaltyEventId: penaltyNotice.penaltyEventId,
    penaltyTitle: penaltyNotice.penaltyTitle,
    penaltyFormattedOrderId: penaltyNotice.penaltyFormattedOrderId,
    walletMinBalance,
    walletFloor,
  };
}

async function readLatestPenaltyNotice(riderId: number): Promise<{
  penaltyEventId: string | null;
  penaltyTitle: string | null;
  penaltyFormattedOrderId: string | null;
}> {
  const empty = {
    penaltyEventId: null,
    penaltyTitle: null,
    penaltyFormattedOrderId: null,
  };
  if (!Number.isFinite(riderId) || riderId <= 0) return empty;
  try {
    const pg = getSql();
    const rows = await pg`
      SELECT wl.id::text AS id,
             NULLIF(BTRIM(wl.description), '') AS title,
             NULLIF(BTRIM(oc.formatted_order_id), '') AS formatted_order_id
      FROM wallet_ledger wl
      LEFT JOIN orders_core oc
        ON split_part(COALESCE(wl.ref, ''), ':', 1) = 'rider_cancel_pen'
       AND oc.id = CASE
         WHEN split_part(COALESCE(wl.ref, ''), ':', 2) ~ '^[0-9]+$'
         THEN split_part(COALESCE(wl.ref, ''), ':', 2)::bigint
         ELSE NULL
       END
      WHERE wl.rider_id = ${riderId}
        AND wl.entry_type::text = 'penalty'
      ORDER BY wl.created_at DESC
      LIMIT 1
    `;
    const row = (rows as { id?: string; title?: string | null; formatted_order_id?: string | null }[])[0];
    if (row?.id) {
      return {
        penaltyEventId: `ledger:${row.id}`,
        penaltyTitle: row.title?.trim() || null,
        penaltyFormattedOrderId: row.formatted_order_id?.trim() || null,
      };
    }
  } catch (err) {
    console.warn("[rider-account-restrictions] penalty notice read failed", err);
  }
  return empty;
}

export type RiderDispatchService = "food" | "parcel" | "person_ride";

/** Agent blacklist + wallet auto-block + BLOCKED/BANNED status (dashboard parity). */
export async function getRiderDispatchBlockSnapshot(riderId: number): Promise<{
  accountRestricted: boolean;
  allServicesBlocked: boolean;
  blockedServices: RiderDispatchService[];
  penaltyDutyStopped: boolean;
}> {
  const restrictions = await getRiderAccountRestrictions(riderId);
  return {
    accountRestricted: restrictions.accountRestricted,
    allServicesBlocked: restrictions.allServicesBlacklisted,
    blockedServices: restrictions.blacklistBlockedServices.filter(
      (s): s is RiderDispatchService =>
        s === "food" || s === "parcel" || s === "person_ride"
    ),
    penaltyDutyStopped: restrictions.penaltyDutyStopped,
  };
}

export function isDispatchServiceBlocked(
  serviceType: RiderDispatchService,
  snapshot: {
    allServicesBlocked: boolean;
    blockedServices: RiderDispatchService[];
  }
): boolean {
  if (snapshot.allServicesBlocked || snapshot.blockedServices.length >= 3) return true;
  return snapshot.blockedServices.includes(serviceType);
}

export async function isRiderDispatchBlockedForService(
  riderId: number,
  serviceType: RiderDispatchService
): Promise<boolean> {
  const snapshot = await getRiderDispatchBlockSnapshot(riderId);
  return snapshot.accountRestricted && isDispatchServiceBlocked(serviceType, snapshot);
}

export function filterUnrestrictedDispatchServices<T extends RiderDispatchService>(
  services: T[],
  snapshot: {
    allServicesBlocked: boolean;
    blockedServices: RiderDispatchService[];
  }
): T[] {
  if (snapshot.allServicesBlocked || snapshot.blockedServices.length >= 3) return [];
  const blocked = new Set(snapshot.blockedServices);
  return services.filter((service) => !blocked.has(service));
}

type DutyRestrictionSyncResult = {
  isOnDuty: boolean;
  allowedServiceTypes: RiderDispatchService[];
  blockedServiceTypes: RiderDispatchService[];
  accountRestricted: boolean;
  allServicesBlacklisted: boolean;
  lastUpdated: string;
  areaManagerDutyOff: boolean;
  areaManagerDutyOffReason: string | null;
  areaManagerDutyOffNote: string | null;
};

const NO_AREA_MANAGER_DUTY_OFF = {
  areaManagerDutyOff: false,
  areaManagerDutyOffReason: null,
  areaManagerDutyOffNote: null,
} as const;

function areaManagerDutyOffFields(status: string | null | undefined, metadata: unknown) {
  const meta =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const byAreaManager = status !== "ON" && meta.source === "area_manager";
  return {
    areaManagerDutyOff: byAreaManager,
    areaManagerDutyOffReason:
      byAreaManager && typeof meta.reason === "string" ? meta.reason : null,
    areaManagerDutyOffNote:
      byAreaManager && typeof meta.note === "string" && meta.note.trim()
        ? meta.note.trim()
        : null,
  };
}

/** Collapse concurrent GET /duty stampede onto one sync per rider. */
const dutyRestrictionSyncInFlight = new Map<number, Promise<DutyRestrictionSyncResult>>();

type DutyFastCache = { at: number; value: DutyRestrictionSyncResult };
const dutyFastCache = new Map<number, DutyFastCache>();
const DUTY_FAST_TTL_MS = 3_000;
const dutyFastInFlight = new Map<number, Promise<DutyRestrictionSyncResult>>();

/**
 * Fast path for GET /v1/rider/duty — one duty_logs read, no eligibility engine.
 * Full syncRiderDutyWithRestrictions still runs on PUT /duty and admin paths.
 */
export async function readRiderDutyStatusFast(
  riderId: number
): Promise<DutyRestrictionSyncResult> {
  const cached = dutyFastCache.get(riderId);
  if (cached && Date.now() - cached.at < DUTY_FAST_TTL_MS) {
    return cached.value;
  }
  const existing = dutyFastInFlight.get(riderId);
  if (existing) return existing;

  const promise = (async () => {
    const db = getDb();
    const latest = await db
      .select({
        status: dutyLogs.status,
        serviceTypes: dutyLogs.serviceTypes,
        timestamp: dutyLogs.timestamp,
        metadata: dutyLogs.metadata,
      })
      .from(dutyLogs)
      .where(eq(dutyLogs.riderId, riderId))
      .orderBy(desc(dutyLogs.timestamp))
      .limit(1);

    const row = latest[0];
    const lastUpdated =
      row?.timestamp instanceof Date
        ? row.timestamp.toISOString()
        : row?.timestamp
          ? new Date(String(row.timestamp)).toISOString()
          : new Date().toISOString();

    const isOnDuty = row?.status === "ON";
    const allowedServiceTypes = isOnDuty
      ? normalizeBlockedServiceList(
          Array.isArray(row?.serviceTypes)
            ? row!.serviceTypes.map((service) => String(service))
            : []
        )
      : [];

    const value: DutyRestrictionSyncResult = {
      isOnDuty,
      allowedServiceTypes,
      blockedServiceTypes: [],
      accountRestricted: false,
      allServicesBlacklisted: false,
      lastUpdated,
      ...areaManagerDutyOffFields(row?.status, row?.metadata),
    };
    dutyFastCache.set(riderId, { at: Date.now(), value });
    return value;
  })().finally(() => {
    dutyFastInFlight.delete(riderId);
  });

  dutyFastInFlight.set(riderId, promise);
  return promise;
}

/** Align duty_logs with current restrictions (strip blocked services or go OFF). */
export async function syncRiderDutyWithRestrictions(
  riderId: number
): Promise<DutyRestrictionSyncResult> {
  const existing = dutyRestrictionSyncInFlight.get(riderId);
  if (existing) return existing;

  const promise = syncRiderDutyWithRestrictionsUncached(riderId)
    .then((value) => {
      dutyFastCache.set(riderId, { at: Date.now(), value });
      return value;
    })
    .finally(() => {
      dutyRestrictionSyncInFlight.delete(riderId);
    });
  dutyRestrictionSyncInFlight.set(riderId, promise);
  return promise;
}

async function syncRiderDutyWithRestrictionsUncached(
  riderId: number
): Promise<DutyRestrictionSyncResult> {
  const db = getDb();
  const [restrictions, latest] = await Promise.all([
    getRiderAccountRestrictions(riderId),
    db
      .select({
        status: dutyLogs.status,
        serviceTypes: dutyLogs.serviceTypes,
        timestamp: dutyLogs.timestamp,
        metadata: dutyLogs.metadata,
      })
      .from(dutyLogs)
      .where(eq(dutyLogs.riderId, riderId))
      .orderBy(desc(dutyLogs.timestamp))
      .limit(1),
  ]);

  const blockedServiceTypes = restrictions.blacklistBlockedServices.filter(
    (s): s is RiderDispatchService =>
      s === "food" || s === "parcel" || s === "person_ride"
  );
  const row = latest[0];
  const lastUpdated =
    row?.timestamp instanceof Date
      ? row.timestamp.toISOString()
      : row?.timestamp
        ? new Date(String(row.timestamp)).toISOString()
        : new Date().toISOString();

  const { isRiderSubscriptionDispatchBlocked, forceRiderOffDutyForSubscriptionPenalty } =
    await import("./rider-subscription-wallet.js");
  const subscriptionDutyStopped = await isRiderSubscriptionDispatchBlocked(riderId);

  if (subscriptionDutyStopped) {
    if (row?.status === "ON") {
      await forceRiderOffDutyForSubscriptionPenalty(riderId);
    }
    return {
      isOnDuty: false,
      allowedServiceTypes: [],
      blockedServiceTypes,
      accountRestricted: restrictions.accountRestricted,
      allServicesBlacklisted: restrictions.allServicesBlacklisted,
      lastUpdated: new Date().toISOString(),
      ...NO_AREA_MANAGER_DUTY_OFF,
    };
  }

  // Wallet penalty stop — same AUTO_OFF path as subscription (toggle must not stay ON).
  if (restrictions.penaltyDutyStopped) {
    if (row?.status === "ON") {
      await forceRiderOffDutyForSubscriptionPenalty(riderId);
    }
    return {
      isOnDuty: false,
      allowedServiceTypes: [],
      blockedServiceTypes,
      accountRestricted: restrictions.accountRestricted,
      allServicesBlacklisted: restrictions.allServicesBlacklisted,
      lastUpdated: new Date().toISOString(),
      ...NO_AREA_MANAGER_DUTY_OFF,
    };
  }

  if (row?.status !== "ON") {
    return {
      isOnDuty: false,
      allowedServiceTypes: [],
      blockedServiceTypes,
      accountRestricted: restrictions.accountRestricted,
      allServicesBlacklisted: restrictions.allServicesBlacklisted,
      lastUpdated,
      ...areaManagerDutyOffFields(row?.status, row?.metadata),
    };
  }

  const currentServices = normalizeBlockedServiceList(
    Array.isArray(row.serviceTypes)
      ? row.serviceTypes.map((service) => String(service))
      : []
  );
  const { computeRiderEligibleDispatchServices } = await import("./order-assignment-engine.js");
  const engineAllowed = (await computeRiderEligibleDispatchServices(riderId)) ?? [];
  const allowed = engineAllowed;

  const servicesUnchanged =
    allowed.length === currentServices.length &&
    allowed.every((service) => currentServices.includes(service));

  if (servicesUnchanged && allowed.length > 0) {
    return {
      isOnDuty: true,
      allowedServiceTypes: allowed,
      blockedServiceTypes,
      accountRestricted: restrictions.accountRestricted,
      allServicesBlacklisted: restrictions.allServicesBlacklisted,
      lastUpdated,
      ...NO_AREA_MANAGER_DUTY_OFF,
    };
  }

  const now = new Date();
  if (allowed.length === 0) {
    await recordRiderDutyLog({
      riderId,
      status: "AUTO_OFF",
      serviceTypes: [],
      source: "system",
      metadata: { reason: "all_services_blocked" },
    });
    return {
      isOnDuty: false,
      allowedServiceTypes: [],
      blockedServiceTypes,
      accountRestricted: restrictions.accountRestricted,
      allServicesBlacklisted: restrictions.allServicesBlacklisted,
      lastUpdated: now.toISOString(),
      ...NO_AREA_MANAGER_DUTY_OFF,
    };
  }

  await recordRiderDutyLog({
    riderId,
    status: "ON",
    serviceTypes: allowed,
    source: "system",
    metadata: { reason: "services_trimmed_after_restriction_change" },
  });

  return {
    isOnDuty: true,
    allowedServiceTypes: allowed,
    blockedServiceTypes,
    accountRestricted: restrictions.accountRestricted,
    allServicesBlacklisted: restrictions.allServicesBlacklisted,
    lastUpdated: now.toISOString(),
    ...NO_AREA_MANAGER_DUTY_OFF,
  };
}
