/**
 * Snapshot writes inside the order-placement transaction, on REAL PostgreSQL.
 *
 * PostgreSQL aborts a transaction on the first error, caught in JavaScript or not: every
 * later statement fails with 25P02 until ROLLBACK. The snapshot writers of order
 * finalisation (writeMerchantCtmPricingSnapshots, writeOrderItemCommissionSnapshots,
 * writeOrderAddonCommissionSnapshots) "tolerated" a missing table or column with a
 * try/catch inside the placement transaction, so the order then failed at its next
 * statement with 25P02 (found by e2e-isolated). They are now guarded by a schema probe
 * (orderSnapshotSchema, lib/pg-soft-write.ts):
 *   present  -> direct write: no savepoint, no extra statement (counted below);
 *   missing  -> the write is skipped and the placement commits;
 *   unknown  -> the probe failed: the write runs in a savepoint.
 *
 * The control test reproduces the defect (a caught error without a savepoint leaves the
 * transaction aborted), so this file fails if the guard stops doing its job.
 *
 * Every test runs in its own schema-local tables inside a transaction that is rolled back,
 * except the two plain-database tests, which commit into a schema this file creates and
 * drops. The tables have the columns the writers write (merchant_ctm_pricing_snapshot as
 * in 0411 + 0559; order_settlement_breakdown as in partnersite/drizzle/merchant_wallet.sql
 * + 0380, 0381 and 0559; the commission snapshot tables as in 0227 and schema.ts), without
 * foreign keys; the drizzle client resolves unqualified names to that schema only, so a
 * table missing there is missing for the writers and for the probe.
 *
 * Statement counts are printed as "[statements] ..." lines (CI evidence; a CI database,
 * not production latency).
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/lib/pg-soft-write.pg.test.ts
 */
import { after, before, beforeEach, describe, test } from "node:test";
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
import { writeOrderItemCommissionSnapshots } from "../modules/commission/writeOrderCommissionSnapshots.js";
import { writeOrderAddonCommissionSnapshots } from "../modules/commission/writeOrderAddonCommissionSnapshots.js";
import { orderSnapshotSchema } from "../modules/commission/orderSnapshotSchema.js";
import type { ResolvedCommission } from "../modules/commission/commission.resolver.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

type Db = PostgresJsDatabase<Record<string, unknown>>;

const SCHEMA = `gm_softwrite_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const ROLLBACK = Symbol("rollback");
const CORE_ORDER_ID = 4_200_001;
const ORDER_ITEM_ID = 9_001;
const STORE_ID = 77_001;
const COMMISSION = 10;
const COMMISSION_OVERRIDE: ResolvedCommission = {
  percent: COMMISSION,
  sourceKind: "DEFAULT",
  sourceLabel: "synthetic",
  sourceRuleId: null,
  sourcePlanId: null,
  sourceSubscriptionId: null,
  validUntil: null,
  resolvedAt: "2026-01-01T00:00:00.000Z",
};
const LINES: MerchantCtmLineInput[] = [
  {
    orderItemId: ORDER_ITEM_ID,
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
/** Data statements one placement's snapshot writes issue (one line, one add-on). */
const DATA_STATEMENTS = 6; // item commission, add-on commission, CTM row, precision, breakdown, total_ctm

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
// 0227 (order_item_commission_snapshots) and schema.ts (the add-on table), without FKs.
const ITEM_COMMISSION = sql`CREATE TABLE order_item_commission_snapshots (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL,
  order_item_id bigint NOT NULL,
  store_id bigint NOT NULL,
  merchant_base_price numeric(12, 2) NOT NULL,
  commission_percent numeric(5, 2) NOT NULL,
  customer_visible_price numeric(12, 2) NOT NULL,
  platform_earning numeric(12, 2) NOT NULL,
  source_rule_kind text NOT NULL,
  source_rule_id bigint,
  source_plan_id bigint,
  source_subscription_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_rule_kind IN ('DEFAULT', 'STORE_OVERRIDE', 'SUBSCRIPTION', 'PROMOTIONAL'))
)`;
const ADDON_COMMISSION = sql`CREATE TABLE order_item_addon_commission_snapshots (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL,
  order_item_id bigint NOT NULL,
  order_item_addon_id bigint NOT NULL,
  store_id bigint NOT NULL,
  menu_addon_id text NOT NULL,
  customization_id text,
  menu_addon_pk bigint,
  addon_name text,
  quantity integer NOT NULL DEFAULT 1,
  merchant_base_price numeric(12, 2) NOT NULL,
  commission_percent numeric(5, 2) NOT NULL,
  customer_visible_price numeric(12, 2) NOT NULL,
  platform_earning numeric(12, 2) NOT NULL,
  source_rule_kind text NOT NULL,
  source_rule_id bigint,
  source_plan_id bigint,
  source_subscription_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
)`;
const ALL_TABLES = [ORDERS_CORE, CTM, breakdownTable(""), ITEM_COMMISSION, ADDON_COMMISSION];
// A statement timeout (57014) on every UPDATE that sets merchant_precision_discount: a
// failure that is not a missing object. UPDATEs of other columns are not affected.
const FAIL_PRECISION_UPDATES = [
  sql`CREATE FUNCTION gm_fail_precision_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic statement timeout' USING ERRCODE = '57014'; END $$`,
  sql`CREATE TRIGGER gm_fail_precision_update BEFORE UPDATE OF merchant_precision_discount ON orders_core
    FOR EACH ROW EXECUTE FUNCTION gm_fail_precision_update()`,
];

function rowsOf(r: unknown): Record<string, unknown>[] {
  return (Array.isArray(r) ? r : ((r as { rows?: unknown[] })?.rows ?? [])) as Record<string, unknown>[];
}

const code25P02 = (e: unknown) => pgErrorCode(e) === "25P02";
const isSavepointStatement = (q: string) => /^\s*(savepoint|rollback to|release)\b/i.test(q);
const isProbe = (q: string) => q.includes("to_regclass") || q.includes("schema_probe_failure_for_tests");

/** The snapshot writes of one placement, in finalisation's order (one line, one add-on). */
async function placeSnapshots(tx: Db): Promise<number> {
  await writeOrderItemCommissionSnapshots(
    tx,
    STORE_ID,
    [{ orderIdText: "GMSYNTH1", orderItemId: ORDER_ITEM_ID, customerVisiblePerUnitRupees: 100, quantity: 2 }],
    CORE_ORDER_ID,
    COMMISSION_OVERRIDE
  );
  await writeOrderAddonCommissionSnapshots(
    tx,
    STORE_ID,
    CORE_ORDER_ID,
    ORDER_ITEM_ID,
    [
      {
        orderItemAddonId: 31,
        menuAddonId: "SYNTH-A1",
        customizationId: null,
        menuAddonPk: null,
        addonName: "Synthetic add-on",
        quantity: 1,
        customerVisiblePerUnitRupees: 20,
      },
    ],
    COMMISSION_OVERRIDE
  );
  return writeMerchantCtmPricingSnapshots(tx, {
    coreOrderId: CORE_ORDER_ID,
    commissionPercent: COMMISSION,
    billingSnapshot: null,
    lines: LINES,
  });
}

describe("snapshot writes keep the placement transaction usable (real PostgreSQL)", { skip }, () => {
  let raw: postgres.Sql;
  // drizzle(client) replaces the client's json serializers, so the writers get their own
  // client. Its debug hook records every statement sent while `recording` is on.
  let dbClient: postgres.Sql;
  let db: Db;
  let recording = false;
  const sent: string[] = [];

  /** Statements `fn` sent to the database. */
  async function counted<T>(fn: () => Promise<T>): Promise<{ value: T; statements: string[] }> {
    sent.length = 0;
    recording = true;
    try {
      const value = await fn();
      return { value, statements: [...sent] };
    } finally {
      recording = false;
    }
  }

  const summary = (label: string, statements: string[]) => {
    const savepoints = statements.filter(isSavepointStatement).length;
    const probes = statements.filter(isProbe).length;
    console.log(
      `[statements] ${label}: ${statements.length} total = ${statements.length - savepoints - probes} data + ${savepoints} savepoint + ${probes} probe`
    );
    return { savepoints, probes, data: statements.length - savepoints - probes };
  };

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
  const count = async (tx: Db, table: string) =>
    Number((await one(tx, sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`)).n);
  const createAll = async (tx: Db, tables: SQL[]) => {
    for (const t of tables) await tx.execute(t);
    await tx.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
  };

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
      debug: (_connection, query) => {
        if (recording) sent.push(String(query));
      },
    });
    db = drizzle(dbClient) as unknown as Db;
  });

  // Each test has its own tables: start every test from a cold probe.
  beforeEach(() => orderSnapshotSchema.resetForTests());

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

  test("runTolerating: a tolerated error is rolled back on its own; earlier and later writes stay", async () => {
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

  test("runTolerating: an error that is not tolerated is rethrown; only its savepoint is rolled back", async () => {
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

  test("present: zero extra statements once the probe is cached; one probe per process per TTL", async () => {
    // First placement of the process: the probe runs once (in a savepoint), then the writes.
    await inRolledBackTx(async (tx) => {
      await createAll(tx, ALL_TABLES);
      const first = await counted(() => placeSnapshots(tx));
      assert.equal(first.value, 1);
      const s = summary("first placement (cold probe)", first.statements);
      assert.deepEqual(s, { savepoints: 1, probes: 1, data: DATA_STATEMENTS });
    });
    // Every later placement inside the TTL: the data statements and nothing else.
    await inRolledBackTx(async (tx) => {
      await createAll(tx, ALL_TABLES);
      const warm = await counted(() => placeSnapshots(tx));
      assert.equal(warm.value, 1);
      const s = summary("placement, probe cached (normal case)", warm.statements);
      assert.deepEqual(s, { savepoints: 0, probes: 0, data: DATA_STATEMENTS });
      assert.equal(await count(tx, "order_item_commission_snapshots"), 1);
      assert.equal(await count(tx, "order_item_addon_commission_snapshots"), 1);
      assert.equal(await count(tx, "merchant_ctm_pricing_snapshot"), 1);
      const b = await one(tx, sql`SELECT item_total::text AS i, merchant_gross::text AS g, commission_percentage::text AS c,
        fulfillment_status AS s FROM order_settlement_breakdown WHERE order_id = ${CORE_ORDER_ID}`);
      assert.deepEqual(b, {
        i: EXPECTED.itemTotal.toFixed(2),
        g: EXPECTED.merchantGross.toFixed(2),
        c: COMMISSION.toFixed(2),
        s: "PLACED",
      });
      const core = await one(tx, sql`SELECT total_ctm::text AS t FROM orders_core WHERE id = ${CORE_ORDER_ID}`);
      assert.equal(core.t, EXPECTED.merchantGross.toFixed(2));
    });
    assert.equal(orderSnapshotSchema.probeCountForTests(), 1);
  });

  test("missing: breakdown and commission tables absent — writes skipped, no statement for them, the placement commits", async () => {
    try {
      await db.execute(ORDERS_CORE);
      await db.execute(CTM);
      await db.execute(sql`CREATE TABLE gm_synthetic_payments (order_id bigint NOT NULL)`);
      const placed = await db.transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
        const r = await counted(() => placeSnapshots(tx as unknown as Db));
        // finalizeOrder's next statement (the payments insert in production).
        await tx.execute(sql`INSERT INTO gm_synthetic_payments (order_id) VALUES (${CORE_ORDER_ID})`);
        return r;
      });
      assert.equal(placed.value, 1);
      const s = summary("placement, three objects missing (cold probe)", placed.statements);
      // The probe (its savepoint + the catalog read), then CTM row, precision and total_ctm:
      // the breakdown and both commission writes are skipped without a statement.
      assert.deepEqual(s, { savepoints: 1, probes: 1, data: DATA_STATEMENTS - 3 });
      assert.equal(placed.statements.filter((q) => /order_settlement_breakdown|commission_snapshots/.test(q)).length, 0);
      // Committed: visible from another connection.
      const [c] = await raw.unsafe(
        `SELECT (SELECT count(*)::int FROM ${SCHEMA}.merchant_ctm_pricing_snapshot) AS ctm,
                (SELECT count(*)::int FROM ${SCHEMA}.gm_synthetic_payments) AS pay,
                (SELECT total_ctm::text FROM ${SCHEMA}.orders_core WHERE id = $1) AS t`,
        [CORE_ORDER_ID]
      );
      assert.deepEqual({ ctm: c!.ctm, pay: c!.pay, t: c!.t }, { ctm: 1, pay: 1, t: EXPECTED.merchantGross.toFixed(2) });
    } finally {
      await raw.unsafe(
        `DROP TABLE IF EXISTS ${SCHEMA}.orders_core, ${SCHEMA}.merchant_ctm_pricing_snapshot, ${SCHEMA}.gm_synthetic_payments`
      );
    }
  });

  test("missing: order_settlement_breakdown absent — rows written, transaction usable", async () => {
    await inRolledBackTx(async (tx) => {
      await createAll(tx, [ORDERS_CORE, CTM]);
      const written = await writeMerchantCtmPricingSnapshots(tx, {
        coreOrderId: CORE_ORDER_ID,
        commissionPercent: COMMISSION,
        billingSnapshot: null,
        lines: LINES,
      });
      assert.equal(written, 1);
      // finalizeOrder's next statement: before the guard this failed with 25P02.
      assert.equal(await count(tx, "merchant_ctm_pricing_snapshot"), 1);
      const core = await one(tx, sql`SELECT total_ctm::text AS t, merchant_precision_discount::text AS p FROM orders_core WHERE id = ${CORE_ORDER_ID}`);
      assert.equal(core.t, EXPECTED.merchantGross.toFixed(2));
      assert.equal(core.p, "0.00");
    });
  });

  test("missing: total_ctm / merchant_precision_discount columns absent — skipped", async () => {
    await inRolledBackTx(async (tx) => {
      await createAll(tx, [ORDERS_CORE_WITHOUT_CTM_COLUMNS, CTM, breakdownTable("")]);
      const written = await writeMerchantCtmPricingSnapshots(tx, {
        coreOrderId: CORE_ORDER_ID,
        commissionPercent: COMMISSION,
        billingSnapshot: null,
        lines: LINES,
      });
      assert.equal(written, 1);
      assert.equal(await count(tx, "order_settlement_breakdown"), 1);
    });
  });

  test("missing: merchant_ctm_pricing_snapshot absent — returns 0, transaction usable", async () => {
    await inRolledBackTx(async (tx) => {
      await createAll(tx, [ORDERS_CORE]);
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

  test("present: an unexpected breakdown error fails the order with that error, not 25P02", async () => {
    await inRolledBackTx(async (tx) => {
      // A CHECK no real row passes: the upsert fails with 23514, which is not a missing object.
      await createAll(tx, [ORDERS_CORE, CTM, breakdownTable(",\n  CONSTRAINT gm_reject_all CHECK (item_total < 0)")]);
      const r = await counted(() =>
        writeMerchantCtmPricingSnapshots(tx, {
          coreOrderId: CORE_ORDER_ID,
          commissionPercent: COMMISSION,
          billingSnapshot: null,
          lines: LINES,
        }).then(
          () => assert.fail("the breakdown upsert succeeded"),
          (e: unknown) => e
        )
      );
      assert.equal(pgErrorCode(r.value), "23514");
      // Direct write (no savepoint besides the probe's): the order's transaction is over.
      assert.equal(r.statements.filter(isSavepointStatement).length, 1);
      await assert.rejects(tx.execute(sql`SELECT 1`), code25P02);
    });
  });

  test("probe failure: every write runs in a savepoint; missing objects are tolerated, the transaction stays usable", async () => {
    await inRolledBackTx(async (tx) => {
      // No breakdown and no add-on table; the probe fails on the database.
      await createAll(tx, [ORDERS_CORE, CTM, ITEM_COMMISSION]);
      orderSnapshotSchema.failNextProbeForTests();
      const r = await counted(() => placeSnapshots(tx));
      assert.equal(r.value, 1);
      const s = summary("placement, probe failed (savepoint fallback)", r.statements);
      // probe: savepoint + failing statement + rollback to; then one savepoint per write
      // (6), two of them rolled back (add-on table, breakdown table missing).
      assert.equal(s.savepoints, 1 + 1 + 6 + 2);
      assert.equal(await count(tx, "order_item_commission_snapshots"), 1);
      assert.equal(await count(tx, "merchant_ctm_pricing_snapshot"), 1);
      const core = await one(tx, sql`SELECT total_ctm::text AS t FROM orders_core WHERE id = ${CORE_ORDER_ID}`);
      assert.equal(core.t, EXPECTED.merchantGross.toFixed(2));
    });
  });

  test("probe failure: an unexpected breakdown error rolls back only its savepoint and is rethrown", async () => {
    await inRolledBackTx(async (tx) => {
      await createAll(tx, [ORDERS_CORE, CTM, breakdownTable(",\n  CONSTRAINT gm_reject_all CHECK (item_total < 0)")]);
      orderSnapshotSchema.failNextProbeForTests();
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
      assert.equal(await count(tx, "merchant_ctm_pricing_snapshot"), 1);
    });
  });

  test("present, then dropped: the order fails with 42P01 and the next one probes again and skips", async () => {
    await inRolledBackTx(async (tx) => {
      await createAll(tx, ALL_TABLES);
      await orderSnapshotSchema.states(tx);
      // A rollback migration drops the table after the probe cached "present".
      await tx.execute(sql`DROP TABLE order_item_commission_snapshots`);
      await assert.rejects(placeSnapshots(tx), (e) => pgErrorCode(e) === "42P01");
    });
    assert.equal(orderSnapshotSchema.probeCountForTests(), 1);
    await inRolledBackTx(async (tx) => {
      await createAll(tx, [ORDERS_CORE, CTM, breakdownTable(""), ADDON_COMMISSION]);
      const r = await counted(() => placeSnapshots(tx));
      assert.equal(r.value, 1);
      assert.equal(orderSnapshotSchema.probeCountForTests(), 2, "probed again after the failure");
      assert.equal(r.statements.filter((q) => q.includes("order_item_commission_snapshots")).length, 0);
      assert.equal(await count(tx, "order_item_addon_commission_snapshots"), 1);
    });
  });

  test("placement: a precision UPDATE failing with 57014 fails the order with 57014, not 25P02", async () => {
    await inRolledBackTx(async (tx) => {
      await createAll(tx, [ORDERS_CORE, CTM, breakdownTable(""), ...FAIL_PRECISION_UPDATES]);
      await assert.rejects(
        writeMerchantCtmPricingSnapshots(tx, {
          coreOrderId: CORE_ORDER_ID,
          commissionPercent: COMMISSION,
          billingSnapshot: null,
          lines: LINES,
        }),
        (e) => pgErrorCode(e) === "57014"
      );
      await assert.rejects(tx.execute(sql`SELECT 1`), code25P02);
    });
  });

  // Completion backfill (ensureMerchantCtmPricingSnapshotsForOrder) writes on the plain
  // database: each statement commits on its own, so one failed follow-up write must not
  // stop the others (as before the guard). Settlement reads the breakdown.
  test("backfill on the plain database: a precision UPDATE failing with 57014 is logged; breakdown and total_ctm are still written", async () => {
    try {
      for (const q of [ORDERS_CORE, CTM, breakdownTable(""), ...FAIL_PRECISION_UPDATES]) await db.execute(q);
      await db.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
      const r = await counted(() =>
        writeMerchantCtmPricingSnapshots(db, {
          coreOrderId: CORE_ORDER_ID,
          commissionPercent: COMMISSION,
          billingSnapshot: null,
          lines: LINES,
        })
      );
      assert.equal(r.value, 1);
      // The direct UPDATE and its one retry through the drizzle builder both failed.
      assert.equal(r.statements.filter((q) => /^\s*update\s+"?orders_core"?\s+set\b[\s\S]*merchant_precision_discount/i.test(q)).length, 2);
      const [c] = await raw.unsafe(
        `SELECT (SELECT count(*)::int FROM ${SCHEMA}.merchant_ctm_pricing_snapshot) AS ctm,
                (SELECT merchant_gross::text FROM ${SCHEMA}.order_settlement_breakdown WHERE order_id = $1) AS gross,
                (SELECT total_ctm::text FROM ${SCHEMA}.orders_core WHERE id = $1) AS t,
                (SELECT merchant_precision_discount::text FROM ${SCHEMA}.orders_core WHERE id = $1) AS p`,
        [CORE_ORDER_ID]
      );
      assert.deepEqual(
        { ctm: c!.ctm, gross: c!.gross, t: c!.t, p: c!.p },
        { ctm: 1, gross: EXPECTED.merchantGross.toFixed(2), t: EXPECTED.merchantGross.toFixed(2), p: "0.00" }
      );
    } finally {
      await raw.unsafe(
        `DROP TABLE IF EXISTS ${SCHEMA}.orders_core, ${SCHEMA}.merchant_ctm_pricing_snapshot, ${SCHEMA}.order_settlement_breakdown;
         DROP FUNCTION IF EXISTS ${SCHEMA}.gm_fail_precision_update()`
      );
    }
  });

  test("backfill on the plain database: a failing breakdown upsert is logged; total_ctm is still written", async () => {
    try {
      for (const q of [ORDERS_CORE, CTM, breakdownTable(",\n  CONSTRAINT gm_reject_all CHECK (item_total < 0)")]) {
        await db.execute(q);
      }
      await db.execute(sql`INSERT INTO orders_core (id) VALUES (${CORE_ORDER_ID})`);
      const written = await writeMerchantCtmPricingSnapshots(db, {
        coreOrderId: CORE_ORDER_ID,
        commissionPercent: COMMISSION,
        billingSnapshot: null,
        lines: LINES,
      });
      assert.equal(written, 1);
      const [c] = await raw.unsafe(
        `SELECT (SELECT count(*)::int FROM ${SCHEMA}.order_settlement_breakdown) AS b,
                (SELECT total_ctm::text FROM ${SCHEMA}.orders_core WHERE id = $1) AS t`,
        [CORE_ORDER_ID]
      );
      assert.deepEqual({ b: c!.b, t: c!.t }, { b: 0, t: EXPECTED.merchantGross.toFixed(2) });
    } finally {
      await raw.unsafe(
        `DROP TABLE IF EXISTS ${SCHEMA}.orders_core, ${SCHEMA}.merchant_ctm_pricing_snapshot, ${SCHEMA}.order_settlement_breakdown`
      );
    }
  });

  test("writer on the plain database (completion backfill): rows committed, breakdown missing", async () => {
    try {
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
    } finally {
      await raw.unsafe(`DROP TABLE IF EXISTS ${SCHEMA}.orders_core, ${SCHEMA}.merchant_ctm_pricing_snapshot`);
    }
  });
});
