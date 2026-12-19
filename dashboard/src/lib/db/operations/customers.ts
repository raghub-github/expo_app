/**
 * Database Operations for Customers
 * Handles all CRUD operations for customer management
 */

import { getDb, getSql } from "../client";
import { customers, customerWallet, ordersCore } from "../schema";
import {
  eq,
  and,
  or,
  ilike,
  isNull,
  sql,
  desc,
  asc,
  gte,
  lte,
  inArray,
  type SQL,
} from "drizzle-orm";
import {
  buildCustomerFraudReasons,
  type CustomerFraudAlertRow,
} from "@/lib/customers/fraud-reason";
import {
  customerOrderCapturedAmountSql,
  customerOrderMoneyJoins,
  customerOrderRefundedAmountSql,
} from "@/lib/customers/customer-order-money";
export interface CustomerFilters {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  orderType?: "food" | "parcel" | "person_ride";
  dateFrom?: string;
  dateTo?: string;
  /** State / UT display name, or `__unset__` for customers with no resolved state. */
  state?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}

export interface CustomerOrderStats {
  orderType: "food" | "parcel" | "person_ride" | null;
  totalOrders: number;
  /** Amount actually captured / received. Failed and unpaid orders are excluded. */
  totalSpent: number;
  /** Settled refunds for this order type. */
  totalRefunded: number;
  lastOrderAt: Date | null;
}

export interface CustomerAddressRow {
  id: number;
  label: string | null;
  customLabel: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string | null;
  isDefault: boolean;
  landmark: string | null;
  addressAuto: string | null;
  /** Optional door / building photo uploaded by the customer. */
  deliveryDoorImageUrl: string | null;
}

export interface CustomerWalletSummary {
  currentBalance: number;
  availableBalance: number;
  lockedAmount: number;
  currency: string;
  isActive: boolean | null;
  lastTransactionAt: Date | null;
}

function toWalletAmount(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isNaN(n) ? 0 : n;
}

function numPk(v: unknown): number {
  if (typeof v === "bigint") return Number(v);
  return Number(v);
}

/**
 * Order list / shared mobile search: digit-normalized match (10–15 digits), same as customer dashboard.
 */
export function sqlCustomerPrimaryMobileOrderSearch(searchRaw: string): SQL {
  const raw = searchRaw.trim();
  const compact = raw.replace(/\s/g, "");
  const digitsOnly = compact.replace(/\D/g, "");
  const phoneCharsOnly = /^[+\d\s\-().]*$/.test(raw.trim());
  if (
    phoneCharsOnly &&
    digitsOnly.length >= 10 &&
    digitsOnly.length <= 15
  ) {
    const variants = new Set<string>();
    variants.add(digitsOnly);
    if (digitsOnly.length === 10) variants.add(`91${digitsOnly}`);
    if (digitsOnly.length === 12 && digitsOnly.startsWith("91")) {
      variants.add(digitsOnly.slice(2));
    }
    const orParts: SQL[] = [];
    for (const v of variants) {
      orParts.push(
        sql`regexp_replace(COALESCE(${customers.primaryMobile}, ''), '[^0-9]', '', 'g') = ${v}`
      );
    }
    const last10 =
      digitsOnly.length >= 10 ? digitsOnly.slice(-10) : digitsOnly;
    if (last10.length === 10) {
      orParts.push(eq(customers.primaryMobileNormalized, last10));
    }
    return or(...orParts)!;
  }
  const term = `%${raw}%`;
  return or(
    ilike(customers.primaryMobile, term),
    ilike(customers.primaryMobileNormalized, term)
  )!;
}

/**
 * Search semantics (customer_id, full_name, primary_mobile, email):
 * - `GM` + digits only → **exact** `customer_id` (case-insensitive). Avoids `GM100001` matching `GM1000010`.
 * - Phone-only input (digits + common separators) → **exact** normalized mobile match (no substring).
 * - Otherwise → fuzzy `ILIKE` on customer_id, full_name, primary_mobile, email.
 */
function customerSearchSql(trim: string): SQL {
  const raw = trim.trim();
  const compact = raw.replace(/\s/g, "");

  if (/^GM\d+$/i.test(compact)) {
    return sql`LOWER(TRIM(${customers.customerId})) = LOWER(${compact})`;
  }

  const digitsOnly = compact.replace(/\D/g, "");
  const phoneCharsOnly = /^[+\d\s\-().]*$/.test(raw.trim());
  if (
    phoneCharsOnly &&
    digitsOnly.length >= 10 &&
    digitsOnly.length <= 15
  ) {
    return sqlCustomerPrimaryMobileOrderSearch(trim);
  }

  const searchTerm = `%${raw}%`;
  return or(
    ilike(customers.customerId, searchTerm),
    ilike(customers.fullName, searchTerm),
    ilike(customers.primaryMobile, searchTerm),
    ilike(customers.email, searchTerm)
  )!;
}

function mapCustomerAddressRow(r: Record<string, unknown>): CustomerAddressRow {
  const def = r.is_default;
  return {
    id: numPk(r.id),
    label: r.label != null ? String(r.label) : null,
    customLabel: r.custom_label != null ? String(r.custom_label) : null,
    addressLine1: String(r.address_line1 ?? ""),
    addressLine2: r.address_line2 != null ? String(r.address_line2) : null,
    city: String(r.city ?? ""),
    state: String(r.state ?? ""),
    postalCode: String(r.postal_code ?? ""),
    country: r.country != null ? String(r.country) : null,
    isDefault: def === true || def === "t",
    landmark: r.landmark != null ? String(r.landmark) : null,
    addressAuto: r.address_auto != null ? String(r.address_auto) : null,
    deliveryDoorImageUrl:
      r.delivery_door_image_url != null && String(r.delivery_door_image_url).trim() !== ""
        ? String(r.delivery_door_image_url).trim()
        : null,
  };
}

/** Customers who installed/signup via this customer's referral (FK or matching referral code). */
export async function getCustomerReferralInstallCount(
  customerDbId: number
): Promise<number> {
  const sql = getSql();
  const rows = await sql`
    SELECT COUNT(*)::int AS cnt
    FROM customers c
    WHERE c.deleted_at IS NULL
    AND (
      c.referrer_customer_id = ${customerDbId}
      OR EXISTS (
        SELECT 1 FROM customers r
        WHERE r.id = ${customerDbId}
        AND r.referral_code IS NOT NULL
        AND c.referred_by = r.referral_code
      )
    )
  `;
  const row = rows[0] as { cnt?: number } | undefined;
  return Number(row?.cnt ?? 0);
}

/** Active (or latest) GMitra Plus subscription window for a customer. */
export async function getCustomerGmitraPlusSubscription(
  customerDbId: number
): Promise<{
  startsAt: string | null;
  expiresAt: string | null;
  status: string | null;
} | null> {
  const sqlClient = getSql();
  try {
    const rows = await sqlClient`
      SELECT
        starts_at,
        expires_at,
        status::text AS status
      FROM customer_subscriptions
      WHERE customer_id = ${customerDbId}
      ORDER BY
        CASE WHEN status = 'active' AND expires_at > NOW() THEN 0 ELSE 1 END,
        expires_at DESC NULLS LAST
      LIMIT 1
    `;
    const row = rows[0] as
      | { starts_at?: Date | string | null; expires_at?: Date | string | null; status?: string | null }
      | undefined;
    if (!row) return null;
    return {
      startsAt: row.starts_at != null ? new Date(row.starts_at).toISOString() : null,
      expiresAt: row.expires_at != null ? new Date(row.expires_at).toISOString() : null,
      status: row.status != null ? String(row.status) : null,
    };
  } catch {
    return null;
  }
}

/** GatiCash wallet row from customer_wallet (source of truth for balance). */
export async function getCustomerWallet(
  customerDbId: number
): Promise<CustomerWalletSummary | null> {
  const db = getDb();
  const [wallet] = await db
    .select({
      currentBalance: customerWallet.currentBalance,
      availableBalance: customerWallet.availableBalance,
      lockedAmount: customerWallet.lockedAmount,
      currency: customerWallet.currency,
      isActive: customerWallet.isActive,
      lastTransactionAt: customerWallet.lastTransactionAt,
    })
    .from(customerWallet)
    .where(eq(customerWallet.customerId, customerDbId))
    .limit(1);

  if (!wallet) return null;

  return {
    currentBalance: toWalletAmount(wallet.currentBalance),
    availableBalance: toWalletAmount(wallet.availableBalance),
    lockedAmount: toWalletAmount(wallet.lockedAmount),
    currency: wallet.currency ?? "INR",
    isActive: wallet.isActive ?? null,
    lastTransactionAt: wallet.lastTransactionAt ?? null,
  };
}

export async function getCustomerAddresses(
  customerDbId: number
): Promise<CustomerAddressRow[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT
      id,
      label::text AS label,
      custom_label,
      address_line1,
      address_line2,
      city,
      state,
      postal_code,
      country,
      is_default,
      landmark,
      address_auto,
      delivery_door_image_url
    FROM customer_addresses
    WHERE customer_id = ${customerDbId}
    AND deleted_at IS NULL
    AND COALESCE(is_active, TRUE) = TRUE
    ORDER BY is_default DESC NULLS LAST, id ASC
  `;
  return rows.map((r) => mapCustomerAddressRow(r as Record<string, unknown>));
}

export async function getCustomerFraudAlerts(
  customerDbId: number
): Promise<CustomerFraudAlertRow[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT
      alert_type,
      alert_description,
      alert_severity::text AS alert_severity,
      created_at,
      is_resolved
    FROM customer_fraud_alerts
    WHERE customer_id = ${customerDbId}
    ORDER BY created_at DESC
    LIMIT 20
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    alertType: String(r.alert_type ?? ""),
    alertDescription: String(r.alert_description ?? ""),
    alertSeverity: r.alert_severity != null ? String(r.alert_severity) : null,
    createdAt: r.created_at as Date | string | null,
    isResolved: r.is_resolved === true,
  }));
}

async function attachCustomerFraudMeta<T extends {
  id: number;
  trustTier?: string | null;
  trustScore?: string | number | null;
  statusReason?: string | null;
}>(customer: T) {
  const fraudAlerts = await getCustomerFraudAlerts(customer.id);
  const fraudReasons = buildCustomerFraudReasons({
    trustTier: customer.trustTier ?? null,
    trustScore: customer.trustScore ?? null,
    statusReason: customer.statusReason ?? null,
    fraudAlerts,
  });
  return { ...customer, fraudAlerts, fraudReasons };
}

export interface CustomerWithStats {
  id: number;
  customerId: string;
  fullName: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  primaryMobile: string;
  accountStatus: string;
  riskFlag: string | null;
  trustScore: number | null;
  trustTier: string | null;
  walletBalance: number | null;
  createdAt: Date;
  lastOrderAt: Date | null;
  orderStats: CustomerOrderStats[];
}

/**
 * List customers with filters and pagination
 */
export async function listCustomers(filters: CustomerFilters = {}) {
  const db = getDb();
  
  const page = filters.page || 1;
  const limit = filters.limit || 20;
  const offset = (page - 1) * limit;
  
  // Build where conditions
  const conditions = [];
  
  // Exclude soft-deleted customers
  conditions.push(isNull(customers.deletedAt));
  
  // Search filter
  if (filters.search) {
    conditions.push(customerSearchSql(filters.search));
  }
  
  // Status filter
  if (filters.status) {
    conditions.push(eq(customers.accountStatus, filters.status as any));
  }
  
  // Date range filter (on created_at)
  if (filters.dateFrom) {
    conditions.push(gte(customers.createdAt, new Date(filters.dateFrom)));
  }
  if (filters.dateTo) {
    const dateTo = new Date(filters.dateTo);
    dateTo.setHours(23, 59, 59, 999); // Include entire day
    conditions.push(lte(customers.createdAt, dateTo));
  }

  // State / UT filter (same effective-state resolution as users-by-state)
  const stateFilter = filters.state?.trim();
  if (stateFilter) {
    const effectiveStateSql = sql`COALESCE(
      NULLIF(btrim(${customers.state}), ''),
      (
        SELECT NULLIF(btrim(ca.state), '')
        FROM public.customer_addresses ca
        WHERE ca.customer_id = ${customers.id}
          AND ca.deleted_at IS NULL
          AND COALESCE(ca.is_active, TRUE) = TRUE
          AND NULLIF(btrim(ca.state), '') IS NOT NULL
          AND lower(btrim(ca.state)) NOT IN ('—', '-', 'n/a', 'na', 'null', 'none', 'unknown')
        ORDER BY ca.is_default DESC NULLS LAST, ca.id ASC
        LIMIT 1
      )
    )`;
    if (stateFilter === "__unset__") {
      conditions.push(sql`${effectiveStateSql} IS NULL`);
    } else {
      const normalized = stateFilter
        .replace(/\s+UT$/i, "")
        .replace(/\s+Union Territory$/i, "")
        .trim()
        .toLowerCase();
      conditions.push(sql`
        lower(
          regexp_replace(
            regexp_replace(COALESCE(${effectiveStateSql}, ''), '\\s+UT$', '', 'i'),
            '\\s+Union Territory$',
            '',
            'i'
          )
        ) = ${normalized}
        OR lower(replace(COALESCE(${effectiveStateSql}, ''), '&', 'and'))
          = ${normalized.replace(/&/g, "and")}
      `);
    }
  }
  
  // Order type filter - if specified, only show customers with orders of that type
  const orderTypeFilter = filters.orderType;
  
  // If order type filter is specified, get customer IDs that have orders of that type
  if (orderTypeFilter) {
    const customersWithOrders = await db
      .selectDistinct({ customerId: ordersCore.customerId })
      .from(ordersCore)
      .where(
        and(
          sql`${ordersCore.customerId} IS NOT NULL`,
          eq(ordersCore.orderType, orderTypeFilter)
        )
      );
    
    const customerIds = customersWithOrders
      .map((c) => Number(c.customerId))
      .filter((id) => !isNaN(id));
    
    if (customerIds.length === 0) {
      // No customers with orders of this type
      return {
        customers: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
        },
      };
    }
    
    // Add customer ID filter to conditions
    conditions.push(inArray(customers.id, customerIds));
  }
  
  const customerSelect = {
    id: customers.id,
    customerId: customers.customerId,
    fullName: customers.fullName,
    email: customers.email,
    primaryMobile: customers.primaryMobile,
    accountStatus: customers.accountStatus,
    riskFlag: customers.riskFlag,
    trustScore: customers.trustScore,
    trustTier: customers.trustTier,
    walletBalance: customers.walletBalance,
    createdAt: customers.createdAt,
    lastOrderAt: customers.lastOrderAt,
  };

  let filteredCustomers = db.select(customerSelect).from(customers).$dynamic();

  if (conditions.length > 0) {
    filteredCustomers = filteredCustomers.where(and(...conditions));
  }

  const sortBy = filters.sortBy || "createdAt";
  const sortOrder = filters.sortOrder || "desc";

  const query =
    sortBy === "fullName"
      ? filteredCustomers.orderBy(sortOrder === "asc" ? asc(customers.fullName) : desc(customers.fullName))
      : sortBy === "createdAt"
        ? filteredCustomers.orderBy(sortOrder === "asc" ? asc(customers.createdAt) : desc(customers.createdAt))
        : sortBy === "lastOrderAt"
          ? filteredCustomers.orderBy(sortOrder === "asc" ? asc(customers.lastOrderAt) : desc(customers.lastOrderAt))
          : filteredCustomers.orderBy(desc(customers.createdAt));

  const countConditions = [...conditions];
  let total: number;
  if (orderTypeFilter) {
    const [countRow] = await db
      .select({ count: sql<number>`count(distinct ${customers.id})` })
      .from(customers)
      .innerJoin(ordersCore, eq(customers.id, ordersCore.customerId))
      .where(
        and(
          ...countConditions,
          eq(ordersCore.orderType, orderTypeFilter)
        )!
      );
    total = Number(countRow?.count || 0);
  } else {
    let countQuery = db
      .select({ count: sql<number>`count(distinct ${customers.id})` })
      .from(customers)
      .$dynamic();
    if (countConditions.length > 0) {
      countQuery = countQuery.where(and(...countConditions));
    }
    const [countResult] = await countQuery;
    total = Number(countResult?.count || 0);
  }
    // Apply pagination
  const customerList = await query.limit(limit).offset(offset);
  
  // One batched stats query for the page (captured spend + settled refunds).
  const statsByCustomer = await getCustomerOrderStatsByCustomerIds(
    customerList.map((customer) => Number(customer.id)),
    orderTypeFilter || undefined
  );
  const customersWithStats: CustomerWithStats[] = customerList.map((customer) => {
    const stats = statsByCustomer.get(Number(customer.id)) ?? [];
    return {
      ...customer,
      trustScore:
        customer.trustScore == null ? null : Number(customer.trustScore),
      trustTier: customer.trustTier ?? null,
      walletBalance:
        customer.walletBalance == null ? null : Number(customer.walletBalance),
      firstName: null,
      lastName: null,
      orderStats: stats,
    };
  });
  
  return {
    customers: customersWithStats,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

function executeRows(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown[] } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

function mapOrderStatsRow(stat: Record<string, unknown>): CustomerOrderStats {
  return {
    orderType: (stat.order_type as "food" | "parcel" | "person_ride" | null) ?? null,
    totalOrders: Number(stat.total_orders ?? 0),
    totalSpent: Number(stat.total_spent ?? 0),
    totalRefunded: Number(stat.total_refunded ?? 0),
    lastOrderAt: (stat.last_order_at as Date | null) ?? null,
  };
}

/**
 * Captured spend + settled refunds for many customers in one query.
 */
export async function getCustomerOrderStatsByCustomerIds(
  customerIds: number[],
  orderType?: "food" | "parcel" | "person_ride"
): Promise<Map<number, CustomerOrderStats[]>> {
  const byCustomer = new Map<number, CustomerOrderStats[]>();
  const ids = [...new Set(customerIds.filter((id) => Number.isFinite(id) && id > 0))];
  if (ids.length === 0) return byCustomer;

  const db = getDb();
  const idList = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `
  );
  const typeFilter = orderType ? sql`AND oc.order_type = ${orderType}` : sql``;

  const result = await db.execute(sql`
    SELECT
      oc.customer_id,
      oc.order_type,
      COUNT(*)::int AS total_orders,
      COALESCE(SUM(${customerOrderCapturedAmountSql}), 0) AS total_spent,
      COALESCE(SUM(${customerOrderRefundedAmountSql}), 0) AS total_refunded,
      MAX(oc.created_at) AS last_order_at
    FROM orders_core oc
    ${customerOrderMoneyJoins}
    WHERE oc.customer_id IN (${idList})
    ${typeFilter}
    GROUP BY oc.customer_id, oc.order_type
  `);

  for (const row of executeRows(result)) {
    const customerId = Number(row.customer_id);
    if (!Number.isFinite(customerId)) continue;
    const list = byCustomer.get(customerId) ?? [];
    list.push(mapOrderStatsRow(row));
    byCustomer.set(customerId, list);
  }
  return byCustomer;
}

/**
 * Get order statistics for a customer.
 * Spent counts only money actually received; failed / unpaid amounts are excluded.
 */
export async function getCustomerOrderStats(
  customerId: number,
  orderType?: "food" | "parcel" | "person_ride"
): Promise<CustomerOrderStats[]> {
  const byCustomer = await getCustomerOrderStatsByCustomerIds([customerId], orderType);
  return byCustomer.get(customerId) ?? [];
}

export type CustomerActivityDay = {
  date: string;
  orders: number;
  spending: number;
};

/** Daily order count + spend for customer activity charts (last N days). */
export async function getCustomerActivityDaily(
  customerId: number,
  days = 90
): Promise<CustomerActivityDay[]> {
  const db = getDb();
  const safeDays = Math.min(365, Math.max(7, days));
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (safeDays - 1));

  const result = await db.execute(sql`
    SELECT
      to_char(date_trunc('day', oc.created_at), 'YYYY-MM-DD') AS day,
      COUNT(*)::int AS orders,
      COALESCE(SUM(${customerOrderCapturedAmountSql}), 0) AS spending
    FROM orders_core oc
    ${customerOrderMoneyJoins}
    WHERE oc.customer_id = ${customerId}
      AND oc.created_at >= ${since.toISOString()}
    GROUP BY date_trunc('day', oc.created_at)
    ORDER BY date_trunc('day', oc.created_at)
  `);

  return executeRows(result).map((r) => ({
    date: String(r.day),
    orders: Number(r.orders),
    spending: Number(r.spending),
  }));
}

/** Customer columns for detail/list API (matches public.customers; no first_name/last_name in DB). */
const customerSelectFields = {
  id: customers.id,
  customerId: customers.customerId,
  fullName: customers.fullName,
  email: customers.email,
  emailVerified: customers.emailVerified,
  primaryMobile: customers.primaryMobile,
  primaryMobileNormalized: customers.primaryMobileNormalized,
  primaryMobileCountryCode: customers.primaryMobileCountryCode,
  mobileVerified: customers.mobileVerified,
  alternateMobile: customers.alternateMobile,
  whatsappNumber: customers.whatsappNumber,
  gender: customers.gender,
  dateOfBirth: customers.dateOfBirth,
  profileImageUrl: customers.profileImageUrl,
  bio: customers.bio,
  preferredLanguage: customers.preferredLanguage,
  referralCode: customers.referralCode,
  referredBy: customers.referredBy,
  referrerCustomerId: customers.referrerCustomerId,
  accountStatus: customers.accountStatus,
  statusReason: customers.statusReason,
  riskFlag: customers.riskFlag,
  trustScore: customers.trustScore,
  trustTier: customers.trustTier,
  fraudScore: customers.fraudScore,
  walletBalance: customers.walletBalance,
  walletLockedAmount: customers.walletLockedAmount,
  isIdentityVerified: customers.isIdentityVerified,
  isEmailVerified: customers.isEmailVerified,
  isMobileVerified: customers.isMobileVerified,
  smsPermission: customers.smsPermission,
  gmitraPlusActive: customers.gmitraPlusActive,
  lastLoginAt: customers.lastLoginAt,
  lastOrderAt: customers.lastOrderAt,
  lastActivityAt: customers.lastActivityAt,
  deletedAt: customers.deletedAt,
  deletedBy: customers.deletedBy,
  deletionReason: customers.deletionReason,
  createdAt: customers.createdAt,
  updatedAt: customers.updatedAt,
  createdVia: customers.createdVia,
  updatedBy: customers.updatedBy,
  ageGroup: customers.ageGroup,
  profileCompleted: customers.profileCompleted,
  locationPermission: customers.locationPermission,
  contactsPermission: customers.contactsPermission,
  sessionsInvalidBefore: customers.sessionsInvalidBefore,
  addressLine1: customers.addressLine1,
  addressLine2: customers.addressLine2,
  city: customers.city,
  state: customers.state,
  pincode: customers.pincode,
  country: customers.country,
  latitude: customers.latitude,
  longitude: customers.longitude,
  emailVerifiedAt: customers.emailVerifiedAt,
  customerUuid: customers.customerUuid,
  isGlobalActive: customers.isGlobalActive,
  workPhone: customers.workPhone,
  facebookId: customers.facebookId,
  twitterId: customers.twitterId,
  timeZone: customers.timeZone,
  contactTags: customers.contactTags,
  jobTitle: customers.jobTitle,
  uniqueExternalId: customers.uniqueExternalId,
  twitterVerified: customers.twitterVerified,
  twitterFollowerCount: customers.twitterFollowerCount,
};

/**
 * Get customer by ID (uses safe columns; firstName/lastName not selected if missing in DB)
 */
export async function getCustomerById(id: number) {
  const db = getDb();

  const [customer] = await db
    .select(customerSelectFields)
    .from(customers)
    .where(eq(customers.id, id))
    .limit(1);

  if (!customer) return null;
  const [referralInstallCount, addresses, wallet, gmitraPlusSubscription] =
    await Promise.all([
      getCustomerReferralInstallCount(id),
      getCustomerAddresses(id),
      getCustomerWallet(id),
      getCustomerGmitraPlusSubscription(id),
    ]);
  return attachCustomerFraudMeta({
    ...customer,
    referralInstallCount,
    addresses,
    wallet,
    gmitraPlusActivatedAt: gmitraPlusSubscription?.startsAt ?? null,
    gmitraPlusExpiresAt: gmitraPlusSubscription?.expiresAt ?? null,
    gmitraPlusSubscriptionStatus: gmitraPlusSubscription?.status ?? null,
  });
}

/** Get customer by public customer_id (e.g. GM…). */
export async function getCustomerByCustomerId(customerId: string) {
  const db = getDb();
  const compact = customerId.trim().replace(/\s/g, "");

  const [customer] = await db
    .select(customerSelectFields)
    .from(customers)
    .where(sql`LOWER(TRIM(${customers.customerId})) = LOWER(${compact})`)
    .limit(1);

  if (!customer) return null;
  const [referralInstallCount, addresses, wallet, gmitraPlusSubscription] =
    await Promise.all([
      getCustomerReferralInstallCount(customer.id),
      getCustomerAddresses(customer.id),
      getCustomerWallet(customer.id),
      getCustomerGmitraPlusSubscription(customer.id),
    ]);
  return attachCustomerFraudMeta({
    ...customer,
    referralInstallCount,
    addresses,
    wallet,
    gmitraPlusActivatedAt: gmitraPlusSubscription?.startsAt ?? null,
    gmitraPlusExpiresAt: gmitraPlusSubscription?.expiresAt ?? null,
    gmitraPlusSubscriptionStatus: gmitraPlusSubscription?.status ?? null,
  });
}
