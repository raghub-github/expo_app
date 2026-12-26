/**
 * Internal endpoints for financial-rule-worker — outbox post-actions,
 * approval notifications, and ticket creation.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getEnv } from "../../config/env.js";
import { getDb, getSql } from "../../db/client.js";
import { processFinancialRuleEvent, tokensForRoles } from "./process-event.js";
import { send as sendNotification } from "../notifications/notificationService.js";

const processEventBody = z.object({
  topic: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  outboxId: z.number().int().optional(),
});

const approvalNotifyBody = z.object({
  limit: z.number().int().positive().max(100).optional().default(25),
});

export async function financialRulesInternalRoutes(app: FastifyInstance) {
  app.addHook("preHandler", async (req, reply) => {
    const env = getEnv();
    const expected = env.INTERNAL_API_TOKEN ?? "";
    if (!expected) {
      return reply.code(503).send({ ok: false, error: "internal_token_not_configured" });
    }
    const given = String(req.headers["x-internal-token"] ?? "");
    if (given !== expected) {
      return reply.code(401).send({ ok: false, error: "invalid_internal_token" });
    }
  });

  app.post("/financial-rules/process-event", async (req, reply) => {
    const parsed = processEventBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: "validation_failed" });
    }
    // Idempotent per outboxId: see process-event.ts.
    const r = await processFinancialRuleEvent({ db: getDb(), send: sendNotification }, parsed.data);
    return reply.code(r.status).send(r.body);
  });

  app.post("/financial-rules/notify-pending-approvals", async (req, reply) => {
    const parsed = approvalNotifyBody.safeParse(req.body ?? {});
    const limit = parsed.success ? parsed.data.limit : 25;
    const sql = getSql();

    const pending = await sql`
      SELECT a.id, a.amount, a.core_order_id, a.order_id, a.scenario_type, m.rule_code
      FROM gm_rule_pending_approvals a
      LEFT JOIN gm_rule_master m ON m.id = a.rule_id
      WHERE a.status = 'PENDING'
      ORDER BY a.created_at ASC
      LIMIT ${limit}
    `;

    const adminTokens = await tokensForRoles(getDb(), ["admin", "dashboard", "super_admin"]);
    let notified = 0;
    if (adminTokens.length > 0) {
      for (const row of pending as Array<Record<string, unknown>>) {
        await sendNotification({
          templateCode: "FINANCIAL_RULE_APPROVAL_PENDING",
          variables: {
            ruleName: `${row.rule_code}: ₹${Number(row.amount ?? 0).toFixed(2)} for order ${row.core_order_id ?? row.order_id}`,
            ruleId: String(row.id ?? ""),
          },
          target: { device_tokens: adminTokens },
          metadata: { approval_id: row.id, screen: "/dashboard/super-admin/rule-engine", tab: "approvals" },
        }).catch(() => undefined);
        notified++;
      }
    }

    return reply.send({ ok: true, notified, pending: pending.length });
  });
}
