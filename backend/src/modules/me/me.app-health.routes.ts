import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getSql } from "../../db/client.js";
import { auth } from "../../plugins/auth.js";
import { appHealthReportBodySchema, buildAppHealthRows, type AppHealthReportBody } from "./app-health-reports.js";

/**
 * POST /v1/me/app-health/reports — the customer app reports why its previous
 * process died (crash / ANR / low-memory kill). Idempotent per device event
 * (dedupe_key), so a retried upload never duplicates rows.
 */
export async function meAppHealthRoutes(app: FastifyInstance) {
  await app.register(auth, { required: true });

  app.post(
    "/app-health/reports",
    {
      schema: {
        body: appHealthReportBodySchema,
        response: {
          200: z.object({ ok: z.boolean(), stored: z.number() }),
        },
      },
    },
    async (req) => {
      const body = req.body as AppHealthReportBody;
      const rows = buildAppHealthRows(req.auth?.sub ?? null, body);
      if (rows.length === 0) return { ok: true, stored: 0 };

      const sql = getSql();
      let stored = 0;
      for (const r of rows) {
        const res = await sql`
          INSERT INTO public.app_health_reports (
            app, user_id, kind, reason, importance, occurred_at,
            app_version, build_version, os_version, device,
            summary, detail, pss_kb, rss_kb, dedupe_key
          ) VALUES (
            ${r.app}, ${r.userId}, ${r.kind}, ${r.reason}, ${r.importance}, ${r.occurredAt}::timestamptz,
            ${r.appVersion}, ${r.buildVersion}, ${r.osVersion}, ${r.device},
            ${r.summary}, ${r.detail}, ${r.pssKb}, ${r.rssKb}, ${r.dedupeKey}
          )
          ON CONFLICT (dedupe_key) DO NOTHING
        `;
        stored += res.count ?? 0;
        req.log.warn(
          {
            appHealth: {
              app: r.app,
              kind: r.kind,
              reason: r.reason,
              importance: r.importance,
              occurredAt: r.occurredAt,
              appVersion: r.appVersion,
              device: r.device,
              summary: r.summary.slice(0, 300),
            },
          },
          "app_health_report"
        );
      }
      return { ok: true, stored };
    }
  );
}
