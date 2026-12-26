/**
 * Store schedule tables for real-PostgreSQL tests on the CI baseline.
 *
 * The frozen CI schema (backend/test-support/pg-ci/schema.sql) has merchant_stores, its
 * triggers and merchant_store_status_history, but not the tables the store schedule engine
 * reads and writes. On a database without them (CI), `ensureStoreScheduleTables` creates the
 * missing ones in `public` for the duration of the test and `drop()` removes exactly those; on
 * a database that has them (the local development copy), it creates and drops nothing.
 *
 * Definitions: column names, types, nullability and defaults as the local development database
 * (a schema-only copy of production) reports them, which match the migrations that created
 * them (0011, 0122, 0125, 0127, 0133-0135, 0214, 0368 for availability; 0037 for operating
 * hours). Not reproduced: row-level security, grants, comments and the availability BEFORE
 * trigger (`sync_availability_with_schedule`, which returns NEW unchanged in production).
 * merchant_store_status_change, merchant_store_notifications and merchant_store_settings are
 * not created: the engine writes them only on a transition, inside try/catch blocks that log
 * and continue.
 */
import type postgres from "postgres";

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

const DDL: Array<{ table: string; statements: string[] }> = [
  {
    table: "merchant_store_availability",
    statements: [
      `CREATE TABLE public.merchant_store_availability (
        id bigserial PRIMARY KEY,
        store_id bigint NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
        is_available boolean DEFAULT true,
        is_accepting_orders boolean DEFAULT true,
        unavailable_reason text,
        auto_unavailable_at timestamptz,
        auto_available_at timestamptz,
        current_pending_orders integer DEFAULT 0,
        max_concurrent_orders integer DEFAULT 20,
        updated_by text,
        updated_by_id integer,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        manual_close_until timestamptz,
        auto_open_from_schedule boolean NOT NULL DEFAULT true,
        last_toggled_by_email text,
        last_toggle_type text,
        last_toggled_at timestamptz,
        block_auto_open boolean NOT NULL DEFAULT false,
        restriction_type text,
        last_toggled_by_name text,
        last_toggled_by_id text,
        close_reason text,
        is_manual_override boolean NOT NULL DEFAULT false,
        manual_override_at timestamptz,
        schedule_end_prompted_at timestamptz,
        schedule_end_prompt_expires_at timestamptz,
        last_auto_action_at timestamptz,
        auto_off_reason text,
        status_reason_code text,
        last_schedule_evaluated_at timestamptz,
        next_schedule_transition_at timestamptz,
        CONSTRAINT merchant_store_availability_store_id_key UNIQUE (store_id)
      )`,
      `CREATE INDEX ON public.merchant_store_availability (is_available) WHERE is_available = TRUE`,
      `CREATE INDEX ON public.merchant_store_availability (next_schedule_transition_at)
         WHERE next_schedule_transition_at IS NOT NULL`,
      `CREATE INDEX ON public.merchant_store_availability (schedule_end_prompt_expires_at)
         WHERE schedule_end_prompt_expires_at IS NOT NULL`,
    ],
  },
  {
    table: "merchant_store_operating_hours",
    statements: [
      `CREATE TABLE public.merchant_store_operating_hours (
        id bigserial PRIMARY KEY,
        store_id bigint NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
        ${DAYS.map(
          (d) => `${d}_open boolean NOT NULL DEFAULT false,
        ${d}_slot1_start time, ${d}_slot1_end time, ${d}_slot2_start time, ${d}_slot2_end time,
        ${d}_total_duration_minutes integer DEFAULT 0,`,
        ).join("\n        ")}
        is_24_hours boolean DEFAULT false,
        same_for_all_days boolean DEFAULT false,
        closed_days text[],
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        updated_by_email text,
        updated_by_at timestamptz DEFAULT now(),
        CONSTRAINT merchant_store_operating_hours_store_id_key UNIQUE (store_id)
      )`,
    ],
  },
  {
    table: "merchant_store_scheduled_closures",
    statements: [
      `CREATE TABLE public.merchant_store_scheduled_closures (
        id bigserial PRIMARY KEY,
        store_id bigint NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
        reason text NOT NULL,
        starts_at timestamptz NOT NULL,
        ends_at timestamptz NOT NULL,
        status text NOT NULL DEFAULT 'scheduled'
          CHECK (status IN ('scheduled', 'active', 'cancelled', 'completed')),
        reminder_sent_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        marked_from text
      )`,
      `CREATE UNIQUE INDEX ON public.merchant_store_scheduled_closures (store_id)
         WHERE status IN ('scheduled', 'active')`,
    ],
  },
  {
    table: "merchant_store_rush_windows",
    statements: [
      `CREATE TABLE public.merchant_store_rush_windows (
        id bigserial PRIMARY KEY,
        store_id bigint NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
        duration_minutes integer NOT NULL,
        started_at timestamptz NOT NULL DEFAULT now(),
        ends_at timestamptz NOT NULL,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        created_by integer
      )`,
    ],
  },
  {
    table: "merchant_store_status_log",
    statements: [
      `CREATE TABLE public.merchant_store_status_log (
        id bigserial PRIMARY KEY,
        store_id bigint NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
        action text NOT NULL,
        restriction_type text,
        performed_by_id text,
        performed_by_email text,
        performed_by_name text,
        created_at timestamptz NOT NULL DEFAULT now(),
        close_reason text
      )`,
    ],
  },
];

export const STORE_SCHEDULE_TABLES = DDL.map((d) => d.table);

export type StoreScheduleTables = {
  /** Tables this call created (empty on a database that already had them). */
  created: string[];
  /** Drops exactly the tables this call created, in reverse order. */
  drop(): Promise<void>;
};

async function hasTable(sql: postgres.Sql, table: string): Promise<boolean> {
  const [r] = await sql<{ t: string | null }[]>`SELECT to_regclass(${`public.${table}`})::text AS t`;
  return r?.t != null;
}

export async function ensureStoreScheduleTables(sql: postgres.Sql): Promise<StoreScheduleTables> {
  const created: string[] = [];
  for (const { table, statements } of DDL) {
    if (await hasTable(sql, table)) continue;
    await sql.begin(async (tx) => {
      for (const s of statements) await tx.unsafe(s);
    });
    created.push(table);
  }
  return {
    created,
    drop: async () => {
      for (const table of [...created].reverse()) {
        await sql.unsafe(`DROP TABLE IF EXISTS public.${table}`);
      }
      created.length = 0;
    },
  };
}
