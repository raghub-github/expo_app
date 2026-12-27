/**
 * financial_rule.* outbox event handling for financial-rule-worker
 * (POST /v1/internal/financial-rules/process-event).
 *
 * Exactly-once side effects per outbox row (U-28, 2026-12-25): when the worker
 * sends `outboxId`, the row is locked (SELECT … FOR UPDATE) in a transaction,
 * the side effects run, and `published_at` is set in that same transaction.
 *   - A retry after a lost response, a worker restart or a second worker finds
 *     `published_at` set and returns `handled: "duplicate"` without acting.
 *   - Concurrent calls for one row wait on the lock; the second sees the first's
 *     commit.
 *   - The support ticket (ticket_required) is inserted in the same transaction
 *     as the mark, so it exists once or not at all.
 *   - Push notifications are external: one is sent while the row is locked and
 *     the mark commits right after. Only a crash between the send and the commit
 *     can repeat a push (at-least-once for pushes; never for tickets).
 *   - Rows suppressed under migration 0664 have `published_at` set, so they are
 *     never acted on here either.
 * Without `outboxId` (an older worker build) the event is handled as before,
 * with no duplicate protection.
 */
import { eq, inArray, sql as dsql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  customers,
  enterpriseTickets,
  expoPushTokens,
  ordersCore,
  ticketMessages,
  ticketParticipants,
} from "../../db/schema.js";
import type { SendIntent } from "../notifications/types.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = PostgresJsDatabase<any>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;

export type ProcessEventInput = {
  topic: string;
  payload: Record<string, unknown>;
  outboxId?: number;
};

export type ProcessEventResult = { status: number; body: Record<string, unknown> };

export type ProcessEventDeps = {
  db: Db;
  send: (intent: SendIntent) => Promise<unknown>;
  /** Overridable for tests; default reads expo_push_tokens. */
  tokensForRoles?: (q: Q, roles: string[]) => Promise<string[]>;
  customerTokensForOrder?: (q: Q, orderId: number) => Promise<string[]>;
};

function generateTicketNumber(): string {
  return `TKT-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

export async function tokensForRoles(q: Q, roles: string[]): Promise<string[]> {
  if (roles.length === 0) return [];
  const rows = await q
    .select({ token: expoPushTokens.expoPushToken })
    .from(expoPushTokens)
    .where(inArray(expoPushTokens.role, roles));
  return rows.map((r) => r.token);
}

export async function customerTokensForOrder(q: Q, orderId: number): Promise<string[]> {
  const [order] = await q
    .select({ customerId: ordersCore.customerId })
    .from(ordersCore)
    .where(eq(ordersCore.id, orderId))
    .limit(1);
  if (!order?.customerId) return [];
  const [cust] = await q
    .select({ customerId: customers.customerId })
    .from(customers)
    .where(eq(customers.id, order.customerId))
    .limit(1);
  if (!cust?.customerId) return [];
  const rows = await q
    .select({ token: expoPushTokens.expoPushToken })
    .from(expoPushTokens)
    .where(eq(expoPushTokens.userId, cust.customerId));
  return rows.map((r) => r.token);
}

async function handleTopic(q: Q, deps: ProcessEventDeps, input: ProcessEventInput): Promise<ProcessEventResult> {
  const { topic, payload } = input;
  const forRoles = deps.tokensForRoles ?? tokensForRoles;
  const forOrder = deps.customerTokensForOrder ?? customerTokensForOrder;

  if (topic === "financial_rule.executed") {
    const result = (payload.result ?? payload) as Record<string, unknown>;
    const orderIdRaw = payload.order_id ?? result.order_id;
    const orderId = orderIdRaw != null ? Number(orderIdRaw) : null;
    const execStatus = String(result.execution_status ?? "");
    const amounts = result.amounts as Record<string, unknown> | undefined;
    const refund = Number(amounts?.refund ?? 0);

    if (execStatus === "APPROVAL_REQUIRED") {
      const adminTokens = await forRoles(q, ["admin", "dashboard", "super_admin"]);
      if (adminTokens.length > 0) {
        await deps.send({
          templateCode: "FINANCIAL_RULE_APPROVAL_PENDING",
          variables: {
            ruleName: `Order ${orderId ?? "unknown"} (₹${refund.toFixed(2)} refund)`,
            ruleId: String(payload.execution_log_id ?? ""),
          },
          target: { device_tokens: adminTokens },
          metadata: {
            screen: "/dashboard/super-admin/rule-engine",
            tab: "approvals",
            execution_log_id: payload.execution_log_id,
          },
        } as SendIntent);
      }
    } else if (refund > 0 && orderId != null && Number.isFinite(orderId)) {
      const customerTokens = await forOrder(q, orderId);
      if (customerTokens.length > 0) {
        await deps.send({
          templateCode: "FINANCIAL_RULE_CUSTOMER_NOTIFY",
          variables: {
            orderId: String(orderId ?? ""),
            title: "Refund update",
            body: `₹${refund.toFixed(2)} refund has been initiated for your order.`,
          },
          target: { device_tokens: customerTokens },
          metadata: { order_id: orderId, execution_log_id: payload.execution_log_id },
        } as SendIntent);
      }
    }

    return { status: 200, body: { ok: true, handled: "executed" } };
  }

  if (topic === "financial_rule.ticket_required") {
    const executionLogId = Number(payload.execution_log_id ?? 0);
    const ruleId = Number(payload.rule_id ?? 0);
    if (!executionLogId) {
      return { status: 400, body: { ok: false, error: "missing_execution_log_id" } };
    }

    const rows = (await q.execute(dsql`
      SELECT e.order_id, e.core_order_id, e.scenario_type, e.applied_refund, m.rule_code
      FROM gm_rule_execution_log e
      LEFT JOIN gm_rule_master m ON m.id = e.rule_id
      WHERE e.id = ${executionLogId}
      LIMIT 1
    `)) as unknown as Array<{
      order_id?: number;
      core_order_id?: string;
      scenario_type?: string;
      applied_refund?: unknown;
      rule_code?: string;
    }>;
    const exec = rows[0];

    const ticketNumber = generateTicketNumber();
    const subject = `Financial rule review: ${exec?.rule_code ?? ruleId}`;
    const description =
      `Auto-ticket from Financial Rule Engine.\n` +
      `Execution #${executionLogId}\n` +
      `Scenario: ${exec?.scenario_type ?? "unknown"}\n` +
      `Order: ${exec?.core_order_id ?? exec?.order_id ?? "unknown"}\n` +
      `Refund amount: ₹${Number(exec?.applied_refund ?? 0).toFixed(2)}`;

    const [ticket] = await q
      .insert(enterpriseTickets)
      .values({
        ticketNumber,
        serviceType: "food",
        ticketCategory: "order_related",
        ticketSection: "system",
        sourceRole: "system",
        subject,
        description,
        status: "open",
        priority: "high",
        orderId: exec?.order_id != null ? Number(exec.order_id) : null,
      })
      .returning({ id: enterpriseTickets.id });

    if (ticket?.id) {
      await q.insert(ticketParticipants).values({
        ticketId: ticket.id,
        participantRole: "creator",
        entityType: "system",
      });
      await q.insert(ticketMessages).values({
        ticketId: ticket.id,
        senderType: "system",
        senderId: 0,
        messageType: "system",
        message: description,
      });
    }

    return { status: 200, body: { ok: true, handled: "ticket_created", ticketId: ticket?.id } };
  }

  if (topic === "financial_rule.approved") {
    const orderIdRaw = payload.order_id;
    const orderId = orderIdRaw != null ? Number(orderIdRaw) : null;
    const amount = Number(payload.amount ?? 0);
    if (orderId != null && Number.isFinite(orderId)) {
      const customerTokens = await forOrder(q, orderId);
      if (customerTokens.length > 0) {
        await deps.send({
          templateCode: "FINANCIAL_RULE_CUSTOMER_NOTIFY",
          variables: {
            orderId: String(orderId ?? ""),
            title: "Refund approved",
            body: `Your refund of ₹${amount.toFixed(2)} has been approved.`,
          },
          target: { device_tokens: customerTokens },
          metadata: { order_id: orderId, execution_log_id: payload.execution_log_id },
        } as SendIntent);
      }
    }
    return { status: 200, body: { ok: true, handled: "approved" } };
  }

  return { status: 200, body: { ok: true, handled: "ignored", topic } };
}

export async function processFinancialRuleEvent(
  deps: ProcessEventDeps,
  input: ProcessEventInput,
): Promise<ProcessEventResult> {
  const { outboxId } = input;
  if (outboxId == null) return handleTopic(deps.db, deps, input);

  return deps.db.transaction(async (tx) => {
    const locked = (await tx.execute(dsql`
      SELECT id, topic, published_at
      FROM event_outbox
      WHERE id = ${outboxId}
      FOR UPDATE
    `)) as unknown as Array<{ id: number | string; topic: string; published_at: unknown }>;
    const row = locked[0];
    if (!row) return { status: 404, body: { ok: false, error: "outbox_event_not_found" } };
    if (row.topic !== input.topic) return { status: 409, body: { ok: false, error: "outbox_topic_mismatch" } };
    if (row.published_at != null) return { status: 200, body: { ok: true, handled: "duplicate", outboxId } };

    const result = await handleTopic(tx, deps, input);
    if (result.status === 200 && result.body.ok === true) {
      await tx.execute(dsql`
        UPDATE event_outbox SET published_at = now()
        WHERE id = ${outboxId} AND published_at IS NULL
      `);
    }
    return result;
  });
}
