import { getSql } from "@/lib/db/client";
import { resolveAnalyticsFormattedOrderId } from "./agent-analytics";
import { resolveAnalyticsDisplayName } from "./display-name";
import type { AgentOrderEvent } from "./hourly-orders-workbook";

export type HourlyAgentOrdersAgent = {
  key: string;
  userId: number | null;
  /** GatiMitra agent ID (system_users.system_user_id). */
  systemUserId: string | null;
  email: string | null;
  name: string;
  /** Orders worked in this hour of the day; an order counts once per day. */
  orders: number;
  /** Days in the period on which the agent worked in this hour. */
  activeDays: number;
};

export type HourlyAgentOrdersReport = {
  from: string;
  to: string;
  hourly: Array<{ hour: number; agents: HourlyAgentOrdersAgent[] }>;
};

/**
 * Orders worked per IST hour of the day, split by agent, over an inclusive date range.
 * Source is order_routed_to_history, which every tracked agent action writes to
 * (remark, refund, cancel, status update, rider assign/cancel, recon, notification).
 */
export async function getHourlyAgentOrders(params: {
  from: string;
  to: string;
  agentIds: number[] | null;
}): Promise<HourlyAgentOrdersReport> {
  const sql = getSql();
  const { from, to, agentIds: ids } = params;
  const rangeStart = `${from}T00:00:00+05:30`;
  const lastDayStart = `${to}T00:00:00+05:30`;

  const rows = (await sql`
    WITH work AS (
      SELECT
        EXTRACT(HOUR FROM timezone('Asia/Kolkata', h.created_at))::int AS hour,
        timezone('Asia/Kolkata', h.created_at)::date AS day,
        h.order_id,
        su.id AS user_id,
        su.system_user_id,
        COALESCE(su.id::text, LOWER(h.actor_email)) AS agent_key,
        COALESCE(su.full_name, h.actor_name) AS full_name,
        su.first_name,
        su.last_name,
        COALESCE(su.email, h.actor_email) AS email
      FROM public.order_routed_to_history h
      LEFT JOIN LATERAL (
        SELECT u.id, u.system_user_id, u.full_name, u.first_name, u.last_name, u.email
        FROM public.system_users u
        WHERE u.id = h.system_user_id
           OR (h.system_user_id IS NULL AND LOWER(u.email) = LOWER(h.actor_email))
        ORDER BY (u.deleted_at IS NULL) DESC, u.id ASC
        LIMIT 1
      ) su ON true
      WHERE h.created_at >= ${rangeStart}::timestamptz
        AND h.created_at < ${lastDayStart}::timestamptz + interval '1 day'
        AND (${ids}::int[] IS NULL OR su.id = ANY(${ids}::int[]))
    )
    SELECT
      hour,
      agent_key,
      MAX(user_id) AS user_id,
      MAX(system_user_id) AS system_user_id,
      MAX(full_name) AS full_name,
      MAX(first_name) AS first_name,
      MAX(last_name) AS last_name,
      MAX(email) AS email,
      COUNT(DISTINCT (day, order_id))::int AS orders,
      COUNT(DISTINCT day)::int AS active_days
    FROM work
    GROUP BY hour, agent_key
  `) as unknown as Array<Record<string, unknown>>;

  const report: HourlyAgentOrdersReport = {
    from,
    to,
    hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, agents: [] })),
  };
  const text = (v: unknown) => (v == null ? null : String(v));

  for (const r of rows) {
    const bucket = report.hourly[Number(r.hour)];
    if (!bucket) continue;
    bucket.agents.push({
      key: String(r.agent_key),
      userId: r.user_id == null ? null : Number(r.user_id),
      systemUserId: text(r.system_user_id),
      email: text(r.email),
      name: resolveAnalyticsDisplayName({
        fullName: text(r.full_name),
        firstName: text(r.first_name),
        lastName: text(r.last_name),
        email: text(r.email),
      }),
      orders: Number(r.orders) || 0,
      activeDays: Number(r.active_days) || 0,
    });
  }

  for (const bucket of report.hourly) {
    bucket.agents.sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name));
  }
  return report;
}

/** Every tracked agent action in [startTs, endTs), for the Excel export. */
export async function getAgentOrderEvents(params: {
  startTs: string;
  endTs: string;
  agentIds: number[] | null;
  limit: number;
}): Promise<AgentOrderEvent[]> {
  const sql = getSql();
  const { startTs, endTs, agentIds: ids, limit } = params;

  const rows = (await sql`
    SELECT
      (EXTRACT(EPOCH FROM h.created_at) * 1000)::float8 AS at_ms,
      h.order_id,
      COALESCE(h.action_label, h.action) AS action,
      oc.formatted_order_id,
      oc.order_id AS public_order_id,
      oc.order_type::text AS order_type,
      COALESCE(su.id::text, LOWER(h.actor_email), '') AS agent_key,
      su.system_user_id,
      COALESCE(su.full_name, h.actor_name) AS full_name,
      su.first_name,
      su.last_name,
      COALESCE(su.email, h.actor_email) AS email
    FROM public.order_routed_to_history h
    LEFT JOIN public.orders_core oc ON oc.id = h.order_id
    LEFT JOIN LATERAL (
      SELECT u.id, u.system_user_id, u.full_name, u.first_name, u.last_name, u.email
      FROM public.system_users u
      WHERE u.id = h.system_user_id
         OR (h.system_user_id IS NULL AND LOWER(u.email) = LOWER(h.actor_email))
      ORDER BY (u.deleted_at IS NULL) DESC, u.id ASC
      LIMIT 1
    ) su ON true
    WHERE h.created_at >= ${startTs}::timestamptz
      AND h.created_at < ${endTs}::timestamptz
      AND (${ids}::int[] IS NULL OR su.id = ANY(${ids}::int[]))
    ORDER BY h.created_at ASC
    LIMIT ${limit}
  `) as unknown as Array<Record<string, unknown>>;

  const text = (v: unknown) => (v == null ? null : String(v));
  return rows.map((r) => {
    const coreOrderId = Number(r.order_id);
    return {
      at: Number(r.at_ms),
      agentKey: String(r.agent_key),
      agentName: resolveAnalyticsDisplayName({
        fullName: text(r.full_name),
        firstName: text(r.first_name),
        lastName: text(r.last_name),
        email: text(r.email),
      }),
      email: text(r.email),
      systemUserId: text(r.system_user_id),
      coreOrderId,
      orderId:
        resolveAnalyticsFormattedOrderId({
          formattedOrderId: text(r.formatted_order_id),
          publicOrderId: text(r.public_order_id),
          orderType: text(r.order_type),
          coreId: coreOrderId,
        }) ?? String(coreOrderId),
      action: String(r.action ?? ""),
    };
  });
}
