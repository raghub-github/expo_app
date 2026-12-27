/**
 * Tolerated writes inside the order-placement transaction, on REAL PostgreSQL.
 *
 * PostgreSQL aborts a transaction on the first error, caught in JavaScript or not: every
 * later statement fails with 25P02 until ROLLBACK. writeMerchantCtmPricingSnapshots()
 * "tolerated" a missing order_settlement_breakdown (and other deploy-skew errors) with a
 * try/catch inside finalizeOrder's transaction, so the order then failed at its next
 * statement (the orders_core_payments insert) with 25P02 (found by e2e-isolated). It now
 * runs each tolerated write in a savepoint (runTolerating, lib/pg-soft-write.ts).
 *
 * The control test reproduces the defect (a caught error without a savepoint leaves the
 * transaction aborted), so this file fails if the savepoint stops doing its job.
 *
 * Every test runs in its own schema-local tables inside a transaction that is rolled back,
 * except the plain-database test, whose rows go in a schema this file creates and drops.
 * The tables have the columns the writer writes (merchant_ctm_pricing_snapshot as in 0411 +
 * 0559; order_settlement_breakdown as in partnersite/drizzle/merchant_wallet.sql + 0380,
 * 0381 and 0559), without foreign keys; the drizzle client resolves unqualified names to
 * that schema only, so a table missing there is missing for the writer.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/lib/pg-soft-write.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql, type SQL } from "drizzle-orm";
import { pgErrorCode, runTolerating } from "./pg-soft-write.js";
import {
  buildSettlementBreakdownFromCtmRows,
  prepareCtmRows,
  writeMerchantCtmPricingSnapshots,
  type MerchantCtmLineInput,
} from "../modules/commission/writeMerchantCtmPricingSnapshots.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

type Db = PostgresJsDatabase<Record<string, unknown>>;

const SCHEMA = `gm_softwrite_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const ROLLBACK = Symbol("rollback");
const CORE_ORDER_ID = 4_200_001;
const COMMISSION = 10;
const LINES: MerchantCtmLineInput[] = [
  {
    orderItemId: 9_001,
    menuItemId: 77,
    quantity: 2,
    customerCatalogLine: 200,
    customerOfferDiscount: 0,
    offerType: null,
    offerName: null,
    offerDiscountPct: null,
    offerDiscountFlat: null,
  },
];
// No billing snapshot, so no cart precision: the writer builds the same breakdown.
const EXPECTED = buildSettlementBreakdownFromCtmRows(
  prepareCtmRows(LINES, COMMISSION, null).rows,
  null,
  COMMISSION,
  0
);

const ORDERS_CORE = sql`CREATE TABLE orders_core (
  id bigint PRIMARY KEY,
  merchant_precision_discount numeric(12, 2) NOT NULL DEFAULT 0,
  total_ctm numeric(12, 2),
  updated_at timestamptz
)`;
const ORDERS_CORE_WITHOUT_CTM_COLUMNS = sql`CREATE TABLE orders_core (id bigint PRIMARY KEY, updated_at timestamptz)`;
const CTM = sql`CREATE TABLE merchant_ctm_pricing_snapshot (
  id bigserial PRIMARY KEY,
  core_order_id bigint NOT NULL,
  order_item_id bigint NOT NULL UNIQUE,
  menu_item_id bigint,
  gross_value numeric(12, 2) NOT NULL,
  merchant_offer_type text NOT NULL DEFAULT 'NONE',
  merchant_offer_name text,
  merchant_offer_discount numeric(12, 2) NOT NULL DEFAULT 0,
  net_ctm_value numeric(12, 2) NOT NULL,
  calculation_version integer NOT NULL DEFAULT 1,
  base_ctm_value numeric(12, 2),
  discounted_ctm_value numeric(12, 2),
  commission_percent numeric(6, 2),
  commission_amount numeric(12, 2),
  customer_item_price numeric(12, 2),
  merchant_offer_id bigint,
  merchant_offer_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  platform_offer_id bigint,
  platform_discount_total numeric(12, 2) NOT NULL DEFAULT 0,
  merchant_funded_discount numeric(12, 2) NOT NULL DEFAULT 0,
  company_funded_discount numeric(12, 2) NOT NULL DEFAULT 0,
  merchant_settlement_ctm numeric(12, 2),
  paid_quantity numeric(12, 3),
  free_quantity numeric(12, 3),
  fulfilled_quantity numeric(12, 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (net_ctm_value >= 0 AND merchant_offer_discount >= 0 AND gross_value >= 0)
)`;
const breakdownTable = (extra: string) => sql.raw(`CREATE TABLE order_settlement_breakdown (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL UNIQUE,
  item_total numeric(12, 2) NOT NULL DEFAULT 0,
  packaging_charge numeric(12, 2) NOT NULL DEFAULT 0,
  merchant_gross numeric(12, 2) NOT NULL DEFAULT 0,
  commission_percentage numeric(5, 2) NOT NULL DEFAULT 0,
  coupon_offer_discount numeric(12, 2) NOT NULL DEFAULT 0,
  percentage_flat_offer_discount numeric(12, 2) NOT NULL DEFAULT 0,
  combo_offer_discount numeric(12, 2) NOT NULL DEFAULT 0,
  free_delivery_offer_discount numeric(12, 2) NOT NULL DEFAULT 0,
  promo_discount numeric(12, 2) NOT NULL DEFAULT 0,
  other_restaurant_discount numeric(12, 2) NOT NULL DEFAULT 0,
  fulfillment_status text,
  calculation_version integer NOT NULL DEFAULT 1,
  company_funded_discount numeric(12, 2) NOT NULL DEFAULT 0,
  platform_merchant_share numeric(12, 2) NOT NULL DEFAULT 0,
  platform_company_share numeric(12, 2) NOT NULL DEFAULT 0,
  platform_discount_total numeric(12, 2) NOT NULL DEFAULT 0,
  settled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()${extra}
)`);

function rowsOf(r: unknown): Record<string, unknown>[] {
  return (Array.isArray(r) ? r : ((r as { rows?: unknown[] })?.rows ?? [])) as Record<string, unknown>[];
}

const code25P02 = (e: unknown) => pgErrorCode(e) === "25P02";

describe("tolerated writes keep the placement transaction usable (real PostgreSQL)", { skip }, () => {
  let raw: postgres.Sql;
  // drizzle(client) replaces the client's json serializers, so the writer gets its own client.
  let dbClient: postgres.Sql;
  let db: Db;

  /** Run `fn` in a transaction that is always rolled back; rethrows anything but the sentinel. */
  async function inRolledBackTx(fn: (tx: Db) => Promise<void>): Promise<void> {
    let reached = false;
    try {
      await db.transaction(async (tx) => {
        await fn(tx as unknown as Db);
        reached = true;
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
    assert.ok(reached, "test body did not finish");
  }

  const one = async (tx: Db, query: SQL) => rowsOf(await tx.execute(query))[0] ?? {};

  before(async () => {
    raw = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    const [m] = await raw`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    await raw.unsafe(`CREATE SCHEMA ${SCHEMA}`);
    // Unqualified names resolve to this schema only: a table missing here is missing for the writer.
    dbClient = postgres(URL_, {
      max: 4,
      prepare: false,
      onnotice: () => undefined,
      connection: { search_path: SCHEMA },
    });
    db = drizzle(dbClient) as unknown as Db;
  });

  after(async () => {
    await dbClient?.end({ timeout: 5 });
    if (raw) {
      await raw.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined);
      await raw.end({ timeout: 5 });
    }
  });

  test("control: a caught error without a savepoint leaves the transaction aborted (25P02)", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql`CREATE TABLE t (id int)`);
      await assert.rejects(tx.execute(sql`SELECT * FROM gm_no_such_table`), (e) => pgErrorCode(e) === "42P01");
      await assert.rejects(tx.execute(sql`SELECT count(*) FROM t`), code25P02);
    });
  });

  test("pgErrorCode reads the SQLSTATE through drizzle's error wrapper", async () => {
    const err = await db.execute(sql`SELECT * FROM gm_no_such_table`).then(
      () => assert.fail("query on a missing table succeeded"),
      (e: unknown) => e
    );
    assert.equal(pgErrorCode(err), "42P01");
    assert.equal(pgErrorCode(new Error("plain")), undefined);
    assert.equal(pgErrorCode(Object.assign(new Error("socket"), { code: "ECONNRESET" })), undefined);
  });

  test("a tolerated error is rolled back on its own; earlier and later writes stay", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql`CREATE TABLE t (id int)`);
      await tx.execute(sql`INSERT INTO t VALUES (1)`);
      const r = await runTolerating(tx, ["42P01"], (s) => s.execute(sql`INSERT INTO gm_no_such_table VALUES (1)`));
      assert.equal(r.ok, false);
      assert.equal(r.ok ? null : r.code, "42P01");
      const ok = await runTolerating(tx, ["42P01"], (s) => s.execute(sql`INSERT INTO t VALUES (2)`));
      assert.equal(ok.ok, true);
      assert.equal(Number((await one(tx, sql`SELECT count(*)::int AS n FROM t`)).n), 2);
    });
  });

  test("an error that is not tolerated is rethrown; only its savepoint is rolled back", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql`CREATE TABLE t (id int)`);
      await assert.rejects(
        runTolerating(tx, ["42P01"], async (s) => {
          await s.execute(sql`INSERT INTO t VALUES (1)`);
          await s.execute(sql`SELECT 1 / 0`);
        }),
        (e) => pgErrorCode(e) === "22012"
      );
      assert.equal(Number((await one(tx, sql`SELECT count(*)::int AS n FROM t`)).n), 0);
    });
  });

  test("writer: order_settlement_breakdown missing — rows written, transaction usable", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(ORDERS_CORE);
      await tx.execute(CTM);
      await tx.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
      const written = await writeMerchantCtmPricingSnapshots(tx, {
        coreOrderId: CORE_ORDER_ID,
        commissionPercent: COMMISSION,
        billingSnapshot: null,
        lines: LINES,
      });
      assert.equal(written, 1);
      // finalizeOrder's next statement: before the savepoint this failed with 25P02.
      const ctm = await one(tx, sql`SELECT count(*)::int AS n FROM merchant_ctm_pricing_snapshot WHERE core_order_id = ${CORE_ORDER_ID}`);
      assert.equal(Number(ctm.n), 1);
      const core = await one(tx, sql`SELECT total_ctm::text AS t, merchant_precision_discount::text AS p FROM orders_core WHERE id = ${CORE_ORDER_ID}`);
      assert.equal(core.t, EXPECTED.merchantGross.toFixed(2));
      assert.equal(core.p, "0.00");
    });
  });

  test("writer: breakdown present — upserted with the CTM figures", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(ORDERS_CORE);
      await tx.execute(CTM);
      await tx.execute(breakdownTable(""));
      await tx.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
      const written = await writeMerchantCtmPricingSnapshots(tx, {
        coreOrderId: CORE_ORDER_ID,
        commissionPercent: COMMISSION,
        billingSnapshot: null,
        lines: LINES,
      });
      assert.equal(written, 1);
      const b = await one(tx, sql`SELECT item_total::text AS i, merchant_gross::text AS g, commission_percentage::text AS c,
        fulfillment_status AS s FROM order_settlement_breakdown WHERE order_id = ${CORE_ORDER_ID}`);
      assert.deepEqual(b, {
        i: EXPECTED.itemTotal.toFixed(2),
        g: EXPECTED.merchantGross.toFixed(2),
        c: COMMISSION.toFixed(2),
        s: "PLACED",
      });
    });
  });

  test("writer: missing total_ctm / merchant_precision_discount columns are skipped", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(ORDERS_CORE_WITHOUT_CTM_COLUMNS);
      await tx.execute(CTM);
      await tx.execute(breakdownTable(""));
      await tx.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
      const written = await writeMerchantCtmPricingSnapshots(tx, {
        coreOrderId: CORE_ORDER_ID,
        commissionPercent: COMMISSION,
        billingSnapshot: null,
        lines: LINES,
      });
      assert.equal(written, 1);
      const b = await one(tx, sql`SELECT count(*)::int AS n FROM order_settlement_breakdown WHERE order_id = ${CORE_ORDER_ID}`);
      assert.equal(Number(b.n), 1);
    });
  });

  test("writer: merchant_ctm_pricing_snapshot missing — returns 0, transaction usable", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(ORDERS_CORE);
      await tx.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
      const written = await writeMerchantCtmPricingSnapshots(tx, {
        coreOrderId: CORE_ORDER_ID,
        commissionPercent: COMMISSION,
        billingSnapshot: null,
        lines: LINES,
      });
      assert.equal(written, 0);
      const core = await one(tx, sql`SELECT total_ctm AS t FROM orders_core WHERE id = ${CORE_ORDER_ID}`);
      assert.equal(core.t, null);
    });
  });

  test("writer: an unexpected breakdown error fails with that error, not 25P02", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(ORDERS_CORE);
      await tx.execute(CTM);
      // A CHECK no real row passes: the upsert fails with 23514, which is not tolerated.
      await tx.execute(breakdownTable(",\n  CONSTRAINT gm_reject_all CHECK (item_total < 0)"));
      await tx.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
      await assert.rejects(
        writeMerchantCtmPricingSnapshots(tx, {
          coreOrderId: CORE_ORDER_ID,
          commissionPercent: COMMISSION,
          billingSnapshot: null,
          lines: LINES,
        }),
        (e) => pgErrorCode(e) === "23514"
      );
      // Only the breakdown savepoint was rolled back: the CTM rows are still in the transaction.
      const ctm = await one(tx, sql`SELECT count(*)::int AS n FROM merchant_ctm_pricing_snapshot`);
      assert.equal(Number(ctm.n), 1);
    });
  });

  test("writer on the plain database (completion backfill): rows committed, breakdown missing", async () => {
    await db.execute(ORDERS_CORE);
    await db.execute(CTM);
    await db.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
    const written = await writeMerchantCtmPricingSnapshots(db, {
      coreOrderId: CORE_ORDER_ID,
      commissionPercent: COMMISSION,
      billingSnapshot: null,
      lines: LINES,
    });
    assert.equal(written, 1);
    const [ctm] = await raw.unsafe(
      `SELECT count(*)::int AS n FROM ${SCHEMA}.merchant_ctm_pricing_snapshot WHERE core_order_id = $1`,
      [CORE_ORDER_ID]
    );
    assert.equal(Number(ctm!.n), 1);
    const [core] = await raw.unsafe(`SELECT total_ctm::text AS t FROM ${SCHEMA}.orders_core WHERE id = $1`, [CORE_ORDER_ID]);
    assert.equal(core!.t, EXPECTED.merchantGross.toFixed(2));
  });
});
